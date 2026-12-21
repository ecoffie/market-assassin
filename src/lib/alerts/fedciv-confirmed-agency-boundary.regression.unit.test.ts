/**
 * DURABLE REGRESSION SUITE — Explicit customer target agencies are hard constraints.
 *
 * Fails immediately if keyword relevance, default sources (`dla_dibbs`, `navy_neco`),
 * or automated profile updates override a `user_confirmed` FedCiv agency boundary across:
 *   1. Recommendations hero card (`GET /api/app/hot-opportunity`)
 *   2. Market Dashboard list + stats (`GET /api/mi-dashboard`)
 *   3. Daily briefings (`buildSamGreenBriefing`)
 *   4. Alert / cache boundary enforcement (`compileProfileAgencies` / `filterByProfileAgencies`)
 *   5. Automated profile updates (`agenciesSourceForUserWrite` / `mergeBriefingProfile`)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  FEDCIV_CONFIRMED_PROFILE,
  buildFedCivBoundarySamCorpus,
  type RegressionSamRow,
} from './__fixtures__/fedciv-confirmed-agency-boundary.fixture';
import { compileProfileAgencies, filterByProfileAgencies } from './agency-match';
import { agenciesSourceForUserWrite } from '@/lib/profile/agencies-provenance';
import { buildSamGreenBriefing } from '@/lib/briefings/delivery/sam-green-email-template';
import { buildSaveProfileTargetingPatch } from '@/lib/alerts/save-profile-patch';
import { scanAgencyScopedStats, type StatsScanRow } from '@/lib/mi-dashboard/agency-stats';

type MockProfile = typeof FEDCIV_CONFIRMED_PROFILE & {
  agencies_source: 'user_confirmed' | 'auto_seeded' | null;
};

const state: {
  profile: MockProfile;
  samRows: RegressionSamRow[];
  samQueryCount: number;
  failOnSamQueryNumber: number | null;
} = {
  profile: { ...FEDCIV_CONFIRMED_PROFILE },
  samRows: [],
  samQueryCount: 0,
  failOnSamQueryNumber: null,
};

function makeFakeSupabase() {
  return {
    from(table: string) {
      if (table === 'user_notification_settings') {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: state.profile, error: null }),
        };
        return chain;
      }
      if (table === 'user_pipeline') {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          neq: async () => ({ data: [], error: null }),
        };
        return chain;
      }
      if (table === 'sam_opportunities') {
        let inIds: string[] | null = null;
        let rangeBounds: [number, number] | null = null;
        let limitN: number | null = null;
        let eqDept: string | null = null;
        let eqType: string | null = null;
        let isHead = false;

        const run = () => {
          state.samQueryCount++;
          if (state.failOnSamQueryNumber !== null && state.samQueryCount === state.failOnSamQueryNumber) {
            return { data: null, count: null, error: { message: 'simulated statement timeout' } };
          }
          let rows = [...state.samRows];
          if (inIds) rows = rows.filter((r) => inIds!.includes(r.id));
          if (eqDept) rows = rows.filter((r) => r.department === eqDept);
          if (eqType) rows = rows.filter((r) => r.notice_type === eqType);
          const total = rows.length;
          if (rangeBounds) rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
          else if (limitN !== null) rows = rows.slice(0, limitN);
          return { data: isHead ? null : rows, count: total, error: null };
        };

        const chain: Record<string, unknown> = {
          select: (_cols?: string, opts?: { head?: boolean }) => {
            if (opts?.head) isHead = true;
            return chain;
          },
          eq: (col: string, val: unknown) => {
            if (col === 'department') eqDept = String(val);
            if (col === 'notice_type') eqType = String(val);
            return chain;
          },
          gt: () => chain,
          lt: () => chain,
          or: () => chain,
          ilike: () => chain,
          in: (col: string, vals: string[]) => {
            if (col === 'id') inIds = vals;
            return chain;
          },
          order: () => chain,
          limit: (n: number) => {
            limitN = n;
            return chain;
          },
          range: (from: number, to: number) => {
            rangeBounds = [from, to];
            return chain;
          },
          then: (resolve: (v: unknown) => void) => resolve(run()),
        };
        return chain;
      }
      throw new Error(`Unexpected mock table: ${table}`);
    },
  };
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => makeFakeSupabase(),
}));

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => ({ ok: true }),
}));

vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: '', asClient: false }),
  clientNotificationEmail: (id: string) => `client+${id}@example.com`,
}));

vi.mock('@/lib/resilience/last-good', () => ({
  saveSnapshot: async () => {},
  readSnapshot: async () => null,
  freshMeta: () => ({ fresh: true }),
  degradedMeta: () => ({ fresh: false }),
}));

vi.mock('@/lib/sam/newer-version', () => ({
  findNewerVersion: async () => null,
  newerVersionNote: () => null,
}));

import { GET as getHotOpportunity } from '@/app/api/app/hot-opportunity/route';
import { GET as getMiDashboard } from '@/app/api/mi-dashboard/route';
import { DEFAULT_MAX_STATS_SCAN } from '@/lib/mi-dashboard/agency-stats';

describe('FedCiv confirmed target-agency boundary — durable regression fixture', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    delete process.env.COLLAB_DEMO_TITLE;
    state.profile = { ...FEDCIV_CONFIRMED_PROFILE, agencies_source: 'user_confirmed' };
    state.samRows = buildFedCivBoundarySamCorpus();
    state.samQueryCount = 0;
    state.failOnSamQueryNumber = null;
  });

  it('GET /api/app/hot-opportunity excludes higher-scoring DoD Navy "Warehouse" opp and selects an in-boundary FedCiv opp', async () => {
    const req = new NextRequest(
      `http://localhost/api/app/hot-opportunity?email=${encodeURIComponent(state.profile.user_email)}`,
    );
    const res = await getHotOpportunity(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.hot).not.toBeNull();
    // Must NEVER pick the Navy Warehouse or DCMA or Army DoD opp despite higher keyword+PSC+deadline rank.
    expect(body.hot.noticeId).not.toMatch(/^dod-/);
    expect(body.hot.noticeId).not.toBe('va-off-boundary-004');
    expect(String(body.hot.agency || '')).not.toMatch(/DEFENSE|NAVY|ARMY|AIR FORCE|DCMA/i);
    // Must pick a real in-boundary FedCiv opportunity.
    const chosen = state.samRows.find((r) => r.notice_id === body.hot.noticeId);
    expect(chosen?.inBoundary).toBe(true);
    expect(chosen?.isDoD).toBe(false);
  });

  it('GET /api/mi-dashboard enforces confirmed FedCiv agency boundary in list mode and mode=stats', async () => {
    const listReq = new NextRequest(
      `http://localhost/api/mi-dashboard?email=${encodeURIComponent(state.profile.user_email)}&limit=50`,
    );
    const listRes = await getMiDashboard(listReq);
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();

    const returnedIds = (listBody.opportunities || []).map((o: { notice_id: string }) => o.notice_id);
    expect(returnedIds.length).toBe(4);
    expect(returnedIds.every((id: string) => id.startsWith('fedciv-'))).toBe(true);
    expect(returnedIds.some((id: string) => id.startsWith('dod-') || id === 'va-off-boundary-004')).toBe(false);

    const statsReq = new NextRequest(
      `http://localhost/api/mi-dashboard?email=${encodeURIComponent(state.profile.user_email)}&mode=stats`,
    );
    const statsRes = await getMiDashboard(statsReq);
    expect(statsRes.status).toBe(200);
    const statsBody = await statsRes.json();

    expect(statsBody.stats.totalActive).toBe(4);
    const statDepts = (statsBody.stats.topAgencies || []).map((a: { department: string }) => a.department);
    expect(statDepts).not.toContain('DEPT OF DEFENSE');
    expect(statDepts).not.toContain('VETERANS AFFAIRS, DEPARTMENT OF');
  });

  it('buildSamGreenBriefing excludes all DoD and off-target agencies from opportunities and deadlinesThisWeek', () => {
    const samOpps = state.samRows.map((r) => ({
      noticeId: r.notice_id,
      title: r.title,
      solicitationNumber: r.solicitation_number,
      naicsCode: r.naics_code,
      classificationCode: r.psc_code,
      description: r.description,
      department: r.department,
      subTier: r.sub_tier,
      office: r.office,
      postedDate: r.posted_date,
      responseDeadline: r.response_deadline,
      archiveDate: r.archive_date,
      setAside: r.set_aside_code,
      setAsideDescription: r.set_aside_description,
      noticeType: r.notice_type,
      active: r.active,
      placeOfPerformance: { city: r.pop_city, state: r.pop_state, zip: r.pop_zip, country: r.pop_country },
      uiLink: r.ui_link,
      lastModifiedDate: r.posted_date,
    }));

    const briefing = buildSamGreenBriefing(samOpps, {
      naicsCodes: state.profile.naics_codes,
      agencies: state.profile.agencies,
      agenciesSource: state.profile.agencies_source,
      keywords: state.profile.keywords,
      businessType: state.profile.business_type,
    });

    expect(briefing.opportunities.length).toBeGreaterThan(0);
    for (const opp of briefing.opportunities) {
      expect(opp.noticeId).toMatch(/^fedciv-/);
      expect(`${opp.parentAgency || ''} ${opp.agency}`).not.toMatch(/DEFENSE|NAVY|ARMY|VETERANS AFFAIRS/i);
    }
    for (const dl of briefing.deadlinesThisWeek) {
      expect(dl.samNoticeId).toMatch(/^fedciv-/);
      expect(`${dl.parentAgency || ''} ${dl.agency}`).not.toMatch(/DEFENSE|NAVY|ARMY|VETERANS AFFAIRS/i);
    }
  });

  it('filterByProfileAgencies drops DoD regardless of default preferred_sources (dla_dibbs, navy_neco), and keeps soft-boost when provenance is NULL/auto_seeded', () => {
    expect(state.profile.preferred_sources).toContain('dla_dibbs');
    expect(state.profile.preferred_sources).toContain('navy_neco');

    const confirmed = filterByProfileAgencies(
      state.samRows,
      state.profile.agencies,
      (r) => ({ department: r.department, subTier: r.sub_tier }),
      { agenciesSource: 'user_confirmed' },
    );
    expect(confirmed.applied).toBe(true);
    expect(confirmed.droppedOffAgency).toBe(4);
    expect(confirmed.rows.every((r) => r.inBoundary && !r.isDoD)).toBe(true);

    const compiled = compileProfileAgencies(state.profile.agencies, { agenciesSource: 'user_confirmed' });
    expect(compiled.toptiers.has('Department of Defense')).toBe(false);

    // Provenance safety: unknown (null) or auto_seeded rows are NOT hard-filtered.
    for (const unconfirmed of [null, 'auto_seeded'] as const) {
      const res = filterByProfileAgencies(
        state.samRows,
        state.profile.agencies,
        (r) => ({ department: r.department, subTier: r.sub_tier }),
        { agenciesSource: unconfirmed },
      );
      expect(res.applied).toBe(false);
      expect(res.rows.length).toBe(state.samRows.length);
    }
  });

  it('automated and partial profile saves cannot overwrite confirmed FedCiv agencies or downgrade provenance', () => {
    // Re-sending unchanged list on unrelated preference save leaves provenance untouched (never downgrades).
    expect(
      agenciesSourceForUserWrite(state.profile.agencies, state.profile.agencies),
    ).toBeUndefined();

    // Partial save (e.g. updating NAICS or business type without agencies) omits both agencies and agencies_source.
    const partialPatch = buildSaveProfileTargetingPatch({
      rowExists: true,
      existingAgencies: state.profile.agencies,
      expandedNaics: ['541519'],
      targetAgencies: [],
    });
    expect(partialPatch).not.toHaveProperty('agencies');
    expect(partialPatch).not.toHaveProperty('agencies_source');

    // Re-submitting the unchanged confirmed agency list omits agencies_source so it cannot downgrade.
    const unchangedPatch = buildSaveProfileTargetingPatch({
      rowExists: true,
      existingAgencies: state.profile.agencies,
      expandedNaics: [],
      targetAgencies: [...state.profile.agencies],
    });
    expect(unchangedPatch).not.toHaveProperty('agencies_source');
  });

  it('generic keyword search in profile mode does NOT override confirmed agencies, while explicit broader scope (?scope=all, omitted email, or ?agency=) does', async () => {
    // Generic keyword search in "Your Profile" mode (?email=...&search=Warehouse): MUST preserve FedCiv boundary (0 DoD).
    const profileSearchReq = new NextRequest(
      `http://localhost/api/mi-dashboard?email=${encodeURIComponent(state.profile.user_email)}&search=Warehouse&limit=50`,
    );
    const profileSearchRes = await getMiDashboard(profileSearchReq);
    expect(profileSearchRes.status).toBe(200);
    const profileSearchBody = await profileSearchRes.json();
    const profileSearchIds = (profileSearchBody.opportunities || []).map((o: { notice_id: string }) => o.notice_id);
    expect(profileSearchIds.length).toBe(4);
    expect(profileSearchIds.every((id: string) => id.startsWith('fedciv-'))).toBe(true);
    expect(profileSearchIds).not.toContain('dod-navy-warehouse-001');

    // Explicit broader scope #1: ?scope=all (or omitting email via "All Opportunities" toggle) allows DoD results.
    const broaderScopeReq = new NextRequest(
      `http://localhost/api/mi-dashboard?email=${encodeURIComponent(state.profile.user_email)}&scope=all&search=Warehouse&limit=50`,
    );
    const broaderScopeRes = await getMiDashboard(broaderScopeReq);
    expect(broaderScopeRes.status).toBe(200);
    const broaderScopeBody = await broaderScopeRes.json();
    const broaderScopeIds = (broaderScopeBody.opportunities || []).map((o: { notice_id: string }) => o.notice_id);
    expect(broaderScopeIds).toContain('dod-navy-warehouse-001');

    // Explicit broader scope #2: explicit ?agency=Defense filter overrides passive agency boundary.
    const agencyReq = new NextRequest(
      `http://localhost/api/mi-dashboard?email=${encodeURIComponent(state.profile.user_email)}&agency=Defense&limit=50`,
    );
    const agencyRes = await getMiDashboard(agencyReq);
    expect(agencyRes.status).toBe(200);
    const agencyBody = await agencyRes.json();
    const agencyIds = (agencyBody.opportunities || []).map((o: { notice_id: string }) => o.notice_id);
    expect(agencyIds).toContain('dod-navy-warehouse-001');
  });

  it('GET /api/app/hot-opportunity stops on partial page without extra query and bails cleanly on mid-pagination error', async () => {
    // 8 rows < PAGE_SIZE (1000): should query sam_opportunities exactly once (no wasted empty second page).
    const req = new NextRequest(
      `http://localhost/api/app/hot-opportunity?email=${encodeURIComponent(state.profile.user_email)}`,
    );
    const res = await getHotOpportunity(req);
    expect(res.status).toBe(200);
    expect(state.samQueryCount).toBe(1);

    // Mid-pagination error on page 2 after 1,000 rows on page 1 must bail cleanly with hot:null instead of scoring partial pages.
    state.samQueryCount = 0;
    state.failOnSamQueryNumber = 2;
    const baseRow = state.samRows.find((r) => r.inBoundary)!;
    state.samRows = Array.from({ length: 1005 }, (_, i) => ({
      ...baseRow,
      id: `row-page-${i}`,
      notice_id: `fedciv-page-${i}`,
      // Put DoD on rows 1..999 so pool.length stays < 400 and triggers page 2.
      department: i === 0 ? baseRow.department : 'DEPT OF DEFENSE',
      sub_tier: i === 0 ? baseRow.sub_tier : 'DEPT OF THE NAVY',
    }));
    const errRes = await getHotOpportunity(req);
    expect(errRes.status).toBe(200);
    const errBody = await errRes.json();
    expect(errBody.hot).toBeNull();
    expect(state.samQueryCount).toBe(2);
  });

  it('scanAgencyScopedStats scans >25,000 excluded DoD rows to find matching NASA row, and flags truncation instead of reporting 0 when safety ceiling is hit', async () => {
    const compiled = compileProfileAgencies(state.profile.agencies, { agenciesSource: 'user_confirmed' });
    const futureIso = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    const sevenDaysIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const dodRow: StatsScanRow = {
      department: 'DEPT OF DEFENSE',
      sub_tier: 'DEPT OF THE NAVY',
      notice_type: 'Solicitation',
      response_deadline: futureIso,
    };
    const nasaRow: StatsScanRow = {
      department: 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
      sub_tier: 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
      notice_type: 'Solicitation',
      response_deadline: futureIso,
    };

    // Case 1: 25,000 excluded DoD rows followed by 1 matching NASA row -> scans to exhaustion and returns exact totalActive: 1.
    const total25k = 25001;
    const exhausted = await scanAgencyScopedStats({
      sevenDaysFromNowIso: sevenDaysIso,
      matchesAgency: (d, s) => compiled.matches(d, s),
      fetchPage: async (from, to, includeExactCount) => {
        const end = Math.min(to + 1, total25k);
        const rows: StatsScanRow[] = [];
        for (let i = from; i < end; i++) {
          rows.push(i === total25k - 1 ? nasaRow : dodRow);
        }
        return { rows, exactTotal: includeExactCount ? total25k : null };
      },
    });
    expect(exhausted.complete).toBe(true);
    expect(exhausted.truncated).toBe(false);
    if (exhausted.complete) {
      expect(exhausted.totalActive).toBe(1);
      expect(exhausted.agencyCounts['NATIONAL AERONAUTICS AND SPACE ADMINISTRATION']).toBe(1);
      expect(exhausted.agencyCounts['DEPT OF DEFENSE']).toBeUndefined();
    }

    // Case 2: Excluded rows exceed maxScanRows before reaching NASA row -> MUST report truncated (never totalActive: 0).
    const truncated = await scanAgencyScopedStats({
      sevenDaysFromNowIso: sevenDaysIso,
      matchesAgency: (d, s) => compiled.matches(d, s),
      pageSize: 2,
      maxScanRows: 4,
      fetchPage: async (from, to, includeExactCount) => {
        const corpus = [dodRow, dodRow, dodRow, dodRow, nasaRow];
        return {
          rows: corpus.slice(from, to + 1),
          exactTotal: includeExactCount ? corpus.length : null,
        };
      },
    });
    expect(truncated.complete).toBe(false);
    expect(truncated.truncated).toBe(true);
    if (!truncated.complete) {
      expect(truncated.scannedRows).toBe(4);
      expect(truncated.exactTotal).toBe(5);
    }
  });
});

describe('confirmed-agency route scans: excluded agencies must not starve in-boundary rows (PR #3561 review 7914654377)', () => {
  const email = () => encodeURIComponent(state.profile.user_email);
  const dashboardUrl = (qs: string) => `http://localhost/api/mi-dashboard?email=${email()}&${qs}`;

  /** Cheap excluded-agency (DoD) rows that occupy raw-scan budget ahead of in-boundary rows. */
  const excludedRows = (n: number): RegressionSamRow[] => {
    const template = buildFedCivBoundarySamCorpus().find((r) => r.isDoD)!;
    return Array.from({ length: n }, (_, i) => ({
      ...template,
      id: `filler-${i}`,
      notice_id: `dod-filler-${i}`,
      solicitation_number: `FILLER-${i}`,
    }));
  };

  const nasaRow = (id: string, daysToDeadline: number): RegressionSamRow => ({
    ...buildFedCivBoundarySamCorpus().find((r) => r.inBoundary)!,
    id,
    notice_id: `fedciv-${id}`,
    solicitation_number: `NASA-${id}`,
    department: 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
    sub_tier: 'NASA SHARED SERVICES CENTER',
    response_deadline: new Date(Date.now() + daysToDeadline * 24 * 60 * 60 * 1000).toISOString(),
  });

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    delete process.env.COLLAB_DEMO_TITLE;
    state.profile = { ...FEDCIV_CONFIRMED_PROFILE, agencies_source: 'user_confirmed' };
    state.samRows = buildFedCivBoundarySamCorpus();
    state.samQueryCount = 0;
    state.failOnSamQueryNumber = null;
  });

  it('GET mode=stats counts in-boundary rows behind 60,000 excluded rows through the route (3561 head reported totalActive 0)', async () => {
    state.samRows = [...excludedRows(60_000), nasaRow('late-a', 3), nasaRow('late-b', 20)];

    const res = await getMiDashboard(new NextRequest(dashboardUrl('mode=stats')));
    expect(res.status).toBe(200);
    const { stats } = await res.json();
    expect(stats.totalActive).toBe(2);
    expect(stats.urgentCount).toBe(1);
    expect(stats.topAgencies).toEqual([
      { department: 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION', count: 2 },
    ]);
  });

  it('GET mode=stats refuses (503, truncated) rather than reporting a capped scan when the runaway ceiling is hit', async () => {
    state.samRows = [nasaRow('early', 3), ...excludedRows(DEFAULT_MAX_STATS_SCAN + 1_000), nasaRow('beyond', 20)];

    const res = await getMiDashboard(new NextRequest(dashboardUrl('mode=stats')));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.truncated).toBe(true);
    expect(body.stats).toBeUndefined();
  });

  it.each([null, 'auto_seeded'] as const)(
    'provenance %s keeps the soft-boost path: mode=stats is not agency-filtered and keeps exact DB counts',
    async (source) => {
      state.profile = { ...FEDCIV_CONFIRMED_PROFILE, agencies_source: source };
      const res = await getMiDashboard(new NextRequest(dashboardUrl('mode=stats')));
      expect(res.status).toBe(200);
      const { stats } = await res.json();
      expect(stats.totalActive).toBe(state.samRows.length);
    },
  );

  it('list mode returns in-boundary rows behind 30,000 excluded rows (old 25,000-row raw scan dropped them) and is not truncated', async () => {
    state.samRows = [...excludedRows(30_000), nasaRow('list-a', 5), nasaRow('list-b', 9)];

    const res = await getMiDashboard(new NextRequest(dashboardUrl('limit=50')));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = (body.opportunities || []).map((o: { notice_id: string }) => o.notice_id).sort();
    expect(ids).toEqual(['fedciv-list-a', 'fedciv-list-b']);
    expect(body.pagination.total).toBe(2);
    expect(body.pagination.truncated).toBeUndefined();
  });

  it('list mode marks pagination.truncated (total is a lower bound) when the raw-scan ceiling stops the scan early', async () => {
    state.samRows = [nasaRow('first', 5), ...excludedRows(DEFAULT_MAX_STATS_SCAN + 1_000)];

    const res = await getMiDashboard(new NextRequest(dashboardUrl('limit=50')));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pagination.total).toBe(1);
    expect(body.pagination.truncated).toBe(true);
  });

  it('hot-opportunity picks an in-boundary opportunity behind 12,000 excluded rows (old 10,000-row scan cap returned no card)', async () => {
    state.samRows = [...excludedRows(12_000), ...buildFedCivBoundarySamCorpus()];

    const res = await getHotOpportunity(
      new NextRequest(`http://localhost/api/app/hot-opportunity?email=${email()}`),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hot).not.toBeNull();
    expect(body.hot.noticeId).toMatch(/^fedciv-/);
  });
});
