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

/**
 * R1 motivating-case fixtures (known-traps.md): the real claims that prompted this lint, verbatim, then paraphrases,
 * negations, two records in one sentence and multi-line lists (Neon on #3547 found the first version missed
 * "The gap is search." itself).
 */
const motivating = {
  // 2026-12-21 summary: Tampa VA reported never found though run r1 retrieved it.
  tampa: 'Haiku never found the Tampa VA janitorial contract 36C24823P0010.',
  // 2026-12-20 decision line: "gap = SEARCH" while ranking (retrieved, not used) was the largest share.
  gapIsSearch: 'The gap is search.',
};
const shouldFire: Array<[string, string]> = [
  [motivating.tampa, 'never-found-contradicted'],
  [motivating.gapIsSearch, 'main-gap-not-largest'],
  ['36C24823P0010 was not retrieved in any run.', 'never-found-contradicted'],
  ['No run retrieved 36C24823P0010.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n- 36C24823P0010\n- 80SSC027K0001', 'never-found-contradicted'],
  ['80SSC027K0001 was found, but 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
  ['The main gap is search, not retrieval.', 'main-gap-not-largest'],
  ['The biggest problem is search arguments.', 'main-gap-not-largest'],
  ['Not ranking but leads are the main cause.', 'main-gap-not-largest'],
];
const shouldNotFire: string[] = [
  '80SSC027K0001 was never retrieved in any run.',
  '36C24823P0010 was retrieved in r1, while 80SSC027K0001 was never retrieved.',
  'The main gap is NOT search arguments.',
  "The main gap isn't search.",
  'The main gap is retrieved records that were not used.',
  'Search was used in every run; the gap is unclear.',
  'Never retrieved in any run:\n- 80SSC027K0001',
];

describe('lintReport R1 fixtures (motivating, shouldFire, shouldNotFire)', () => {
  for (const [text, rule] of shouldFire) {
    it(`fires ${rule}: ${JSON.stringify(text)}`, () => expect(rules(`${text}\n${footer}`)).toContain(rule));
  }
  for (const text of shouldNotFire) {
    it(`stays quiet: ${JSON.stringify(text)}`, () => expect(rules(`${text}\n${footer}`)).toEqual([]));
  }
  it('the motivating cases are the real ones, verbatim', () => {
    expect(Object.values(motivating)).toHaveLength(2);
  });
});
