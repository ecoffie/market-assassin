/**
 * Wiring test for the dispatcher watchdog: the real GET handler, a fake Supabase, and a
 * captured sendOpsAlert (no Slack is ever called). Detection is unchanged; notifications go
 * through the incident layer, and the legacy every-pass alert remains only as a fallback when
 * ops_incidents is unreadable.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const sent: { subject: string; text?: string }[] = [];
vi.mock('@/lib/ops-alert', () => ({
  sendOpsAlert: vi.fn(async (m: { subject: string; text?: string }) => { sent.push({ subject: m.subject, text: m.text }); return { ok: true }; }),
}));

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let incidentsBroken = false;
let runningReadBroken = false;
let continuingReadBroken = false;
let expectedJobsReadBroken = false;
let sliceReadBroken = false;

function builder(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let op: 'select' | 'update' | 'upsert' = 'select';
  let payload: Row | null = null;
  let countMode = false;
  let order: { col: string; asc: boolean } | null = null;
  let limit: number | null = null;
  let rangeFrom: number | null = null;
  let rangeTo: number | null = null;
  let single = false;
  let ignoreDup = false;
  let statusEq: unknown = undefined;
  let selected = '';
  let head = false;

  const exec = async () => {
    if (table === 'ops_incidents' && incidentsBroken) {
      return { data: null, count: null, error: { code: '42P01', message: 'relation "ops_incidents" does not exist' } };
    }
    if (table === 'cron_job_runs' && continuingReadBroken && statusEq === 'continuing') {
      return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
    if (table === 'cron_job_runs' && runningReadBroken && statusEq === 'running') {
      return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
    if (table === 'cron_jobs' && expectedJobsReadBroken && selected === 'job_name, enabled, last_run_at, last_status') {
      return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
    if (table === 'sam_entities_sync_state' && sliceReadBroken) {
      return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
    const rows = (tables[table] ||= []);
    if (op === 'upsert') {
      const key = payload!.incident_key;
      // ON CONFLICT DO NOTHING → exact count of rows actually inserted.
      if (rows.some((r) => r.incident_key === key)) return { data: null, count: ignoreDup ? 0 : null, error: null };
      rows.push(JSON.parse(JSON.stringify(payload)));
      return { data: null, count: 1, error: null };
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)));
    if (head) return { data: null, count: hit.length, error: null };
    if (op === 'update') {
      hit.forEach((r) => Object.assign(r, JSON.parse(JSON.stringify(payload))));
      return { data: null, count: countMode ? hit.length : null, error: null };
    }
    if (order) hit = [...hit].sort((a, b) => String(a[order!.col]).localeCompare(String(b[order!.col])) * (order!.asc ? 1 : -1));
    if (rangeFrom != null) hit = hit.slice(rangeFrom, (rangeTo ?? hit.length - 1) + 1);
    else if (limit != null) hit = hit.slice(0, limit);
    hit = JSON.parse(JSON.stringify(hit));
    return { data: single ? hit[0] ?? null : hit, error: null };
  };

  const b: Record<string, unknown> = {
    select: (cols?: string, opts?: { head?: boolean }) => { selected = cols ?? ''; head = !!opts?.head; return b; },
    eq: (c: string, v: unknown) => { if (c === 'status') statusEq = v; filters.push((r) => r[c] === v || String(r[c]) === String(v)); return b; },
    in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
    not: (c: string, o: string, v: unknown) => { filters.push((r) => !(o === 'is' && v === null && (r[c] ?? null) === null)); return b; },
    gte: (c: string, v: string) => { filters.push((r) => String(r[c]) >= v); return b; },
    order: (col: string, o?: { ascending?: boolean }) => { order = { col, asc: !!o?.ascending }; return b; },
    limit: (n: number) => { limit = n; return b; },
    range: (from: number, to: number) => { rangeFrom = from; rangeTo = to; return b; },
    maybeSingle: () => { single = true; return exec(); },
    update: (p: Row, o?: { count?: string }) => { op = 'update'; payload = p; countMode = o?.count === 'exact'; return b; },
    upsert: (p: Row, o?: { ignoreDuplicates?: boolean }) => { op = 'upsert'; payload = p; ignoreDup = !!o?.ignoreDuplicates; return b; },
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => exec().then(res, rej),
  };
  return b;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => builder(t) }) }));

process.env.ADMIN_PASSWORD = 'pw'; // read at module load by the route
const { GET } = await import('./route');

function seed(now: string) {
  const run = (job: string, started_at: string, status: string, error: string | null) => ({ job_name: job, started_at, status, error });
  tables.cron_jobs = [
    { job_name: 'saved-search-alerts', cron_expr: '0 11 * * *', enabled: true, last_run_at: '2026-10-04T11:00:27Z', last_status: 'error', locked_at: null, timeout_ms: 290000 },
    { job_name: 'epa-source-watch', cron_expr: '50 14 * * *', enabled: true, last_run_at: '2026-10-04T14:50:27Z', last_status: 'timeout', locked_at: null, timeout_ms: 50000 },
    // The entity sweep's registry row, so the expected-job guard is quiet for the incident-wiring tests below.
    // Yearly expr: this row exists for the expected-job guard only and must not enter the overdue check.
    { job_name: 'sync-sam-entities', cron_expr: '0 0 1 1 *', enabled: true, last_run_at: '2026-01-01T00:00:27Z', last_status: 'success', locked_at: null, timeout_ms: 280000 },
  ];
  tables.cron_job_runs = [
    run('saved-search-alerts', '2026-10-03T11:00:27Z', 'error', 'unexpected_schedule_error=1,recipient_suppressed=3'),
    run('saved-search-alerts', '2026-10-04T11:00:28Z', 'error', 'unexpected_schedule_error=1,recipient_suppressed=3'),
    run('epa-source-watch', '2026-10-02T14:50:29Z', 'success', null),
    run('epa-source-watch', '2026-10-03T14:50:27Z', 'timeout', 'This operation was aborted'),
    run('epa-source-watch', '2026-10-04T14:50:27Z', 'timeout', 'This operation was aborted'),
    run('heartbeat', now, 'success', null),
  ];
}

const call = (iso: string, q = '') => {
  vi.setSystemTime(new Date(iso));
  return GET(new NextRequest(`http://localhost/api/cron/dispatcher-watchdog?password=pw${q}`));
};

beforeEach(() => {
  vi.useFakeTimers();
  process.env.ADMIN_PASSWORD = 'pw';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://x';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  for (const k of Object.keys(tables)) delete tables[k];
  sent.length = 0;
  incidentsBroken = false;
  runningReadBroken = false;
  continuingReadBroken = false;
  expectedJobsReadBroken = false;
  sliceReadBroken = false;
});

describe('dispatcher-watchdog incident wiring', () => {
  it('a failure already owned by an ops incident ([ops-incident] note) opens no second watchdog incident', async () => {
    seed('2026-10-05T05:59:00Z');
    tables.cron_job_runs = (tables.cron_job_runs as Array<Record<string, unknown>>).map((r) =>
      r.job_name === 'epa-source-watch' && r.status === 'timeout' ? { ...r, status: 'error', error: '[ops-incident] credential:X failing' } : r);
    const r = await (await call('2026-10-05T06:00:29Z')).json();
    expect(r.failing).toEqual(['saved-search-alerts']);
    expect(r.opsIncidentOwned).toEqual(['epa-source-watch']);
    expect(sent[0].text).not.toContain('epa-source-watch');
  });

  it('posts once for the 2026-10-05 failures, then stays silent on later passes', async () => {
    seed('2026-10-05T05:59:00Z');
    const r1 = await (await call('2026-10-05T06:00:29Z')).json();
    expect(r1.failing.sort()).toEqual(['epa-source-watch', 'saved-search-alerts']);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('Cron watchdog: 2 opened');
    expect(sent[0].text).toContain('🔴 OPENED saved-search-alerts — processing failures: unexpected_schedule_error=1 — last failed run 2026-10-04T11:00Z (error)');
    expect(sent[0].text).toContain('🛡️ Recipient suppression (not an outage): 3 email(s)');
    expect(sent[0].text).toContain('🔴 OPENED epa-source-watch — this operation was aborted — last failed run 2026-10-04T14:50Z (timeout)');

    seed('2026-10-05T08:59:00Z');
    const r2 = await (await call('2026-10-05T09:00:29Z')).json();
    expect(r2.failing.length).toBe(2);              // still DETECTED
    expect(r2.incidents.silentRepeats.length).toBe(2);
    expect(sent).toHaveLength(1);                   // not re-posted
  });

  it('falls back to the legacy alert when ops_incidents is unreadable (monitoring never goes silent)', async () => {
    incidentsBroken = true;
    seed('2026-10-05T05:59:00Z');
    const r = await (await call('2026-10-05T06:00:29Z')).json();
    expect(r.incidents.storeAvailable).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('(incident dedupe unavailable)');
  });

  it('dry_run previews the incident messages without writing or posting', async () => {
    seed('2026-10-05T05:59:00Z');
    const r = await (await call('2026-10-05T06:00:29Z', '&dry_run=true')).json();
    expect(r.incidents.preview[0].subject).toBe('Cron watchdog: 2 opened');
    expect(sent).toHaveLength(0);
    expect(tables.ops_incidents ?? []).toHaveLength(0);
  });

  it('UNCLOSED: reports a self-reporting job\'s run still `dispatched` past timeout + margin (read-only)', async () => {
    const now = '2026-11-23T12:00:29Z';
    tables.cron_jobs = [
      { job_name: 'sync-dibbs', cron_expr: '0 */6 * * *', enabled: true, last_run_at: '2026-11-23T06:00:10Z', last_status: 'running', locked_at: null, timeout_ms: 300000 },
      { job_name: 'quiet-long', cron_expr: '0 */6 * * *', enabled: true, last_run_at: '2026-11-23T06:00:10Z', last_status: 'dispatched', locked_at: null, timeout_ms: 300000 },
    ];
    tables.cron_job_runs = [
      // Earlier run closed by the route itself after the 12s ack → proof sync-dibbs self-reports.
      { id: 'r0', job_name: 'sync-dibbs', started_at: '2026-11-22T18:00:10Z', status: 'success', duration_ms: 12002, error: null },
      // Killed run: never closed.
      { id: 'r1', job_name: 'sync-dibbs', started_at: '2026-11-23T06:00:10Z', status: 'dispatched', duration_ms: 12002, error: null },
      // A job that never self-reports: `dispatched` is its healthy permanent record → not flagged.
      { id: 'q1', job_name: 'quiet-long', started_at: '2026-11-23T06:00:10Z', status: 'dispatched', duration_ms: 12002, error: null },
      { id: 'h', job_name: 'heartbeat', started_at: '2026-11-23T11:59:00Z', status: 'success', error: null },
    ];
    const before = JSON.stringify(tables.cron_job_runs);
    const r = await (await call(now)).json();
    expect(r.unclosedError).toBeNull();
    expect(r.unclosed).toHaveLength(1);
    expect(r.unclosed[0]).toMatchObject({ job_name: 'sync-dibbs', status: 'dispatched', runs: 1, run_ids: ['r1'] });
    expect(r.ok).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('OPENED sync-dibbs');
    expect(sent[0].text).toContain("still 'dispatched' past timeout");
    expect(JSON.stringify(tables.cron_job_runs)).toBe(before); // rows never mutated
  });

  it('UNCLOSED: a failed read reports the check as unknown (null), never as nothing unclosed', async () => {
    runningReadBroken = true;
    tables.cron_jobs = [
      { job_name: 'health-check-email', cron_expr: '0 16 * * *', enabled: true, last_run_at: '2026-11-22T16:00:00Z', last_status: 'success', locked_at: null, timeout_ms: 50000 },
    ];
    tables.cron_job_runs = [{ id: 'h', job_name: 'heartbeat', started_at: '2026-11-23T11:59:00Z', status: 'success', error: null }];
    const r = await (await call('2026-11-23T12:00:29Z')).json();
    expect(r.unclosed).toBeNull();
    expect(r.unclosedError).toContain('statement timeout');
  });
});

describe('dispatcher-watchdog: stuck handoff (newest run continuing, no later window)', () => {
  // weekly-alerts-mon fires every 10 min 00:00–00:30, so OVERDUE (single-time schedules only) can never see a
  // missed final window. A newest run left at `continuing` past timeout + 60 min is the only signal.
  const seedHandoff = (newest: Array<Record<string, unknown>>) => {
    tables.cron_jobs = [
      { job_name: 'weekly-alerts-mon', cron_expr: '0,10,20,30 0 * * 1', enabled: true, last_run_at: '2026-11-30T00:20:00Z', last_status: 'continuing', locked_at: null, timeout_ms: 290000 },
    ];
    tables.cron_job_runs = [
      { job_name: 'weekly-alerts-mon', started_at: '2026-11-30T00:10:00Z', status: 'continuing', error: 'weekly cycle 2026-11-29: handoff, 400 of 1936 eligible pending; the next window continues' },
      ...newest,
      { job_name: 'heartbeat', started_at: '2026-11-30T01:59:00Z', status: 'success', error: null },
    ];
  };
  const stale = { job_name: 'weekly-alerts-mon', started_at: '2026-11-30T00:20:00Z', status: 'continuing', error: 'weekly cycle 2026-11-29: handoff, 90 of 1936 eligible pending; the next window continues' };

  it('alarms when the newest run is still continuing past timeout + 60 min (the final window never ran)', async () => {
    seedHandoff([stale]);
    const r = await (await call('2026-11-30T02:00:00Z')).json();
    expect(r.stuckHandoff).toEqual(['weekly-alerts-mon']);
    expect(r.ok).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('weekly-alerts-mon');
    expect(sent[0].text).toContain('handed off (continuing) and no later window ran');
  });

  it('stays quiet while the handoff is fresh (within timeout + 60 min)', async () => {
    seedHandoff([stale]);
    vi.setSystemTime(new Date('2026-11-30T00:50:00Z'));
    tables.cron_job_runs.push({ job_name: 'heartbeat', started_at: '2026-11-30T00:49:00Z', status: 'success', error: null });
    const r = await (await call('2026-11-30T00:50:00Z')).json();
    expect(r.stuckHandoff).toEqual([]);
    expect(sent.filter((m) => (m.text || '').includes('weekly-alerts-mon'))).toHaveLength(0);
  });

  it('stays quiet once a later window reported success (keyed on the newest run, not last_status)', async () => {
    seedHandoff([stale, { job_name: 'weekly-alerts-mon', started_at: '2026-11-30T00:30:00Z', status: 'success', error: null }]);
    const r = await (await call('2026-11-30T02:00:00Z')).json();
    expect(r.stuckHandoff).toEqual([]);
  });

  it('the legacy fallback alert names a stuck handoff too', async () => {
    incidentsBroken = true;
    seedHandoff([stale]);
    await call('2026-11-30T02:00:00Z');
    const legacy = sent.find((m) => (m.subject || '').includes('incident dedupe unavailable'));
    expect(legacy?.text).toContain('stuck_handoff=[weekly-alerts-mon]');
  });
});

describe('dispatcher-watchdog: a failed stuck-handoff read never silences the other alerts', () => {
  it('reports the stuck-handoff check as UNKNOWN (null + reason) and still alarms on failing jobs', async () => {
    continuingReadBroken = true;
    seed('2026-10-05T05:59:00Z');
    const res = await call('2026-10-05T06:00:29Z');
    expect(res.status).toBe(200);
    const r = await res.json();
    expect(r.stuckHandoff).toBeNull();
    expect(r.stuckHandoffError).toContain('statement timeout');
    expect(r.failing.sort()).toEqual(['epa-source-watch', 'saved-search-alerts']);
    expect(sent).toHaveLength(1);
  });
});


describe('dispatcher-watchdog: SAM entity sweep guard (2026-12-01 incident replay)', () => {
  // Real production state at 2026-12-02 ~02:00 UTC: no sync-sam-entities cron_jobs row; eight slices in_progress,
  // last_error null, last_synced_at 2026-12-01 09:07 UTC.
  const seedIncident = () => {
    tables.cron_jobs = [
      { job_name: 'sync-sam-opportunities-full', cron_expr: '0 1 * * *', enabled: true, last_run_at: '2026-12-02T01:00:27Z', last_status: 'success', locked_at: null, timeout_ms: 290000 },
    ];
    tables.cron_job_runs = [{ job_name: 'sync-sam-opportunities-full', started_at: '2026-12-02T01:00:27Z', status: 'success', error: null }];
    tables.sam_entities_sync_state = ['541519', '561210', '541330', '541611', '541511', '541990', '541512', '518210'].map((n) => ({
      naics_code: n, state_code: 'ALL', status: 'in_progress', last_error: null, last_synced_at: '2026-12-01T09:07:41.970Z',
    }));
    // The extract-sized mirror is still inside 35 days, so coverage stays green while the sweep clock is the 09:07 row.
    tables.sam_entities = [{ source: 'sam_entity_api', synced_at: '2026-12-01T09:07:41.970Z' }];
  };

  it('FAILS on the incident state: raises a missing-job incident and, once past 20h, a stalled-sweep incident', async () => {
    seedIncident();
    const r = await (await call('2026-12-02T13:05:00Z')).json();
    expect(r.ok).toBe(false);
    expect(r.missingJobs).toEqual([expect.objectContaining({ job: 'sync-sam-entities', state: 'missing' })]);
    expect(r.stalledSweep).toMatchObject({ status: 'stalled', stalled: 8, total: 8 });
    expect(r.entitySweep.schedule.status).toBe('failed');
    expect(r.entitySweep.execution.status).toBe('failed');
    expect(r.entitySweep.advancement.status).toBe('failed');
    expect(r.entitySweep.coverage).toMatchObject({ status: 'ok', label: 'coverage' });
    const text = sent.map((m) => m.text).join('\n');
    expect(text).toContain('sync-sam-entities');
    expect(text).toContain('8 of 8 entity sweep slices not complete and not advanced');
  });

  it('inside the threshold only the missing row alarms (in_progress alone is normal)', async () => {
    seedIncident();
    const r = await (await call('2026-12-02T02:00:00Z')).json();
    expect(r.missingJobs).toHaveLength(1);
    expect(r.stalledSweep).toEqual({ status: 'ok' });
    expect(r.entitySweep.schedule.status).toBe('failed');
    expect(r.entitySweep.execution.status).toBe('failed');
    expect(r.ok).toBe(false);
  });

  it('a run that executes but writes nothing is execution ok and advancement failed', async () => {
    seedIncident();
    (tables.cron_jobs as Row[]).push({ job_name: 'sync-sam-entities', cron_expr: '0 0 1 1 *', enabled: true, last_run_at: '2026-12-02T12:00:00Z', last_status: 'success', locked_at: null, timeout_ms: 280000 });
    (tables.cron_job_runs as Row[]).push({ job_name: 'sync-sam-entities', started_at: '2026-12-02T12:00:00Z', status: 'success', error: null });
    for (const s of tables.sam_entities_sync_state) s.last_synced_at = '2026-12-02T12:00:00Z';
    const r = await (await call('2026-12-02T13:05:00Z')).json();
    expect(r.entitySweep.execution.status).toBe('ok');
    expect(r.entitySweep.advancement.status).toBe('failed');
    expect(r.entitySweep.advancement.detail).toContain('2026-12-01T09:07:41.970Z');
    expect(r.stalledSweep).toEqual({ status: 'ok' });
    expect(r.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('slice clocks that advance with no sam_entity_api rows written are advancement failed and ok false', async () => {
    seedIncident();
    tables.sam_entities = [];
    (tables.cron_jobs as Row[]).push({ job_name: 'sync-sam-entities', cron_expr: '0 0 1 1 *', enabled: true, last_run_at: '2026-12-02T12:00:00Z', last_status: 'success', locked_at: null, timeout_ms: 280000 });
    (tables.cron_job_runs as Row[]).push({ job_name: 'sync-sam-entities', started_at: '2026-12-02T12:00:00Z', status: 'success', error: null });
    for (const s of tables.sam_entities_sync_state) s.last_synced_at = '2026-12-02T12:30:00Z';
    const r = await (await call('2026-12-02T13:05:00Z')).json();
    expect(r.stalledSweep).toEqual({ status: 'ok' });
    expect(r.entitySweep.execution.status).toBe('ok');
    expect(r.entitySweep.advancement.status).toBe('failed');
    expect(r.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('a failed guard read does not post RECOVERED for an incident that is still open', async () => {
    seedIncident();
    await call('2026-12-02T13:05:00Z');
    expect(sent.some((m) => (m.text || '').includes('RECOVERED'))).toBe(false);
    const posted = sent.length;
    expectedJobsReadBroken = true;
    sliceReadBroken = true;
    const r = await (await call('2026-12-02T16:05:00Z')).json();
    expect(r.missingJobs).toBeNull();
    expect(r.stalledSweep).toMatchObject({ status: 'check_failed' });
    expect(r.entitySweep.schedule.status).toBe('unknown');
    expect(r.guardError).toContain('statement timeout');
    expect(sent.slice(posted).map((m) => m.text || '').join('\n')).not.toContain('RECOVERED');
    const open = (tables.ops_incidents as Row[]).filter((i) => i.status === 'open').map((i) => i.incident_key);
    expect(open).toEqual(expect.arrayContaining(['missing_job:sync-sam-entities', 'stalled_sweep:sam-entities']));
  });

  it('is quiet when the row is enabled and the slices are advancing', async () => {
    seedIncident();
    (tables.cron_jobs as Row[]).push({ job_name: 'sync-sam-entities', cron_expr: '0 0 1 1 *', enabled: true, last_run_at: '2026-12-02T11:23:27Z', last_status: 'success', locked_at: null, timeout_ms: 280000 });
    for (const s of tables.sam_entities_sync_state) s.last_synced_at = '2026-12-02T11:23:40Z';
    tables.sam_entities = [{ source: 'sam_entity_api', synced_at: '2026-12-02T11:23:40Z' }];
    (tables.cron_job_runs as Row[]).push({ job_name: 'sync-sam-entities', started_at: '2026-12-02T11:23:27Z', status: 'success', error: null });
    const r = await (await call('2026-12-02T13:05:00Z')).json();
    expect(r.missingJobs).toEqual([]);
    expect(r.stalledSweep).toEqual({ status: 'ok' });
    expect(r.entitySweep.schedule.status).toBe('ok');
    expect(r.entitySweep.execution.status).toBe('ok');
    expect(r.entitySweep.advancement.status).toBe('ok');
    expect(r.entitySweep.coverage).toMatchObject({ status: 'ok', label: 'coverage' });
    expect(r.ok).toBe(true);
  });
});
