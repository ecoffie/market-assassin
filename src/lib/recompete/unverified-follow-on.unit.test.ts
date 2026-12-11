/**
 * #3153 — stored follow-on links are UNVERIFIED (about 84% of the 1,650 rows with predecessor_piid are wrong;
 * AG-2 ground truth on #3147, #3148). Every customer read path that surfaces a recompete row must withhold the
 * link — from BOTH cohorts (`usaspending_followon`, `usaspending-sync`) — keep the predecessor's own record
 * unchanged, say nothing when there is no link, and never show the corrupt "[object Object]" NAICS (#3154).
 *
 * Surfaces covered here: the shared guard · annotateRecompeteRow (MCP get_expiring_contracts, the Expiring
 * Contracts panel /api/recompete, coming-back alerts, briefings) · queryExpiringContracts · find_opportunities
 * "Coming back" · the recompete map pin + body + by-id pin · the SEO record. Ask Mindy reads the MCP tools above.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const sb = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const b: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'lte', 'lt', 'gt', 'gte', 'is', 'like', 'eq', 'or', 'order', 'in']) b[m] = () => b;
    b.limit = async () => ({ data: sb.rows, count: sb.rows.length, error: null });
    b.range = async (from: number, to: number) => ({ data: sb.rows.slice(from, to + 1), count: sb.rows.length, error: null });
    return b;
  },
}));

import {
  UNVERIFIED_FOLLOW_ON_SOURCES, FOLLOW_ON_LINK_FIELDS, hasStoredFollowOnLink, isUnverifiedFollowOnLink,
  verifiedFollowOnPins, cleanNaicsCode, withholdUnverifiedFollowOn,
} from './unverified-follow-on';
import { annotateRecompeteRow } from './annotate';
import { queryExpiringContracts } from './query';
import { toPin } from './map-pin';
import { buildRecompeteMapBody } from './recompete-map-paths';
import { mapsRecompeteRequest } from './maps-recompete-discovery';
import { toRecord } from '@/lib/seo/recompetes';
import { findOpportunities } from '@/lib/opportunities/find-opportunities';

const NOW = new Date('2026-12-07T15:00:00Z');
type Row = Record<string, unknown>;

const predecessor = {
  contract_id: 'CONT_AWD_PRED0001_9700_-NONE-_-NONE-', piid: 'PRED0001', incumbent_name: 'PREDECESSOR HOLDER LLC',
  incumbent_uei: 'PREDUEI00001', awarding_agency: 'Department of Defense', awarding_sub_agency: 'Department of the Navy',
  naics_code: '541512', naics_description: 'Computer Systems Design Services', psc_code: 'D302',
  description: 'enterprise IT support services', total_obligation: 4200000, potential_total_value: 5100000,
  period_of_performance_start: '2023-03-01', period_of_performance_current_end: '2027-03-01',
  place_of_performance_state: 'VA', place_of_performance_city: null, contract_type: 'DEFINITIVE CONTRACT',
  set_aside_type: 'SB-Total', map_lat: 38.9, map_lng: -77.0, map_loc_source: 'state_approx',
  last_synced_at: '2026-12-06T10:00:00Z', source_url: 'https://www.usaspending.gov/award/CONT_AWD_PRED0001_9700', // date-ok: stored sync stamp
  recompete_likelihood: 'high', data_source: 'usaspending-sync', quality_flag: null,
  predecessor_piid: null, followon_captured_at: null,
} satisfies Row;

/** A row carrying a stored (unverified) follow-on link, from either cohort. */
function linked(source: 'usaspending_followon' | 'usaspending-sync', over: Row = {}): Row {
  return {
    ...predecessor,
    contract_id: `CONT_AWD_FOLLOW_${source}_9700_-NONE-_-NONE-`, piid: `FOLLOW-${source}`,
    incumbent_name: 'LINKED WINNER INC', incumbent_uei: 'WINNERUEI001',
    data_source: source, predecessor_piid: 'PRED0001', followon_captured_at: '2026-11-30T00:00:00Z', // date-ok: stored stamp
    naics_code: '[object Object]', period_of_performance_current_end: '2027-05-01',
    ...over,
  };
}

const SOURCES = [...UNVERIFIED_FOLLOW_ON_SOURCES];
const dump = (v: unknown) => JSON.stringify(v);

describe('the shared guard', () => {
  it('both cohorts are unverified; a missing link says nothing and is not "unverified"', () => {
    // The fixed finder's own source (step 1) is unverified too, until Eric's step 3.
    expect([...UNVERIFIED_FOLLOW_ON_SOURCES]).toEqual(['usaspending_followon', 'usaspending-sync', 'usaspending_followon_v2']);
    for (const s of SOURCES) {
      expect(hasStoredFollowOnLink(linked(s as 'usaspending_followon'))).toBe(true);
      expect(isUnverifiedFollowOnLink(linked(s as 'usaspending_followon'))).toBe(true);
    }
    expect(hasStoredFollowOnLink(predecessor)).toBe(false);
    expect(isUnverifiedFollowOnLink(predecessor)).toBe(false);
    expect(isUnverifiedFollowOnLink({ ...predecessor, predecessor_piid: '   ' })).toBe(false);
    expect(isUnverifiedFollowOnLink(null)).toBe(false);
  });

  it('strips the link fields and the follow-on provenance label, and reads a corrupt NAICS as unknown', () => {
    for (const s of SOURCES) {
      const row = linked(s as 'usaspending_followon');
      const out = withholdUnverifiedFollowOn(row) as Row;
      for (const f of FOLLOW_ON_LINK_FIELDS) expect(f in out).toBe(false);
      expect(out.naics_code).toBeNull();
      // A captured follow-on's provenance label (legacy or v2) is withheld; the general sync's label is not a link.
      expect(out.data_source).toBe(s === 'usaspending-sync' ? 'usaspending-sync' : null);
      expect(out.period_of_performance_current_end).toBe('2027-05-01');
      expect(out.incumbent_name).toBe('LINKED WINNER INC');
      expect(row.predecessor_piid).toBe('PRED0001'); // never mutates the stored row
    }
  });

  it('a non-follow-on row comes back as the SAME object, unchanged', () => {
    expect(withholdUnverifiedFollowOn(predecessor)).toBe(predecessor);
  });

  it('cleanNaicsCode: only the corrupt literal becomes unknown', () => {
    expect(cleanNaicsCode('[object Object]')).toBeNull();
    expect(cleanNaicsCode('541512')).toBe('541512');
    expect(cleanNaicsCode('54')).toBe('54');
    expect(cleanNaicsCode(null)).toBeNull();
    expect(cleanNaicsCode(undefined)).toBeUndefined();
  });

  it('no captured follow-on may be force-pinned (none is verified)', () => {
    expect(verifiedFollowOnPins([linked('usaspending_followon'), linked('usaspending-sync')])).toEqual([]);
  });
});

describe('annotateRecompeteRow: MCP get_expiring_contracts, /api/recompete (panel), coming-back alerts, briefings', () => {
  it.each(SOURCES)('hides the stored link from %s and keeps every other field', (source) => {
    const row = linked(source as 'usaspending_followon');
    const out = annotateRecompeteRow(row as never, NOW) as unknown as Row;
    expect(dump(out)).not.toContain('"PRED0001"');
    expect(dump(out)).not.toContain('[object Object]');
    expect('predecessor_piid' in out).toBe(false);
    expect('followon_captured_at' in out).toBe(false);
    expect(out.naics_code).toBeNull();
    expect(out.period_of_performance_current_end).toBe('2027-05-01');
    expect(out.total_obligation).toBe(4200000);
  });

  it('a non-follow-on recompete row is unchanged (every stored field passes through)', () => {
    const out = annotateRecompeteRow(predecessor as never, NOW) as unknown as Row;
    for (const [k, v] of Object.entries(predecessor)) {
      if (k === 'potential_total_value') continue; // ceiling rule (contract-value.ts), unrelated to follow-ons
      expect(out[k], k).toEqual(v);
    }
    expect(out.naics_code).toBe('541512');
    expect(out.capture_start_date).toBe('2026-03-01');
  });

  it('a row with no link says nothing about one', () => {
    const out = annotateRecompeteRow({ ...predecessor, predecessor_piid: undefined, followon_captured_at: undefined } as never, NOW) as unknown as Row;
    expect(dump(out)).not.toMatch(/follow/i);
  });
});

describe('queryExpiringContracts (MCP get_expiring_contracts, panel list, briefings, alerts, up-for-grabs, discover)', () => {
  beforeEach(() => { sb.rows = []; });
  afterEach(() => { sb.rows = []; });

  it('returns the predecessor with its own end date and value, and neither cohort\'s stored link', async () => {
    sb.rows = [predecessor, linked('usaspending_followon', { contract_id: 'CONT_AWD_F1_9700_-NONE-_-NONE-', piid: 'F1' }), linked('usaspending-sync', { contract_id: 'CONT_AWD_F2_9700_-NONE-_-NONE-', piid: 'F2' })];
    const res = await queryExpiringContracts({ naics: '541512', monthsWindow: 24, limit: 50, now: NOW });
    const rows = (res.contracts as unknown as Row[]);
    expect(rows.length).toBe(3);
    const pred = rows.find((r) => r.piid === 'PRED0001')!;
    expect(pred.period_of_performance_current_end).toBe('2027-03-01');
    expect(pred.total_obligation).toBe(4200000);
    expect(pred.naics_code).toBe('541512');
    for (const r of rows) {
      expect(r.predecessor_piid ?? null).toBeNull();
      expect(r.followon_captured_at ?? null).toBeNull();
    }
    const text = dump(rows).replace(/"(predecessor_piid|followon_captured_at)":null,?/g, '');
    expect(text).not.toContain('[object Object]');
    expect(text).not.toContain('usaspending_followon');
    expect(text).not.toContain('predecessor_piid');
  });
});

function fakeClient(tables: Record<string, Row[]>) {
  const make = (table: string) => {
    let head = false;
    const rows = tables[table] || [];
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'or', 'eq', 'is', 'gt', 'lt', 'gte', 'lte', 'ilike', 'like', 'in', 'not', 'order', 'limit', 'range', 'neq', 'filter', 'contains', 'overlaps', 'match', 'textSearch']) {
      builder[m] = (...args: unknown[]) => {
        if (m === 'select' && (args[1] as { head?: boolean } | undefined)?.head) head = true;
        return builder;
      };
    }
    builder.then = (resolve: (v: unknown) => unknown) =>
      resolve(head ? { data: null, count: rows.length, error: null } : { data: rows, count: rows.length, error: null });
    return builder;
  };
  return { from: (t: string) => make(t) } as never;
}

describe('find_opportunities "Coming back" (and Ask Mindy, which reads it)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('lists the predecessor unchanged and carries neither cohort\'s link nor the corrupt NAICS', async () => {
    const rows = [
      predecessor,
      linked('usaspending_followon', { contract_id: 'CONT_AWD_F1_9700_-NONE-_-NONE-', piid: 'F1' }),
      linked('usaspending-sync', { contract_id: 'CONT_AWD_F2_9700_-NONE-_-NONE-', piid: 'F2' }),
    ];
    const res = await findOpportunities(
      { query: 'enterprise IT support services', agency: 'Department of Defense', limit_per_horizon: 25 },
      { client: fakeClient({ sam_opportunities: [], recompete_opportunities: rows, agency_forecasts: [] }) },
    );
    const items = res.horizons.coming_back.items as Array<Record<string, unknown>>;
    const pred = items.find((i) => i.piid === 'PRED0001');
    expect(pred).toBeDefined();
    expect(pred!.current_end).toBe('2027-03-01');
    expect(pred!.naics_code).toBe('541512');
    const text = dump(items);
    expect(text).not.toContain('[object Object]');
    expect(text).not.toContain('predecessor_piid');
    expect(text).not.toContain('followon_captured_at');
    expect(text).not.toContain('usaspending_followon');
    for (const i of items.filter((x) => x.piid === 'F1' || x.piid === 'F2')) expect(i.naics_code).toBeNull();
  });
});

describe('the recompete map: pins, body, by-id pin', () => {
  const req = mapsRecompeteRequest((k) => ({ naics: '541512' } as Record<string, string>)[k]);
  const pinRow = (r: Row) => r;

  it('never force-merges a stored follow-on from either cohort; a verified-free page is untouched', () => {
    const page = [pinRow(predecessor)];
    const followOns = [pinRow(linked('usaspending_followon', { naics_code: '541512' })), pinRow(linked('usaspending-sync', { naics_code: '541512' }))];
    const body = buildRecompeteMapBody(req, { total: 1, unmapped: 0, inView: 1, pins: page, followOns, ms: 1 }) as unknown as { pins: Array<{ id: string }> };
    expect(body.pins.map((p) => p.id)).toEqual([predecessor.contract_id]);
  });

  it('a follow-on row the page itself returns is an ordinary pin: no link, no corrupt NAICS', () => {
    const page = [linked('usaspending_followon'), linked('usaspending-sync')];
    const body = buildRecompeteMapBody(req, { total: 2, unmapped: 0, inView: 2, pins: page, followOns: page, ms: 1 }) as unknown as { pins: Array<Record<string, unknown>> };
    expect(body.pins).toHaveLength(2);
    expect(dump(body)).not.toContain('PRED0001');
    expect(dump(body)).not.toContain('[object Object]');
    for (const p of body.pins) {
      expect(p.naics).toBe('');
      expect(p.exp).toBe('2027-05-01');
    }
  });

  it('toPin on a non-follow-on row is unchanged; the by-id pin (recompete-row route) shares it', () => {
    const pin = toPin(predecessor);
    expect(pin.naics).toBe('541512');
    expect(pin.exp).toBe('2027-03-01');
    expect(pin.value).toBe('$5.1M');
    expect(pin.title).toBe('PREDECESSOR HOLDER LLC');
  });

  it('a missing link says nothing', () => {
    const body = buildRecompeteMapBody(req, { total: 1, unmapped: 0, inView: 1, pins: [predecessor], followOns: [], ms: 1 });
    expect(dump(body)).not.toMatch(/follow/i);
  });
});

describe('SEO record /recompetes/[slug]', () => {
  it('reads a corrupt NAICS as unknown and leaves a sound one alone', () => {
    const bad = toRecord(linked('usaspending-sync') as never);
    expect(bad.naics_code).toBeNull();
    expect(toRecord(predecessor as never).naics_code).toBe('541512');
  });
});
