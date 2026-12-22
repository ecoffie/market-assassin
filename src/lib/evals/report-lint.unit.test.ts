/** Report lint on the wrong "never found" claim of the 2026-12-21 action-plan summary (known-traps.md T9). */
import { describe, expect, it } from 'vitest';
import { lintReport, type ReportData } from './report-lint';

const data: ReportData = {
  records: [
    { id: '36C24823P0010', fate: 'retrieved_not_used' },
    { id: '80SSC027K0001', fate: 'never_retrieved' },
    { id: 'W9126G27RA009', fate: 'unknown_truncated' },
  ],
};
const footer = 'Excluded 6 company ids and 2 dates. 2 tool failures do not justify rebuilding the search tools.';
const rules = (s: string) => lintReport(s, data).map((i) => i.rule);

describe('lintReport', () => {
  it('flags "never found" for a record a run retrieved (Tampa VA), and for one a cut result hides', () => {
    expect(rules(`Haiku never found the Tampa VA order 36C24823P0010. ${footer}`)).toEqual(['never-found-contradicted']);
    expect(rules(`W9126G27RA009 was never retrieved. ${footer}`)).toEqual(['never-found-unknown']);
    expect(rules(`80SSC027K0001 was never retrieved in any run. ${footer}`)).toEqual([]);
  });

  it('requires an exclusions line with a number and a "not worth building" line', () => {
    expect(rules('Haiku used 49 records.')).toEqual(['missing-exclusions', 'missing-not-worth-building']);
    expect(rules('Excluded: 6 UEIs. This does not justify a new tool.')).toEqual([]);
  });
  it('a record a run USED is contradicted too; curly apostrophes count (Neon on #3547)', () => {
    const used = lintReport(`36C24823P0010 was never found. ${footer}`, { records: [{ id: '36C24823P0010', fate: 'used' }] });
    expect(used.map((x) => x.rule)).toEqual(['never-found-contradicted']);
    expect(used[0].message).toContain('a run used it');
    expect(rules('Excluded 6 company ids. 2 tool failures don’t justify rebuilding the search tools.')).toEqual([]);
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
 * The real claim that prompted this lint, verbatim, then paraphrases, negations, two records in one sentence and
 * multi-line lists.
 */
const motivating = {
  // 2026-12-21 summary: Tampa VA reported never found though run r1 retrieved it.
  tampa: 'Haiku never found the Tampa VA janitorial contract 36C24823P0010.',
};
const shouldFire: Array<[string, string]> = [
  [motivating.tampa, 'never-found-contradicted'],
  ['Haiku did not find the Tampa VA contract 36C24823P0010.', 'never-found-contradicted'],
  ["Haiku didn't retrieve 36C24823P0010.", 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 in every run.', 'never-found-contradicted'],
  ['36C24823P0010 was not found by Haiku.', 'never-found-contradicted'],
  ['80SSC027K0001 was found and 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n\n- 36C24823P0010', 'never-found-contradicted'],
  ['## Never retrieved by Haiku\n- 36C24823P0010', 'never-found-contradicted'],
  ['Haiku never found 99XYZ12345ABC.', 'never-found-unverified'],
  ['36C24823P0010 was not retrieved in any run.', 'never-found-contradicted'],
  ['No run retrieved 36C24823P0010.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n- 36C24823P0010\n- 80SSC027K0001', 'never-found-contradicted'],
  ['80SSC027K0001 was found, but 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
  ['## Haiku never found 36C24823P0010', 'never-found-contradicted'],
  ['Haiku never found 36C24823P0010:', 'never-found-contradicted'],
  ['Haiku never found\n36C24823P0010.', 'never-found-contradicted'],
  ['Never retrieved in any run:\n- the Tampa VA order\n  36C24823P0010', 'never-found-contradicted'],
  ['Haiku never found 36C24823P0010 in r1.\nThese runs:\n- r1', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 in its searches.', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010, per the summary table.', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 (see answers.md).', 'never-found-contradicted'],
  ['- Never retrieved in any run:\n  - 36C24823P0010', 'never-found-contradicted'],
  ['Retrieved:\n- 80SSC027K0001\nNever retrieved in any run:\n- 36C24823P0010', 'never-found-contradicted'],
  ['Haiku missed 36C24823P0010 in the summary table.', 'never-found-contradicted'],
  ['- 80SSC027K0001 was found. 36C24823P0010 was never retrieved.', 'never-found-contradicted'],
];
const shouldNotFire: string[] = [
  '36C24823P0010 was retrieved in r1 and 80SSC027K0001 was never retrieved.',
  '80SSC027K0001 was never retrieved in any run.',
  '36C24823P0010 was retrieved in r1, while 80SSC027K0001 was never retrieved.',
  'Never retrieved in any run:\n- 80SSC027K0001',
  'Haiku retrieved 36C24823P0010 but missed it in the final answer.',
  '36C24823P0010 was not missed.',
  '36C24823P0010 wasn’t missed.',
  '36C24823P0010 was not  missed.',
  'Retrieved in some run:\n- 36C24823P0010\nNever retrieved in any run:\n- 80SSC027K0001',
  '| 36C24823P0010 | retrieved |\n| 80SSC027K0001 | never retrieved |',
  '36C24823P0010 was retrieved in r1\n80SSC027K0001 was never retrieved in any run',
  'Never retrieved in any run:\n- 80SSC027K0001\nOverall 36C24823P0010 was used.',
  '- 36C24823P0010 was retrieved in r1. 80SSC027K0001 was never retrieved.',
  'Haiku never found\n## Retrieved\n- 36C24823P0010',
  '- Records never retrieved in any run are listed below\n  | id | fate |\n  | 36C24823P0010 | retrieved |',
  'Haiku retrieved\n36C24823P0010 in r1.',
  '36C24823P0010 was retrieved in r1. 80SSC027K0001 was never retrieved in these runs:\n- see table',
];

describe('lintReport fixtures (motivating, shouldFire, shouldNotFire)', () => {
  for (const [text, rule] of shouldFire) {
    // Exactly once: a claim is never reported twice (break-it pass on #3547).
    it(`fires ${rule}: ${JSON.stringify(text)}`, () => expect(rules(`${text}\n${footer}`).filter((r) => r === rule)).toHaveLength(1));
  }
  for (const text of shouldNotFire) {
    it(`stays quiet: ${JSON.stringify(text)}`, () => expect(rules(`${text}\n${footer}`)).toEqual([]));
  }
  it('the motivating cases are the real ones, verbatim', () => {
    expect(Object.values(motivating)).toHaveLength(1);
  });
  const neon = (t: string) => lintReport(`${t}\n${footer}`, { records: [{ id: '36C24823P0010', fate: 'retrieved_not_used' }] }).map((x) => x.rule);
  it('"was not retrieved" with no "in/by/across" is a never-found claim', () => {
    expect(neon('36C24823P0010 was not retrieved.')).toEqual(['never-found-contradicted']);
  });
  it('answer omissions are not retrieval claims (break-it pass on #3547)', () => {
    expect(neon('36C24823P0010 was retrieved but was not returned in the final answer.')).toEqual([]);
    expect(neon('36C24823P0010 was not surfaced in the answer.')).toEqual([]);
    expect(neon('Haiku retrieved 36C24823P0010 but did not return it in the final answer.')).toEqual([]);
    expect(neon('Haiku did not return 36C24823P0010 in any run.')).toEqual(['never-found-contradicted']);
    expect(neon('36C24823P0010 was not retrieved in any run.')).toEqual(['never-found-contradicted']);
  });
  it('a record given as a raw USAspending key matches the PIID the report names (Neon on #3547 at d9e01fa)', () => {
    const r = lintReport(`36C24823P0010 was never found. ${footer}`, { records: [{ id: 'CONT_AWD_36C24823P0010_3600_-NONE-_-NONE-', fate: 'retrieved_not_used' }] });
    expect(r.map((x) => x.rule)).toEqual(['never-found-contradicted']);
  });
});
