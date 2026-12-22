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
    clearNotesFor: async () => ({ error: null }),
    clearNotesOlderThan: async () => ({ error: null }),
  };
}

describe('purgeExpiredEvidence', () => {
  it('removes evidence + basis from every trace older than 30 days, keeps the rest, stamps the purge', async () => {
    const d = db([row('a'), row('b')]);
    const r = await purgeExpiredEvidence(d, { now: NOW, batch: 10 });
    expect(r).toEqual({ ok: true, cutoff: '2026-11-05T12:00:00.000Z', purged: 2, notes_cleared_for: 2, remaining: 'none', dry_run: false });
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
const state = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; trace: unknown }>, updateError: null as string | null, throwOnRead: false,
  noteError: null as string | null, noteCalls: [] as Array<{ table: string; values: unknown; filters: Array<[string, unknown[]]> }>,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'lt', 'not', 'order']) b[m] = () => b;
      b.limit = async (n: number) => { if (state.throwOnRead) throw new Error('socket hang up <x>'); return { data: state.rows.splice(0, n), error: null }; };
      b.update = (values: unknown) => {
        if (table === 'mindy_chat_messages') return { eq: async () => ({ error: state.updateError ? { message: state.updateError } : null }) };
        const call = { table, values, filters: [] as Array<[string, unknown[]]> };
        state.noteCalls.push(call);
        const q: Record<string, unknown> = {};
        for (const m of ['in', 'lt', 'not']) q[m] = (...a: unknown[]) => { call.filters.push([m, a]); return q; };
        q.then = (res: (v: unknown) => unknown) => res({ error: state.noteError ? { message: state.noteError } : null });
        return q;
      };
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
    state.noteError = null;
    state.noteCalls = [];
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
  it('clears both reviewer notes for the purged messages (and any note past the window), only those columns', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const byMessage = state.noteCalls.filter((c) => c.filters.some(([m]) => m === 'in'));
    expect(byMessage.map((c) => [c.table, c.values, c.filters])).toEqual([
      ['ask_mindy_answer_labels', { free_text_reason: null }, [['in', ['message_id', ['a']]], ['not', ['free_text_reason', 'is', null]]]],
      ['ask_mindy_label_overrides', { override_reason: null }, [['in', ['message_id', ['a']]], ['not', ['override_reason', 'is', null]]]],
    ]);
    const byAge = state.noteCalls.filter((c) => c.filters.some(([m]) => m === 'lt'));
    expect(byAge.map((c) => [c.table, c.values, c.filters[0][1][0]])).toEqual([
      ['ask_mindy_answer_labels', { free_text_reason: null }, 'labelled_at'],
      ['ask_mindy_label_overrides', { override_reason: null }, 'created_at'],
    ]);
  });
  it('a failed note purge: 500 and an ops alert, never reported as done', async () => {
    state.noteError = 'relation "ask_mindy_answer_labels" does not exist';
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).result).toMatchObject({ ok: false, purged: 0, remaining: 'unknown' });
    expect(sendOpsAlert).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Chat evidence purge FAILED: expired evidence was not deleted' }));
  });
  it('a failed write: 500 and an ops alert (never silent)', async () => {
    state.updateError = 'permission denied';
    const res = await call();
    expect(res.status).toBe(500);
    expect(sendOpsAlert).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Chat evidence purge FAILED: expired evidence was not deleted' }));
  });
});

/**
 * Reviewer notes go with the evidence (W3-1): free_text_reason / override_reason can hold pasted answer text. An
 * in-memory store that applies the same cutoff the route's queries do (created_at < cutoff, evidence present).
 */
describe('purgeExpiredEvidence: reviewer notes are nulled with the evidence', () => {
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
  type Label = { message_id: string; labelled_at: string; verdict: string; failure_class: string | null; earliest_wrong_step: string | null; free_text_reason: string | null };
  type Override = { message_id: string; created_at: string; judge_verdict: string; override_reason: string | null };

  function store(opts: { failNotesFor?: boolean; failStale?: boolean } = {}) {
    const messages = [
      { id: 'old', created_at: daysAgo(31), trace: { evidence: ['e'], evidence_basis: 'free_plan' } as Record<string, unknown> },
      { id: 'young', created_at: daysAgo(29), trace: { evidence: ['e'], evidence_basis: 'free_plan' } as Record<string, unknown> },
    ];
    const labels: Label[] = [
      { message_id: 'old', labelled_at: daysAgo(2), verdict: 'fail', failure_class: 'invented_entity', earliest_wrong_step: 'answer', free_text_reason: 'pasted answer text' },
      { message_id: 'young', labelled_at: daysAgo(1), verdict: 'pass', failure_class: null, earliest_wrong_step: null, free_text_reason: 'young note' },
    ];
    const overrides: Override[] = [
      { message_id: 'old', created_at: daysAgo(2), judge_verdict: 'pass', override_reason: 'judge missed it' },
      { message_id: 'young', created_at: daysAgo(1), judge_verdict: 'fail', override_reason: 'young override' },
    ];
    const d: PurgeDb = {
      expired: async (cutoff, limit) => ({ data: messages.filter((m) => m.created_at < cutoff && Array.isArray(m.trace.evidence)).slice(0, limit).map(({ id, trace }) => ({ id, trace })), error: null }),
      update: async (id, trace) => { messages.find((m) => m.id === id)!.trace = trace; return { error: null }; },
      clearNotesFor: async (ids) => {
        if (opts.failNotesFor) return { error: { message: 'overrides: permission denied' } };
        for (const l of labels) if (ids.includes(l.message_id)) l.free_text_reason = null;
        for (const o of overrides) if (ids.includes(o.message_id)) o.override_reason = null;
        return { error: null };
      },
      clearNotesOlderThan: async (cutoff) => {
        if (opts.failStale) return { error: { message: 'labels: timeout' } };
        for (const l of labels) if (l.labelled_at < cutoff) l.free_text_reason = null;
        for (const o of overrides) if (o.created_at < cutoff) o.override_reason = null;
        return { error: null };
      },
    };
    return { d, messages, labels, overrides };
  }

  it('nulls both notes for a 31-day-old message, keeps its verdict/class/step, and leaves a 29-day-old message untouched', async () => {
    const s = store();
    const r = await purgeExpiredEvidence(s.d, { now: NOW });
    expect(r).toMatchObject({ ok: true, purged: 1, notes_cleared_for: 1, remaining: 'none' });
    expect(s.labels).toEqual([
      { message_id: 'old', labelled_at: daysAgo(2), verdict: 'fail', failure_class: 'invented_entity', earliest_wrong_step: 'answer', free_text_reason: null },
      { message_id: 'young', labelled_at: daysAgo(1), verdict: 'pass', failure_class: null, earliest_wrong_step: null, free_text_reason: 'young note' },
    ]);
    expect(s.overrides).toEqual([
      { message_id: 'old', created_at: daysAgo(2), judge_verdict: 'pass', override_reason: null },
      { message_id: 'young', created_at: daysAgo(1), judge_verdict: 'fail', override_reason: 'young override' },
    ]);
    expect(s.messages.find((m) => m.id === 'young')!.trace.evidence).toEqual(['e']);
  });

  it('a failed note purge is incomplete, never done: evidence is kept so the message is retried next run', async () => {
    const s = store({ failNotesFor: true });
    const r = await purgeExpiredEvidence(s.d, { now: NOW });
    expect(r).toMatchObject({ ok: false, purged: 0, notes_cleared_for: 0, remaining: 'unknown', error: 'notes: overrides: permission denied' });
    expect(s.messages.find((m) => m.id === 'old')!.trace.evidence).toEqual(['e']);
    expect(s.labels[0].free_text_reason).toBe('pasted answer text');
    const stale = await purgeExpiredEvidence(store({ failStale: true }).d, { now: NOW });
    expect(stale).toMatchObject({ ok: false, purged: 0, remaining: 'unknown', error: 'notes: labels: timeout' });
  });

  it('dry run clears no note', async () => {
    const s = store();
    await purgeExpiredEvidence(s.d, { now: NOW, dryRun: true });
    expect(s.labels.map((l) => l.free_text_reason)).toEqual(['pasted answer text', 'young note']);
    expect(s.overrides.map((o) => o.override_reason)).toEqual(['judge missed it', 'young override']);
  });
});
