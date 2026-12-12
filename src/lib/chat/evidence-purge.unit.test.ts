import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { purgeExpiredEvidence, withoutEvidence, type ExpiredRow, type PurgeDb } from './evidence-purge';

/** 30-day retention for quality-sample evidence (option A). A failed or unfinished purge is never silent. */
const NOW = new Date('2026-12-05T12:00:00Z');
const row = (id: string): ExpiredRow => ({ id, trace: { evidence: ['find_opportunities: x'], evidence_basis: 'free_plan', answer: { model: 'm' }, notices: ['n'] } });

function db(rows: ExpiredRow[], opts: { readError?: string; writeErrorOn?: string } = {}): PurgeDb & { updates: Array<[string, Record<string, unknown>]>; cutoffs: string[] } {
  const left = [...rows];
  const updates: Array<[string, Record<string, unknown>]> = [];
  const cutoffs: string[] = [];
  return {
    updates, cutoffs,
    expired: async (cutoff, limit) => { cutoffs.push(cutoff); return opts.readError ? { data: null, error: { message: opts.readError } } : { data: left.slice(0, limit), error: null }; },
    update: async (id, trace) => {
      if (id === opts.writeErrorOn) return { error: { message: 'permission denied' } };
      updates.push([id, trace]);
      left.splice(left.findIndex((r) => r.id === id), 1);
      return { error: null };
    },
  };
}

describe('purgeExpiredEvidence', () => {
  it('removes evidence + basis from every trace older than 30 days, keeps the rest, stamps the purge', async () => {
    const d = db([row('a'), row('b')]);
    const r = await purgeExpiredEvidence(d, { now: NOW, batch: 10 });
    expect(r).toEqual({ ok: true, cutoff: '2026-11-05T12:00:00.000Z', purged: 2, remaining: 'none', dry_run: false });
    expect(d.updates[0][1]).toEqual({ answer: { model: 'm' }, notices: ['n'], evidence_purged_at: NOW.toISOString() });
    expect(withoutEvidence({ evidence: [1], x: 1 }, 't')).toEqual({ x: 1, evidence_purged_at: 't' });
  });

  it('stops at the batch limit with a backlog: remaining "more" (the route alerts)', async () => {
    const d = db(Array.from({ length: 7 }, (_, i) => row(`r${i}`)));
    const r = await purgeExpiredEvidence(d, { now: NOW, batch: 2, maxBatches: 2 });
    expect(r).toMatchObject({ ok: true, purged: 4, remaining: 'more' });
  });

  it('wall-clock budget: stops with remaining "more" before the function limit, even mid-page', async () => {
    const d = db(Array.from({ length: 6 }, (_, i) => row(`r${i}`)));
    let t = 0;
    const r = await purgeExpiredEvidence(d, { now: NOW, batch: 10, budgetMs: 100, clock: () => (t += 40) });
    expect(r).toMatchObject({ ok: true, remaining: 'more' });
    expect(r.purged).toBeGreaterThan(0);
    expect(r.purged).toBeLessThan(6);
  });

  it('a failed read or write is ok:false with remaining unknown', async () => {
    expect(await purgeExpiredEvidence(db([row('a')], { readError: 'timeout' }), { now: NOW })).toMatchObject({ ok: false, remaining: 'unknown', error: 'read: timeout' });
    expect(await purgeExpiredEvidence(db([row('a'), row('b')], { writeErrorOn: 'b' }), { now: NOW })).toMatchObject({ ok: false, purged: 1, remaining: 'unknown', error: 'write b: permission denied' });
  });

  it('dry run counts and changes nothing', async () => {
    const d = db([row('a'), row('b')]);
    expect(await purgeExpiredEvidence(d, { now: NOW, dryRun: true })).toMatchObject({ ok: true, dry_run: true, would_purge: 2, purged: 0 });
    expect(d.updates).toEqual([]);
  });
});

// The route: bearer auth, and an alert on any failure or backlog.
const { sendOpsAlert } = vi.hoisted(() => ({ sendOpsAlert: vi.fn(async (_a: { subject: string; html: string }) => ({ ok: true })) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));
const state = vi.hoisted(() => ({ rows: [] as Array<{ id: string; trace: unknown }>, updateError: null as string | null, throwOnRead: false }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'lt', 'not', 'order']) b[m] = () => b;
      b.limit = async (n: number) => { if (state.throwOnRead) throw new Error('socket hang up <x>'); return { data: state.rows.splice(0, n), error: null }; };
      b.update = () => ({ eq: async () => ({ error: state.updateError ? { message: state.updateError } : null }) });
      return b;
    },
  }),
}));

describe('GET /api/cron/purge-chat-evidence', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 's';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
    sendOpsAlert.mockClear();
    state.rows = [row('a')];
    state.updateError = null;
    state.throwOnRead = false;
  });
  const call = async (auth = 'Bearer s') => (await import('@/app/api/cron/purge-chat-evidence/route')).GET(new NextRequest('https://getmindy.ai/api/cron/purge-chat-evidence', { headers: { authorization: auth, 'x-cron-dispatch': '1' } }));

  it('401 without the cron bearer', async () => {
    expect((await call('')).status).toBe(401);
  });
  it('a clean purge: 200, no alert', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).result).toMatchObject({ purged: 1, remaining: 'none' });
    expect(sendOpsAlert).not.toHaveBeenCalled();
  });
  it('a thrown purge: 500 and an ops alert, never an unhandled error', async () => {
    state.throwOnRead = true;
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
    expect(sendOpsAlert).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Chat evidence purge FAILED: expired evidence was not deleted', html: expect.stringContaining('&lt;x>') }));
  });
  it('a failed write: 500 and an ops alert (never silent)', async () => {
    state.updateError = 'permission denied';
    const res = await call();
    expect(res.status).toBe(500);
    expect(sendOpsAlert).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Chat evidence purge FAILED: expired evidence was not deleted' }));
  });
});
