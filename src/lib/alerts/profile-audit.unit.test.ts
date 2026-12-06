import { describe, expect, it } from 'vitest';
import { auditProfile, deidentifiedExample, runOutcome, summarize, type ProfileAuditInput, type WeeklyRun } from './profile-audit';

// Synthetic profiles only.
const RETIRED = { '541519': '541519-merged-test', '333318': '333310' } as const;
const run = (status: WeeklyRun['status'], count: number | null, error: string | null = null): WeeklyRun => ({ alertDate: '2026-11-24', status, count, error });
const ZERO = run('skipped', 0, 'No matching opportunities found');
const p = (o: Partial<ProfileAuditInput>): ProfileAuditInput => ({
  paid: false, naics: ['541512'], keywords: [], runs: [run('sent', 5), run('sent', 5)], weeklyMatchesUncapped: 40,
  naicsWithoutActivity: [], retiredNaics: RETIRED, canonical: null,
  engagement: { sends: 4, opens: 2, clicks: 1, bounces: 0 }, suppressed: false, registered: { naics: ['541512'], psc: [] }, ...o,
});

describe('run outcomes: unknown is never zero', () => {
  it('maps each recorded outcome', () => {
    expect(runOutcome(run('sent', 5))).toBe('results');
    expect(runOutcome(ZERO)).toBe('zero');
    expect(runOutcome(run('failed', 0, 'open_search_failed'))).toBe('failed');
    expect(runOutcome(run('skipped', 0, 'No NAICS configured; keywords too generic to search'))).toBe('unsearchable');
    expect(runOutcome(run('skipped', 0, 'send_guard_blocked'))).toBe('not_a_results_run');
    expect(runOutcome(run('skipped', 0, 'not_eligible_at_send'))).toBe('not_a_results_run');
  });
});

describe('auditProfile', () => {
  it('a healthy profile has no problems and nothing unmeasured', () => {
    expect(auditProfile(p({}))).toEqual({ problems: [], unmeasured: [], completedRuns: 2 });
  });
  it('failed runs are results_unknown, never always_zero', () => {
    const a = auditProfile(p({ runs: [run('failed', 0), run('failed', 0), run('skipped', 0, 'send_guard_blocked')] }));
    expect(a.problems).toContain('results_unknown');
    expect(a.problems).not.toContain('always_zero');
  });
  it('always_zero needs at least two COMPLETED runs, all empty', () => {
    expect(auditProfile(p({ runs: [ZERO, ZERO, run('failed', 0)] })).problems).toContain('always_zero');
    expect(auditProfile(p({ runs: [ZERO, run('failed', 0)] })).problems).not.toContain('always_zero');
    expect(auditProfile(p({ runs: [ZERO, ZERO, run('sent', 3)] })).problems).not.toContain('always_zero');
  });
  it('breadth comes only from the uncapped count; unmeasured when absent', () => {
    expect(auditProfile(p({ weeklyMatchesUncapped: 250 })).problems).toContain('too_broad');
    const a = auditProfile(p({ weeklyMatchesUncapped: null }));
    expect(a.problems).not.toContain('too_broad');
    expect(a.unmeasured).toContain('breadth');
  });
  it('flags malformed, retired and no-activity NAICS; activity unmeasured is said, not assumed fine', () => {
    const a = auditProfile(p({ naics: ['5415', '333318', '999999'], naicsWithoutActivity: ['999999'] }));
    expect(a.problems).toEqual(expect.arrayContaining(['naics_malformed', 'naics_retired', 'naics_no_activity']));
    expect(auditProfile(p({ naicsWithoutActivity: null })).unmeasured).toContain('naics_activity');
  });
  it('keyword-only profiles are compared to the canonical plan', () => {
    const kw = { naics: [], keywords: ['synthetic phrase'] };
    expect(auditProfile(p({ ...kw, canonical: { status: 'needs_refinement', naics: [], psc: [], terms: [] } })).problems).toContain('keywords_unmapped');
    expect(auditProfile(p({ ...kw, canonical: { status: 'ok', naics: ['561720'], psc: ['S201'], terms: ['x'] } })).problems).toContain('canonical_adds_codes');
    expect(auditProfile(p({ ...kw, canonical: null })).unmeasured).toContain('canonical_plan');
  });
  it('engagement: no opens or clicks across 2+ sends; bounces and suppression flagged; missing data is unmeasured', () => {
    expect(auditProfile(p({ engagement: { sends: 3, opens: 0, clicks: 0, bounces: 0 } })).problems).toContain('no_engagement');
    expect(auditProfile(p({ engagement: { sends: 1, opens: 0, clicks: 0, bounces: 0 } })).problems).not.toContain('no_engagement');
    expect(auditProfile(p({ engagement: { sends: 3, opens: 1, clicks: 0, bounces: 1 } })).problems).toContain('bounced_or_suppressed');
    expect(auditProfile(p({ suppressed: true })).problems).toContain('bounced_or_suppressed');
    const a = auditProfile(p({ engagement: null, suppressed: null }));
    expect(a.unmeasured).toEqual(expect.arrayContaining(['engagement', 'suppression']));
  });
  it('UEI: none on file, or registered NAICS that share nothing with the alert', () => {
    expect(auditProfile(p({ registered: null })).problems).toContain('no_uei');
    expect(auditProfile(p({ registered: { naics: ['236220'], psc: [] } })).problems).toContain('registered_naics_differ');
    // A registration not in the mirror (empty) is not a disagreement.
    expect(auditProfile(p({ registered: { naics: [], psc: [] } })).problems).toEqual([]);
  });
});

describe('summary and examples', () => {
  it('counts paid vs free per class and lists unmeasured separately', () => {
    const rows = [
      { paid: true, audit: auditProfile(p({ paid: true, registered: null })) },
      { paid: false, audit: auditProfile(p({ registered: null, weeklyMatchesUncapped: null })) },
      { paid: false, audit: auditProfile(p({})) },
    ];
    const s = summarize(rows);
    expect(s.profiles).toEqual({ paid: 1, free: 2 });
    expect(s.byClass.no_uei).toEqual({ paid: 1, free: 1 });
    expect(s.unmeasured.breadth).toEqual({ paid: 0, free: 1 });
    expect(s.noProblemFound).toEqual({ paid: 0, free: 1 });
  });
  it('an example never carries keyword text', () => {
    const input = p({ naics: [], keywords: ['Acme Secret Product Name'], canonical: { status: 'ok', naics: ['541512'], psc: [], terms: ['acme'] } });
    const ex = deidentifiedExample(input, auditProfile(input));
    expect(JSON.stringify(ex)).not.toMatch(/Acme|acme/);
    expect(ex).toMatchObject({ keywordCount: 1, canonicalWouldSearch: { status: 'ok', naics: ['541512'], termCount: 1 } });
  });
});
