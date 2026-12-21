/**
 * Publisher alert floors — semantics (Phase A/D). Pure decisions + the backfill wrapper + the guard that the
 * ordinary sync can never move a floor.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { decideFloorChange, isFloorTableAbsent, runPublisherBackfill, type FloorRow } from './alert-floor';

const base = { reason: 'test', set_by: 'unit' };
const active = (at: string): FloorRow => ({ source_agency: 'DHS', state: 'active', alertable_after: at });

describe('decideFloorChange', () => {
  it('normal publisher already in the corpus: seeded once at its last created_at; a re-seed never overwrites', () => {
    const d = decideFloorChange(null, { kind: 'seed', source_agency: 'DOE', alertable_after: '2026-09-23T13:00:38Z', ...base });
    expect(d).toMatchObject({ ok: true, noop: false, next: { state: 'active', alertable_after: '2026-09-23T13:00:38Z' } });
    expect(decideFloorChange(active('2026-09-01T00:00:00Z'), { kind: 'seed', source_agency: 'DHS', alertable_after: '2026-09-30T00:00:00Z', ...base }))
      .toMatchObject({ ok: true, noop: true, next: { alertable_after: '2026-09-01T00:00:00Z' } });
  });
  it('newly onboarded publisher / unresolved publisher becoming available: suspend, then activate at the load boundary', () => {
    const s = decideFloorChange(null, { kind: 'suspend', source_agency: 'SSA', ...base });
    expect(s).toMatchObject({ ok: true, next: { state: 'suspended', alertable_after: null } });
    const a = decideFloorChange(s.ok ? s.next : null, { kind: 'activate', source_agency: 'SSA', alertable_after: '2026-09-24T02:00:00Z', ...base });
    expect(a).toMatchObject({ ok: true, next: { state: 'active', alertable_after: '2026-09-24T02:00:00Z' } });
  });
  it('historical backfill into an existing publisher moves the floor FORWARD; backward needs an explicit rewind', () => {
    expect(decideFloorChange(active('2026-09-20T00:00:00Z'), { kind: 'activate', source_agency: 'DHS', alertable_after: '2026-09-24T00:00:00Z', ...base }).ok).toBe(true);
    const back = decideFloorChange(active('2026-09-20T00:00:00Z'), { kind: 'activate', source_agency: 'DHS', alertable_after: '2026-09-10T00:00:00Z', ...base });
    expect(back.ok).toBe(false);
    expect(decideFloorChange(active('2026-09-20T00:00:00Z'), { kind: 'activate', source_agency: 'DHS', alertable_after: '2026-09-10T00:00:00Z', allowRewind: true, ...base }).ok).toBe(true);
  });
  it('key must be a canonical Discovery publisher code; reason and actor are required', () => {
    expect(decideFloorChange(null, { kind: 'seed', source_agency: 'COMMERCE', alertable_after: '2026-09-01T00:00:00Z', ...base }).ok).toBe(false);
    expect(decideFloorChange(null, { kind: 'seed', source_agency: 'DHS', alertable_after: '2026-09-01T00:00:00Z', reason: ' ', set_by: 'x' }).ok).toBe(false);
    expect(decideFloorChange(null, { kind: 'seed', source_agency: 'DHS', alertable_after: 'nope', ...base }).ok).toBe(false);
  });
});

/** Minimal fake for the floor tables + the publisher's last created_at. */
function floorDb(lastCreatedAt: string | null) {
  const floors = new Map<string, FloorRow>();
  const log: unknown[] = [];
  const from = (t: string) => {
    const ops: Array<[string, unknown[]]> = [];
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'limit', 'order']) q[m] = (...a: unknown[]) => { ops.push([m, a]); return q; };
    q.maybeSingle = async () => {
      if (t === 'agency_forecasts') return { data: lastCreatedAt ? { created_at: lastCreatedAt } : null, error: null };
      const key = ops.find((o) => o[0] === 'eq')?.[1][1] as string;
      return { data: floors.get(key) ?? null, error: null };
    };
    q.upsert = async (r: FloorRow) => { floors.set(r.source_agency, r); return { error: null }; };
    q.insert = async (r: unknown) => { log.push(r); return { error: null }; };
    return q;
  };
  return { db: { from }, floors, log };
}

describe('runPublisherBackfill — suspended → load → reconcile → STOP (explicit activation required)', () => {
  it('success: suspended during the load, reconciled, and LEFT suspended with a proposed floor (never auto-activated)', async () => {
    const f = floorDb('2026-09-24T02:00:00.123456+00:00');
    const states: string[] = [];
    const out = await runPublisherBackfill(f.db, 'SSA', 'initial SSA onboarding', 'unit',
      async () => { states.push(f.floors.get('SSA')!.state); return 110; },
      async (n) => ({ ok: n === 110 }));
    expect(states).toEqual(['suspended']);
    expect(out).toEqual({ result: 110, state: 'suspended_awaiting_activation', proposedFloor: '2026-09-24T02:00:00.123456+00:00' });
    expect(f.floors.get('SSA')).toMatchObject({ state: 'suspended' });
    // The audit log is written by the DATABASE trigger (forecast_publisher_alert_floor_audit), so a raw UPDATE by any
    // role is logged too — the app never writes it itself (executed by floor-guard.pglite.unit.test.ts).
    expect(f.log).toHaveLength(0);
  });
  it('explicit activation afterwards uses the proposed floor exactly (microseconds kept)', () => {
    const d = decideFloorChange({ source_agency: 'SSA', state: 'suspended', alertable_after: null },
      { kind: 'activate', source_agency: 'SSA', alertable_after: '2026-09-24T02:00:00.123456+00:00', ...base });
    expect(d).toMatchObject({ ok: true, next: { state: 'active', alertable_after: '2026-09-24T02:00:00.123456+00:00' } });
  });
  it('failed ingest: the floor stays SUSPENDED and the error propagates', async () => {
    const f = floorDb('2026-09-24T02:00:00Z');
    await expect(runPublisherBackfill(f.db, 'SSA', 'x', 'unit', async () => { throw new Error('portal 503'); }, async () => ({ ok: true })))
      .rejects.toThrow('portal 503');
    expect(f.floors.get('SSA')).toMatchObject({ state: 'suspended' });
  });
  it('failed reconciliation: stays SUSPENDED, no proposed floor', async () => {
    const f = floorDb('2026-09-24T02:00:00Z');
    await expect(runPublisherBackfill(f.db, 'SSA', 'x', 'unit', async () => 3, async () => ({ ok: false, detail: 'row count 3 ≠ source 110' })))
      .rejects.toThrow('did not reconcile');
    expect(f.floors.get('SSA')).toMatchObject({ state: 'suspended' });
  });
  it('refuses to load if the suspension cannot be confirmed', async () => {
    const f = floorDb('2026-09-24T02:00:00Z');
    const orig = f.db.from;
    let reads = 0;
    f.db.from = (t: string) => {
      const q = orig(t) as Record<string, unknown>;
      if (t === 'forecast_publisher_alert_floor') {
        const ms = q.maybeSingle as () => Promise<unknown>;
        q.maybeSingle = async () => (++reads === 2 ? { data: { state: 'active' }, error: null } : ms());
      }
      return q;
    };
    let loaded = false;
    await expect(runPublisherBackfill(f.db, 'SSA', 'x', 'unit', async () => { loaded = true; }, async () => ({ ok: true }))).rejects.toThrow('not suspended');
    expect(loaded).toBe(false);
  });
});

describe('the ordinary sync can never move a floor', () => {
  it('no sync/ingest cron imports the floor module', () => {
    const roots = ['src/app/api/cron', 'src/lib/forecasts'];
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!/\.ts$/.test(n) || /\.test\.ts$/.test(n) || /alert-floor\.ts$/.test(n)) continue;
        if (/alert-floor/.test(readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    for (const r of roots) walk(join(process.cwd(), r));
    expect(offenders).toEqual([]);
  });
});

describe('runPublisherBackfill BEFORE the floor migration (20260924 not applied; measured 2026-12-13: PGRST205)', () => {
  /** The floor table does not exist; agency_forecasts does. */
  function noFloorTable(lastCreatedAt: string | null, floorError = "Could not find the table 'public.forecast_publisher_alert_floor' in the schema cache", floorCode = 'PGRST205') {
    const from = (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'limit', 'order']) q[m] = () => q;
      q.maybeSingle = async () => (t === 'forecast_publisher_alert_floor'
        ? { data: null, error: { code: floorCode, message: floorError } }
        : { data: lastCreatedAt ? { created_at: lastCreatedAt } : null, error: null });
      q.upsert = async () => { throw new Error('must not write a floor'); };
      return q;
    };
    return { from };
  }
  it('loads and reconciles without a floor, and reports it — a new publisher code (not yet in the vocabulary) included', async () => {
    let loaded = 0;
    const out = await runPublisherBackfill(noFloorTable('2025-06-13T15:00:00.000001+00:00'), 'USPTO', 'USPTO onboarding', 'unit',
      async () => { loaded += 1; return 15; }, async (n) => ({ ok: n === 15 }));
    expect(loaded).toBe(1);
    expect(out).toMatchObject({ result: 15, state: 'loaded_without_floor', proposedFloor: '2025-06-13T15:00:00.000001+00:00' });
  });
  it('still fails loud when the load does not reconcile or holds no rows', async () => {
    await expect(runPublisherBackfill(noFloorTable('2025-06-13T15:00:00Z'), 'USPTO', 'x', 'unit', async () => 3, async () => ({ ok: false, detail: '3 of 15' })))
      .rejects.toThrow('did not reconcile');
    await expect(runPublisherBackfill(noFloorTable(null), 'USPTO', 'x', 'unit', async () => 0, async () => ({ ok: true })))
      .rejects.toThrow('holds 0 rows');
  });
  it('any OTHER floor read error still refuses the load (fail closed) — even one that names the floor table', async () => {
    for (const [msg, code] of [
      ['permission denied for table forecast_publisher_alert_floor', '42501'],
      ['permission denied for table x', '42501'],
      ['relation "public.forecast_publisher_alert_floor_log" does not exist', '42P01'],
      ['connection terminated', ''],
    ] as const) {
      let loaded = false;
      await expect(runPublisherBackfill(noFloorTable('2025-06-13T15:00:00Z', msg, code), 'DHS', 'x', 'unit',
        async () => { loaded = true; }, async () => ({ ok: true }))).rejects.toThrow('cannot suspend');
      expect(loaded).toBe(false);
    }
  });
  it('a WRITE failure after a successful floor read never takes the no-floor path', async () => {
    let loaded = false;
    const from = (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'limit', 'order']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: t === 'forecast_publisher_alert_floor' ? { source_agency: 'DHS', state: 'active', alertable_after: '2025-01-01T00:00:00Z' } : null, error: null });
      q.upsert = async () => ({ error: { code: '42P01', message: 'relation "public.forecast_publisher_alert_floor" does not exist' } });
      return q;
    };
    await expect(runPublisherBackfill({ from }, 'DHS', 'x', 'unit', async () => { loaded = true; }, async () => ({ ok: true })))
      .rejects.toThrow('cannot suspend');
    expect(loaded).toBe(false);
  });
  it('recognises only confirmed absence of the floor table itself', () => {
    expect(isFloorTableAbsent({ code: 'PGRST205', message: "Could not find the table 'public.forecast_publisher_alert_floor' in the schema cache" })).toBe(true);
    expect(isFloorTableAbsent({ code: '42P01', message: 'relation "public.forecast_publisher_alert_floor" does not exist' })).toBe(true);
    expect(isFloorTableAbsent({ code: '42P01', message: 'relation "forecast_publisher_alert_floor" does not exist' })).toBe(true);
    expect(isFloorTableAbsent({ code: '42501', message: 'permission denied for table forecast_publisher_alert_floor' })).toBe(false);
    expect(isFloorTableAbsent({ code: '42P01', message: 'relation "public.forecast_publisher_alert_floor_log" does not exist' })).toBe(false);
    expect(isFloorTableAbsent({ code: '42P01', message: 'relation does not exist' })).toBe(false);
    expect(isFloorTableAbsent(null)).toBe(false);
    // No code (an older client or a wrapped error): fall back to the message, still naming THE floor table.
    expect(isFloorTableAbsent({ message: 'relation "forecast_publisher_alert_floor" does not exist' })).toBe(true);
    expect(isFloorTableAbsent({ message: "Could not find the table 'public.forecast_publisher_alert_floor' in the schema cache" })).toBe(true);
    expect(isFloorTableAbsent({ message: 'relation "forecast_publisher_alert_floor_log" does not exist' })).toBe(false);
    expect(isFloorTableAbsent({ message: 'permission denied for table forecast_publisher_alert_floor' })).toBe(false);
  });
});
