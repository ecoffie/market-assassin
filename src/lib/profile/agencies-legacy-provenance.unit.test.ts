/**
 * REGRESSION — legacy `agencies_source IS NULL` lists (production audit, 2026-12-22).
 *
 * The confirmed-agency boundary (#3506) is off for every list saved before migration
 * 20261216, so customers who typed non-DoD agencies still received DoD notices
 * (76 of 79 delivered customers). NULL cannot simply be enforced: the same NULL rows hold
 * lists Mindy wrote (one identical top-10 list sits on 192 customers' rows), and enforcing
 * those would narrow a feed to agencies nobody chose.
 *
 * Fixtures are the SHAPES measured in production (agency strings only, no customer data).
 */
import { describe, expect, it } from 'vitest';
import {
  FEDCIV_CONFIRMED_PROFILE,
  buildFedCivBoundarySamCorpus,
} from '@/lib/alerts/__fixtures__/fedciv-confirmed-agency-boundary.fixture';
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';
import { agencySearchKeywords } from '@/lib/gov-contacts/agency-search';
import {
  ONBOARDING_AGENCY_CHIPS,
  keepsOtherAgencies,
  listIncludesDefense,
  planLegacyAgenciesPromotion,
} from './agencies-legacy-provenance';
import fs from 'node:fs';
import path from 'node:path';

const legacy = (agencies: string[]) => ({ agencies, agencies_source: null });

/** Mindy's own top-10 (deriveAgenciesFromProfile): identical on 192 production rows. */
const AUTO_DERIVED_TOP_10 = [
  'U.S. International Development Finance Corporation',
  'National Institutes of Health',
  'Securities and Exchange Commission',
  'Federal Aviation Administration',
  'U.S. Secret Service',
  'Export-Import Bank of the United States',
  'Department of Veterans Affairs',
  'Office of Procurement Operations',
  'Offices, Boards and Divisions',
  'Commodity Futures Trading Commission',
];

/** A customer's own typed list: abbreviations and quick-pick chips, no DoD. */
const CUSTOMER_TYPED_NON_DOD = FEDCIV_CONFIRMED_PROFILE.agencies;

describe('planLegacyAgenciesPromotion', () => {
  it('promotes a list the customer typed (chips and acronyms) that names no DoD component', () => {
    const plan = planLegacyAgenciesPromotion(legacy(CUSTOMER_TYPED_NON_DOD));
    expect(plan).toMatchObject({ promote: true, reason: 'customer_authored' });
    expect(plan.evidence).toEqual(expect.arrayContaining(['GSA', 'NASA', 'DHS']));
  });

  it("never promotes Mindy's own derived list (full official names are not authorship evidence)", () => {
    const plan = planLegacyAgenciesPromotion(legacy(AUTO_DERIVED_TOP_10));
    expect(plan).toEqual({ promote: false, reason: 'no_authorship_evidence', evidence: [] });
  });

  it('never promotes a row that already has provenance, and never an empty list', () => {
    expect(planLegacyAgenciesPromotion({ agencies: ['DHS'], agencies_source: 'auto_seeded' }).reason).toBe('has_provenance');
    expect(planLegacyAgenciesPromotion({ agencies: ['DHS'], agencies_source: 'user_confirmed' }).reason).toBe('has_provenance');
    expect(planLegacyAgenciesPromotion(legacy([])).reason).toBe('empty_list');
    expect(planLegacyAgenciesPromotion({ agencies: null, agencies_source: null }).reason).toBe('empty_list');
  });

  it('an agency the customer only SEARCHED is an inferred preference, not evidence', () => {
    expect(planLegacyAgenciesPromotion(legacy(['VA']), ['va']).reason).toBe('no_authorship_evidence');
    // A typed entry does not vouch for one search capture may have appended (Codex on #3614).
    expect(planLegacyAgenciesPromotion(legacy(['HHS', 'VA']), ['VA'])).toMatchObject({ promote: false, reason: 'includes_searched' });
    expect(planLegacyAgenciesPromotion(legacy(['HHS', 'VA']), ['NASA']).promote).toBe(true);
    expect(planLegacyAgenciesPromotion(legacy(['VA']), []).promote).toBe(true);
  });

  it('a list that names DoD is left alone: that is a separate, wider decision', () => {
    const plan = planLegacyAgenciesPromotion(legacy(['DHS', 'Army Corps']));
    expect(plan).toMatchObject({ promote: false, reason: 'includes_defense' });
    expect(listIncludesDefense(['NOAA', 'NAVFAC'])).toBe(true);
    expect(listIncludesDefense(['DHS', 'VA', 'GSA'])).toBe(false);
  });

  it.each([
    'SOCOM', 'USSOCOM', 'CENTCOM', 'AFRICOM', 'EUCOM', 'INDOPACOM', 'PACOM', 'NORTHCOM', 'SOUTHCOM',
    'STRATCOM', 'TRANSCOM', 'CYBERCOM', 'SPACECOM', 'NGB', 'National Guard', 'National Guard Bureau',
    'NSA', 'National Security Agency',
    'U.S. Central Command', 'US Special Operations Command', 'Indo-Pacific Command',
  ])('%s is a DoD component: it counts as defense and its list is never promoted', (term) => {
    expect(listIncludesDefense([term])).toBe(true);
    expect(listIncludesDefense(['DHS', term])).toBe(true);
    const plan = planLegacyAgenciesPromotion(legacy(['DHS', term]));
    expect(plan.promote).toBe(false);
    expect(plan.reason).not.toBe('customer_authored');
  });

  it('typed combatant-command / NGB / NSA lists land on includes_defense, not unresolved or customer_authored', () => {
    expect(planLegacyAgenciesPromotion(legacy(['SOCOM']))).toMatchObject({ promote: false, reason: 'includes_defense' });
    // 7 letters is not a typed-acronym form, so a lone CENTCOM has no authorship evidence; never promoted either way.
    expect(planLegacyAgenciesPromotion(legacy(['CENTCOM']))).toMatchObject({ promote: false, reason: 'no_authorship_evidence' });
    expect(planLegacyAgenciesPromotion(legacy(['NGB']))).toMatchObject({ promote: false, reason: 'includes_defense' });
    expect(planLegacyAgenciesPromotion(legacy(['NSA']))).toMatchObject({ promote: false, reason: 'includes_defense' });
    expect(planLegacyAgenciesPromotion(legacy(['DHS', 'CENTCOM']))).toMatchObject({ promote: false, reason: 'includes_defense' });
  });

  it.each(['DoW', 'DOW', 'dow', '  DoW  ', 'Department of War', 'DEPARTMENT OF WAR', 'war department', 'dod', '  DoD  ', 'DOD', 'socom', ' CentCom '])(
    'DoD name/spelling %j is recognised as defense regardless of case and whitespace',
    (term) => {
      expect(listIncludesDefense([term])).toBe(true);
      expect(planLegacyAgenciesPromotion(legacy(['DHS', term])).promote).toBe(false);
    },
  );

  it('a typed DoW / NSA / NGB list lands on includes_defense even though its other entries are checked second', () => {
    for (const term of ['DoW', 'NSA', 'NGB', 'SOCOM']) {
      expect(planLegacyAgenciesPromotion(legacy(['DHS', term]))).toMatchObject({ promote: false, reason: 'includes_defense' });
    }
    expect(planLegacyAgenciesPromotion(legacy(['DHS', 'GOV', 'DoW']))).toMatchObject({ reason: 'includes_defense' });
  });

  it('DoD recognition is local: it does not widen the shared alias table that Decision Makers search uses', () => {
    // Mapping these to "Department of Defense" in agency-aliases.json turned each into the whole
    // "Defense" department (the 56,521-row firehose). The backfill guard must not do that.
    for (const term of ['SOCOM', 'CENTCOM', 'NGB', 'NSA', 'DOW', 'Department of War']) {
      expect(agencySearchKeywords(term), term).not.toContain('Defense');
    }
    expect(agencySearchKeywords('DoD')).toContain('Defense');
  });

  it('every alias key and canonical target the shared table resolves to a command or the National Guard is defense', () => {
    const aliases = (JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/data/agency-aliases.json'), 'utf8')) as { aliases: Record<string, string> }).aliases;
    const isComponent = (target: string) => / Command \(/.test(target) || target === 'National Guard Bureau';
    const targets = [...new Set(Object.values(aliases).filter(isComponent))];
    const keys = Object.entries(aliases).filter(([, v]) => isComponent(v)).map(([k]) => k);
    expect(targets).toHaveLength(12); // 11 combatant commands + National Guard Bureau; a new one must be reviewed here
    for (const t of [...targets, ...keys, 'United States Special Operations Command', 'Special Ops', 'Special Operations']) {
      expect(listIncludesDefense([t]), t).toBe(true);
      expect(listIncludesDefense(['DHS', t]), `DHS + ${t}`).toBe(true);
      expect(planLegacyAgenciesPromotion(legacy(['DHS', t])).promote, `plan DHS + ${t}`).toBe(false);
    }
  });

  it.each([
    'U.S. Africa Command (AFRICOM)', 'U.S. Central Command (CENTCOM)', 'U.S. European Command (EUCOM)',
    'U.S. Indo-Pacific Command (INDOPACOM)', 'U.S. Northern Command (NORTHCOM)', 'U.S. Southern Command (SOUTHCOM)',
    'U.S. Special Operations Command (SOCOM)', 'U.S. Strategic Command (STRATCOM)', 'U.S. Transportation Command (TRANSCOM)',
    'U.S. Cyber Command (CYBERCOM)', 'U.S. Space Command (SPACECOM)', 'National Security Agency (NSA)',
    'United States Special Operations Command', 'Special Ops', 'Special Operations',
  ])('%j skips with includes_defense beside DHS or VA and never widens the shared table to "Defense"', (term) => {
    expect(listIncludesDefense([term])).toBe(true);
    for (const other of ['DHS', 'VA']) {
      expect(planLegacyAgenciesPromotion(legacy([other, term]))).toMatchObject({ promote: false, reason: 'includes_defense' });
    }
    expect(agencySearchKeywords(term)).not.toContain('Defense');
  });

  it('non-defense neighbours are not swept in (DHS, CISA, ODNI, NNSA, Coast Guard)', () => {
    for (const term of ['DHS', 'CISA', 'ODNI', 'NNSA', 'USCG', 'VA', 'GSA']) {
      expect(listIncludesDefense([term]), term).toBe(false);
    }
    expect(planLegacyAgenciesPromotion(legacy(['DHS', 'ODNI'])).promote).toBe(true);
  });

  it('never promotes when an entry is unresolved: the boundary would silently drop it and narrow the feed', () => {
    const plan = planLegacyAgenciesPromotion(legacy(['DHS', 'GOV']));
    expect(plan).toMatchObject({ promote: false, reason: 'unresolved_entries' });
  });

  it('the chip list matches the three UIs that offer the chips', () => {
    for (const file of [
      'src/app/app/onboarding/page.tsx',
      'src/app/alerts/signup/page.tsx',
      'src/components/briefings/OnboardingWizard.tsx',
      'src/components/briefings/SettingsPanel.tsx',
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      const m = src.match(/const QUICK_AGENCIES = \[([^\]]*)\]/);
      expect(m, file).toBeTruthy();
      const chips = [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
      for (const chip of chips) expect(ONBOARDING_AGENCY_CHIPS, `${file}: ${chip}`).toContain(chip);
    }
  });
});

describe('an explicit "show me others too" answer outranks the backfill', () => {
  const decided = (keep_others: unknown) => ({ ...legacy(['DHS', 'VA']), aggregated_profile: { agency_list_decision: { keep_others, updated_at: 't' } } });

  it('skips a typed, otherwise promotable list when keep_others is true', () => {
    expect(planLegacyAgenciesPromotion(legacy(['DHS', 'VA'])).promote).toBe(true);
    expect(planLegacyAgenciesPromotion(decided(true))).toEqual({ promote: false, reason: 'keeps_others', evidence: [] });
  });

  it('only a literal true counts: false, missing, string or malformed values do not block', () => {
    for (const v of [false, undefined, 'true', 1, null]) expect(planLegacyAgenciesPromotion(decided(v)).promote, String(v)).toBe(true);
    for (const agg of [null, undefined, {}, [], 'x', { agency_list_decision: 'x' }, { agency_list_decision: [] }]) {
      expect(keepsOtherAgencies(agg)).toBe(false);
      expect(planLegacyAgenciesPromotion({ ...legacy(['DHS', 'VA']), aggregated_profile: agg }).promote).toBe(true);
    }
    expect(keepsOtherAgencies({ other: 1, agency_list_decision: { keep_others: true } })).toBe(true);
  });
});

describe('customer outcome: legacy lists through the delivery boundary', () => {
  const corpus = buildFedCivBoundarySamCorpus().filter((r) => r.active);
  const buyer = (r: { department: string; sub_tier: string }) => ({ department: r.department, subTier: r.sub_tier });
  const defenseNotices = (rows: typeof corpus) => rows.filter((r) => /DEFENSE|NAVY|ARMY|AIR FORCE/i.test(`${r.department} ${r.sub_tier}`));

  it('precondition: the corpus holds DoD notices a NULL-provenance list still receives today', () => {
    const before = filterByProfileAgencies(corpus, CUSTOMER_TYPED_NON_DOD, buyer, { agenciesSource: null });
    expect(before.applied).toBe(false);
    expect(defenseNotices(before.rows).length).toBeGreaterThan(0);
  });

  it('a promoted customer-typed list receives zero DoD notices and keeps every in-boundary notice', () => {
    const plan = planLegacyAgenciesPromotion(legacy(CUSTOMER_TYPED_NON_DOD));
    expect(plan.promote).toBe(true);
    const after = filterByProfileAgencies(corpus, CUSTOMER_TYPED_NON_DOD, buyer, { agenciesSource: 'user_confirmed' });
    expect(after.applied).toBe(true);
    expect(defenseNotices(after.rows)).toHaveLength(0);
    expect(after.rows.length).toBeGreaterThan(0);
  });

  it("Mindy's derived list is left NULL, so that customer keeps receiving DoD notices (no regression)", () => {
    const plan = planLegacyAgenciesPromotion(legacy(AUTO_DERIVED_TOP_10));
    expect(plan.promote).toBe(false);
    const res = filterByProfileAgencies(corpus, AUTO_DERIVED_TOP_10, buyer, { agenciesSource: null });
    expect(res.applied).toBe(false);
    expect(res.rows).toHaveLength(corpus.length);
  });

  it('a customer with no saved agencies is untouched', () => {
    expect(planLegacyAgenciesPromotion(legacy([])).promote).toBe(false);
    const res = filterByProfileAgencies(corpus, [], buyer, { agenciesSource: null });
    expect(res.rows).toHaveLength(corpus.length);
  });

  it('a customer who wants DoD keeps it: a list naming DoD is never promoted', () => {
    const wantsDefense = ['DoD', 'DHS', 'GSA'];
    expect(planLegacyAgenciesPromotion(legacy(wantsDefense)).promote).toBe(false);
    const res = filterByProfileAgencies(corpus, wantsDefense, buyer, { agenciesSource: null });
    expect(defenseNotices(res.rows).length).toBeGreaterThan(0);
  });
});
