/**
 * A recompete's end date is the CURRENT contract's end, not the re-bid date. A reader took the end date in the
 * "Coming back" / expiring-contracts output as when the work is re-solicited; the government can extend or re-solicit
 * earlier. Every surface labels it "Current period ends" with a one-line note, and never offers a re-bid estimate.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));

import { CURRENT_END_LABEL, CURRENT_END_NOTE, OPTIONS_RUN_TO_RULE } from './current-end-label';
import { expiringContracts, EXPIRING_PRESENTATION } from '@/mcp/tools/expiring-contracts';
import { buildFindPresentation, HOST_RULES_FIND_FIRST_VALUE, FIND_FIRST_VALUE_SECTIONS } from '@/lib/opportunities/find-opportunities';

// The window below is fixture data; freeze `Date` (only) so it never drifts toward "now".
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-02T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

const WINDOW = { after: '2026-12-02', through: '2028-06-02', as_of: '2026-12-02', months: 18 };
const row = {
  contract_id: 'CONT_AWD_X', piid: 'X', incumbent_name: 'Holder', awarding_agency: 'Department of Veterans Affairs',
  awarding_sub_agency: null, naics_code: '541512', period_of_performance_current_end: '2027-06-01',
  place_of_performance_state: 'VA', place_of_performance_city: 'Richmond', total_obligation: 100000,
  description: 'it support', award_kind: 'standalone_contract', parent_vehicle_piid: null, parent_vehicle_id: null,
};

beforeEach(() => {
  queryMock.mockReset();
  queryMock.mockResolvedValue({ contracts: [row], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
});

describe('the end-date label and note', () => {
  it('names the current period end and says it is not the re-bid date', () => {
    expect(CURRENT_END_LABEL).toBe('Current period ends');
    // The field is the end of the current period of performance, not of the contract (options can run later).
    expect(CURRENT_END_LABEL.toLowerCase()).not.toContain('contract');
    expect(CURRENT_END_NOTE).toMatch(/not the re-bid date/);
    expect(CURRENT_END_NOTE).toMatch(/extend/);
    expect(CURRENT_END_NOTE).toMatch(/re-solicit before it ends/);
  });
});

describe('get_expiring_contracts carries the label on a grounded result', () => {
  it('result.presentation labels period_of_performance_current_end and carries the note', async () => {
    const r = await expiringContracts({ naics: '541512' }, { vehicleLookup: async () => null });
    expect(r.contracts).toHaveLength(1);
    expect(r.presentation).toBe(EXPIRING_PRESENTATION);
    expect(r.presentation!.field_labels.period_of_performance_current_end).toBe(CURRENT_END_LABEL);
    expect(r.presentation!.current_end_note).toBe(CURRENT_END_NOTE);
    const rule = r.presentation!.host_rules.join('\n');
    expect(rule).toContain(`"${CURRENT_END_LABEL} <date>"`);
    expect(rule).toContain(CURRENT_END_NOTE);
    expect(rule).toMatch(/never estimate one/);
    expect(rule).toContain(OPTIONS_RUN_TO_RULE);
    // No re-solicitation date is invented on the row.
    expect((r.contracts[0] as { estimated_recompete_date?: unknown }).estimated_recompete_date ?? null).toBeNull();
  });
});

describe('get_expiring_contracts on an unusable filter', () => {
  it('still carries the presentation (the label and note travel with every result shape)', async () => {
    const r = await expiringContracts({ naics: 'not-a-naics' }, { vehicleLookup: async () => null });
    expect(r._meta.result_state).toBe('filter_not_applied');
    expect(r.presentation).toBe(EXPIRING_PRESENTATION);
  });
});

describe('find_opportunities Coming back presentation', () => {
  it('host_rules tell the host to show current_end as "Current period ends" with the note and the options clause', () => {
    const rules = buildFindPresentation().host_rules.join('\n');
    expect(rules).toContain(`"${CURRENT_END_LABEL} <date>"`);
    expect(rules).toContain(CURRENT_END_NOTE);
    expect(rules).toContain(OPTIONS_RUN_TO_RULE);
    expect(HOST_RULES_FIND_FIRST_VALUE.some((r) => r.startsWith('CURRENT END:'))).toBe(true);
    // Company-anchored calls keep the rule too.
    expect(buildFindPresentation(true).host_rules.join('\n')).toContain(CURRENT_END_NOTE);
  });
  it('the Coming back section says its dates are current period ends, not re-bid dates', () => {
    expect(FIND_FIRST_VALUE_SECTIONS.coming_back.display_title).toBe('Coming back');
    expect(FIND_FIRST_VALUE_SECTIONS.coming_back.provenance_label).toContain(`"${CURRENT_END_LABEL}", not re-bid dates`);
  });
});
