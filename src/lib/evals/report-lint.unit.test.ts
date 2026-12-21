/** Report lint on the two wrong conclusions of the 2026-12-20 action-plan reports (known-traps.md T9). */
import { describe, expect, it } from 'vitest';
import { lintReport, type ReportData } from './report-lint';

const data: ReportData = {
  records: [
    { id: '36C24823P0010', fate: 'retrieved_not_used' },
    { id: '80SSC027K0001', fate: 'never_retrieved' },
    { id: 'W9126G27RA009', fate: 'unknown_truncated' },
  ],
  // Eric's split of 278 omissions.
  shares: { retrieved_not_used: 117, search_arguments: 89, leads_not_followed: 70, tool_behavior: 2 },
};
const footer = 'Excluded 6 company ids and 2 dates. 2 tool failures do not justify rebuilding the search tools.';
const rules = (s: string) => lintReport(s, data).map((i) => i.rule);

describe('lintReport', () => {
  it('flags "never found" for a record a run retrieved (Tampa VA), and for one a cut result hides', () => {
    expect(rules(`Haiku never found the Tampa VA order 36C24823P0010. ${footer}`)).toEqual(['never-found-contradicted']);
    expect(rules(`W9126G27RA009 was never retrieved. ${footer}`)).toEqual(['never-found-unknown']);
    expect(rules(`80SSC027K0001 was never retrieved in any run. ${footer}`)).toEqual([]);
  });

  it('flags "the main gap is X" when X is not the largest share ("the gap is search")', () => {
    expect(rules(`The main gap is search arguments. ${footer}`)).toEqual(['main-gap-not-largest']);
    expect(rules(`The main gap is retrieved but not used records (42%). ${footer}`)).toEqual([]);
    // Naming the largest alongside others is fine; a sentence that names no category is not judged.
    expect(rules(`The main gap: retrieved not used ahead of search arguments. ${footer}`)).toEqual([]);
    expect(rules(`The main gap is unclear. ${footer}`)).toEqual([]);
  });

  it('requires an exclusions line with a number and a "not worth building" line', () => {
    expect(rules('Haiku used 49 records.')).toEqual(['missing-exclusions', 'missing-not-worth-building']);
    expect(rules('Excluded: 6 UEIs. This does not justify a new tool.')).toEqual([]);
  });
  it('a record under several questions keeps its strongest fate, whatever the row order (Codex on #3547)', () => {
    const text = 'Tampa 36C24823P0010 was never found. Excluded 4 company ids. This does not justify building a new tool.';
    const rows = [
      { id: '36C24823P0010', fate: 'retrieved_not_used' as const },
      { id: '36C24823P0010', fate: 'never_retrieved' as const },
    ];
    for (const records of [rows, [...rows].reverse()]) {
      expect(lintReport(text, { records }).map((x) => x.rule)).toEqual(['never-found-contradicted']);
    }
  });
});
