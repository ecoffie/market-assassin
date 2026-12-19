/** The offline coverage diff (scripts/eval/app-arm/coverage-diff.mts): why the candidate lacks a record the reference cites. */
import { describe, expect, it } from 'vitest';
import { callLabel, idFates, recordIds } from '../../../../scripts/eval/app-arm/coverage-diff.mts';

describe('coverage diff', () => {
  it('finds record ids, not figures, dates or codes', () => {
    expect(recordIds('Order 80XYZ024FA110 ($1,200,000, 2026-01-04, NAICS 561210) and W912DY-25-R-0001'))
      .toEqual(['80XYZ024FA110', 'W912DY25R0001']);
  });
  it('sorts each reference id by why the candidate lacks it', () => {
    const f = idFates('Due Jan 4: 70ABCD27R00000001 and 70ABCD27Q00000002; past 80XYZ024FA110', 'Bid 70ABCD27R00000001', '{"notice":"70ABCD27Q00000002"}');
    expect(f).toEqual([
      { id: '70ABCD27R00000001', fate: 'in_both_answers' },
      { id: '70ABCD27Q00000002', fate: 'retrieved_not_written' },
      { id: '80XYZ024FA110', fate: 'never_retrieved' },
    ]);
  });
  it('labels a call with the arguments that steer it', () => {
    expect(callLabel({ tool: 'find_opportunities', args: { query: 'IT services', agency: 'DHS', limit: 10 }, tool_error: true }))
      .toBe('find_opportunities(query="IT services", agency="DHS") [error]');
  });
});
