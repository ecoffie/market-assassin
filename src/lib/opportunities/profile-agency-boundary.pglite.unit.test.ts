/**
 * The Map's "my profile" boundary must decide every (department, sub_tier) pair exactly as the alert boundary
 * (compileProfileAgencies) does, in SQL (production translator opSql on PGlite) and in its JS twin.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { opSql, SqlParams, type ColumnTypes } from '@/lib/discovery/sql';
import { boundaryAdmits, boundaryPredicate, compileBoundary, MATCH_NOTHING, type AgencyPair } from './profile-agency-boundary';

const db = new PGlite();
const TYPES: ColumnTypes = { notice_id: 'text', department: 'text', sub_tier: 'text' };

// Spellings as SAM stores them (live department values, 2026-12-22, plus common sub-tiers).
const PAIRS: AgencyPair[] = [
  ['VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS AFFAIRS, DEPARTMENT OF'],
  ['VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS HEALTH ADMINISTRATION'],
  ['COMMERCE, DEPARTMENT OF', 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY'],
  ['COMMERCE, DEPARTMENT OF', 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION'],
  ['TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'],
  ['TRANSPORTATION, DEPARTMENT OF', 'FEDERAL HIGHWAY ADMINISTRATION'],
  ['DEPT OF DEFENSE', 'U.S. TRANSPORTATION COMMAND (USTRANSCOM)'],
  ['DEPT OF DEFENSE', 'DEPT OF THE NAVY'],
  ['DEPT OF DEFENSE', 'DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)'],
  ['HOMELAND SECURITY, DEPARTMENT OF', 'TRANSPORTATION SECURITY ADMINISTRATION'],
  ['GENERAL SERVICES ADMINISTRATION', 'PUBLIC BUILDINGS SERVICE'],
  [null, 'FEDERAL AVIATION ADMINISTRATION'],
  ['NATIONAL TRANSPORTATION SAFETY BOARD', null],
];

beforeAll(async () => {
  await db.exec('CREATE TABLE notices (notice_id text primary key, department text, sub_tier text)');
  for (const [i, [d, s]] of PAIRS.entries()) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', [`n${i}`, d, s]);
  // Rows the pair universe does not list (a new sub-tier).
  await db.query('INSERT INTO notices VALUES ($1, $2, $3)', ['new-dot', 'TRANSPORTATION, DEPARTMENT OF', 'NEW DOT OFFICE']);
  await db.query('INSERT INTO notices VALUES ($1, $2, $3)', ['new-commerce', 'COMMERCE, DEPARTMENT OF', 'NEW COMMERCE OFFICE']);
});

async function sqlIds(predicate: string): Promise<string[]> {
  const p = new SqlParams();
  const where = opSql({ op: 'or', expr: predicate }, TYPES, p);
  const r = await db.query<{ notice_id: string }>(`SELECT notice_id FROM notices WHERE ${where} ORDER BY 1`, p.values);
  return r.rows.map((x) => x.notice_id);
}

const ALL_ROWS: Array<[string, AgencyPair]> = [
  ...PAIRS.map((p, i) => [`n${i}`, p] as [string, AgencyPair]),
  ['new-dot', ['TRANSPORTATION, DEPARTMENT OF', 'NEW DOT OFFICE']],
  ['new-commerce', ['COMMERCE, DEPARTMENT OF', 'NEW COMMERCE OFFICE']],
];

describe('the Map boundary decides every known pair exactly as the alert boundary does', () => {
  it.each([
    [['VA']],
    [['NIST']],
    [['Department of Transportation']],
    [['DOT', 'NIST', 'IT services']],
    [['Navy']],
    [['GSA', 'VA', 'Department of Homeland Security']],
  ])('%j (user_confirmed)', async (agencies) => {
    const compiled = compileBoundary(agencies, 'user_confirmed');
    const b = boundaryPredicate(compiled, PAIRS);
    expect(b.state).toBe('applied');
    const sql = await sqlIds(b.predicate!);
    // Known pairs: SQL == the alert matcher, row by row.
    for (const [i, [d, s]] of PAIRS.entries()) expect([`n${i}`, d, s, sql.includes(`n${i}`)]).toEqual([`n${i}`, d, s, compiled.matches(d, s)]);
    // All rows (known + unknown pairs): SQL == the JS twin.
    expect(sql).toEqual(ALL_ROWS.filter(([, r]) => boundaryAdmits(compiled, PAIRS, r)).map(([id]) => id).sort());
  });

  it('a new sub-tier under a wholly accepted department is admitted; under a partly accepted one it is not', async () => {
    const dot = boundaryPredicate(compileBoundary(['Department of Transportation'], 'user_confirmed'), PAIRS);
    expect(await sqlIds(dot.predicate!)).toContain('new-dot');
    const nist = boundaryPredicate(compileBoundary(['NIST'], 'user_confirmed'), PAIRS);
    expect(await sqlIds(nist.predicate!)).not.toContain('new-commerce');
  });

  it('Transportation does not admit USTRANSCOM, TSA or the NTSB', async () => {
    const ids = await sqlIds(boundaryPredicate(compileBoundary(['Department of Transportation'], 'user_confirmed'), PAIRS).predicate!);
    for (const id of ['n6', 'n9', 'n12']) expect(ids).not.toContain(id);
  });
});

describe('only a confirmed, resolvable list is a boundary', () => {
  it('auto-seeded / unknown provenance: no boundary', () => {
    expect(boundaryPredicate(compileBoundary(['VA'], 'auto_seeded'), PAIRS)).toMatchObject({ state: 'not_confirmed', predicate: null });
    expect(boundaryPredicate(compileBoundary(['VA'], null), PAIRS)).toMatchObject({ state: 'not_confirmed', predicate: null });
  });
  it('no resolvable entry: no boundary (never "match nothing")', () => {
    expect(boundaryPredicate(compileBoundary(['IT services'], 'user_confirmed'), PAIRS)).toMatchObject({ state: 'all_unresolvable', predicate: null, unresolved: ['IT services'] });
  });
  it('empty list: no boundary', () => {
    expect(boundaryPredicate(compileBoundary([], 'user_confirmed'), PAIRS)).toMatchObject({ state: 'none', predicate: null });
  });
  it('a confirmed agency with no work in the universe fails CLOSED, never the whole market', async () => {
    const b = boundaryPredicate(compileBoundary(['NASA'], 'user_confirmed'), PAIRS);
    expect(b).toMatchObject({ state: 'applied', predicate: MATCH_NOTHING, acceptedPairs: 0 });
    expect(await sqlIds(b.predicate!)).toEqual([]);
  });
});

describe('a confirmed sub-agency never widens to its department (Reviewer B on #3642)', () => {
  // Today only NIST is active under Commerce: every known Commerce pair is accepted, yet NIST is not Commerce.
  const SINGLE: AgencyPair[] = [
    ['COMMERCE, DEPARTMENT OF', 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY'],
    ['TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'],
  ];

  it('NIST alone stays NIST: NOAA and a new Commerce office are not admitted, in SQL and in the JS twin', async () => {
    const compiled = compileBoundary(['NIST'], 'user_confirmed');
    const b = boundaryPredicate(compiled, SINGLE);
    expect(b.predicate).toBe('and(department.eq."COMMERCE, DEPARTMENT OF",sub_tier.in.("NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY"))');
    const ids = await sqlIds(b.predicate!);
    expect(ids).toContain('n2');            // NIST
    expect(ids).not.toContain('n3');        // NOAA
    expect(ids).not.toContain('new-commerce');
    expect(ids).toEqual(ALL_ROWS.filter(([, r]) => boundaryAdmits(compiled, SINGLE, r)).map(([id]) => id).sort());
  });

  it('FAA alone stays FAA; a whole confirmed department still admits its new offices', async () => {
    const faa = boundaryPredicate(compileBoundary(['FAA'], 'user_confirmed'), SINGLE);
    const faaIds = await sqlIds(faa.predicate!);
    expect(faaIds).toContain('n4');
    expect(faaIds).not.toContain('n5');      // FHWA
    expect(faaIds).not.toContain('new-dot');
    const dot = boundaryPredicate(compileBoundary(['Department of Transportation'], 'user_confirmed'), SINGLE);
    expect(dot.predicate).toBe('department.in.("TRANSPORTATION, DEPARTMENT OF")');
    expect(await sqlIds(dot.predicate!)).toEqual(expect.arrayContaining(['n4', 'n5', 'new-dot']));
  });
});
