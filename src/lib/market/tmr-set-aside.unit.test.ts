import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCategoryPass, resolveTmrSetAside, toNullableAmount, type TmrSetAsideInput } from './tmr-set-aside';

describe('parseCategoryPass: a 200 is not data', () => {
  it('missing / null / non-array results → NOT established (null), never an empty complete pass', () => {
    expect(parseCategoryPass({}, 100)).toBeNull();
    expect(parseCategoryPass({ results: null }, 100)).toBeNull();
    expect(parseCategoryPass({ results: 'x' }, 100)).toBeNull();
    expect(parseCategoryPass(null, 100)).toBeNull();
  });

  it('an entry without a non-empty string name or finite numeric amount invalidates the whole pass', () => {
    expect(parseCategoryPass({ results: [{ name: 'DLA', amount: 5 }, { name: 'X' }] }, 100)).toBeNull();
    expect(parseCategoryPass({ results: [{ name: 'DLA', amount: null }] }, 100)).toBeNull();
    expect(parseCategoryPass({ results: [{ amount: 5 }] }, 100)).toBeNull();
    expect(parseCategoryPass({ results: [{ name: '', amount: 5 }] }, 100)).toBeNull();
    expect(parseCategoryPass({ results: [{ name: '   ', amount: 0 }] }, 100)).toBeNull();
    expect(parseCategoryPass({ results: [{ name: 'DLA', amount: Number.NaN }] }, 100)).toBeNull();
  });

  it('complete only when under the page limit and the server reports no next page', () => {
    expect(parseCategoryPass({ results: [{ name: 'DLA', amount: 5 }] }, 100)?.complete).toBe(true);
    expect(parseCategoryPass({ results: [] }, 100)?.complete).toBe(true); // a real, explicit empty array
    expect(parseCategoryPass({ results: [{ name: 'DLA', amount: 5 }], page_metadata: { hasNext: true } }, 100)?.complete).toBe(false);
    const full = Array.from({ length: 100 }, (_, i) => ({ name: `A${i}`, amount: i + 1 }));
    expect(parseCategoryPass({ results: full }, 100)?.complete).toBe(false);
  });
});

describe('toNullableAmount: persistence never invents a 0', () => {
  it('null / undefined / empty / garbage → null; numbers pass through', () => {
    expect(toNullableAmount(null)).toBeNull();
    expect(toNullableAmount(undefined)).toBeNull();
    expect(toNullableAmount('')).toBeNull();
    expect(toNullableAmount('abc')).toBeNull();
    expect(toNullableAmount(Number.NaN)).toBeNull();
    expect(toNullableAmount(0)).toBe(0);
    expect(toNullableAmount(128880.82)).toBe(128880.82);
    expect(toNullableAmount('42')).toBe(42);
  });
});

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

  it('rollup row with an authoritative category value uses it when <= total; set-aside > total is unknown (null)', () => {
    // U.S. Coast Guard, measured live: total 145,388.43, set-aside 128,880.82.
    expect(resolveTmrSetAside({ ...base, totalSpending: 145_388.43, categorySetAside: 128_880.82 })).toBe(128_880.82);
    // Set-aside > parent total is inconsistent → unknown (null), never silently clamped to 100%.
    expect(resolveTmrSetAside({ ...base, totalSpending: 100, categorySetAside: 250 })).toBeNull();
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

describe('tracking persists unknown set-aside as NULL', () => {
  const strip = (s: string) => s.replace(/\/\/.*$/gm, '');
  const read = (rel: string) => strip(readFileSync(join(__dirname, rel), 'utf8'));
  it('the Start Tracking modal sends null, not `|| 0`', () => {
    const modal = read('../../components/app/panels/triage/StartTrackingModal.tsx');
    expect(modal).not.toMatch(/set_aside_spending:\s*(current|popupSpend\?)\.setAsideSpending\s*\|\|\s*0/);
    expect(modal).toMatch(/set_aside_spending:\s*(current|popupSpend\?)\.setAsideSpending\s*\?\?\s*null/);
  });
  it('the triage and target-list endpoints keep null through to the insert', () => {
    const triage = read('../../app/api/app/triage/route.ts');
    const targetList = read('../../app/api/app/target-list/route.ts');
    expect(triage).toMatch(/set_aside_spending:\s*toNullableAmount\(payload\.set_aside_spending\)/);
    expect(targetList).toMatch(/set_aside_spending:\s*toNullableAmount\(body\.set_aside_spending\)/);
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

  it('validates the category response and establishes the pass only AFTER folding rows', () => {
    expect(route).not.toMatch(/json\.results\s*\|\|\s*\[\]/);
    expect(route).toMatch(/parseCategoryPass\(await res\.json\(\), 100\)/);
    const fold = route.indexOf('for (const r of filteredResults)');
    const flag = route.indexOf('setAsidePassEstablished = true');
    expect(fold).toBeGreaterThan(-1);
    expect(flag).toBeGreaterThan(fold);
  });

  it('an office row never stands in for its sub-agency in the roster (aggregate stays rankable)', () => {
    expect(route).toMatch(/if \(officeLevelRows\.has\(r\)\) continue;/);
    expect(route).toMatch(/if \(isOfficeLevel\) officeLevelRows\.add\(row\);/);
  });

  it('does not cache a result whose requested set-aside pass did not establish', () => {
    expect(route).toMatch(/const setAsideUnestablished = setAsidePassRequested && !setAsidePassEstablished;/);
    expect(route).toMatch(/\} else if \(setAsideUnestablished\) \{\s*console\.warn\([^)]*\);\s*\} else try \{/);
    expect(route).toMatch(/setAsidePassRequested = true;\s*extraPasses\.push\(\{ key: 'setAside'/);
  });

  it('reports set-aside coverage (live + cache) and flags offices covered by a rollup', () => {
    expect(route).toMatch(/const setAsideComplete = setAsidePassEstablished && setAsidePassComplete;/);
    expect(route).toMatch(/set_aside_complete: setAsideComplete,\s*\n\s*success: true|set_aside_complete: setAsideComplete,/);
    expect(route).toMatch(/set_aside_complete: cacheRow\.source_versions\?\.set_aside_complete === true/);
    expect(route).toMatch(/officeLevelRows\.has\(r\) && representedKeys\.has\([^)]*\)\)\s*\)\s*\{\s*r\.coveredByRollup = true;/);
  });

  it('bumped SPEND_SCHEMA_VERSION past sv10 so cached zeroed rows are orphaned', () => {
    const m = route.match(/SPEND_SCHEMA_VERSION = 'sv(\d+)'/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(10);
  });
});
