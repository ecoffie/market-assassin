/** Report lint on the two wrong conclusions of the 2026-12-20 action-plan reports (known-traps.md T9). */
import { describe, expect, it } from 'vitest';
import { lintReport, SHARE_ALIASES, type ReportData } from './report-lint';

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
  // 2026-12-20 decision line, verbatim from the project record: "gap = SEARCH" while ranking (retrieved, not used)
  // was the largest share.
  gapEqualsSearch: 'Decision: judgment switch stays OFF; gap = SEARCH; unseen 12 HOLD.',
  // The same claim as it was paraphrased in the thread.
  gapIsSearch: 'The gap is search.',
};
const shouldFire: Array<[string, string]> = [
  [motivating.tampa, 'never-found-contradicted'],
  [motivating.gapIsSearch, 'main-gap-not-largest'],
  [motivating.gapEqualsSearch, 'main-gap-not-largest'],
  ['Haiku did not find the Tampa VA contract 36C24823P0010.', 'never-found-contradicted'],
  ["Haiku didn't retrieve 36C24823P0010.", 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 in every run.', 'never-found-contradicted'],
  ['36C24823P0010 was not found by Haiku.', 'never-found-contradicted'],
  ['80SSC027K0001 was found and 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n\n- 36C24823P0010', 'never-found-contradicted'],
  ['## Never retrieved by Haiku\n- 36C24823P0010', 'never-found-contradicted'],
  ['The gap is search, and retrieved records were fine.', 'main-gap-not-largest'],
  ['The main gap is search arguments (32%), while retrieved-but-unused is 42%.', 'main-gap-not-largest'],
  ['Haiku never found 99XYZ12345ABC.', 'never-found-unverified'],
  ['36C24823P0010 was not retrieved in any run.', 'never-found-contradicted'],
  ['No run retrieved 36C24823P0010.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n- 36C24823P0010\n- 80SSC027K0001', 'never-found-contradicted'],
  ['80SSC027K0001 was found, but 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
  ['The main gap is search, not retrieval.', 'main-gap-not-largest'],
  ['The biggest problem is search arguments.', 'main-gap-not-largest'],
  ['Not ranking but leads are the main cause.', 'main-gap-not-largest'],
  ['## The main gap is search', 'main-gap-not-largest'],
  ['## Haiku never found 36C24823P0010', 'never-found-contradicted'],
  ['Haiku never found 36C24823P0010:', 'never-found-contradicted'],
  ['The main gap is', 'main-gap-unchecked'],
  ['Haiku never found\n36C24823P0010.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n- the Tampa VA order\n  36C24823P0010', 'never-found-contradicted'],
  ['Haiku never found 36C24823P0010 in r1.\nThese runs:\n- r1', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 in its searches.', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010, per the summary table.', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 (see answers.md).', 'never-found-contradicted'],
  ['- Never retrieved in any run:\n  - 36C24823P0010', 'never-found-contradicted'],
  ['Retrieved:\n- 80SSC027K0001\nNever retrieved in any run:\n- 36C24823P0010', 'never-found-contradicted'],
  ['The main gap is\nsearch.', 'main-gap-not-largest'],
  ['The main gap is\n\nsearch arguments.', 'main-gap-unchecked'],
  ['Haiku missed 36C24823P0010 in the summary table.', 'never-found-contradicted'],
  ['- 80SSC027K0001 was found. 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
];
const shouldNotFire: string[] = [
  '36C24823P0010 was retrieved in r1 and 80SSC027K0001 was never retrieved.',
  'Gap = retrieved records not used.',
  '80SSC027K0001 was never retrieved in any run.',
  '36C24823P0010 was retrieved in r1, while 80SSC027K0001 was never retrieved.',
  'The main gap is NOT search arguments.',
  "The main gap isn't search.",
  'The main gap is retrieved records that were not used.',
  'Search was used in every run; the gap is unclear.',
  'Never retrieved in any run:\n- 80SSC027K0001',
  '## Main gap\n- retrieved records not used',
  'Haiku retrieved 36C24823P0010 but missed it in the final answer.',
  '36C24823P0010 was not missed.',
  '36C24823P0010 wasn’t missed.',
  '36C24823P0010 was not  missed.',
  'Retrieved in some run:\n- 36C24823P0010\nNever retrieved in any run:\n- 80SSC027K0001',
  '| 36C24823P0010 | retrieved |\n| 80SSC027K0001 | never retrieved |',
  '36C24823P0010 was retrieved in r1\n80SSC027K0001 was never retrieved in any run',
  'Never retrieved in any run:\n- 80SSC027K0001\nOverall 36C24823P0010 was used.',
  '- 36C24823P0010 was retrieved in r1. 80SSC027K0001 was never retrieved.',
  '- The main gap is unclear. Search arguments were fine.',
  'Haiku never found\n## Retrieved\n- 36C24823P0010',
  '- Records never retrieved in any run are listed below\n  | id | fate |\n  | 36C24823P0010 | retrieved |',
  'Haiku retrieved\n36C24823P0010 in r1.',
  '36C24823P0010 was retrieved in r1. 80SSC027K0001 was never retrieved in these runs:\n- see table',
  'Main gap:\n\n- retrieved records not used',
];

describe('lintReport R1 fixtures (motivating, shouldFire, shouldNotFire)', () => {
  for (const [text, rule] of shouldFire) {
    // Exactly once: a claim is never reported twice (break-it pass on #3547).
    it(`fires ${rule}: ${JSON.stringify(text)}`, () => expect(rules(`${text}\n${footer}`).filter((r) => r === rule)).toHaveLength(1));
  }
  for (const text of shouldNotFire) {
    it(`stays quiet: ${JSON.stringify(text)}`, () => expect(rules(`${text}\n${footer}`)).toEqual([]));
  }
  it('the motivating cases are the real ones, verbatim', () => {
    expect(Object.values(motivating)).toHaveLength(3);
  });
  it('a main-cause claim with no share table is unchecked, not passed (break-it pass on #3547)', () => {
    expect(lintReport(`${motivating.gapIsSearch}\n${footer}`, { records: [] }).map((x) => x.rule)).toEqual(['main-gap-unchecked']);
  });
  it('checks the motivating claim against the table coverage-diff --json emits (Codex on #3547)', () => {
    // Shares as coverage-diff writes them; ranking (retrieved, not used) is the largest.
    const cd: ReportData = { records: [], shares: { retrieved_not_used: 117, never_retrieved: 89, unknown_truncated: 0 }, aliases: SHARE_ALIASES };
    const lint = (t: string, d: ReportData) => lintReport(`${t}\n${footer}`, d).map((x) => x.rule);
    expect(lint(motivating.gapEqualsSearch, cd)).toEqual(['main-gap-not-largest']);
    expect(lint(motivating.gapIsSearch, cd)).toEqual(['main-gap-not-largest']);
    expect(lint('The main gap is ranking.', cd)).toEqual([]);
    expect(lint('Gap = evidence retention.', cd)).toEqual([]);
    expect(lint('The main gap is unclear.', cd)).toEqual([]);
    // Without the alias table the claim names no label: unchecked, never passed.
    const bare: ReportData = { records: cd.records, shares: cd.shares };
    expect(lint(motivating.gapEqualsSearch, bare)).toEqual(['main-gap-unchecked']);
    // A cause the table has no word for is unchecked too.
    expect(lint('The main gap is judgment.', cd)).toEqual(['main-gap-unchecked']);
  });
  // Break-it pass on #3547: set-asides, denials with "but", and a generic word from another label must not hide the claim.
  const cdFire = ['The main gap, by count, is search.', 'The biggest problem (89 records) is search.', 'The main gap is not ranking but search.',
    'Gap = SEARCH for the right evidence.', 'The main gap is, by far, search.', 'The main gap is search: records never reached the answer.', 'The main gap, at 89 records, is search.'];
  const cdQuiet = ['The biggest issue with the Tampa contract was pricing.', 'The main reason the VA order matters is its size.',
    'Coverage gap: see table.', 'The main gap is not search.', 'The main gap is still unclear.'];
  for (const t of cdFire) {
    it(`coverage-diff table fires main-gap-not-largest: ${JSON.stringify(t)}`, () => {
      const cd: ReportData = { records: [], shares: { retrieved_not_used: 117, never_retrieved: 89, unknown_truncated: 0 }, aliases: SHARE_ALIASES };
      expect(lintReport(`${t}\n${footer}`, cd).map((x) => x.rule)).toEqual(['main-gap-not-largest']);
    });
  }
  for (const t of cdQuiet) {
    it(`coverage-diff table stays quiet: ${JSON.stringify(t)}`, () => {
      const cd: ReportData = { records: [], shares: { retrieved_not_used: 117, never_retrieved: 89, unknown_truncated: 0 }, aliases: SHARE_ALIASES };
      expect(lintReport(`${t}\n${footer}`, cd).map((x) => x.rule)).toEqual([]);
    });
  }
  // Neon on #3547 (FAIL at 93c6234): head words that say nothing, "truncated", the before-fallback, empty tables.
  const cd2: ReportData = { records: [{ id: '36C24823P0010', fate: 'retrieved_not_used' }], shares: { never_retrieved: 117, retrieved_not_used: 89, unknown_truncated: 3 }, aliases: SHARE_ALIASES };
  const neon = (t: string, d: ReportData = cd2) => lintReport(`${t}\n${footer}`, d).map((x) => x.rule);
  it('"never" / "unknown" alone do not name never_retrieved / unknown_truncated; the phrase and aliases do', () => {
    expect(neon('The main gap is never using retrieved records.')).toEqual(['main-gap-not-largest']);
    expect(neon('The main gap is unknown.')).toEqual([]);
    expect(neon('The main gap is never retrieved records.')).toEqual([]);
    expect(neon('The main gap is truncated traces.')).toEqual(['main-gap-not-largest']);
  });
  it('the cause before the phrase is read only when nothing follows it', () => {
    expect(neon('Across all ranking runs the main gap is judgment.')).toEqual(['main-gap-unchecked']);
    expect(neon('Across all search runs the main gap is unclear.')).toEqual([]);
    expect(neon('Not ranking but search is the main gap.')).toEqual([]);
  });
  it('no table, an all-zero table, and exemptions with no table', () => {
    expect(neon('The main gap is unclear.', { records: [] })).toEqual([]);
    expect(neon('The main gap is search.', { records: [], shares: { never_retrieved: 0, retrieved_not_used: 0 }, aliases: SHARE_ALIASES })).toEqual(['main-gap-unchecked']);
    // A custom alias is text, not a regex.
    expect(neon('The main gap is a.b.', { records: [], shares: { x: 5, y: 9 }, aliases: { x: ['a.b'] } })).toEqual(['main-gap-not-largest']);
    expect(neon('The main gap is axb.', { records: [], shares: { x: 5, y: 9 }, aliases: { x: ['a.b'] } })).toEqual(['main-gap-unchecked']);
  });
  it('"was not retrieved" with no "in/by/across" is a never-found claim', () => {
    expect(neon('36C24823P0010 was not retrieved.')).toEqual(['never-found-contradicted']);
  });
  it('break-it pass on #3547 (after Neon): unknown + cause, subject before a copula, answer omissions', () => {
    expect(neon('The main gap is unknown truncated results.')).toEqual(['main-gap-not-largest']);
    expect(neon('Ranking is the main reason for most misses.')).toEqual(['main-gap-not-largest']);
    expect(neon('Ranking is the biggest problem in this benchmark.')).toEqual(['main-gap-not-largest']);
    expect(neon('Search is the main gap in 9 of 12 questions.')).toEqual([]);
    expect(neon('36C24823P0010 was retrieved but was not returned in the final answer.')).toEqual([]);
    expect(neon('36C24823P0010 was not surfaced in the answer.')).toEqual([]);
    expect(neon('36C24823P0010 was not retrieved in any run.')).toEqual(['never-found-contradicted']);
  });
  it('every main-cause phrase in a sentence is checked: a denial does not hide a later claim (Codex on #3547)', () => {
    const cd: ReportData = { records: [], shares: { retrieved_not_used: 117, never_retrieved: 89, unknown_truncated: 0 }, aliases: SHARE_ALIASES };
    expect(lintReport(`The main gap is not truncated traces; the main gap is search.\n${footer}`, cd).map((x) => x.rule)).toEqual(['main-gap-not-largest']);
    expect(lintReport(`The main gap is not search; the main gap is ranking.\n${footer}`, cd).map((x) => x.rule)).toEqual([]);
  });
});
