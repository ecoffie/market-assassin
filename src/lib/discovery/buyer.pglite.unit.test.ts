/**
 * The department boundary in SQL. buyerPredicate's PostgREST `.or()` body is translated to a WHERE clause
 * and run on real Postgres (PGlite), so the regex the database sees is the one under test, not its JS twin.
 * Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { buyerPredicate, buyerMatches, resolveBuyer } from './buyer';

const db = new PGlite();
const COLS = ['department', 'sub_tier'] as const;

/** PostgREST or-body → SQL. Grammar: list := item (',' item)*; item := and(list) | or(list) | col.imatch."re". */
function toSql(body: string, params: string[]): string {
  let i = 0;
  const item = (): string => {
    for (const [op, sql] of [['and(', ' AND '], ['or(', ' OR ']] as const) {
      if (body.startsWith(op, i)) {
        i += op.length;
        const parts = [item()];
        while (body[i] === ',') { i++; parts.push(item()); }
        if (body[i++] !== ')') throw new Error(`expected ) at ${i}`);
        return `(${parts.join(sql)})`;
      }
    }
    const marker = '.imatch."';
    const dot = body.indexOf(marker, i);
    const col = body.slice(i, dot);
    if (!(COLS as readonly string[]).includes(col)) throw new Error(`unexpected column ${col}`);
    i = dot + marker.length;
    let re = '';
    while (body[i] !== '"') {
      if (body[i] === '\\') { re += body[i + 1]; i += 2; } else { re += body[i++]; }
    }
    i++;
    params.push(re);
    return `coalesce(${col}, '') ~* $${params.length}`;
  };
  const parts = [item()];
  while (body[i] === ',') { i++; parts.push(item()); }
  if (i !== body.length) throw new Error(`trailing input at ${i}`);
  return parts.join(' OR ');
}

const ROWS: Array<[string, string, string]> = [
  ['transcom', 'DEPT OF DEFENSE', 'U.S. TRANSPORTATION COMMAND (USTRANSCOM)'],
  ['transcom2', 'Department of Defense', 'U.S. Transportation Command'],
  ['dodea', 'DEPT OF DEFENSE', 'DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)'],
  ['ferc', 'FEDERAL ENERGY REGULATORY COMMISSION', 'FEDERAL ENERGY REGULATORY COMMISSION'],
  ['nlrb', 'NATIONAL LABOR RELATIONS BOARD', 'NATIONAL LABOR RELATIONS BOARD'],
  ['faa', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'],
  ['fhwa', 'Department of Transportation', 'Federal Highway Administration'],
  ['ed', 'EDUCATION, DEPARTMENT OF', 'EDUCATION, DEPARTMENT OF'],
  ['doe', 'ENERGY, DEPARTMENT OF', 'ENERGY, DEPARTMENT OF'],
  ['osha', 'LABOR, DEPARTMENT OF', 'OCCUPATIONAL SAFETY AND HEALTH ADMINISTRATION'],
  ['ojp', 'JUSTICE, DEPARTMENT OF', 'OFFICE OF JUSTICE PROGRAMS'],
  ['army', 'DEPT OF DEFENSE', 'DEPT OF THE ARMY'],
  ['nih', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'NATIONAL INSTITUTES OF HEALTH'],
  ['nps', 'INTERIOR, DEPARTMENT OF THE', 'NATIONAL PARK SERVICE'],
  ['dla', 'DEPT OF DEFENSE', 'DEFENSE LOGISTICS AGENCY'],
];

beforeAll(async () => {
  await db.exec('CREATE TABLE notices (id text primary key, department text, sub_tier text)');
  for (const [id, d, s] of ROWS) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', [id, d, s]);
});

async function sqlIds(buyer: string): Promise<string[]> {
  const body = buyerPredicate([resolveBuyer(buyer)], COLS);
  if (!body) return [];
  const params: string[] = [];
  const where = toSql(body, params);
  const r = await db.query<{ id: string }>(`SELECT id FROM notices WHERE ${where} ORDER BY id`, params);
  return r.rows.map((x) => x.id);
}

const jsIds = (buyer: string) =>
  ROWS.filter(([, d, s]) => buyerMatches([resolveBuyer(buyer)], [d, s])).map(([id]) => id).sort();

describe('department boundary on real Postgres', () => {
  it.each([
    ['Department of Transportation', ['faa', 'fhwa']],
    ['DOT', ['faa', 'fhwa']],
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
    expect(got).toEqual(jsIds(buyer));
  });
});
