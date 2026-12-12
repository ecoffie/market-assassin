/**
 * Drives the real check-data-freshness handler against a fake Supabase.
 * Proves two things end to end:
 *  1. a ?stamp= without evidence never writes last_built (it used to, for any key);
 *  2. dodaac_directory is judged by its rows, so the false 169-day alert is gone,
 *     and a partial producer run is still caught.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Op = { table: string; ops: Array<[string, unknown[]]> };
const updates: Array<{ table: string; values: unknown; filters: Array<[string, unknown[]]> }> = [];
let dodaac = { newest: '2026-11-06T09:00:31Z', total: 4902, inWindow: 4901 };
let samEntities = { newest: '2026-11-27T01:00:00Z', total: 966321, inWindow: 904116 };

const DATA_SOURCES = [
  { key: 'dodaac_directory', name: 'DoDAAC directory', category: 'reference', refresh_cadence: 'as-published', last_built: '2026-06-01', is_active: true, notes: 'Office code → office name' },
  { key: 'tier2_sblo', name: 'Tier-2 / SBLO', category: 'curated', refresh_cadence: 'quarterly', last_built: '2026-11-01', is_active: true, notes: 'The 2,700+ contractor DB' },
];

function resolve(q: Op): { data: unknown; error: null; count?: number | null } {
  const has = (name: string) => q.ops.some(([n]) => n === name);
  const arg = (name: string) => q.ops.find(([n]) => n === name)?.[1];
  if (q.table === 'data_sources') {
    if (has('maybeSingle')) {
      const key = (arg('eq') as unknown[])[1];
      return { data: DATA_SOURCES.find((r) => r.key === key) ?? null, error: null };
    }
    return { data: DATA_SOURCES, error: null };
  }
  if (q.table === 'dodaac_directory') {
    const sel = arg('select') as unknown[];
    const head = (sel?.[1] as { head?: boolean } | undefined)?.head;
    if (head) return { data: null, error: null, count: has('gte') ? dodaac.inWindow : dodaac.total };
    return { data: { updated_at: dodaac.newest }, error: null };
  }
  if (q.table === 'sam_entities') {
    const sel = arg('select') as unknown[];
    const head = (sel?.[1] as { head?: boolean } | undefined)?.head;
    if (head) return { data: null, error: null, count: has('gte') ? samEntities.inWindow : samEntities.total };
    return { data: { synced_at: samEntities.newest }, error: null };
  }
    if (q.table === 'federal_contacts') return { data: { updated_at: new Date().toISOString() }, error: null };
  return { data: null, error: null };
}

function builder(table: string) {
  const q: Op = { table, ops: [] };
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'not']) {
    b[m] = (...a: unknown[]) => { q.ops.push([m, a]); return b; };
  }
  b.update = (values: unknown) => {
    const rec = { table, values, filters: [] as Array<[string, unknown[]]> };
    updates.push(rec);
    const u = { eq: (...a: unknown[]) => { rec.filters.push(['eq', a]); return Promise.resolve({ error: null }); } };
    return u;
  };
  b.maybeSingle = () => { q.ops.push(['maybeSingle', []]); return Promise.resolve(resolve(q)); };
  b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolve(q)).then(ok, ko);
  return b;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async () => ({ ok: true })) }));
const drift = vi.hoisted(() => ({ value: null as null | Record<string, unknown> | Error }));
vi.mock('@/lib/events/event-currency-live', () => ({
  measureEventDrift: async () => {
    if (drift.value instanceof Error) throw drift.value;
    return drift.value ?? { listed: 0, examined: 0, drift: [], countable: 0, blankSolBound: 0, pendingNextRun: 0, retiredSourceHidden: 0, lastRunAt: '2026-11-17T07:00:00Z' };
  },
}));

// #1850: the stored /forecasts summary. Default: built an hour ago (healthy).
const fsum = vi.hoisted(() => ({ value: undefined as unknown, throws: false }));
vi.mock('@vercel/kv', () => ({
  kv: {
    get: async () => {
      if (fsum.throws) throw new Error('KV down');
      return fsum.value !== undefined ? fsum.value : forecastSummary(3_600_000);
    },
  },
}));
function forecastSummary(ageMs: number, extra: Record<string, unknown> = {}) {
  return { version: 'v1', builtAt: new Date(Date.now() - ageMs).toISOString(), total: 36000, truncated: false,
    agencies: [], naics: [], fiscalYears: [], setAsides: [], sources: [], lastSynced: null, ...extra };
}

const { GET } = await import('./route');
const call = (qs: string) => GET(new NextRequest(`https://getmindy.ai/api/cron/check-data-freshness?password=pw&notify=false&${qs}`));

beforeEach(() => {
  process.env.ADMIN_PASSWORD = 'pw';
  updates.length = 0;
  dodaac = { newest: '2026-11-06T09:00:31Z', total: 4902, inWindow: 4901 };
  samEntities = { newest: '2026-11-27T01:00:00Z', total: 966321, inWindow: 904116 };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-17T13:05:00Z'));
  drift.value = null;
  fsum.value = undefined;
  fsum.throws = false;
});

describe('?stamp= cannot advance a freshness stamp without evidence', () => {
  it('a bare stamp is refused and writes nothing', async () => {
    const res = await call('stamp=tier2_sblo');
    expect(res.status).toBe(400);
    expect(updates).toHaveLength(0);
  });

  it('a table-measured source cannot be stamped even with evidence', async () => {
    const res = await call('stamp=dodaac_directory&records=4902&evidence=' + encodeURIComponent('ran refresh, see https://getmindy.ai/x'));
    expect(res.status).toBe(409);
    expect(updates).toHaveLength(0);
  });

  it('a stamp with a record count and cited evidence writes last_built, record_count and the evidence', async () => {
    const ev = 'Re-verified 41 SBLO contacts; diff in data/imports/sblo-refresh-2026-12.csv';
    const res = await call(`stamp=tier2_sblo&records=200&evidence=${encodeURIComponent(ev)}`);
    expect(res.status).toBe(200);
    expect(updates).toHaveLength(1);
    expect(updates[0].values).toMatchObject({ last_built: '2026-11-17', record_count: 200 });
    expect(String((updates[0].values as { notes: string }).notes)).toContain(ev);
  });
});

describe('DoDAAC freshness comes from its rows', () => {
  it('production state (refreshed 11-06, 4,901/4,902 rows, stamp 2026-06-01) raises no alert', async () => {
    const body = await (await call('')).json();
    expect(body.stale.map((s: { key: string }) => s.key)).not.toContain('dodaac_directory');
    expect(body.tableMeasured.dodaac_directory.status).toBe('healthy');
  });

  it('a partial run (only the SAM gap-fill inserted rows) is still flagged', async () => {
    dodaac = { newest: '2026-11-16T09:00:00Z', total: 4910, inWindow: 8 };
    const body = await (await call('')).json();
    const row = body.stale.find((s: { key: string }) => s.key === 'dodaac_directory');
    expect(row?.refreshWith).toMatch(/^partial:/);
  });

  it('a producer that stopped running is flagged stale', async () => {
    dodaac = { newest: '2026-09-06T09:00:00Z', total: 4902, inWindow: 0 };
    const body = await (await call('')).json();
    expect(body.stale.find((s: { key: string }) => s.key === 'dodaac_directory')?.refreshWith).toMatch(/^stale:/);
  });
});

describe('event currency (R6) is a live check', () => {
  it('no drift: current, no alert', async () => {
    const body = await (await call('')).json();
    expect(body.eventCurrency.status).toBe('current');
    expect(body.stale.map((s: { key: string }) => s.key)).not.toContain('sam_events_currency');
  });

  it('listed events that disagree with the current notice version raise an alert; blank-sol and pending are not counted', async () => {
    drift.value = { listed: 158, examined: 152, drift: [], countable: 64, blankSolBound: 18, pendingNextRun: 2, retiredSourceHidden: 6, lastRunAt: '2026-11-17T07:00:00Z' };
    const body = await (await call('')).json();
    expect(body.eventCurrency).toMatchObject({ status: 'drift', drift: 64, blankSolBound: 18, pendingNextRun: 2 });
    expect(body.stale.find((s: { key: string }) => s.key === 'sam_events_currency')?.name).toContain('64');
  });

  it('a failed probe is unmeasured and alerts — never reported as current', async () => {
    drift.value = new Error('statement timeout');
    const body = await (await call('')).json();
    expect(body.eventCurrency.status).toBe('unmeasured');
    expect(body.stale.find((s: { key: string }) => s.key === 'sam_events_currency')?.refreshWith).toContain('statement timeout');
  });
});

describe('parked producers never alert (ops alert audit 2026-11-29, noise #1)', () => {
  it('DIBBS (sync-dibbs disabled 2026-11-02) is reported under parked, never in stale', async () => {
    const body = await (await call('')).json();
    expect(body.stale.map((s: { key: string }) => s.key)).not.toContain('dibbs_rfqs_data');
    expect(body.parked).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'dibbs_rfqs_data', since: '2026-11-02' })]));
  });
});

describe('sam_entities freshness is judged by coverage across both writers (false 94-day alarm, 2026-11-29)', () => {
  it('production shape (904,116 of 966,321 synced in the window) raises no alert and reports the coverage', async () => {
    const body = await (await call('')).json();
    expect(body.stale.map((s: { key: string }) => s.key)).not.toContain('sam_entities_registrations');
    expect(body.coverage.sam_entities_registrations).toMatchObject({ label: 'coverage', status: 'fresh' });
  });
  it('one fresh row on an otherwise stale table is still flagged as coverage', async () => {
    samEntities = { newest: '2026-11-17T01:00:00Z', total: 966321, inWindow: 12 };
    const body = await (await call('')).json();
    const row = body.stale.find((s: { key: string; cadence?: string }) => s.key === 'sam_entities_registrations');
    expect(row?.cadence).toBe('coverage');
    expect(row?.refreshWith).toMatch(/12 of 966,321 rows/);
  });
});

describe('/forecasts summary watchdog (#1850)', () => {
  const findings = async () => {
    const body = await (await call('')).json();
    return { status: body.forecastSummary, rows: (body.stale as Array<{ key: string; name: string; ageDays: number }>).filter((x) => x.key === 'seo_forecast_summary') };
  };
  it('a summary built an hour ago raises nothing', async () => {
    expect(await findings()).toEqual({ status: 'ok', rows: [] });
  });
  it('a summary artificially aged past 3 days alerts, 11 days before the noindex cutoff', async () => {
    fsum.value = forecastSummary(3 * 86_400_000 + 60_000);
    const f = await findings();
    expect(f.status).toBe('problem');
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ ageDays: 3 });
    expect(f.rows[0].name).toMatch(/3\.0 days old/);
  });
  it('missing, truncated, or unreadable all alert (unknown is never fresh)', async () => {
    fsum.value = null;
    expect((await findings()).rows[0].name).toMatch(/missing/);
    fsum.value = forecastSummary(60_000, { truncated: true });
    expect((await findings()).rows[0].name).toMatch(/truncated/);
    fsum.value = undefined;
    fsum.throws = true;
    const f = await findings();
    expect(f.status).toBe('unreadable');
    expect(f.rows[0].name).toMatch(/could not be read/);
  });
});
