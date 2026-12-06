/**
 * Gov-buyer audit 2026-11-30 #6: acquisition-context aggregates.
 *
 * - distinctIncumbents / total ceiling / set-aside mix came from at most 200 rows but sat beside the EXACT total
 *   ("1,240 prior contracts held by 87 incumbents", the 87 from 200 rows).
 * - A missing count fell back to the sample size (unknown shown as a number).
 * - No quality_flag filter; agency was `ilike %VA%`, which matches "NAVAL"; "prior" for a query of ACTIVE contracts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agencyIlikePatterns, HISTORY_AGGREGATE_ROWS } from './acquisition-context';
import { historyLead } from './memo-model';

const src = readFileSync(join(__dirname, 'acquisition-context.ts'), 'utf8');

/** SQL ILIKE semantics for a pattern (only % wildcards are produced). */
const ilike = (value: string, pattern: string) =>
  new RegExp(`^${pattern.split('%').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(value);
const matches = (agency: string, value: string) => agencyIlikePatterns(agency).some((p) => ilike(value, p));

describe('agency matching (#6)', () => {
  it('"VA" never matches a Navy record (red on `ilike %VA%`)', () => {
    expect(matches('VA', 'NAVAL SEA SYSTEMS COMMAND')).toBe(false);
    expect(matches('VA', 'Department of the Navy')).toBe(false);
  });

  it('"VA" matches the spelled-out Veterans Affairs forms', () => {
    expect(matches('VA', 'Department of Veterans Affairs')).toBe(true);
    expect(matches('VA', 'VETERANS AFFAIRS, DEPARTMENT OF')).toBe(true);
  });

  it('an unknown short token matches only as a whole word', () => {
    expect(matches('ACC', 'ARMY CONTRACTING COMMAND (ACC)')).toBe(true);
    expect(matches('ACC', 'ACC-APG')).toBe(false);
    expect(matches('ACC', 'ACCOUNTING OFFICE')).toBe(false);
    expect(matches('Navy', 'Department of the Navy')).toBe(true);
  });

  it('a full name still matches as a substring', () => {
    expect(matches('Defense Health Agency', 'DEFENSE HEALTH AGENCY (DHA)')).toBe(true);
  });

  it('wildcards in user input are neutralised', () => {
    expect(agencyIlikePatterns('%')).toEqual([]);
    expect(agencyIlikePatterns('a_b%c').join(' ')).not.toMatch(/_/);
  });
});

describe('history lead (#6)', () => {
  it('a partial read says the figures cover only the rows read, and never says "prior"', () => {
    const t = historyLead({ totalMatching: 1240, distinctIncumbents: 87, totalValue: 5_000_000, aggregateBasis: { rowsRead: HISTORY_AGGREGATE_ROWS, complete: false } });
    expect(t).toMatch(/1,240 active contracts/);
    expect(t).toMatch(/The 200 ending soonest were read for this memo: they are held by 87 distinct incumbents/);
    expect(t).toMatch(/cover those 200 contracts, not all 1,240/);
    expect(t).not.toMatch(/prior/i);
  });

  it('a complete read states the incumbents for the whole scope', () => {
    const t = historyLead({ totalMatching: 12, distinctIncumbents: 9, totalValue: null, aggregateBasis: { rowsRead: 12, complete: true } });
    expect(t).toMatch(/12 active contracts .* They are held by 9 distinct incumbents\./);
    expect(t).not.toMatch(/not all/);
  });
});

describe('query guards (#6)', () => {
  it('reads served rows only', () => {
    expect(src).toContain(".is('quality_flag', null)");
  });
  it('a missing count is "not measured", never the sample size', () => {
    expect(src).not.toContain('count ?? plausible.length');
    expect(src).toContain("if (typeof count !== 'number') return empty(");
  });
  it('records what the aggregates were computed over', () => {
    expect(src).toContain('aggregateBasis: { rowsRead: rows.length, complete: rows.length >= count }');
  });
});
