import { describe, it, expect } from 'vitest';
import aliasData from '@/data/agency-aliases.json';
import prunedFixture from './__fixtures__/buyer-pruned-singles.json';
import { resolveBuyer, buyerMatches, buyerPredicate, ANCHORED_DEPARTMENT_KEYS } from './buyer';
import componentRules from '@/data/component-agency-rules.json';
import { AGENCY_PRESETS, NON_CABINET_AGENCY_PRESET_MATCHES } from '@/app/opportunity-map/agency-presets';

/**
 * C1 (Agent 3, 2026-11-14): a buyer's one-word identity set that is a word of its own longer name is
 * dropped, because it only ever admitted OTHER agencies (HHS "health" → Defense Health Agency).
 *
 * Measured live before the change (scratch evidence summarized in
 * tasks/search-accuracy-assessment-2026-11-14.md §C1): over the 67 buyers the rule touches, it removes
 * 298 active Open notices and 3,022 Recompete awards, and EVERY removed row belongs to a different
 * agency. Three would-be valid losses found by that measurement (ASPR's legacy office name, Rural
 * Housing Service under Rural Development, the FPAC Business Center that buys for NRCS) are covered by
 * explicit aliases instead of keeping the generic single word.
 *
 * The agency strings below are copied from live `sam_opportunities.department/sub_tier` and
 * `recompete_opportunities.awarding_agency/awarding_sub_agency` values.
 */

const match = (buyer: string, ...texts: string[]) => buyerMatches([resolveBuyer(buyer)], texts);

// The 20 agencies evaluated in the assessment, with their identity sets after C1.
const EXPECTED_20: Record<string, string[][]> = {
  HUD: [['hud'], ['housing', 'urban', 'development']],
  VA: [['va'], ['veterans', 'affairs'], ['vet']],
  SBA: [['sba'], ['small', 'business', 'administration'], ['small', 'business']],
  DOJ: [['doj'], ['justice']],
  USDA: [['usda'], ['agriculture'], ['ag']],
  DHS: [['dhs'], ['homeland', 'security']],
  DOE: [['doe'], ['energy']],
  Navy: [['navy'], ['usn']],
  Army: [['army'], ['usa']],
  GSA: [['gsa'], ['general', 'services', 'administration']],
  NASA: [['nasa'], ['national', 'aeronautics', 'space', 'administration']],
  EPA: [['epa'], ['environmental', 'protection', 'agency'], ['environment']],
  DOT: [['dot'], ['transportation']],
  Commerce: [['commerce'], ['doc']],
  Interior: [['interior'], ['doi']],
  State: [['state'], ['dos']],
  Labor: [['labor'], ['dol']],
  Treasury: [['treasury'], ['treas']],
  Education: [['education'], ['ed'], ['doed']],
  HHS: [['hhs'], ['health', 'human', 'services']],
};

describe('C1 — the 20 evaluated agencies', () => {
  for (const [agency, identity] of Object.entries(EXPECTED_20)) {
    it(`${agency} identity is exactly the measured post-C1 set`, () => {
      expect(resolveBuyer(agency).identity).toEqual(identity);
    });
  }

  it('the only sets removed among the 20 are housing, veterans, homeland and health', () => {
    // 18 of 20 kept every row in the live measurement (VA and DHS lose a set but no notice: their
    // single word never matched a row the full name did not). HUD 6→4, HHS 608→413.
    const removed = Object.keys(EXPECTED_20).filter((a) => resolveBuyer(a).identity.length < unprunedIdentity(a).length);
    expect(removed.sort()).toEqual(['DHS', 'HHS', 'HUD', 'VA']);
  });
});

describe('C1 — false agency matches are removed', () => {
  it.each([
    ['HHS', 'DEPT OF DEFENSE', 'DEFENSE HEALTH AGENCY (DHA)'],
    ['HHS', 'AGRICULTURE, DEPARTMENT OF', 'ANIMAL AND PLANT HEALTH INSPECTION SERVICE'],
    ['HHS', 'DEPT OF DEFENSE', 'UNIFORMED SERVICES UNIVERSITY OF THE HEALTH SCIENCES  (USUHS)'],
    ['HHS', 'Occupational Safety and Health Review Commission', 'Occupational Safety and Health Review Commission'],
    ['HUD', 'FEDERAL HOUSING FINANCE AGENCY', 'FEDERAL HOUSING FINANCE AGENCY'],
    ['HUD', 'Department of Agriculture', 'Rural Housing Service'],
    ['CBP', 'HOMELAND SECURITY, DEPARTMENT OF', 'US IMMIGRATION AND CUSTOMS ENFORCEMENT'],
    ['ICE', 'HOMELAND SECURITY, DEPARTMENT OF', 'US CITIZENSHIP AND IMMIGRATION SERVICES'],
    ['FHWA', 'TRANSPORTATION, DEPARTMENT OF', 'NATIONAL HIGHWAY TRAFFIC SAFETY ADMINISTRATION'],
    ['AFC', 'COMMODITY FUTURES TRADING COMMISSION', 'COMMODITY FUTURES TRADING COMMISSION'],
    ['RECLAMATION', 'INTERIOR, DEPARTMENT OF THE', 'OFFICE OF SURFACE MINING, RECLAMATION AND ENFORCEMENT'],
    ['MARAD', 'FEDERAL MARITIME COMMISSION', 'FEDERAL MARITIME COMMISSION'],
    ['FRA', 'Railroad Retirement Board', 'Railroad Retirement Board'],
    ['OCC', 'Government Accountability Office', 'GAO, Except Comptroller General'],
    ['LOC', 'Institute of Museum and Library Services', 'Institute of Museum and Library Services'],
    ['IMLS', 'UNITED STATES HOLOCAUST MEMORIAL MUSEUM', 'UNITED STATES HOLOCAUST MEMORIAL MUSEUM'],
    ['AOC', 'THE LEGISLATIVE BRANCH', 'UNITED STATES CAPITOL POLICE'],
    ['EERE', 'Council of the Inspectors General on Integrity and Efficiency', 'Council of the Inspectors General on Integrity and Efficiency'],
  ])('%s does not match %s / %s', (buyer, dept, sub) => {
    expect(match(buyer, dept, sub)).toBe(false);
  });
});

describe('C1 — valid notices are kept', () => {
  it.each([
    ['HHS', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'NATIONAL INSTITUTES OF HEALTH'],
    ['HHS', 'Department of Health and Human Services', 'Centers for Disease Control and Prevention'],
    ['HUD', 'HOUSING AND URBAN DEVELOPMENT, DEPARTMENT OF', 'HOUSING AND URBAN DEVELOPMENT, DEPARTMENT OF'],
    ['VA', 'VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS AFFAIRS, DEPARTMENT OF'],
    ['DHS', 'HOMELAND SECURITY, DEPARTMENT OF', 'US IMMIGRATION AND CUSTOMS ENFORCEMENT'],
    ['CBP', 'HOMELAND SECURITY, DEPARTMENT OF', 'U.S. CUSTOMS AND BORDER PROTECTION'],
    ['ICE', 'HOMELAND SECURITY, DEPARTMENT OF', 'US IMMIGRATION AND CUSTOMS ENFORCEMENT'],
    ['FAA', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'],
    // The three would-be losses the live measurement caught, now covered by explicit aliases:
    ['ASPR', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'OFFICE OF ASSISTANT SECRETARY FOR PREPAREDNESS AND RESPONSE'],
    ['RD', 'Department of Agriculture', 'Rural Housing Service'],
    ['NRCS', 'AGRICULTURE, DEPARTMENT OF', 'FARM PRODUCTION AND CONSERVATION BUSINESS CENTER'],
  ])('%s still matches %s / %s', (buyer, dept, sub) => {
    expect(match(buyer, dept, sub)).toBe(true);
  });
});

// The identity resolveBuyer produced BEFORE C1, rebuilt independently so the invariants below
// compare against the old behaviour rather than against the function under test.
import { resolveBuyerIdentity } from '@/lib/opportunities/market-interpretation';
const NON = new Set(['department', 'dept', 'of', 'the', 'and', 'u', 's', 'us', 'for', 'office']);
function unprunedIdentity(requested: string): string[][] {
  const b = resolveBuyerIdentity(requested);
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const n of b.needles.length ? b.needles : [requested]) {
    const w = n.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((x) => x && !NON.has(x));
    const k = [...w].sort().join(' ');
    if (!w.length || seen.has(k)) continue;
    seen.add(k);
    out.push(w);
  }
  return out;
}

describe('C1 — invariants over every alias key', () => {
  const keys = Object.keys((aliasData as { aliases: Record<string, string> }).aliases);

  it('is narrowing only: every post-C1 set existed before', () => {
    for (const k of keys) {
      const before = new Set(unprunedIdentity(k).map((w) => w.join(' ')));
      for (const w of resolveBuyer(k).identity) expect(before.has(w.join(' '))).toBe(true);
    }
  });

  it('never leaves a buyer with no identity', () => {
    for (const k of keys) expect(resolveBuyer(k).identity.length).toBeGreaterThan(0);
  });

  it('no single word survives that is part of the same buyer\'s longer name', () => {
    for (const k of keys) {
      const id = resolveBuyer(k).identity;
      for (const w of id) {
        if (w.length !== 1) continue;
        expect(id.some((o) => o.length > 1 && o.includes(w[0]))).toBe(false);
      }
    }
  });

  it('the set of pruned one-word aliases is exactly the live-measured set (a new alias that triggers pruning fails here)', () => {
    // Agent 1 review of #2045: the rule applies to every FUTURE alias too. A later one-word alias that is a word of
    // the buyer's full name, and is the only thing matching some of that buyer's own rows, would be pruned silently.
    // This pins the measured set; a change means: re-measure that buyer on live data, then update the fixture.
    const actual: Record<string, string[]> = {};
    for (const k of keys) {
      const b = resolveBuyerIdentity(k);
      if (!b.canonical || actual[b.canonical]) continue;
      const after = new Set(resolveBuyer(k).identity.map((w) => w.join(' ')));
      const dropped = unprunedIdentity(k).map((w) => w.join(' ')).filter((w) => !after.has(w)).sort();
      if (dropped.length) actual[b.canonical] = dropped;
    }
    expect(actual).toEqual((prunedFixture as { pruned: Record<string, string[]> }).pruned);
  });

  it('an unknown buyer passes through unchanged', () => {
    expect(resolveBuyer('Zzyzx Regional Authority').identity).toEqual([['zzyzx', 'regional', 'authority']]);
  });
});

/**
 * Department boundary (Release Bay, 2026-12-22): a department named as a department ("Department of
 * Transportation") reduced to ONE identity word, and a whole-word match on that word admitted any other
 * agency whose name merely contains it — U.S. Transportation Command (DoD) for Transportation, the DoD
 * Education Activity for Education, FERC for Energy, the NLRB for Labor. A department's identity now
 * matches a column only when that column names the department and nothing else (word order free), the
 * same anchored rule the alert boundary uses (src/lib/alerts/agency-match.ts). Its own sub-agencies still
 * come in through the row's department column.
 */
describe('a department matches only a column that names that department', () => {
  const row = (buyer: string, department: string, subTier: string | null = null) =>
    buyerMatches([resolveBuyer(buyer)], [department, subTier]);

  it.each([
    ['Department of Transportation', 'DEPT OF DEFENSE', 'U.S. TRANSPORTATION COMMAND (USTRANSCOM)'],
    ['Department of Transportation', 'Department of Defense', 'U.S. Transportation Command'],
    ['DOT', 'DEPT OF DEFENSE', 'US TRANSPORTATION COMMAND'],
    ['Transportation', 'DEPT OF DEFENSE', 'US TRANSPORTATION COMMAND'],
    ['Department of Education', 'DEPT OF DEFENSE', 'DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)'],
    ['Department of Education', 'Department of Defense', 'Department of Defense Education Activity'],
    ['Department of Energy', 'FEDERAL ENERGY REGULATORY COMMISSION', 'FEDERAL ENERGY REGULATORY COMMISSION'],
    ['Department of Labor', 'NATIONAL LABOR RELATIONS BOARD', 'NATIONAL LABOR RELATIONS BOARD'],
  ])('%s does not admit %s / %s', (buyer, department, subTier) => {
    expect(row(buyer, department, subTier)).toBe(false);
  });

  it.each([
    ['Department of Transportation', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'],
    ['Department of Transportation', 'Department of Transportation', 'Federal Highway Administration'],
    ['DOT', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL TRANSIT ADMINISTRATION'],
    ['Department of Education', 'EDUCATION, DEPARTMENT OF', 'EDUCATION, DEPARTMENT OF'],
    ['Department of Energy', 'ENERGY, DEPARTMENT OF', 'ENERGY, DEPARTMENT OF'],
    ['Department of Labor', 'LABOR, DEPARTMENT OF', 'OCCUPATIONAL SAFETY AND HEALTH ADMINISTRATION'],
    ['Department of Justice', 'JUSTICE, DEPARTMENT OF', 'OFFICE OF JUSTICE PROGRAMS'],
    ['Department of the Army', 'DEPT OF DEFENSE', 'DEPT OF THE ARMY'],
    ['Department of Health and Human Services', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'NATIONAL INSTITUTES OF HEALTH'],
    ['Department of the Interior', 'INTERIOR, DEPARTMENT OF THE', 'NATIONAL PARK SERVICE'],
  ])('%s keeps its own work: %s / %s', (buyer, department, subTier) => {
    expect(row(buyer, department, subTier)).toBe(true);
  });

  it('a military department keeps its own commands listed as sibling sub-agencies', () => {
    expect(row('Department of the Army', 'Department of Defense', 'Army Corps of Engineers Civil Works')).toBe(true);
    expect(row('Army', 'Department of Defense', 'Army Corps of Engineers Civil Works')).toBe(true);
    expect(row('Department of the Navy', 'Department of Defense', 'Navy Field Offices')).toBe(true);
  });

  it('a buyer that is not a department still matches by whole words', () => {
    expect(row('Federal Aviation Administration', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION')).toBe(true);
    expect(row('Defense Logistics Agency', 'DEPT OF DEFENSE', 'DEFENSE LOGISTICS AGENCY')).toBe(true);
  });
});

describe('departments add one exact in.(…) clause per column and no regex, however many departments', () => {
  // Measured 2026-12-22: Postgres caches 32 compiled regexes per backend; a department regex pushed a
  // 30-agency filter past it (production EXPLAIN ANALYZE: 2,106 ms vs main's 506 ms). And the URL limit
  // already fails main's agency filter at 74 agencies, so departments must not lengthen it much.
  const depts = ['Agriculture', 'Commerce', 'Defense', 'Education', 'Energy', 'Health and Human Services', 'Homeland Security',
    'Housing and Urban Development', 'Justice', 'Labor', 'State', 'Transportation', 'Veterans Affairs', 'the Interior', 'the Treasury']
    .map((d) => resolveBuyer(`Department of ${d}`));
  it('15 cabinet departments → exactly one in.(…) clause per column and NO imatch clause', () => {
    const pred = buyerPredicate(depts, ['department', 'sub_tier'])!;
    expect(pred.match(/\.in\.\(/g)).toHaveLength(2);
    expect(pred).not.toMatch(/imatch/);
  });
  it('the department in.(…) clauses come FIRST, before any regex (the OR stops at the first match)', () => {
    const pred = buyerPredicate([...depts, resolveBuyer('NASA')], ['department', 'sub_tier'])!;
    expect(pred.indexOf('department.in.(')).toBe(0);
    expect(pred.lastIndexOf('.in.(')).toBeLessThan(pred.indexOf('imatch'));
  });
  it('a plan with no department buyer has no in.(…) clause at all', () => {
    expect(buyerPredicate([resolveBuyer('NASA'), resolveBuyer('Defense Logistics Agency')], ['department', 'sub_tier'])).not.toMatch(/\.in\.\(/);
  });
});

/**
 * Release Bay PR #3624 (Independent Review B): the Map's agency presets send the BARE cabinet name
 * ("HOMELAND SECURITY", "VETERANS AFFAIRS", "HEALTH AND HUMAN SERVICES"), which is not an alias key and has no
 * "department" word, so the boundary never applied on the Map and USDA's Office of Homeland Security and
 * Emergency Coordination leaked into Homeland Security. A cabinet department is anchored however it is named.
 */
describe('every cabinet-department Map preset is anchored exactly as MCP names it', () => {
  const OFFICE_LEAK = ['AGRICULTURE, DEPARTMENT OF', 'OFFICE OF HOMELAND SECURITY AND EMERGENCY COORDINATION'] as const;
  // What SAM writes in `department` for each preset's department (independent oracle, not derived from the code).
  const SAM_DEPARTMENT: Record<string, string> = {
    DEFENSE: 'DEPT OF DEFENSE',
    'VETERANS AFFAIRS': 'VETERANS AFFAIRS, DEPARTMENT OF',
    INTERIOR: 'INTERIOR, DEPARTMENT OF THE',
    'HOMELAND SECURITY': 'HOMELAND SECURITY, DEPARTMENT OF',
    AGRICULTURE: 'AGRICULTURE, DEPARTMENT OF',
    'HEALTH AND HUMAN SERVICES': 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF',
    'STATE, DEPARTMENT': 'STATE, DEPARTMENT OF',
    JUSTICE: 'JUSTICE, DEPARTMENT OF',
    COMMERCE: 'COMMERCE, DEPARTMENT OF',
    ENERGY: 'ENERGY, DEPARTMENT OF',
    TRANSPORTATION: 'TRANSPORTATION, DEPARTMENT OF',
    LABOR: 'LABOR, DEPARTMENT OF',
    TREASURY: 'TREASURY, DEPARTMENT OF THE',
  };
  const cabinet = AGENCY_PRESETS.filter((p) => !NON_CABINET_AGENCY_PRESET_MATCHES.includes(p.match));

  it('every preset is sorted into cabinet / non-cabinet, and the oracle covers every cabinet one', () => {
    expect(cabinet.map((p) => p.match).sort()).toEqual(Object.keys(SAM_DEPARTMENT).sort());
    for (const m of NON_CABINET_AGENCY_PRESET_MATCHES) expect(AGENCY_PRESETS.some((p) => p.match === m)).toBe(true);
  });

  it.each(cabinet.map((p) => [p.name, p.match]))('%s (%s) is anchored', (_name, match) => {
    const b = resolveBuyer(match);
    expect(b.anchored?.length, `${match} must carry an anchored set`).toBeGreaterThan(0);
    for (const k of b.anchored || []) expect(b.identity.map((w) => [...new Set(w)].sort().join(' '))).toContain(k);
  });

  it.each(cabinet.map((p) => [p.name, p.match]))('%s (%s) keeps its department column and rejects the Office of Homeland Security', (_name, match) => {
    const buyers = [resolveBuyer(match)];
    expect(buyerMatches(buyers, [SAM_DEPARTMENT[match], 'SOME SUB-AGENCY'])).toBe(true);
    // The Office sits under USDA, so only the Agriculture preset may keep that row (through USDA's own department column).
    expect(buyerMatches(buyers, [...OFFICE_LEAK])).toBe(match === 'AGRICULTURE');
    expect(buyerMatches(buyers, [OFFICE_LEAK[1], null])).toBe(false);
  });

  it('the bare Map needle and the MCP forms anchor the same department set', () => {
    const same = (a: string, b: string) => {
      const x = resolveBuyer(a).anchored || [];
      const y = resolveBuyer(b).anchored || [];
      expect(x.length).toBeGreaterThan(0);
      for (const k of x) expect(y).toContain(k);
    };
    same('HOMELAND SECURITY', 'DHS');
    same('HOMELAND SECURITY', 'Department of Homeland Security');
    same('VETERANS AFFAIRS', 'VA');
    same('VETERANS AFFAIRS', 'Department of Veterans Affairs');
    same('HEALTH AND HUMAN SERVICES', 'HHS');
    same('HEALTH AND HUMAN SERVICES', 'Department of Health and Human Services');
  });

  it('the bare form leaves USDA out of Homeland Security on both columns, as the MCP form does', () => {
    for (const needle of ['HOMELAND SECURITY', 'DHS', 'Department of Homeland Security']) {
      expect(buyerMatches([resolveBuyer(needle)], ['AGRICULTURE, DEPARTMENT OF', 'OFFICE OF HOMELAND SECURITY AND EMERGENCY COORDINATION']), needle).toBe(false);
      expect(buyerMatches([resolveBuyer(needle)], ['OFFICE OF HOMELAND SECURITY AND EMERGENCY COORDINATION', null]), needle).toBe(false);
      expect(buyerMatches([resolveBuyer(needle)], ['HOMELAND SECURITY, DEPARTMENT OF', 'US IMMIGRATION AND CUSTOMS ENFORCEMENT']), needle).toBe(true);
    }
  });

  it('all cabinet presets selected together (one shared shape clause per column) still refuse every Office-of leak', () => {
    const all = cabinet.map((p) => resolveBuyer(p.match));
    for (const office of ['Homeland Security', 'Education', 'Transportation', 'Energy', 'Labor', 'Justice', 'Defense', 'Veterans Affairs']) {
      expect(buyerMatches(all, ['AGRICULTURE, DEPARTMENT OF', `OFFICE OF ${office.toUpperCase()}`]), office).toBe(buyerMatches(all, ['AGRICULTURE, DEPARTMENT OF', null]));
      expect(buyerMatches(all, [`OFFICE OF ${office.toUpperCase()}`, null]), office).toBe(false);
    }
    expect(buyerMatches(all, ['OFFICE OF HOMELAND SECURITY AND EMERGENCY COORDINATION', null])).toBe(false);
    expect(buyerMatches(all, ['HOMELAND SECURITY, DEPARTMENT OF', null])).toBe(true);
  });

  it('anchors only the cabinet departments: a bare non-department name is still a whole-word match', () => {
    expect(resolveBuyer('GENERAL SERVICES').anchored).toBeUndefined();
    expect(resolveBuyer('NATIONAL AERONAUTICS').anchored).toBeUndefined();
    expect(resolveBuyer('ENVIRONMENTAL PROTECTION').anchored).toBeUndefined();
  });
});

describe('"Office of <Department>" under an unrelated parent is not the department', () => {
  const row = (buyer: string, department: string, subTier: string | null) =>
    buyerMatches([resolveBuyer(buyer)], [department, subTier]);

  it.each([
    ['Department of Homeland Security', 'Office of Homeland Security'],
    ['Department of Education', 'Office of Education'],
    ['Department of Transportation', 'Office of Transportation'],
    ['Department of Energy', 'Office of Energy'],
    ['Department of Labor', 'Office of Labor'],
    ['Department of Justice', 'Office of Justice'],
    ['Department of Defense', 'Office of Defense'],
    ['HOMELAND SECURITY', 'Office of Homeland Security'],
    ['DOT', 'Office for Transportation'],
  ])('%s does not admit "%s" under an unrelated department', (buyer, office) => {
    expect(row(buyer, 'AGRICULTURE, DEPARTMENT OF', office)).toBe(false);
    expect(row(buyer, office, null)).toBe(false);
    expect(row(buyer, office.toUpperCase(), office)).toBe(false);
  });

  it('unrelated "United States …" agencies are not a department (and unlisted "United States Department of …" spellings are not matched)', () => {
    // Exact spelling (2026-12-22): production spells USDA "AGRICULTURE, DEPARTMENT OF" / "Department of Agriculture" only.
    expect(row('USDA', 'AGRICULTURE, DEPARTMENT OF', null)).toBe(true);
    expect(row('Department of Agriculture', 'UNITED STATES DEPARTMENT OF AGRICULTURE', 'FOREST SERVICE')).toBe(false);
    for (const other of ['United States Mint', 'UNITED STATES SECRET SERVICE', 'United States Postal Service', 'UNITED STATES CAPITOL POLICE', 'United States Agency for International Development']) {
      for (const dept of ['Department of Agriculture', 'Department of Homeland Security', 'Department of State', 'Department of the Treasury']) {
        expect(row(dept, other, other), `${dept} / ${other}`).toBe(false);
      }
    }
  });

  it('measured over every name in the alias table and the component rules, a department matches only its own names', () => {
    const names = new Set<string>();
    for (const [k, v] of Object.entries((aliasData as { aliases: Record<string, string> }).aliases)) { names.add(k); names.add(v); }
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      const o = n as Record<string, unknown>;
      for (const k of ['name', 'fullName']) if (typeof o[k] === 'string') names.add(o[k] as string);
      for (const a of (o.aliases as string[] | undefined) || []) names.add(a);
      for (const v of Object.values(o)) walk(v);
    };
    walk(componentRules);
    expect(names.size).toBeGreaterThan(500);
    const depts = [
      'Department of Homeland Security', 'Department of Veterans Affairs', 'Department of Health and Human Services',
      'Department of Agriculture', 'Department of Transportation', 'Department of Energy', 'Department of Labor',
      'Department of Education', 'Department of Justice', 'Department of Commerce', 'Department of the Interior',
      'Department of the Treasury', 'Department of State', 'Department of Defense', 'Department of Housing and Urban Development',
    ];
    for (const d of depts) {
      const buyers = [resolveBuyer(d)];
      expect(buyers[0].anchored?.length, d).toBeGreaterThan(0);
      for (const n of names) {
        if (!buyerMatches(buyers, [n])) continue;
        const own = n === d || resolveBuyerIdentity(n).canonical === d;
        expect(own, `${d} admitted "${n}"`).toBe(true);
      }
    }
  });
});

describe('the article comes from the department, not from how the customer typed it (Codex P2 on #3624)', () => {
  it.each([
    ['Department of Interior', 'INTERIOR, DEPARTMENT OF THE', 'Department of the Interior'],
    ['Department of Treasury', 'TREASURY, DEPARTMENT OF THE', 'Department of the Treasury'],
    ['Interior Department', 'INTERIOR, DEPARTMENT OF THE', 'Department of the Interior'],
    ['Department of the Interior', 'INTERIOR, DEPARTMENT OF THE', 'Department of the Interior'],
  ])('%s matches the live SAM and Recompete spellings', (buyer, sam, rec) => {
    const b = [resolveBuyer(buyer)];
    expect(buyerMatches(b, [sam], ['department'])).toBe(true);
    expect(buyerMatches(b, [rec], ['awarding_agency'])).toBe(true);
  });
});

describe('only the 15 executive departments are anchored; other "Department …" names keep whole-word matching (Codex P2 #2 on #3624)', () => {
  it.each([
    ['DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)', 'DEPT OF DEFENSE', 'DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)'],
    ['Department of Defense Education Activity', 'Department of Defense', 'Department of Defense Education Activity'],
  ])('%s still matches its own row', (buyer, dept, sub) => {
    const b = resolveBuyer(buyer);
    expect(b.anchored).toBeUndefined();
    expect(buyerMatches([b], [dept, sub])).toBe(true);
  });
  it('the anchored set is exactly the 15 executive departments', () => {
    expect([...ANCHORED_DEPARTMENT_KEYS].sort()).toEqual([
      'affairs veterans', 'agriculture', 'commerce', 'defense', 'development housing urban', 'education', 'energy',
      'health human services', 'homeland security', 'interior', 'justice', 'labor', 'state', 'transportation', 'treasury',
    ]);
  });
  it('a cabinet department is still anchored (and still keeps DoDEA out)', () => {
    const ed = resolveBuyer('Department of Education');
    expect(ed.anchored).toEqual(['education']);
    expect(buyerMatches([ed], ['DEPT OF DEFENSE', 'DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)'])).toBe(false);
  });
});

describe('a recognized department is spelled from its canonical name, never from the customer wording (Codex P2 #3 on #3624)', () => {
  it.each([
    ['Department of Health & Human Services', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'Department of Health and Human Services'],
    ['Department of Housing & Urban Development', 'HOUSING AND URBAN DEVELOPMENT, DEPARTMENT OF', 'Department of Housing and Urban Development'],
    ['HEALTH HUMAN SERVICES', 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'Department of Health and Human Services'],
    ['Interior', 'INTERIOR, DEPARTMENT OF THE', 'Department of the Interior'],
  ])('%s matches the live SAM and Recompete spellings', (buyer, sam, rec) => {
    const b = [resolveBuyer(buyer)];
    expect(buyerMatches(b, [sam], ['department'])).toBe(true);
    expect(buyerMatches(b, [rec], ['awarding_agency'])).toBe(true);
  });
});
