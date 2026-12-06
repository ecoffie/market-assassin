/**
 * extract-sam-events, end to end over an in-memory Supabase. These are the route-level halves of
 * T1/T2/T4 (tasks/intelligence-infrastructure-audit-2026-11-09.md §7) and they FAIL against the
 * pre-fix route: it read only `.limit(500)` newest notices, never reconciled a solicitation family,
 * and never wrote `extracted_at`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import fixture from '@/lib/events/__fixtures__/event-currency-notices.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Row = Record<string, unknown>;
const db: {
  sam_opportunities: Row[];
  sam_events: Row[];
  cron_logs: Row[];
  cron_job_runs: Row[];
  upserts: Row[][];
  deletes: string[][];
  updates: string[][];
  cronLogInsertError: string | null;
  sbaIdsError: string | null;
  expireReadError: string | null;
  beforeUpdate: (() => void) | null;
} = {
  sam_opportunities: [], sam_events: [], cron_logs: [], cron_job_runs: [], upserts: [], deletes: [], updates: [],
  cronLogInsertError: null, sbaIdsError: null, expireReadError: null, beforeUpdate: null,
};
type Table = 'sam_opportunities' | 'sam_events' | 'cron_logs' | 'cron_job_runs';

function query(table: Table) {
  const filters: Array<(r: Row) => boolean> = [];
  const orders: Array<{ col: string; asc: boolean }> = [];
  let lo = 0;
  let hi = Infinity;
  let single = false;
  let sbaIds = false;
  let expiryFilter = false;
  let op: 'select' | 'upsert' | 'delete' | 'insert' = 'select';
  let payload: Row[] = [];
  const b: Record<string, unknown> = {
    select: () => b,
    in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return b; },
    eq: (col: string, v: unknown) => { filters.push((r) => r[col] === v); return b; },
    lt: (col: string, v: unknown) => { filters.push((r) => r[col] != null && String(r[col]) < String(v)); return b; },
    is: (col: string, v: unknown) => { if (col === 'expired_at') expiryFilter = true; filters.push((r) => (v === null ? r[col] == null : r[col] === v)); return b; },
    like: (col: string, pattern: string) => {
      const prefix = pattern.replace(/%/g, '');
      if (prefix === 'sba:') sbaIds = true;
      filters.push((r) => String(r[col] ?? '').startsWith(prefix));
      return b;
    },
    update: (row: Row) => { op = 'update'; payload = [row]; return b; },
    not: (col: string, o: string, v: string) => {
      const ids = v.replace(/[()]/g, '').split(',');
      filters.push((r) => !ids.includes(String(r[col])));
      return b;
    },
    or: (expr: string) => {
      // Only the shapes the route uses: "event_date >= X (or undated)" and the source filter.
      const gte = /event_date\.gte\.(\d{4}-\d{2}-\d{2})/.exec(expr);
      if (gte) filters.push((r) => !r.event_date || String(r.event_date) >= gte[1]);
      if (expr.includes('source.eq.sam_gov')) filters.push((r) => !r.source || r.source === 'sam_gov');
      return b;
    },
    order: (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; },
    limit: (n: number) => { hi = lo + n - 1; return b; },
    range: (from: number, to: number) => { lo = from; hi = to; return b; },
    maybeSingle: () => { single = true; return b; },
    upsert: (rows: Row[]) => { op = 'upsert'; payload = rows; return b; },
    delete: () => { op = 'delete'; return b; },
    insert: (row: Row) => { op = 'insert'; payload = [row]; return b; },
    then: (resolve: (v: unknown) => void) => {
      if (op === 'insert') {
        if (table === 'cron_job_runs' && db.cronLogInsertError) {
          return resolve({ data: null, error: { message: db.cronLogInsertError } });
        }
        const dest = table === 'cron_job_runs' ? db.cron_job_runs : db.cron_logs;
        dest.push(...payload);
        return resolve({ data: null, error: null });
      }
      if (op === 'upsert') {
        db.upserts.push(payload);
        // PostgREST upserts the union of the batch's keys; a row missing one gets null there.
        const columns = [...new Set(payload.flatMap((r) => Object.keys(r)))];
        payload = payload.map((r) => Object.fromEntries(columns.map((c) => [c, c in r ? r[c] : null])));
        for (const p of payload) {
          const i = db.sam_events.findIndex((e) => e.notice_id === p.notice_id);
          if (i >= 0) db.sam_events[i] = { ...db.sam_events[i], ...p };
          else db.sam_events.push({ source: 'sam_gov', extracted_at: new Date().toISOString(), ...p });
        }
        return resolve({ data: payload.map((_, i) => ({ id: i })), error: null });
      }
      if (sbaIds && db.sbaIdsError) return resolve({ data: null, error: { message: db.sbaIdsError } });
      if (expiryFilter && op === 'select' && db.expireReadError) return resolve({ data: null, error: { message: db.expireReadError } });
      let rows = db[table].filter((r) => filters.every((f) => f(r)));
      if (op === 'update') {
        db.beforeUpdate?.(); // a concurrent writer between the route's read and its write
        let updated = db[table].filter((r) => filters.every((f) => f(r)));
        updated = updated.slice(lo, hi === Infinity ? undefined : hi + 1);
        for (const r of updated) Object.assign(r, payload[0]);
        db.updates.push(updated.map((r) => String(r.id ?? r.notice_id)));
        return resolve({ data: updated, error: null, count: updated.length });
      }
      if (op === 'delete') {
        db.deletes.push(rows.map((r) => String(r.notice_id)));
        db.sam_events = db.sam_events.filter((r) => !rows.includes(r));
        return resolve({ data: null, count: rows.length, error: null });
      }
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, z) => {
          const av = String(a[o.col] ?? ''); const zv = String(z[o.col] ?? '');
          return o.asc ? av.localeCompare(zv) : zv.localeCompare(av);
        });
      }
      rows = rows.slice(lo, hi === Infinity ? undefined : hi + 1);
      resolve(single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null });
    },
  };
  return b;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: Table) => query(t) }),
}));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: vi.fn(async () => undefined) }));
vi.mock('@/lib/gov-contacts/event-office', () => ({
  resolveEventOffice: async () => ({ dodaac: null, office: null, subAgency: null }),
}));

const N = Object.fromEntries(fixture.notices.map((n) => [n.notice_id, n]));
const TSA_ORIGINAL = N.f98693bbb744490cb7920e8b2651c1d7;
const TSA_AMD1 = N.db864acb24374165a33376f5511301c4;
const VA = N.da74fba251794157a586b821fd45573e;
const opp = (n: Row): Row => ({ department: 'DHS', ui_link: null, office: null, sub_tier: null, ...n });
const filler = (i: number, posted: string): Row => opp({
  notice_id: `filler-${String(i).padStart(4, '0')}`, title: `Sources Sought ${i}`, description: 'Sources sought for widgets.',
  notice_type: 'Sources Sought', posted_date: posted, response_deadline: '2026-12-30T00:00:00Z', solicitation_number: `FILL${i}X26`, active: true,
});

async function run(query = ''): Promise<{ status: number; body: { stats: Record<string, unknown> } }> {
  const { GET } = await import('./route');
  const res = await GET(new NextRequest(`http://localhost/api/cron/extract-sam-events${query}`, { headers: { authorization: 'Bearer test-secret' } }));
  return { status: res.status, body: await res.json() };
}
const written = (id: string) => db.upserts.flat().filter((r) => r.notice_id === id);

beforeEach(() => {
  process.env.CRON_SECRET = 'test-secret';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://fake';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  vi.useFakeTimers({ toFake: ['Date'] });
  db.sam_opportunities = []; db.sam_events = []; db.cron_logs = []; db.cron_job_runs = []; db.upserts = []; db.deletes = []; db.updates = [];
  db.cronLogInsertError = null;
  db.sbaIdsError = null;
  db.expireReadError = null;
  db.beforeUpdate = null;
  delete process.env.SAM_EVENTS_PRUNE;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('no calendar', { status: 503 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.SAM_EVENTS_PRUNE; });

describe('extract-sam-events route', () => {
  it('T2: a 30-day-old notice behind an upcoming event is re-read past 600 newer notices and corrected', async () => {
    vi.setSystemTime(new Date('2026-11-20T07:00:00Z'));
    db.sam_opportunities = [opp(VA), ...Array.from({ length: 600 }, (_, i) => filler(i, '2026-11-19T00:00:00+00:00'))];
    // The row the old extractor stored: the response deadline, not the industry day.
    db.sam_events = [{ notice_id: VA.notice_id, event_type: 'industry_day', event_date: '2026-12-05', source: 'sam_gov', extracted_at: '2026-10-22T07:00:00Z', solicitation_number: VA.solicitation_number }];
    const { status } = await run();
    expect(status).toBe(200);
    expect(written(VA.notice_id).map((r) => r.event_date)).toEqual(['2026-12-10']);
  });

  it('T1: TSA original + Amendment 1 (same solicitation number) both store Nov 18 after one pass', async () => {
    vi.setSystemTime(new Date('2026-11-09T07:00:00Z'));
    db.sam_opportunities = [opp(TSA_ORIGINAL), opp(TSA_AMD1)];
    db.sam_events = [{ notice_id: TSA_ORIGINAL.notice_id, event_type: 'industry_day', event_date: '2026-11-13', source: 'sam_gov', extracted_at: '2026-10-17T07:00:00Z', solicitation_number: 'TSA25-04-0644' }];
    await run();
    expect(written(TSA_ORIGINAL.notice_id).map((r) => r.event_date)).toEqual(['2026-11-18']);
    expect(written(TSA_AMD1.notice_id).map((r) => r.event_date)).toEqual(['2026-11-18']);
  });

  it('T1b: the amendment drives the original even when the amendment is no longer an active candidate', async () => {
    vi.setSystemTime(new Date('2026-11-09T07:00:00Z'));
    db.sam_opportunities = [opp(TSA_ORIGINAL), opp({ ...TSA_AMD1, active: false })];
    db.sam_events = [{ notice_id: TSA_ORIGINAL.notice_id, event_type: 'industry_day', event_date: '2026-11-17', source: 'sam_gov', extracted_at: '2026-10-17T07:00:00Z', solicitation_number: 'TSA25-04-0644' }];
    await run();
    expect(written(TSA_ORIGINAL.notice_id).map((r) => r.event_date)).toEqual(['2026-11-18']);
  });

  it('T4: every upserted row carries extracted_at = the run time', async () => {
    vi.setSystemTime(new Date('2026-11-09T07:00:00Z'));
    db.sam_opportunities = [opp(TSA_AMD1), filler(1, '2026-11-08T00:00:00+00:00')];
    await run();
    const rows = db.upserts.flat();
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.extracted_at).toBe('2026-11-09T07:00:00.000Z');
  });

  const seedRetirement = () => {
    vi.setSystemTime(new Date('2026-11-09T07:00:00Z'));
    const notEvent = opp({ notice_id: 'not-event', title: 'Draft Solicitation for Crypto Systems', description: 'This is a pre-solicitation notice. The RFP will follow.', notice_type: 'Presolicitation', posted_date: '2026-11-05T00:00:00+00:00', response_deadline: null, solicitation_number: 'N6523627R0004', active: true });
    db.sam_opportunities = [notEvent, ...Array.from({ length: 8 }, (_, i) => filler(i, '2026-11-08T00:00:00+00:00'))];
    db.sam_events = [
      { id: 'row-not-event', notice_id: 'not-event', event_type: 'industry_day', event_date: null, source: 'sam_gov', extracted_at: '2026-11-07T07:00:00Z' },
      ...Array.from({ length: 8 }, (_, i) => ({ id: `row-${i}`, notice_id: `filler-${String(i).padStart(4, '0')}`, event_type: 'rfi', event_date: '2026-12-30', source: 'sam_gov', extracted_at: '2026-11-07T07:00:00Z' })),
      { id: 'row-ai', notice_id: 'ai-1', event_type: 'conference', event_date: '2026-12-01', source: 'ai_web_search', extracted_at: '2026-11-07T07:00:00Z' },
    ];
  };

  it('default (no flag): deletes NOTHING, reports the proposal in the response and durably in cron_job_runs', async () => {
    seedRetirement();
    const { body } = await run();
    expect(db.deletes).toEqual([]);
    expect(db.sam_events.some((r) => r.notice_id === 'not-event')).toBe(true);
    const prune = (body as unknown as { prune: Record<string, unknown> }).prune;
    expect(prune).toMatchObject({ mode: 'report', proposed: 1, deleted: 0, recorded: true });
    expect(prune.proposals).toEqual([{ id: 'row-not-event', notice_id: 'not-event', reason: 'no_event_on_reread', stored_type: 'industry_day', stored_date: null }]);
    expect(db.cron_logs).toHaveLength(0);
    expect(db.cron_job_runs).toHaveLength(1);
    expect(db.cron_job_runs[0]).toMatchObject({ job_name: 'extract-sam-events:prune-report', status: 'report' });
    expect(JSON.parse(String(db.cron_job_runs[0].error)).deleted).toBe(0);
  });

  it('any flag value other than "apply" is still report-only', async () => {
    seedRetirement();
    process.env.SAM_EVENTS_PRUNE = 'true';
    await run();
    expect(db.deletes).toEqual([]);
  });

  it('SAM_EVENTS_PRUNE=apply: deletes exactly the capped proposal; AI rows are never touched', async () => {
    seedRetirement();
    process.env.SAM_EVENTS_PRUNE = 'apply';
    const { body } = await run();
    expect(db.deletes.flat()).toEqual(['not-event']);
    expect(body.stats.retired).toBe(1);
    expect(db.sam_events.some((r) => r.notice_id === 'ai-1')).toBe(true);
    expect(db.cron_job_runs[0]).toMatchObject({ status: 'applied' });
    expect(db.cron_logs).toHaveLength(0);
  });

  it('a past event is marked expired and is not deleted', async () => {
    vi.setSystemTime(new Date('2026-11-18T07:00:00Z'));
    db.sam_opportunities = [opp(VA)];
    db.sam_events = [
      { id: 'past-row', notice_id: 'past-notice', event_type: 'industry_day', event_date: '2026-11-01', source: 'sam_gov', extracted_at: '2026-10-01T00:00:00Z' },
    ];
    const { body } = await run();
    expect(db.deletes).toEqual([]);
    expect(db.sam_events.find((r) => r.id === 'past-row')?.expired_at).toBe('2026-11-18T07:00:00.000Z');
    expect((body as unknown as { capture: { expire: { marked: number } } }).capture.expire.marked).toBe(1);
  });

  describe('expiry at a frozen UTC date boundary (Codex review on #2190)', () => {
    const ev = (id: string, event_date: string | null, extra: Row = {}): Row => ({
      id, notice_id: `${id}-n`, event_type: 'industry_day', event_date, source: 'sam_gov', extracted_at: '2026-10-01T00:00:00Z', ...extra,
    });
    type Expire = { wouldMark: number | null; marked: number | null; error: string | null };
    const expireOf = (body: unknown) => (body as { capture: { expire: Expire } }).capture.expire;
    beforeEach(() => {
      // 00:00:30 UTC on Nov 18: "today" is 2026-11-18 in UTC; an event on the 17th is past, the 18th is not.
      vi.setSystemTime(new Date('2026-11-18T00:00:30Z'));
      db.sam_opportunities = [opp(VA)];
      db.sam_events = [ev('past', '2026-11-17'), ev('today', '2026-11-18'), ev('future', '2026-12-01'), ev('undated', null)];
    });

    it('marks only the past row; today, future and undated rows are untouched', async () => {
      const { body } = await run();
      const exp = (id: string) => db.sam_events.find((r) => r.id === id)?.expired_at ?? null;
      expect(exp('past')).toBe('2026-11-18T00:00:30.000Z');
      expect([exp('today'), exp('future'), exp('undated')]).toEqual([null, null, null]);
      expect(expireOf(body)).toMatchObject({ wouldMark: 1, marked: 1, error: null });
    });

    it('a reschedule between the read and the write is not marked; marked counts only the rows the UPDATE returned', async () => {
      db.sam_events.push(ev('resched', '2026-11-10'));
      db.beforeUpdate = () => { const r = db.sam_events.find((x) => x.id === 'resched'); if (r) r.event_date = '2026-12-15'; };
      const { body } = await run();
      expect(db.sam_events.find((r) => r.id === 'resched')?.expired_at ?? null).toBeNull();
      expect(expireOf(body)).toMatchObject({ wouldMark: 2, marked: 1 });
    });

    it('a row a concurrent run already expired keeps its timestamp', async () => {
      db.beforeUpdate = () => { const r = db.sam_events.find((x) => x.id === 'past'); if (r) r.expired_at = '2026-11-17T23:59:00Z'; };
      const { body } = await run();
      expect(db.sam_events.find((r) => r.id === 'past')?.expired_at).toBe('2026-11-17T23:59:00Z');
      expect(expireOf(body)).toMatchObject({ wouldMark: 1, marked: 0 });
    });

    it('a failed candidate read is unknown (null), never 0, and the extract still succeeds', async () => {
      db.expireReadError = 'column sam_events.expired_at does not exist';
      const { status, body } = await run();
      expect(status).toBe(200);
      expect(expireOf(body)).toEqual(expect.objectContaining({ wouldMark: null, marked: null, error: expect.stringContaining('expired_at') }));
    });

    it('dry run through the route: reports wouldMark, writes nothing', async () => {
      const { body } = await run('?dry_run=true');
      expect(db.sam_events.every((r) => r.expired_at == null)).toBe(true);
      expect(expireOf(body)).toMatchObject({ wouldMark: 1, marked: null });
    });
  });

  it('an SBA fetch failure is unavailable, not zero, and the SAM extract still returns 200', async () => {
    vi.setSystemTime(new Date('2026-11-09T07:00:00Z'));
    db.sam_opportunities = [opp(TSA_AMD1)];
    const { status, body } = await run();
    expect(status).toBe(200);
    const calendar = (body as unknown as { capture: { calendar: { status: string; wouldAdd: number | null; relevant: number | null } } }).capture.calendar;
    expect(calendar.status).toBe('unavailable');
    expect(calendar.wouldAdd).toBeNull();
    expect(calendar.relevant).toBeNull();
    expect(written(TSA_AMD1.notice_id).length).toBe(1);
  });

  it('a batch with SAM and SBA rows keeps every row\'s source (PostgREST nulls missing columns)', async () => {
    vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
    db.sam_opportunities = [opp(TSA_AMD1), opp(VA)];
    const listing = readFileSync(join(process.cwd(), 'src/lib/events/__fixtures__/sba-listing.html'), 'utf8');
    const detail = readFileSync(join(process.cwd(), 'src/lib/events/__fixtures__/sba-detail.html'), 'utf8');
    const empty = '<div class="sba-events-header"><p>of 0 events</p></div>';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/event/86550')) return new Response(detail, { status: 200 });
      if (String(url).includes('keyword=matchmaking') && String(url).includes('page=0')) return new Response(listing, { status: 200 });
      return new Response(empty, { status: 200 });
    }));
    const { status } = await run();
    expect(status).toBe(200);
    const rows = db.upserts.flat();
    const sba = rows.filter((r) => String(r.notice_id).startsWith('sba:'));
    const sam = rows.filter((r) => !String(r.notice_id).startsWith('sba:'));
    expect(sba.length).toBeGreaterThan(0);
    expect(sam.length).toBeGreaterThan(0);
    for (const r of sam) expect(r.source, String(r.notice_id)).toBe('sam_gov');
    for (const r of sba) expect(r.source, String(r.notice_id)).toBe('official_calendar');
    for (const e of db.sam_events) expect(e.source, String(e.notice_id)).toBeTruthy();
  });

  it('when stored SBA ids cannot be read, the SBA cap result is reported degraded, not ok', async () => {
    vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
    db.sam_opportunities = [opp(TSA_AMD1)];
    db.sbaIdsError = 'simulated sba id read failure';
    const listing = readFileSync(join(process.cwd(), 'src/lib/events/__fixtures__/sba-listing.html'), 'utf8');
    const detail = readFileSync(join(process.cwd(), 'src/lib/events/__fixtures__/sba-detail.html'), 'utf8');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/event/86550')) return new Response(detail, { status: 200 });
      if (String(url).includes('keyword=matchmaking') && String(url).includes('page=0')) return new Response(listing, { status: 200 });
      return new Response('<div class="sba-events-header"><p>of 0 events</p></div>', { status: 200 });
    }));
    const { status, body } = await run();
    expect(status).toBe(200);
    const calendar = (body as unknown as { capture: { calendar: Record<string, unknown> } }).capture.calendar;
    expect(calendar.status).toBe('degraded');
    expect(calendar.deferred).toBeNull();
    expect(String(calendar.knownIdsError)).toContain('simulated sba id read failure');
  });

  it('writes every new SAM event in one run; there is no per-run cap on SAM notices', async () => {
    vi.setSystemTime(new Date('2026-11-09T07:00:00Z'));
    db.sam_opportunities = Array.from({ length: 40 }, (_, i) => filler(i, '2026-11-08T00:00:00+00:00'));
    const { body } = await run();
    const fresh = db.upserts.flat().filter((r) => String(r.notice_id).startsWith('filler-'));
    expect(new Set(fresh.map((r) => r.notice_id)).size).toBe(40);
    expect((body as unknown as { capture: Record<string, unknown> }).capture).not.toHaveProperty('samNewCap');
  });

  it('fails the job (500) when the durable prune report cannot be recorded', async () => {
    seedRetirement();
    db.cronLogInsertError = 'simulated cron_logs insert failure';
    const { status, body } = await run();
    expect(status).toBe(500);
    expect(body).toMatchObject({
      success: false,
      status: 'ingest_broken',
      prune: { recorded: false, proposed: 1 },
    });
    expect(db.deletes).toEqual([]);
    expect(db.cron_job_runs).toHaveLength(0);
    expect(db.cron_logs).toHaveLength(0);
  });
});
