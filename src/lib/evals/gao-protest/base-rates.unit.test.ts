import { describe, expect, it } from 'vitest';
import { departmentOf, summarize, type Labeled } from './base-rates';

const decision = (opening: string) => `Matter of: Example Co.\nFile: B-400000\nDECISION\n${opening}\nWe deny the protest.\nBACKGROUND\n`;

describe('departmentOf', () => {
  it('maps a DoD component to the Department of Defense', () => {
    expect(departmentOf(decision('Example Co., of Reston, Virginia, protests the award issued by the Department of the Army, Corps of Engineers.'))).toBe('Department of Defense');
    expect(departmentOf(decision('Acme protests a contract issued by the Defense Logistics Agency for spare parts.'))).toBe('Department of Defense');
  });
  it('maps a component of a civilian department', () => {
    expect(departmentOf(decision('Acme protests the terms of a solicitation issued by the Federal Emergency Management Agency.'))).toBe('Department of Homeland Security');
    expect(departmentOf(decision('Acme protests an award by the Department of Veterans Affairs.'))).toBe('Department of Veterans Affairs');
  });
  it('says "not stated" rather than guessing', () => {
    expect(departmentOf(decision('Acme protests the evaluation of its proposal.'))).toBe('not stated');
  });
});

describe('summarize', () => {
  const rows: Labeled[] = [
    { year: 2024, department: 'NASA', status: 'confirmed', outcome: 'sustained' },
    { year: 2024, department: 'NASA', status: 'confirmed', outcome: 'denied' },
    { year: 2024, department: 'NASA', status: 'confirmed', outcome: 'denied' },
    { year: 2024, department: 'NASA', status: 'confirmed', outcome: 'dismissed' },
    { year: 2025, department: 'not stated', status: 'ruling_only', outcome: 'sustained' },
    { year: 2025, department: 'not stated', status: 'unlabeled', reason: 'no_ruling_line' },
  ];
  const s = summarize(rows);
  it('computes the sustain rate on the merits, dismissals beside it', () => {
    expect(s.overall).toMatchObject({ sustained: 1, denied: 2, dismissed: 1, n: 4, sustain_rate_on_merits: 33.3, dismissed_share: 25 });
  });
  it('never mixes ruling-only or unlabeled decisions into the confirmed rates, and counts them', () => {
    expect(s.coverage).toEqual({ confirmed: 4, ruling_only: 1, unlabeled: 1, unlabeled_by_reason: { no_ruling_line: 1 } });
    expect(s.ruling_only).toMatchObject({ sustained: 1, n: 1 });
    expect(s.by_year.map((y) => y.year)).toEqual([2024]);
  });
  it('reports an unknown rate as null, never 0', () => {
    const t = summarize([{ year: 2020, department: 'X', status: 'confirmed', outcome: 'dismissed' }]);
    expect(t.overall.sustain_rate_on_merits).toBeNull();
  });
});
