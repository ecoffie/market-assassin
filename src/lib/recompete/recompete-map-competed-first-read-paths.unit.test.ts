/**
 * #3176 — the Opportunity Map's competed-first ordering must see what PRODUCTION reads.
 *
 * buildRecompeteMapBody orders pins with orderCompetedFirst, which needs the stored competition label. Both
 * production read paths (readOld = PostgREST, readNew = compute-once SQL) fetch only RECOMPETE_PIN_COLS, so a
 * body-only test that hands the builder fields production never selects proves nothing. Here each read path is
 * driven with a fake database that RETURNS ONLY THE SELECTED COLUMNS, then the real builder orders the result.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mapsRecompeteRequest } from './maps-recompete-discovery';
import { RECOMPETE_PIN_COLS } from './map-pin';
import { recompeteOnePassSql } from './maps-recompete-sql';

type Row = Record<string, unknown>;

const projectRow = (row: Row, cols: string): Row => {
  const out: Row = {};
  for (const c of cols.split(',').map((x) => x.trim()).filter(Boolean)) out[c] = row[c] ?? null;
  return out;
};

const row = (piid: string, end: string, setAside: string | null, competitionType: string | null): Row => ({
  contract_id: `CONT_AWD_${piid}`, piid, incumbent_name: `${piid} INC`, awarding_agency: 'General Services Administration',
  naics_code: '561720', potential_total_value: 1_000_000, period_of_performance_current_end: end,
  set_aside_type: setAside, competition_type: competitionType, competition_class: null,
  place_of_performance_state: 'FL', map_lat: 28.5, map_lng: -81.4, map_loc_source: 'state_approx',
  data_source: 'usaspending', last_synced_at: '2026-11-01T00:00:00Z',
});

// Expiry order = the page order both paths return. The AbilityOne award expires FIRST, so without the
// competed-first sort it leads; its only not-competed evidence is the stored competition_type (set-aside is null).
const DB_ROWS: Row[] = [
  row('NC1', '2027-01-10', null, 'Not competed · AbilityOne'),
  row('CMP1', '2027-01-20', 'SB-Total', 'Competed · SB set-aside'),
  row('UNK1', '2027-01-30', null, null),
];
const EXPECTED = ['CMP1', 'UNK1', 'NC1'];

const BBOX = { west: -125, south: 24, east: -66, north: 50 };
const req = () => mapsRecompeteRequest((k) => ({ q: 'janitorial services', state: 'FL' } as Record<string, string | null>)[k] ?? null, {
  ctx: { today: '2026-11-22', fiscalYear: 2027 },
});

vi.mock('./compute-once-pg', () => ({
  runComputeOnce: vi.fn(async (_req: unknown, o: { pinCols: string }) => ({
    total: DB_ROWS.length, unmapped: 0, inView: DB_ROWS.length,
    pins: DB_ROWS.map((r) => projectRow(r, o.pinCols)), followOns: [], ms: 1,
  })),
}));

/** A PostgREST-shaped chainable: every filter returns itself; awaiting it yields only the selected columns. */
function fakeDb() {
  const selects: string[] = [];
  const db = {
    from: () => {
      let cols = '';
      let head = false;
      const q: Record<string, unknown> = {};
      const chain: unknown = new Proxy(q, {
        get(_t, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown) => resolve({
              data: head ? null : DB_ROWS.map((r) => projectRow(r, cols)),
              count: DB_ROWS.length, error: null,
            });
          }
          if (prop === 'select') {
            return (c: string, opts?: { head?: boolean }) => { cols = c; head = !!opts?.head; selects.push(c); return chain; };
          }
          return () => chain;
        },
      });
      return chain;
    },
  };
  return { db, selects };
}

describe('Opportunity Map competed-first ordering through the real read paths (#3176)', () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-22T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });

  it('the shared pin projection carries the stored competition label the sort reads', () => {
    expect(RECOMPETE_PIN_COLS.split(',').map((c) => c.trim())).toContain('competition_type');
    // competition_class awaits migration 20261206 — selecting a column production lacks would fail every map read.
    expect(RECOMPETE_PIN_COLS.split(',').map((c) => c.trim())).not.toContain('competition_class');
  });

  it('readOld (PostgREST) → builder: the not-competed pin follows competed and unknown pins', async () => {
    const { readOld, buildRecompeteMapBody } = await import('./recompete-map-paths');
    const { db, selects } = fakeDb();
    const r = await readOld(db, req(), BBOX);
    expect(selects).toContain(RECOMPETE_PIN_COLS);
    const body = buildRecompeteMapBody(req(), r);
    expect(body.pins.map((p) => p.sol)).toEqual(EXPECTED);
  });

  it('readNew (compute-once) → builder: the not-competed pin follows competed and unknown pins', async () => {
    const { readNew, buildRecompeteMapBody } = await import('./recompete-map-paths');
    const r = await readNew(req(), BBOX);
    const body = buildRecompeteMapBody(req(), r);
    expect(body.pins.map((p) => p.sol)).toEqual(EXPECTED);
  });

  it('both paths build byte-identical pins (no drift between rollback and compute-once)', async () => {
    const { readOld, readNew, buildRecompeteMapBody } = await import('./recompete-map-paths');
    const a = buildRecompeteMapBody(req(), await readOld(fakeDb().db, req(), BBOX));
    const b = buildRecompeteMapBody(req(), await readNew(req(), BBOX));
    expect(JSON.stringify(a.pins)).toBe(JSON.stringify(b.pins));
  });

  it('the compute-once SQL selects the competition label in the same single statement (no new query or round)', () => {
    const { text } = recompeteOnePassSql(req(), { bbox: BBOX, cap: 1000, pinCols: RECOMPETE_PIN_COLS });
    expect(text).toContain('"competition_type"');
    expect(text.match(/FROM public\.recompete_opportunities/g)).toHaveLength(3);
  });
});
