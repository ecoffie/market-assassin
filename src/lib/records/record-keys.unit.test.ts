/**
 * record-keys on real payloads: the live find_opportunities shape (fixture captured from production output) and
 * search_past_contracts output produced by the real tool code. Each case is a Codex finding that recurred across
 * hand-rolled id extractors (docs/agents/known-traps.md, T4 record-identity).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countByHorizon, distinctKeys, normalizeRecordId, recordKeys, ROW_ARRAYS, rowKey } from './record-keys';

const searchMock = vi.hoisted(() => vi.fn());
const detailMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/usaspending/awards-search', async (orig) => {
  const real = await orig<typeof import('@/lib/usaspending/awards-search')>();
  return { ...real, searchAwardsByLocation: searchMock };
});
vi.mock('@/lib/usaspending/freshness', async (orig) => {
  const real = await orig<typeof import('@/lib/usaspending/freshness')>();
  return { ...real, fetchUsaSpendingLastUpdated: vi.fn(async () => '2026-11-13') };
});
vi.mock('@/mcp/tools/award-detail', () => ({ getAwardDetail: detailMock }));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));

import { searchPastContracts } from '@/mcp/tools/past-contracts';

const LIVE_FIND = JSON.parse(readFileSync(join(process.cwd(), 'src/lib/chat/__fixtures__/find-opportunities-live-shape.json'), 'utf8'));

// Values from a saved Ask Mindy trace (search_past_contracts piid_prefix=W91YTZ, 2026-12-12) plus a real task order
// under an IDV (src/lib/usaspending/__fixtures__/award-detail-order-mech-elec-f0047.json).
const row = (awardId: string, generatedInternalId: string, recipientUei: string) => ({
  awardId, recipientName: 'GENERAL DYNAMICS INFORMATION TECHNOLOGY, INC.', recipientUei, awardAmount: 142508512.8,
  description: 'HQ&NETWORK SITES - TRANSITION IN&OPTION 1', startDate: '2013-02-05', endDate: '2026-07-31',
  agency: 'Department of Defense', subAgency: 'Department of the Army', awardingOffice: 'W91YTZ', naicsCode: '561110',
  naicsDescription: '', pscCode: 'R699', pscDescription: '', recipientState: 'TN', popState: 'TN', awardType: 'D',
  generatedInternalId,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
  searchMock.mockReset(); detailMock.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe('find_opportunities (live shape)', () => {
  const r = recordKeys('find_opportunities', LIVE_FIND);

  it('one key per notice, even when it also has a solicitation number', () => {
    const open = r.rows.filter((x) => x.horizon === 'open_now');
    expect(open.map((x) => x.key)).toEqual(['A1BA95352ECA4537AD2EFDAF01A46A9D', '5FD8DFCD8C1443FEB06DF11DE92015D6']);
  });

  it('two notices of one solicitation are one procurement (reposts count once)', () => {
    expect(countByHorizon(r).open_now).toBe(2);
    expect(countByHorizon(r, 'procurement').open_now).toBe(1);
  });

  it('a placeholder solicitation number ("---", "N/A", "TBD") never merges notices (Neon on #3539)', () => {
    for (const sol of ['---', 'N/A', 'N.A.', 'NA', 'TBD', 'none', '0']) {
      expect(rowKey({ notice_id: 'n-1', solicitation_number: sol })?.procurement).toBe('N1');
    }
    expect(rowKey({ notice_id: 'n-1', solicitation_number: 'W912-26-R-0001' })?.procurement).toBe('W91226R0001');
  });

  it('a notice listed twice in one horizon is one row (Neon on #3539)', () => {
    const p = { horizons: { open_now: { status: 'grounded', items: [{ notice_id: 'x-1' }, { notice_id: 'x-1' }] } } };
    expect(recordKeys('find_opportunities', p).rows).toHaveLength(1);
  });

  it('a contract row is its PIID; the incumbent UEI is never a record', () => {
    const back = r.rows.filter((x) => x.horizon === 'coming_back').map((x) => x.key);
    expect(back).toEqual(['6982AF26P000022', '6982AF24C000016']);
    expect(r.rows.some((x) => x.key === 'ZCCVJNG4D9R3')).toBe(false);
  });

  it('an unavailable horizon is unknown, not zero, and rows elsewhere do not fill it', () => {
    expect(r.unknown).toEqual(['coming_soon']);
    expect(countByHorizon(r).coming_soon).toBeNull();
  });

  it('accepts the JSON text a trace stores, and unparseable (cut) text is unknown', () => {
    expect(recordKeys('find_opportunities', JSON.stringify(LIVE_FIND)).rows).toHaveLength(r.rows.length);
    expect(recordKeys('find_opportunities', JSON.stringify(LIVE_FIND).slice(0, 4000))).toEqual({ rows: [], answered: [], unknown: ['payload'] });
  });

  it('a dropped filter (result_state filter_not_applied) makes every horizon unknown, rows kept (Codex on #3539)', () => {
    const r = recordKeys('find_opportunities', { ...LIVE_FIND, _meta: { result_state: 'filter_not_applied', degraded: false } });
    expect(countByHorizon(r)).toEqual({ open_now: null, coming_back: null, coming_soon: null });
    expect(r.rows.length).toBe(4);
  });

  it('an ignored argument (contract ignored_args) makes every horizon unknown', () => {
    const r = recordKeys('find_opportunities', { ...LIVE_FIND, _meta: { ...LIVE_FIND._meta, result_state: 'partial', ignored_args: ['states'] } });
    expect(countByHorizon(r)).toEqual({ open_now: null, coming_back: null, coming_soon: null });
  });

  it('the contract marking the payload unavailable for ONE down horizon keeps the others answered', () => {
    // runMcpTool's annotateResultContract derives result_state 'unavailable' from degraded:true (one horizon down).
    const r = recordKeys('find_opportunities', { ...LIVE_FIND, _meta: { ...LIVE_FIND._meta, result_state: 'unavailable', ignored_args: [] } });
    expect(countByHorizon(r, 'procurement')).toEqual({ open_now: 1, coming_back: 2, coming_soon: null });
  });

  it('a confirmed empty horizon counts 0, not absent (Codex on #3539)', () => {
    const empty = { horizons: { open_now: { status: 'empty', items: [] }, coming_soon: { status: 'unavailable', items: [] } } };
    expect(countByHorizon(recordKeys('find_opportunities', empty))).toEqual({ open_now: 0, coming_soon: null });
  });
});

describe('explicit availability states (Codex on #3539)', () => {
  it('forecasts for an agency without coverage are unknown, not 0', () => {
    const r = recordKeys('get_agency_forecasts', { forecasts: [], _meta: { degraded: false, coverage: 'unestablished', result_state: 'unavailable' } });
    expect(countByHorizon(r)).toEqual({ forecasts: null });
  });
  it.each(['filter_not_applied', 'not_reported', 'partial'])('get_expiring_contracts with result_state %s is unknown, not 0', (state) => {
    const r = recordKeys('get_expiring_contracts', { contracts: [], expiring_orders_in_window: [], unresolved_orders: [], _meta: { degraded: false, result_state: state } });
    expect(r.answered).toEqual([]);
    expect(countByHorizon(r).contracts).toBeNull();
  });
  it('a refused IDV search (status needs_refinement, "Not searched") is unknown, not 0', () => {
    const refused = { queried: { work: 'cyber' }, search_type: 'task_orders', contracts: [], has_next_page: false, status: 'needs_refinement', _meta: { grounded: false, degraded: false, result_state: 'none_found' } };
    expect(countByHorizon(recordKeys('search_idv_contracts', refused))).toEqual({ contracts: null });
  });
  it('an empty section with no evidence that the search ran is unknown', () => {
    expect(countByHorizon(recordKeys('search_past_contracts', { awards: [], _meta: { degraded: false } }))).toEqual({ awards: null });
  });
  it('a complete empty answer still counts 0', () => {
    expect(countByHorizon(recordKeys('get_agency_forecasts', { forecasts: [], _meta: { degraded: false, coverage: 'ok', result_state: 'none_found' } }))).toEqual({ forecasts: 0 });
  });
});

describe('search_sam_opportunities (Codex on #3539)', () => {
  // The success shape of searchSam() in src/lib/chat/tier1-tools.ts, as annotated by the result contract.
  it('reads the notices under items', () => {
    const r = recordKeys('search_sam_opportunities', {
      ok: true, count: 1, has_more: false, offset: 0, limit: 25,
      items: [{ notice_id: 'abc-123', title: 'Cyber support', solicitation: 'W912-26-R-0001' }],
      _meta: { result_state: 'results', ignored_args: [] },
    });
    expect(r.rows.map((x) => x.key)).toEqual(['ABC123']);
    expect(countByHorizon(r)).toEqual({ items: 1 });
  });

  it('reposts of one solicitation (field `solicitation`) are one procurement; a notice with no id keys on it (Codex on #3539)', () => {
    const r = recordKeys('search_sam_opportunities', {
      ok: true, count: 3,
      items: [
        { notice_id: 'n-1', solicitation: 'W912-26-R-0001' },
        { notice_id: 'n-2', solicitation: 'W912-26-R-0001' },
        { notice_id: null, solicitation: 'FA8650-27-R-0002' },
      ],
      _meta: { result_state: 'results', ignored_args: [] },
    });
    expect(countByHorizon(r, 'key')).toEqual({ items: 3 });
    expect(countByHorizon(r, 'procurement')).toEqual({ items: 2 });
    expect(r.rows[2].key).toBe('FA865027R0002');
  });
});

describe('get_agency_forecasts', () => {
  it('partial coverage (a requested publisher has no forecasts) is unknown, not 0 (Neon on #3539)', () => {
    const r = recordKeys('get_agency_forecasts', { forecasts: [], _meta: { grounded: false, degraded: false, count: 0, coverage: 'partial', coverage_gaps: [{ requested: 'DLA', reason: 'publisher_without_forecasts' }], result_state: 'none_found', ignored_args: [] } });
    expect(countByHorizon(r)).toEqual({ forecasts: null });
  });

  it('one listing ingested twice (GW-L:FHWA-2026-167 and FHWA_2026_167) is one procurement, two rows', () => {
    const r = recordKeys('get_agency_forecasts', {
      forecasts: [
        { id: 'a1', external_id: 'GW-L:FHWA-2026-167', agency: 'DOT' },
        { id: 'b2', external_id: 'FHWA_2026_167', agency: 'DOT' },
        { id: 'c3', external_id: null, agency: 'DOT' },
      ],
      _meta: { result_state: 'results', ignored_args: [] },
    });
    expect(countByHorizon(r, 'key')).toEqual({ forecasts: 3 });
    expect(countByHorizon(r, 'procurement')).toEqual({ forecasts: 2 });
  });
});

describe('errors and dropped arguments on raw tool output (Neon on #3539)', () => {
  it('a SAM outage ({ ok: false, error }) annotated none_found is unknown, not 0', () => {
    const r = recordKeys('search_sam_opportunities', { ok: false, error: 'sam_unavailable', count: 0, items: [], _meta: { result_state: 'none_found', ignored_args: [] } });
    expect(countByHorizon(r)).toEqual({ items: null });
  });
  it('non-empty ignored_args with no result_state yet makes every section unknown', () => {
    const r = recordKeys('get_expiring_contracts', {
      contracts: [{ piid: 'W91QUZ24C0001' }], expiring_orders_in_window: [], unresolved_orders: [],
      _meta: { grounded: true, degraded: false, ignored_args: [{ arg: 'state', value: 'Narnia', reason: 'invalid_value' }] },
    });
    expect(countByHorizon(r)).toEqual({ contracts: null, expiring_orders_in_window: null, unresolved_orders: null });
    expect(r.rows).toHaveLength(1);
  });
  it('find_opportunities open_now that timed out and re-ran over fewer columns (narrowed_search) is unknown', () => {
    const r = recordKeys('find_opportunities', { horizons: { open_now: { status: 'empty', items: [], narrowed_search: { searched_columns: ['title'], skipped_columns: ['description', 'statement_of_work'], reason: 'statement_timeout' } } }, _meta: { grounded: false, degraded: false } });
    expect(countByHorizon(r)).toEqual({ open_now: null });
  });
});

describe('search_idv_contracts', () => {
  it('a scoped search whose parent has orders but none match (zero_matching_orders) is a verified 0; no_parent_orders is unknown (Codex on #3539)', () => {
    const zero = recordKeys('search_idv_contracts', { status: 'zero_matching_orders', contracts: [], _meta: { result_state: 'none_found', ignored_args: [] } });
    expect(countByHorizon(zero)).toEqual({ contracts: 0 });
    const noParent = recordKeys('search_idv_contracts', { status: 'no_parent_orders', contracts: [], _meta: { result_state: 'none_found', ignored_args: [] } });
    expect(countByHorizon(noParent)).toEqual({ contracts: null });
  });
  it('a scoped task order keys on awardId, else contractId', () => {
    const r = recordKeys('search_idv_contracts', {
      contracts: [{ awardId: '47QTCA-25-F-0001', contractId: 'CONT_AWD_47QTCA25F0001_4732' }, { contractId: 'CONT_AWD_47QTCA25F0002_4732_47QRAA_X' }],
      _meta: { result_state: 'results', ignored_args: [] },
    });
    expect(r.rows.map((x) => x.key)).toEqual(['47QTCA25F0001', '47QTCA25F0002']);
  });
});

describe('named row arrays match the tools that produce them (twin drift)', () => {
  // A named array disables fallback discovery, so a key the producer never writes silently drops every row.
  const PRODUCERS: Record<string, [string, string]> = {
    search_sam_opportunities: ['src/lib/chat/tier1-tools.ts', 'items'],
    get_agency_forecasts: ['src/mcp/tools/forecasts.ts', 'forecasts'],
    search_idv_contracts: ['src/mcp/tools/idv-contracts.ts', 'contracts'],
    get_expiring_contracts: ['src/mcp/tools/expiring-contracts.ts', 'expiring_orders_in_window'],
    search_past_contracts: ['src/mcp/tools/past-contracts.ts', 'awards'],
  };
  it.each(Object.entries(PRODUCERS))('%s writes %s', (tool, [file, key]) => {
    expect(ROW_ARRAYS[tool]).toContain(key);
    expect(readFileSync(join(process.cwd(), file), 'utf8')).toMatch(new RegExp(`\\b${key}\\s*[:,]`));
  });
  it('every named tool has a producer check', () => {
    expect(Object.keys(ROW_ARRAYS).sort()).toEqual(Object.keys(PRODUCERS).sort());
  });
});

describe('get_expiring_contracts', () => {
  it('an order-only answer returns its orders, each once; vehicle rollups are not records (Codex on #3539)', () => {
    const order = { piid: 'FA850126F0047', contract_id: 'CONT_AWD_FA850126F0047_9700_FA850124D0005_9700', incumbent_uei: 'SMNWM6HN79X5', parent_vehicle_piid: 'FA850124D0005' };
    const orphan = { piid: 'W91YTZ24F0101', contract_id: 'CONT_AWD_W91YTZ24F0101_9700_UNKNOWN_9700', parent_vehicle: 'UNKNOWN' };
    const r = recordKeys('get_expiring_contracts', {
      contracts: [], vehicles: [{ vehicle_piid: 'FA850124D0005', orders: [order] }],
      unresolved_orders: [orphan], expiring_orders_in_window: [order, orphan], _meta: { grounded: true, degraded: false },
    });
    expect([...distinctKeys(r)].sort()).toEqual(['FA850126F0047', 'W91YTZ24F0101']);
    // Each section counts its own rows: the orphan is in both sections, so neither reads 0 (Neon on #3539).
    expect(countByHorizon(r)).toEqual({ contracts: 0, unresolved_orders: 1, expiring_orders_in_window: 2 });
  });
});

describe('search_past_contracts (real tool output)', () => {
  it('counts search rows only: a task order once, never its parent PIID, UEI or nested successor candidates', async () => {
    searchMock.mockResolvedValue({
      awards: [
        row('W91YTZ24P0018', 'CONT_AWD_W91YTZ24P0018_9700_-NONE-_-NONE-', 'SMJKRNM9NVH5'),
        row('FA850126F0047', 'CONT_AWD_FA850126F0047_9700_FA850124D0005_9700', 'SMNWM6HN79X5'),
      ],
      total: 2, degraded: false, requestsFired: 1, stateScope: 'pop', textFilters: {},
    });
    detailMock.mockResolvedValue({
      status: 'expired', days_until_end: -30, status_basis: { end_date_used: '2026-07-31' },
      successor: { state: 'candidates', candidates: [{ awardId: 'W91YTZ26P0044', generatedId: 'CONT_AWD_W91YTZ26P0044_9700_-NONE-_-NONE-' }] },
    });
    const out = await searchPastContracts({ piid_prefix: 'W91YTZ', include_status: true });
    expect(out.status_checks?.length).toBeGreaterThan(0);

    const r = recordKeys('search_past_contracts', JSON.parse(JSON.stringify(out)));
    expect(r.rows.map((x) => x.key)).toEqual(['W91YTZ24P0018', 'FA850126F0047']);
    const keys = new Set(r.rows.map((x) => x.key));
    for (const notARow of ['FA850124D0005', 'SMJKRNM9NVH5', 'SMNWM6HN79X5', 'W91YTZ26P0044']) expect(keys.has(notARow)).toBe(false);
  });
});

describe('get_award_detail', () => {
  it('the inspected award only: not parent_award, not successor candidates', () => {
    const r = recordKeys('get_award_detail', {
      award: { awardId: 'FA850126F0047', generatedId: 'CONT_AWD_FA850126F0047_9700_FA850124D0005_9700', recipientUei: 'SMNWM6HN79X5', parentIdvPiid: 'FA850124D0005' },
      parent_award: { status: 'found', id: 'CONT_IDV_FA850124D0005_9700', piid: 'FA850124D0005' },
      successor: { state: 'candidates', candidates: [{ awardId: 'FA850127F0001', generatedId: 'CONT_AWD_FA850127F0001_9700_FA850124D0005_9700' }] },
      _meta: { grounded: true, degraded: false },
    });
    expect(r.rows.map((x) => x.key)).toEqual(['FA850126F0047']);
  });

  it('a found award with a dropped argument (result_state partial) keeps the row but its count is unknown (Codex on #3539)', () => {
    const r = recordKeys('get_award_detail', { award: { piid: 'W91QUZ-24-C-0001' }, _meta: { result_state: 'partial', ignored_args: ['fy'] } });
    expect(r.rows.map((x) => x.key)).toEqual(['W91QUZ24C0001']);
    expect(countByHorizon(r)).toEqual({ award: null });
  });

  it('a missing award during an outage is unknown, not "no record"', () => {
    expect(recordKeys('get_award_detail', { award: null, _meta: { degraded: true } }).unknown).toEqual(['award']);
    expect(recordKeys('get_award_detail', { award: null, _meta: { degraded: false, result_state: 'none_found', ignored_args: [] } })).toEqual({ rows: [], answered: ['award'], unknown: [] });
  });

  it('an unsearched lookup ({} or award null with no none_found evidence) is unknown, not 0 (Neon on #3539)', () => {
    expect(countByHorizon(recordKeys('get_award_detail', {}))).toEqual({ award: null });
    expect(countByHorizon(recordKeys('get_award_detail', { queried: {}, award: null, _meta: { grounded: false, degraded: false, resolved_id: null } }))).toEqual({ award: null });
  });

  it('an announced award stands in for a missing record; an unavailable announcement check is unknown (Codex on #3539)', () => {
    const announced = recordKeys('get_award_detail', { award: null, announced_award: { contract_number: 'N00024-27-C-5100' }, _meta: { degraded: false, announced_award_check: 'found', result_state: 'results' } });
    expect(announced.rows.map((x) => x.key)).toEqual(['N0002427C5100']);
    expect(recordKeys('get_award_detail', { award: null, _meta: { degraded: false, announced_award_check: 'unavailable', result_state: 'unavailable' } }).unknown).toEqual(['award']);
  });
});

describe('normalizeRecordId / rowKey', () => {
  it('hyphenated, compact and generated forms of one contract agree', () => {
    expect(normalizeRecordId('PANMCC-27-P-0000061064')).toBe(normalizeRecordId('PANMCC27P0000061064'));
    expect(normalizeRecordId('CONT_AWD_6982AF26P000022_6925_-NONE-_-NONE-')).toBe('6982AF26P000022');
    expect(normalizeRecordId('CONT_IDV_FA850124D0005_9700')).toBe('FA850124D0005');
  });
  it('a row with only a UEI has no identity', () => {
    expect(rowKey({ recipientUei: 'SMJKRNM9NVH5', incumbent_uei: 'ZCCVJNG4D9R3' })).toBeNull();
  });
});
