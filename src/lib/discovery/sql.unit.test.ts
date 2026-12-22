import { describe, it, expect } from 'vitest';
import { opSql, SqlParams, type ColumnTypes } from './sql';

const TYPES: ColumnTypes = { department: 'text', sub_tier: 'text' };
const run = (expr: string) => {
  const p = new SqlParams();
  return { sql: opSql({ op: 'or', expr }, TYPES, p), values: p.values };
};

describe('in.(…) leaf (department exact spellings, 2026-12-22)', () => {
  it('quoted values keep their commas, and every value is one bind parameter', () => {
    expect(run('department.in.("TRANSPORTATION, DEPARTMENT OF","DEPT OF TRANSPORTATION")')).toEqual({
      sql: '("department" IN ($1::text, $2::text))',
      values: ['TRANSPORTATION, DEPARTMENT OF', 'DEPT OF TRANSPORTATION'],
    });
  });

  it('unquoted values and PostgREST escapes inside quotes', () => {
    expect(run('department.in.(A,"B \\"x\\" \\\\ y")').values).toEqual(['A', 'B "x" \\ y']);
  });

  it('not.in negates, and an in leaf combines with other leaves', () => {
    expect(run('department.not.in.("X")').sql).toBe('(NOT ("department" IN ($1::text)))');
    expect(run('sub_tier.imatch."\\\\mfaa\\\\M",department.in.("X")').sql).toBe('("sub_tier" ~* $1::text OR "department" IN ($2::text))');
  });

  it('user text never enters the SQL string', () => {
    const { sql } = run('department.in.("x\'); DROP TABLE t; --")');
    expect(sql).not.toContain('DROP');
  });

  it('malformed lists throw instead of guessing', () => {
    expect(() => run('department.in.X')).toThrow(/needs a \(list\)/);
    expect(() => run('department.in.("X"')).toThrow(/unterminated in\.\( list/);
    expect(() => run('department.in.("X')).toThrow(/unterminated quoted value/);
    expect(() => run('department.in.(X')).toThrow(/unterminated in\.\( list/);
  });

  it('a column off the whitelist throws', () => {
    expect(() => run('secret.in.("X")')).toThrow(/whitelist/);
  });
});
