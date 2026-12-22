/**
 * The department boundary in SQL. buyerPredicate's PostgREST `.or()` body is translated to a WHERE clause
 * by the production translator (`opSql`, ./sql) and run on real Postgres (PGlite), so the regex the database
 * sees is the one under test, not its JS twin. Never touches a real database.
 *
 * SQL vs JS parity (one exact spelling set in both engines) is asserted three ways: the shipped department rows,
 * the four divergences Independent Review B found on PR #3624, and a seeded fuzz over parentheticals,
 * underscores, wrapper words and duplicated identity words.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { buyerPredicate, buyerMatches, resolveBuyer } from './buyer';
import live from './__fixtures__/live-department-spellings.json';
import { opSql, SqlParams, type ColumnTypes } from './sql';

const db = new PGlite();
const COLS = ['department', 'sub_tier'] as const;
const TYPES: ColumnTypes = { department: 'text', sub_tier: 'text', awarding_agency: 'text' };

type Row = [id: string, department: string | null, subTier: string | null];

const ROWS: Row[] = [
  ['transcom', 'DEPT OF DEFENSE', 'U.S. TRANSPORTATION COMMAND (USTRANSCOM)'],
  ['transcom2', 'Department of Defense', 'U.S. Transportation Command'],
  ['dodea', 'DEPT OF DEFENSE', 'DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)'],
  ['ferc', 'FEDERAL ENERGY REGULATORY COMMISSION', 'FEDERAL ENERGY REGULATORY COMMISSION'],
  ['nlrb', 'NATIONAL LABOR RELATIONS BOARD', 'NATIONAL LABOR RELATIONS BOARD'],
  ['faa', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'],
  // SAM's own spelling: Title Case "Department of …" is the Recompete column family (per-column spellings, 2026-12-22).
  ['fhwa', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL HIGHWAY ADMINISTRATION'],
  ['ed', 'EDUCATION, DEPARTMENT OF', 'EDUCATION, DEPARTMENT OF'],
  ['doe', 'ENERGY, DEPARTMENT OF', 'ENERGY, DEPARTMENT OF'],
  ['osha', 'LABOR, DEPARTMENT OF', 'OCCUPATIONAL SAFETY AND HEALTH ADMINISTRATION'],
  ['ojp', 'JUSTICE, DEPARTMENT OF', 'OFFICE OF JUSTICE PROGRAMS'],
  ['army', 'DEPT OF DEFENSE', 'DEPT OF THE ARMY'],
  ['nih', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'NATIONAL INSTITUTES OF HEALTH'],
  ['nps', 'INTERIOR, DEPARTMENT OF THE', 'NATIONAL PARK SERVICE'],
  ['dla', 'DEPT OF DEFENSE', 'DEFENSE LOGISTICS AGENCY'],
  ['usda-ohs', 'AGRICULTURE, DEPARTMENT OF', 'OFFICE OF HOMELAND SECURITY AND EMERGENCY COORDINATION'],
  ['dhs', 'HOMELAND SECURITY, DEPARTMENT OF', 'US CUSTOMS AND BORDER PROTECTION'],
  ['dhs-bare', 'HOMELAND SECURITY, DEPARTMENT OF', 'HOMELAND SECURITY, DEPARTMENT OF'],
  ['va', 'VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS HEALTH ADMINISTRATION'],
  ['usda-long', 'United States Department of Agriculture', 'FOREST SERVICE'],
  ['usda-ofc', 'DEPT OF DEFENSE', 'Office of Energy'],
  // NULL columns: SQL NULL never matches, the JS mirror treats it as empty — the two must agree.
  ['null-both', null, null],
  ['null-dept-sub-names', null, 'TRANSPORTATION, DEPARTMENT OF'],
  ['null-dept-sub-other', null, 'U.S. TRANSPORTATION COMMAND'],
  ['dept-names-null-sub', 'TRANSPORTATION, DEPARTMENT OF', null],
  ['dept-other-null-sub', 'U.S. TRANSPORTATION COMMAND', null],
];

async function load(rows: Row[]) {
  await db.exec('DROP TABLE IF EXISTS notices');
  await db.exec('CREATE TABLE notices (id text primary key, department text, sub_tier text)');
  for (const [id, d, s] of rows) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', [id, d, s]);
}

const asBuyers = (buyer: string | string[]) => (Array.isArray(buyer) ? buyer : [buyer]).map(resolveBuyer);

async function sqlIds(buyer: string | string[], cols: readonly string[] = COLS): Promise<string[]> {
  const body = buyerPredicate(asBuyers(buyer), cols);
  if (!body) return [];
  const p = new SqlParams();
  const where = opSql({ op: 'or', expr: body }, TYPES, p);
  const r = await db.query<{ id: string }>(`SELECT id FROM notices WHERE ${where} ORDER BY id`, p.values);
  return r.rows.map((x) => x.id);
}

const jsIds = (buyer: string | string[], rows: Row[], cols: readonly string[] = COLS) =>
  rows
    .filter(([, d, s]) => buyerMatches(asBuyers(buyer), cols.map((c) => (c === 'department' ? d : s)), cols))
    .map(([id]) => id)
    .sort();

beforeAll(async () => {
  await load(ROWS);
});

describe('department boundary on real Postgres', () => {
  it.each([
    ['Department of Transportation', ['dept-names-null-sub', 'faa', 'fhwa', 'null-dept-sub-names']],
    ['DOT', ['dept-names-null-sub', 'faa', 'fhwa', 'null-dept-sub-names']],
    ['Department of Education', ['ed']],
    ['Department of Energy', ['doe']],
    ['Department of Labor', ['osha']],
    ['Department of Justice', ['ojp']],
    ['Department of the Army', ['army']],
    ['Department of Health and Human Services', ['nih']],
    ['Department of the Interior', ['nps']],
    ['Defense Logistics Agency', ['dla']],
  ])('%s selects exactly its own rows, and SQL agrees with the JS twin', async (buyer, want) => {
    const got = await sqlIds(buyer);
    expect(got).toEqual([...want].sort());
    expect(got).toEqual(jsIds(buyer, ROWS));
  });

  it.each([
    ['HOMELAND SECURITY'],
    ['DHS'],
    ['Department of Homeland Security'],
  ])('%s (Map preset and MCP forms) keeps DHS and refuses the USDA Office of Homeland Security', async (buyer) => {
    const got = await sqlIds(buyer);
    expect(got).toEqual(['dhs', 'dhs-bare']);
    expect(got).toEqual(jsIds(buyer, ROWS));
  });

  it.each([
    ['VETERANS AFFAIRS', ['va']],
    ['HEALTH AND HUMAN SERVICES', ['nih']],
    ['USDA', ['usda-ohs']], // 'United States Department of Agriculture' is not a live spelling (exact matching)
  ])('%s: SQL equals JS', async (buyer, want) => {
    const got = await sqlIds(buyer);
    expect(got).toEqual(want);
    expect(got).toEqual(jsIds(buyer, ROWS));
  });

  it('"Office of <Energy>" under another parent is not the Department of Energy; an unlisted spelling is not matched', async () => {
    expect(await sqlIds('Department of Energy')).not.toContain('usda-ofc');
    // Exact spelling: "United States Department of Agriculture" is not a spelling production uses (2026-12-22).
    expect(await sqlIds('Department of Agriculture')).not.toContain('usda-long');
  });

  it('NULL department / sub_tier: a NULL column never matches, and the other column still can', async () => {
    const got = await sqlIds('Department of Transportation');
    expect(got).toContain('null-dept-sub-names');
    expect(got).toContain('dept-names-null-sub');
    expect(got).not.toContain('null-both');
    expect(got).not.toContain('null-dept-sub-other');
    expect(got).not.toContain('dept-other-null-sub');
    expect(await sqlIds('Department of Transportation', ['department'])).not.toContain('null-dept-sub-names');
    expect(await sqlIds('Department of Transportation', ['sub_tier'])).not.toContain('dept-names-null-sub');
  });
});

/**
 * The four SQL-vs-JS divergences of Independent Review B (PR #3624, src/lib/discovery/buyer.ts). Each case
 * asserts the ANSWER, not only agreement, so a regression that moves both twins together still fails.
 */
describe('anchored shape regex vs anchoredMatch: the four review-B divergences', () => {
  // EXACT SPELLING (2026-12-22): a department matches only the spellings production actually uses
  // (live-department-spellings.json, guarded by the live-spellings test below). These synthetic forms are not
  // among them, so each is false in BOTH engines; parity, not leniency, is what this table proves.
  const CASES: Array<[label: string, buyer: string, text: string, want: boolean]> = [
    // (a) an unclosed "(" must not swallow trailing words
    ['closed paren after the department', 'Department of Transportation', 'TRANSPORTATION, DEPARTMENT OF (DOT)', false],
    ['unclosed paren swallows COMMAND', 'Department of Transportation', 'TRANSPORTATION (COMMAND', false],
    ['unclosed paren after the department', 'Department of Transportation', 'TRANSPORTATION, DEPARTMENT OF (COMMAND', false],
    ['unclosed paren is only a separator', 'Department of Transportation', 'TRANSPORTATION, DEPT ( OF', false],
    ['identity word after an unclosed paren is still outside', 'Department of Transportation', 'DEPARTMENT OF ( TRANSPORTATION', false],
    // Name-alternation form (2026-12-22): the value must NAME the department, so a leading "(COMMAND)" is not a department value.
    ['identity word after a closed group and an unclosed paren', 'Department of Transportation', '(COMMAND) ( TRANSPORTATION', false],
    ['stray closing paren is a separator', 'Department of Transportation', 'TRANSPORTATION) DEPARTMENT OF', false],
    // (b) a parenthetical is invisible to the SHAPE test and visible to the "holds the word" test, in BOTH engines
    // TSA in parentheses is not the Department of Transportation (the shape form admitted it).
    ['identity words only inside parentheses', 'Department of Transportation', 'DEPARTMENT OF (TRANSPORTATION SECURITY ADMINISTRATION)', false],
    ['a foreign word inside parentheses is ignored', 'Department of Transportation', 'TRANSPORTATION (TRANSPORTATION SECURITY ADMINISTRATION)', false],
    ['multi-word identity, one word only in parentheses', 'HOMELAND SECURITY', 'HOMELAND (SECURITY)', false],
    ['multi-word identity, one word absent', 'HOMELAND SECURITY', 'HOMELAND (COMMAND)', false],
    ['multi-word identity, both outside, one repeated inside', 'HOMELAND SECURITY', 'HOMELAND SECURITY (HOMELAND SECURITY)', false],
    ['a foreign word outside parentheses still fails when the identity word is inside', 'Department of Transportation', 'COMMAND (TRANSPORTATION)', false],
    // (c) duplicate identity words in a needle
    ['duplicated needle word, exact column', 'Transportation Transportation Department', 'TRANSPORTATION, DEPARTMENT OF', true],
    // A value that repeats the name is not a department value (only the needle's repeat collapses).
    ['duplicated needle word, repeated in the column', 'Transportation Transportation Department', 'TRANSPORTATION TRANSPORTATION DEPARTMENT', false],
    ['duplicated needle word, extra agency word', 'Transportation Transportation Department', 'US TRANSPORTATION COMMAND', false],
    // (d) underscore is a word character in Postgres \m \M, JS \b and the identity words
    ['underscore glues two words', 'Department of Transportation', 'TRANSPORTATION_DEPARTMENT', false],
    ['underscore glues wrapper to identity', 'Department of Transportation', 'DEPARTMENT_OF TRANSPORTATION', false],
    ['underscore as its own token', 'Department of Transportation', 'TRANSPORTATION _ DEPARTMENT', false],
    ['trailing underscore', 'Department of Transportation', 'TRANSPORTATION_', false],
    ['underscore outside the vocabulary of a clean name', 'Department of Transportation', 'TRANSPORTATION, DEPARTMENT OF', true],
    // wrapper words: office / for are NOT wrapper words, united / states are
    ['Office of <department> is another office', 'Department of Homeland Security', 'OFFICE OF HOMELAND SECURITY', false],
    ['Office for <department> is another office', 'Department of Transportation', 'OFFICE FOR TRANSPORTATION', false],
    ['United States Department of Agriculture', 'Department of Agriculture', 'UNITED STATES DEPARTMENT OF AGRICULTURE', false],
    ['United States Mint is not Treasury', 'Department of the Treasury', 'UNITED STATES MINT', false],
  ];

  beforeAll(async () => {
    await load(CASES.map(([label, , text], i) => [`c${i}:${label}`, text, null] as Row));
  });

  it.each(CASES.map((c, i) => [i, ...c] as const))('#%i %s: "%s" / "%s" -> %s', async (i, label, buyer, text, want) => {
    const id = `c${i}:${label}`;
    const sql = (await sqlIds(buyer, ['department'])).includes(id);
    const js = buyerMatches([resolveBuyer(buyer)], [text]);
    expect({ sql, js }).toEqual({ sql: want, js: want });
  });



});

describe('SQL equals JS over a seeded corpus of parentheses, underscores and wrapper words', () => {
  const PIECES = [
    'TRANSPORTATION', 'transportation', 'HOMELAND', 'SECURITY', 'DEPARTMENT', 'DEPT', 'OF', 'THE', 'AND', 'U', 'S', 'US',
    'UNITED', 'STATES', 'U.S.', 'OFFICE', 'FOR', 'COMMAND', 'AGENCY', '(', ')', '(TRANSPORTATION)', '(COMMAND)',
    '(HOMELAND SECURITY)', 'HOMELAND SECURITY', 'SECURITY HOMELAND', '()', '_', 'TRANSPORTATION_', '_DEPARTMENT', 'OF_THE', ',', '-', '&', '/',
  ];
  const SEPS = ['', ' ', ' ', ', ', '  '];
  let seed = 20261222;
  const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  const corpus: Row[] = [];
  const seen = new Set<string>();
  while (corpus.length < 1500) {
    const n = 1 + rnd(7);
    let t = '';
    for (let i = 0; i < n; i++) t += PIECES[rnd(PIECES.length)] + (i < n - 1 ? SEPS[rnd(SEPS.length)] : '');
    if (seen.has(t)) continue;
    seen.add(t);
    corpus.push([`f${corpus.length}`, t, null]);
  }
  // Exact spelling (2026-12-22): a random corpus almost never spells a department exactly, so the live
  // spellings (and lower-cased copies, which exact matching must NOT admit) are added to exercise both outcomes.
  for (const v of [...live.sam_department, ...live.recompete_awarding_agency]) {
    for (const t of [v, v.toLowerCase()]) if (!seen.has(t)) { seen.add(t); corpus.push([`f${corpus.length}`, t, null]); }
  }

  beforeAll(async () => {
    await load(corpus);
  });

  it.each([
    ['Department of Transportation'],
    ['HOMELAND SECURITY'],
    ['Transportation Transportation Department'],
    [['Department of Transportation', 'HOMELAND SECURITY']],
    [['Department of Transportation', 'Department of Homeland Security', 'USDA']],
  ])('%s', async (buyer) => {
    const sql = await sqlIds(buyer, ['department']);
    const js = jsIds(buyer, corpus, ['department']);
    expect(sql.length, 'the corpus must exercise both outcomes').toBeGreaterThan(0);
    expect(sql.length).toBeLessThan(corpus.length);
    if (Array.isArray(buyer) && buyer.length > 1) {
      // Several departments share one in.(…) clause per column; the union must still be the OR of the parts.
      const parts = new Set(await Promise.all(buyer.map((b) => sqlIds(b, ['department']))).then((r) => r.flat()));
      for (const id of parts) expect(sql, id).toContain(id);
    }
    const diff = corpus.filter(([id]) => sql.includes(id) !== js.includes(id)).map(([id, d]) => `${id} sql=${sql.includes(id)} js=${js.includes(id)} ${JSON.stringify(d)}`);
    expect(diff).toEqual([]);
  });
});

describe('every LIVE department spelling (production, 2026-12-22) matches its own department and nothing else', () => {
  const CABINET = ['Agriculture', 'Commerce', 'Defense', 'Education', 'Energy', 'Health and Human Services', 'Homeland Security',
    'Housing and Urban Development', 'Justice', 'Labor', 'State', 'Transportation', 'Veterans Affairs', 'the Interior', 'the Treasury'];
  const name = (d: string) => d.replace(/^the /, '').toUpperCase();
  const samOf = (d: string) => live.sam_department.filter((v) => v.replace(/^DEPT OF /, '').replace(/, DEPARTMENT OF( THE)?$/, '') === name(d));
  const recOf = (d: string) => live.recompete_awarding_agency.filter((v) => v === `Department of ${d}`);

  it('the fixture holds one SAM and one Recompete spelling for each of the 15 departments', () => {
    for (const d of CABINET) expect([d, samOf(d).length, recOf(d).length]).toEqual([d, 1, 1]);
  });

  /** Recompete values live in their own table and column (USAspending Title Case). */
  async function awardIds(buyer: string): Promise<string[]> {
    const body = buyerPredicate([resolveBuyer(buyer)], ['awarding_agency']);
    if (!body) return [];
    const p = new SqlParams();
    const where = opSql({ op: 'or', expr: body }, TYPES, p);
    const r = await db.query<{ v: string }>(`SELECT awarding_agency AS v FROM awards WHERE ${where} ORDER BY 1`, p.values);
    return r.rows.map((x) => x.v);
  }

  beforeAll(async () => {
    await load(live.sam_department.map((v, i) => [`sam${i}`, v, null] as Row));
    await db.exec('DROP TABLE IF EXISTS awards');
    await db.exec('CREATE TABLE awards (awarding_agency text)');
    for (const v of live.recompete_awarding_agency) await db.query('INSERT INTO awards VALUES ($1)', [v]);
  });

  it.each(CABINET)('Department of %s: SQL and JS select exactly its own live spellings, per table', async (d) => {
    const buyer = [resolveBuyer(`Department of ${d}`)];
    // SAM: department column
    const samJs = live.sam_department.filter((v) => buyerMatches(buyer, [v], ['department'])).sort();
    expect(samJs).toEqual(samOf(d));
    const samSql = (await sqlIds(`Department of ${d}`, ['department'])).map((id) => live.sam_department[+id.slice(3)]).sort();
    expect(samSql).toEqual(samOf(d));
    // Recompete: awarding_agency column
    const recJs = live.recompete_awarding_agency.filter((v) => buyerMatches(buyer, [v], ['awarding_agency'])).sort();
    expect(recJs).toEqual(recOf(d));
    expect((await awardIds(`Department of ${d}`)).sort()).toEqual(recOf(d));
  });
});
