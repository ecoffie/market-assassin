import { describe, it, expect } from 'vitest';
import aliasData from '@/data/agency-aliases.json';
import prunedFixture from './__fixtures__/buyer-pruned-singles.json';
import { resolveBuyer, buyerMatches, buyerPredicate, departmentRegex } from './buyer';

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

describe('department anchoring adds one shape clause per column, however many departments', () => {
  // Measured 2026-12-22: the Map's agency filter already returns 500 "Bad Request" from 74 agencies on main
  // (URL length). A shape clause per department set moved that to 58; one shared clause per column keeps it.
  it('15 cabinet departments → exactly one shape clause per column', () => {
    const depts = ['Agriculture', 'Commerce', 'Defense', 'Education', 'Energy', 'Health and Human Services', 'Homeland Security',
      'Housing and Urban Development', 'Justice', 'Labor', 'State', 'Transportation', 'Veterans Affairs', 'the Interior', 'the Treasury']
      .map((d) => resolveBuyer(`Department of ${d}`));
    const pred = buyerPredicate(depts, ['department', 'sub_tier'])!;
    expect(pred.match(/imatch\."\^/g)).toHaveLength(2);
  });
  it('a plan with no department buyer has no shape clause at all', () => {
    expect(buyerPredicate([resolveBuyer('NASA'), resolveBuyer('Defense Logistics Agency')], ['department', 'sub_tier'])).not.toMatch(/imatch\."\^/);
  });
});

describe('the department clause stays cheap to evaluate', () => {
  // Measured 2026-12-22 on the preview: a whole-value regex with a word alternation under a star cost 15 s
  // at 45 agencies (4.6 s on main) and hit the 8 s statement timeout at 51. The name clause has no repeated
  // group: it is one anchored alternation of department names.
  it('has no repeated group', () => {
    const re = departmentRegex(['transportation', 'health and human services', 'interior']);
    expect(re).not.toMatch(/\)[*+]/);
    expect(re.startsWith('^')).toBe(true);
    expect(re.endsWith('$')).toBe(true);
  });
});
