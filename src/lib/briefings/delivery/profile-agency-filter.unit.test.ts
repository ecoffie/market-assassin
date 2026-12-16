import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildSamGreenBriefing } from './sam-green-email-template';
import type { SAMOpportunity } from '../pipelines/sam-gov';
import { selectComingBackRows } from '@/lib/alerts/coming-back-to-market';
import { findHiddenMatches, type HiddenCandidate } from '@/lib/alerts/hidden-match';
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';
import { scoreWeeklyContract, type WeeklyContract } from '../weekly-contracts';
import type { ExpiringContract } from '@/lib/recompete/query';

const FIXED_NOW = new Date('2026-12-15T12:00:00Z');

const FEDCIV_AGENCIES = [
  'Department of Health and Human Services (HHS)',
  'Department of Commerce (DOC)',
  'Department of Homeland Security (DHS)',
  'Department of the Interior (DOI)',
  'NOAA',
  'NIH',
];

function makeOpp(overrides: Partial<SAMOpportunity>): SAMOpportunity {
  return {
    noticeId: 'notice-1',
    title: 'Enterprise Cloud Modernization',
    solicitationNumber: 'SOL-001',
    naicsCode: '541512',
    classificationCode: 'DA01',
    description: 'Cloud and cybersecurity support services.',
    department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF',
    subTier: 'NATIONAL INSTITUTES OF HEALTH',
    office: 'OAMP',
    postedDate: '2026-12-14T00:00:00Z',
    responseDeadline: '2026-12-19T20:00:00Z',
    archiveDate: '2027-01-15T00:00:00Z',
    setAside: 'SBA',
    setAsideDescription: 'Total Small Business Set-Aside',
    noticeType: 'Sources Sought',
    active: true,
    placeOfPerformance: { state: 'MD', country: 'USA' },
    uiLink: 'https://sam.gov/opp/notice-1/view',
    lastModifiedDate: '2026-12-14T00:00:00Z',
    ...overrides,
  };
}

describe('profile target agency boundary across briefings and alerts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('buildSamGreenBriefing excludes DoD and non-target agencies from both opportunities and deadlinesThisWeek', () => {
    const mixed: SAMOpportunity[] = [
      makeOpp({
        noticeId: 'dod-1',
        title: 'Acquisition SI',
        department: 'DEPT OF DEFENSE',
        subTier: 'US SPECIAL OPERATIONS COMMAND (USSOCOM)',
        responseDeadline: '2026-12-18T20:00:00Z',
      }),
      makeOpp({
        noticeId: 'va-1',
        title: 'Enterprise Dental Record Platform',
        department: 'VETERANS AFFAIRS, DEPARTMENT OF',
        subTier: 'VETERANS AFFAIRS, DEPARTMENT OF',
        responseDeadline: '2026-12-17T20:00:00Z',
      }),
      makeOpp({
        noticeId: 'hhs-1',
        title: 'NIH Financial Management Systems Support',
        department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF',
        subTier: 'NATIONAL INSTITUTES OF HEALTH',
        responseDeadline: '2026-12-20T20:00:00Z',
      }),
      makeOpp({
        noticeId: 'doi-1',
        title: 'Interior Network Modernization',
        department: 'INTERIOR, DEPARTMENT OF THE',
        subTier: 'NATIONAL PARK SERVICE',
        responseDeadline: '2026-12-18T18:00:00Z',
      }),
    ];

    const briefing = buildSamGreenBriefing(mixed, {
      naicsCodes: ['541512'],
      agencies: FEDCIV_AGENCIES,
      agenciesSource: 'user_confirmed',
      keywords: ['cloud', 'network'],
    });

    expect(briefing.opportunities.map((o) => o.noticeId)).toEqual(['doi-1', 'hhs-1']);
    expect(briefing.deadlinesThisWeek.map((d) => d.samNoticeId)).toEqual(['doi-1', 'hhs-1']);
    expect(
      [...briefing.opportunities, ...briefing.deadlinesThisWeek].some((o) =>
        /defense|ussocom|veterans/i.test(`${o.agency || ''} ${o.parentAgency || ''}`),
      ),
    ).toBe(false);
  });

  it('buildSamGreenBriefing keeps all agencies when profile agencies is empty', () => {
    const mixed = [
      makeOpp({ noticeId: 'dod-1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' }),
      makeOpp({ noticeId: 'hhs-1', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NIH' }),
    ];

    const briefing = buildSamGreenBriefing(mixed, { naicsCodes: ['541512'], agencies: [] });
    expect(briefing.opportunities.map((o) => o.noticeId).sort()).toEqual(['dod-1', 'hhs-1']);
  });

  it('selectComingBackRows excludes DoD recompetes for fedciv-only profiles', () => {
    const makeContract = (id: string, agency: string): ExpiringContract => ({
      contract_id: id,
      piid: id,
      incumbent_name: 'ACME FEDERAL INC',
      awarding_agency: agency,
      awarding_sub_agency: agency,
      naics_code: '541512',
      naics_description: 'Computer Systems Design Services',
      psc_code: 'DA01',
      description: 'Enterprise cloud IT support services',
      total_obligation: 15_000_000,
      potential_total_value: 20_000_000,
      period_of_performance_start: '2023-01-01',
      period_of_performance_current_end: '2027-09-30',
      lead_time_months: 10,
    });

    const decision = selectComingBackRows({
      contracts: [
        makeContract('DOD-001', 'Department of Defense'),
        makeContract('HHS-001', 'Department of Health and Human Services'),
      ],
      count: 2,
      naicsCodes: ['541512'],
      profile: {
        storedNaics: ['541512'],
        agencies: FEDCIV_AGENCIES,
        agenciesSource: 'user_confirmed',
      },
    });

    expect(decision.kind).toBe('show');
    if (decision.kind === 'show') {
      expect(decision.rows.map((r) => r.contract_id)).toEqual(['HHS-001']);
    }
  });

  it('findHiddenMatches excludes DoD semantic matches for fedciv-only profiles', () => {
    const vec = [1, 0, 0, 0];
    const pool: HiddenCandidate[] = [
      {
        noticeId: 'dod-sow',
        title: 'Air Force Readiness Support',
        department: 'DEPT OF DEFENSE',
        subTier: 'DEPT OF THE AIR FORCE',
        naics: '541330',
        noticeType: 'Solicitation',
        deadline: '2027-01-15T20:00:00Z',
        postedDate: '2026-12-10T00:00:00Z',
        url: 'https://sam.gov/opp/dod-sow/view',
        vec: [1, 0, 0, 0],
      },
      {
        noticeId: 'dhs-sow',
        title: 'DHS Cyber Operations Support',
        department: 'HOMELAND SECURITY, DEPARTMENT OF',
        subTier: 'CYBERSECURITY AND INFRASTRUCTURE SECURITY AGENCY',
        naics: '541519',
        noticeType: 'Solicitation',
        deadline: '2027-01-20T20:00:00Z',
        postedDate: '2026-12-10T00:00:00Z',
        url: 'https://sam.gov/opp/dhs-sow/view',
        vec: [0.95, 0.1, 0, 0],
      },
    ];

    const hits = findHiddenMatches(vec, new Set(), pool, {
      threshold: 0.5,
      max: 5,
      agencies: FEDCIV_AGENCIES,
      agenciesSource: 'user_confirmed',
    });
    expect(hits.map((h) => h.noticeId)).toEqual(['dhs-sow']);
  });

  it('scoreWeeklyContract matches parenthetical agency names via anchored identity, not substring', () => {
    const base: WeeklyContract = {
      contractNumber: 'C-1',
      contractName: 'Enterprise Network Support',
      agency: 'Department of Health and Human Services',
      incumbent: 'INCUMBENT LLC',
      value: 5_000_000,
      naicsCode: '541512',
      expirationDate: '2027-06-30',
      daysUntilExpiration: 197,
      setAside: 'NONE',
      description: 'IT support',
    };

    const matched = scoreWeeklyContract(base, {
      savedNaics: ['541512'],
      pscCodes: [],
      keywords: [],
      agencies: ['Department of Health and Human Services (HHS)'],
    });
    const dod = scoreWeeklyContract(
      { ...base, agency: 'Department of Defense' },
      {
        savedNaics: ['541512'],
        pscCodes: [],
        keywords: [],
        agencies: ['Department of Health and Human Services (HHS)'],
      },
    );

    expect(matched.matchFactors).toContain('Agency');
    expect(dod.matchFactors).not.toContain('Agency');
  });

  it('auto-seeded and unknown-provenance (null/undefined) agencies keep all opportunities across daily briefing, coming back, and hidden matches', () => {
    const mixed = [
      makeOpp({ noticeId: 'dod-1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' }),
      makeOpp({ noticeId: 'hhs-1', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' }),
    ];

    for (const source of ['auto_seeded', null, undefined] as const) {
      const briefing = buildSamGreenBriefing(mixed, {
        naicsCodes: ['541512'],
        agencies: FEDCIV_AGENCIES,
        agenciesSource: source,
      });
      expect(briefing.opportunities.map((o) => o.noticeId).sort()).toEqual(['dod-1', 'hhs-1']);
    }

    const makeContract = (id: string, agency: string): ExpiringContract => ({
      contract_id: id,
      piid: id,
      incumbent_name: 'ACME FEDERAL INC',
      awarding_agency: agency,
      awarding_sub_agency: agency,
      naics_code: '541512',
      naics_description: 'Computer Systems Design Services',
      psc_code: 'DA01',
      description: 'Enterprise cloud IT support services',
      total_obligation: 15_000_000,
      potential_total_value: 20_000_000,
      period_of_performance_start: '2023-01-01',
      period_of_performance_current_end: '2027-09-30',
      lead_time_months: 10,
    });
    for (const source of ['auto_seeded', null, undefined] as const) {
      const cb = selectComingBackRows({
        contracts: [
          makeContract('DOD-001', 'Department of Defense'),
          makeContract('HHS-001', 'Department of Health and Human Services'),
        ],
        count: 2,
        naicsCodes: ['541512'],
        profile: { storedNaics: ['541512'], agencies: FEDCIV_AGENCIES, agenciesSource: source },
      });
      expect(cb.kind).toBe('show');
      if (cb.kind === 'show') {
        expect(cb.rows.map((r) => r.contract_id).sort()).toEqual(['DOD-001', 'HHS-001']);
      }
    }

    const vec = [1, 0, 0, 0];
    const pool: HiddenCandidate[] = [
      {
        noticeId: 'dod-sow',
        title: 'Air Force Readiness Support',
        department: 'DEPT OF DEFENSE',
        subTier: 'DEPT OF THE AIR FORCE',
        naics: '541330',
        noticeType: 'Solicitation',
        deadline: '2027-01-15T20:00:00Z',
        postedDate: '2026-12-10T00:00:00Z',
        url: 'https://sam.gov/opp/dod-sow/view',
        vec: [1, 0, 0, 0],
      },
    ];
    for (const source of ['auto_seeded', null, undefined] as const) {
      const hits = findHiddenMatches(vec, new Set(), pool, {
        threshold: 0.5,
        max: 5,
        agencies: FEDCIV_AGENCIES,
        agenciesSource: source,
      });
      expect(hits.map((h) => h.noticeId)).toEqual(['dod-sow']);
    }
  });

  it('all-typo agency list falls back to unfiltered on daily and weekly briefings (never 0 results / skipped email)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const mixed = [
        makeOpp({ noticeId: 'dod-1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' }),
        makeOpp({ noticeId: 'hhs-1', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' }),
      ];

      const briefing = buildSamGreenBriefing(mixed, {
        naicsCodes: ['541512'],
        agencies: ['IT services', 'Federal Civilian'],
        agenciesSource: 'user_confirmed',
      });
      expect(briefing.opportunities.map((o) => o.noticeId).sort()).toEqual(['dod-1', 'hhs-1']);

      const weeklyOpps = [
        { sourceId: 'w-1', agency: 'Department of Defense' },
        { sourceId: 'w-2', agency: 'NATIONAL INSTITUTES OF HEALTH' },
      ];
      const weeklyFiltered = filterByProfileAgencies(
        weeklyOpps,
        ['IT services', 'Federal Civilian'],
        (o) => ({ department: o.agency }),
        { agenciesSource: 'user_confirmed', logContext: 'weekly-briefing' },
      );
      expect(weeklyFiltered.applied).toBe(false);
      expect(weeklyFiltered.rows).toHaveLength(2);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('mixed typo + real list filters on the real agencies; sub-agency-only weekly/grant strings match parent toptier profiles', () => {
    const mixed = [
      makeOpp({ noticeId: 'dod-1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' }),
      makeOpp({ noticeId: 'hhs-1', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' }),
    ];

    const briefing = buildSamGreenBriefing(mixed, {
      naicsCodes: ['541512'],
      agencies: ['IT services', 'HHS', 'Dept of Typo'],
      agenciesSource: 'user_confirmed',
    });
    expect(briefing.opportunities.map((o) => o.noticeId)).toEqual(['hhs-1']);

    // Weekly opportunities and grants often carry sub-agency names in their single `agency` field.
    const weeklyAndGrantRows = [
      { id: 'nih-1', agency: 'NATIONAL INSTITUTES OF HEALTH' },
      { id: 'navsea-1', agency: 'NAVAL SEA SYSTEMS COMMAND' },
    ];
    const hhsKept = filterByProfileAgencies(
      weeklyAndGrantRows,
      ['HHS'],
      (r) => ({ department: r.agency }),
      { agenciesSource: 'user_confirmed' },
    );
    expect(hhsKept.rows.map((r) => r.id)).toEqual(['nih-1']);

    const dodKept = filterByProfileAgencies(
      weeklyAndGrantRows,
      ['Department of Defense'],
      (r) => ({ department: r.agency }),
      { agenciesSource: 'user_confirmed' },
    );
    expect(dodKept.rows.map((r) => r.id)).toEqual(['navsea-1']);
  });
});
