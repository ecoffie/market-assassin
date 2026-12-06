/**
 * get_contractor_award_history never reports a failed or missing lookup as 0 awards / $0 (CLAUDE.md rule 5; audit
 * 2026-11-29). No loaded history = UNKNOWN (null). A loaded history with zero awards is a real 0.
 */
import { describe, it, expect } from 'vitest';
import { metaCounts } from './contractor-award-history';

describe('metaCounts', () => {
  it('no history (failed lookup, ambiguous, malformed) is null, never 0', () => {
    expect(metaCounts(null)).toEqual({ award_count: null, total_obligations: null });
    expect(metaCounts(undefined)).toEqual({ award_count: null, total_obligations: null });
    expect(metaCounts({ summary: null })).toEqual({ award_count: null, total_obligations: null });
  });
  it('a loaded history keeps its own numbers, including a real zero', () => {
    expect(metaCounts({ summary: { awardCount: 35, totalObligations: 23_350_000 } })).toEqual({ award_count: 35, total_obligations: 23_350_000 });
    expect(metaCounts({ summary: { awardCount: 0, totalObligations: 0 } })).toEqual({ award_count: 0, total_obligations: 0 });
  });
  it('a missing field inside a loaded history is null, not 0', () => {
    expect(metaCounts({ summary: { awardCount: 4 } })).toEqual({ award_count: 4, total_obligations: null });
  });
});
