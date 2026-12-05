import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveTmrSetAside, type TmrSetAsideInput } from './tmr-set-aside';

const base: TmrSetAsideInput = {
  isOfficeLevel: false,
  totalSpending: 1_000_000,
  categorySetAside: undefined,
  passEstablished: true,
  passComplete: true,
  keyIsCategoryKey: true,
};

describe('resolveTmrSetAside: unknown is never $0', () => {
  it('office rows are NOT ESTABLISHED (null), whatever the sample says', () => {
    // The 2026-12-05 symptom: every DoD/Army office row read $0 set-aside.
    expect(resolveTmrSetAside({ ...base, isOfficeLevel: true, categorySetAside: 500_000 })).toBeNull();
    expect(resolveTmrSetAside({ ...base, isOfficeLevel: true })).toBeNull();
  });

  it('rollup row with an authoritative category value uses it, capped at the row total', () => {
    // U.S. Coast Guard, measured live: total 145,388.43, set-aside 128,880.82.
    expect(resolveTmrSetAside({ ...base, totalSpending: 145_388.43, categorySetAside: 128_880.82 })).toBe(128_880.82);
    expect(resolveTmrSetAside({ ...base, totalSpending: 100, categorySetAside: 250 })).toBe(100);
  });

  it('a failed / never-run set-aside pass is unknown, not zero', () => {
    expect(resolveTmrSetAside({ ...base, passEstablished: false })).toBeNull();
    expect(resolveTmrSetAside({ ...base, passEstablished: false, categorySetAside: 5 })).toBeNull();
  });

  it('absence is a real $0 ONLY on a complete pass for a category-keyed row', () => {
    expect(resolveTmrSetAside(base)).toBe(0);
    // truncated at the page limit → absent agencies may simply be past page 1
    expect(resolveTmrSetAside({ ...base, passComplete: false })).toBeNull();
    // a department-name key need not appear among awarding_subagency keys
    expect(resolveTmrSetAside({ ...base, keyIsCategoryKey: false })).toBeNull();
  });
});

describe('target-market-research route wiring', () => {
  const route = readFileSync(
    join(__dirname, '../../app/api/app/target-market-research/route.ts'),
    'utf8',
  ).replace(/\/\/.*$/gm, ''); // strip line comments so explanations can quote old code

  it('does not treat a truthy veteranStatus ("Not Applicable") as a specific set-aside', () => {
    expect(route).not.toMatch(/Boolean\(\(veteranStatus/);
    expect(route).not.toMatch(/isSpecificSetAside\s*\?\s*0/);
  });

  it('resolves Set-Aside $ through resolveTmrSetAside, never the find-agencies sample', () => {
    expect(route).toMatch(/resolveTmrSetAside\(/);
    expect(route).not.toMatch(/setAsideCatByKey\[key\]\s*\|\|\s*0/);
    expect(route).not.toMatch(/metric_top_spending:[^\n]*a\.setAsideSpending/);
  });

  it('bumped SPEND_SCHEMA_VERSION past sv10 so cached zeroed rows are orphaned', () => {
    const m = route.match(/SPEND_SCHEMA_VERSION = 'sv(\d+)'/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(10);
  });
});
