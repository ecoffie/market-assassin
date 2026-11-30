/**
 * READ-ONLY audit of alert profiles (Release Bay task from Eric, 2026-11-30): "helping improve all of our users'
 * searches and alerts. We have 3,000 free alert users." Step 1 sizes the opportunity. It changes nothing anyone receives.
 *
 * Pure: every input is passed in, so it is unit-tested on synthetic profiles. The script
 * (scripts/audit-alert-profiles.ts) gathers the inputs read-only and prints counts only.
 *
 * Unknown is never zero, here as everywhere:
 *   - a weekly run that FAILED (search error) is unknown, not "0 results";
 *   - a run skipped for eligibility or the send guard says nothing about results;
 *   - "always zero" needs at least two COMPLETED runs, all returning nothing;
 *   - breadth is NOT taken from alert_log: the logged count is AFTER the 5 (free) / 15 (pro) cap, so it cannot show
 *     "hundreds a week". It comes from a separate uncapped count, or is reported unmeasured.
 */

export type RunStatus = 'sent' | 'skipped' | 'failed';
export interface WeeklyRun { alertDate: string; status: RunStatus; count: number | null; error: string | null }

/** How the weekly cron records each outcome (src/app/api/cron/weekly-alerts/route.ts). */
export type RunOutcome = 'results' | 'zero' | 'unsearchable' | 'failed' | 'not_a_results_run';
export function runOutcome(r: WeeklyRun): RunOutcome {
  if (r.status === 'failed') return 'failed';
  if (r.status === 'sent') return r.count != null && r.count > 0 ? 'results' : 'not_a_results_run';
  const e = String(r.error ?? '');
  if (e === 'No matching opportunities found') return 'zero';
  if (e.startsWith('No NAICS configured')) return 'unsearchable';
  return 'not_a_results_run'; // not_eligible_at_send, send_guard_blocked, …
}

export interface ProfileAuditInput {
  paid: boolean;
  naics: string[];
  keywords: string[];
  /** The last 4 weekly cycles for this profile, any order. */
  runs: WeeklyRun[];
  /** Uncapped matches in the last 7 days from the same search; null = not measured. */
  weeklyMatchesUncapped: number | null;
  /** Codes with zero SAM notices on record (all time); null = activity not measured. */
  naicsWithoutActivity: string[] | null;
  /** NAICS 2022 merges: retired code → its successor. */
  retiredNaics: Readonly<Record<string, string>>;
  /** Canonical discovery plan for the keyword text (keyword profiles only); null = no keywords or plan failed. */
  canonical: { status: string; naics: string[]; psc: string[]; terms: string[] } | null;
  engagement: { sends: number; opens: number; clicks: number; bounces: number } | null;
  suppressed: boolean | null;
  /** null = no UEI on file; else the registration's NAICS/PSC (empty arrays = registration not in the mirror). */
  registered: { naics: string[]; psc: string[] } | null;
}

export type ProblemClass =
  | 'results_unknown'          // no completed weekly run in the window (all failed / not results runs / none)
  | 'always_zero'              // ≥2 completed runs, every one returned nothing (too narrow)
  | 'unsearchable'             // the cron skipped it: no NAICS and keywords too generic
  | 'too_broad'                // uncapped weekly matches ≥ BROAD_WEEKLY
  | 'naics_malformed'          // not a 6-digit code
  | 'naics_retired'            // a NAICS 2022 merged code
  | 'naics_no_activity'        // a code with no SAM notice on record
  | 'keywords_unmapped'        // keyword-only and the canonical plan finds nothing to search
  | 'canonical_adds_codes'     // keyword-only, and the canonical plan proposes NAICS/PSC the profile could use
  | 'no_engagement'            // ≥2 sends in the window, zero opens and zero clicks
  | 'bounced_or_suppressed'
  | 'no_uei'
  | 'registered_naics_differ'; // UEI on file, registered NAICS share no code with the alert

export const BROAD_WEEKLY = 100;
export const PROBLEM_CLASSES: readonly ProblemClass[] = [
  'results_unknown', 'always_zero', 'unsearchable', 'too_broad', 'naics_malformed', 'naics_retired', 'naics_no_activity',
  'keywords_unmapped', 'canonical_adds_codes', 'no_engagement', 'bounced_or_suppressed', 'no_uei', 'registered_naics_differ',
];

export interface ProfileAudit {
  problems: ProblemClass[];
  /** Measures that could not be taken for this profile (so a missing class is not read as "fine"). */
  unmeasured: Array<'breadth' | 'naics_activity' | 'engagement' | 'suppression' | 'canonical_plan'>;
  completedRuns: number;
}

export function auditProfile(p: ProfileAuditInput): ProfileAudit {
  const problems = new Set<ProblemClass>();
  const unmeasured: ProfileAudit['unmeasured'] = [];
  const outcomes = p.runs.map(runOutcome);
  const completed = outcomes.filter((o) => o === 'results' || o === 'zero');
  if (outcomes.includes('unsearchable')) problems.add('unsearchable');
  else if (!completed.length) problems.add('results_unknown');
  if (completed.length >= 2 && completed.every((o) => o === 'zero')) problems.add('always_zero');

  if (p.weeklyMatchesUncapped == null) unmeasured.push('breadth');
  else if (p.weeklyMatchesUncapped >= BROAD_WEEKLY) problems.add('too_broad');

  const codes = p.naics.map((c) => String(c).trim()).filter(Boolean);
  if (codes.some((c) => !/^\d{6}$/.test(c))) problems.add('naics_malformed');
  if (codes.some((c) => c in p.retiredNaics)) problems.add('naics_retired');
  if (p.naicsWithoutActivity == null) { if (codes.length) unmeasured.push('naics_activity'); }
  else if (p.naicsWithoutActivity.some((c) => codes.includes(c))) problems.add('naics_no_activity');

  const keywordOnly = !codes.length && p.keywords.some((k) => String(k).trim());
  if (keywordOnly) {
    if (!p.canonical) unmeasured.push('canonical_plan');
    else {
      const finds = p.canonical.naics.length + p.canonical.psc.length + p.canonical.terms.length;
      if (p.canonical.status !== 'ok' || finds === 0) problems.add('keywords_unmapped');
      else if (p.canonical.naics.length || p.canonical.psc.length) problems.add('canonical_adds_codes');
    }
  }

  if (!p.engagement) unmeasured.push('engagement');
  else {
    if (p.engagement.sends >= 2 && p.engagement.opens === 0 && p.engagement.clicks === 0) problems.add('no_engagement');
    if (p.engagement.bounces > 0) problems.add('bounced_or_suppressed');
  }
  if (p.suppressed == null) unmeasured.push('suppression');
  else if (p.suppressed) problems.add('bounced_or_suppressed');

  if (!p.registered) problems.add('no_uei');
  else if (codes.length && p.registered.naics.length && !p.registered.naics.some((c) => codes.includes(c))) problems.add('registered_naics_differ');

  return { problems: PROBLEM_CLASSES.filter((c) => problems.has(c)), unmeasured, completedRuns: completed.length };
}

export interface AuditSummary {
  profiles: { paid: number; free: number };
  byClass: Record<ProblemClass, { paid: number; free: number }>;
  unmeasured: Record<string, { paid: number; free: number }>;
  noProblemFound: { paid: number; free: number };
}

export function summarize(rows: Array<{ paid: boolean; audit: ProfileAudit }>): AuditSummary {
  const zero = () => ({ paid: 0, free: 0 });
  const s: AuditSummary = {
    profiles: zero(),
    byClass: Object.fromEntries(PROBLEM_CLASSES.map((c) => [c, zero()])) as AuditSummary['byClass'],
    unmeasured: {},
    noProblemFound: zero(),
  };
  for (const r of rows) {
    const k = r.paid ? 'paid' : 'free';
    s.profiles[k]++;
    for (const c of r.audit.problems) s.byClass[c][k]++;
    for (const u of r.audit.unmeasured) (s.unmeasured[u] ??= zero())[k]++;
    if (!r.audit.problems.length) s.noProblemFound[k]++;
  }
  return s;
}

/**
 * A de-identified example of a class: NAICS codes and counts only. Keyword TEXT is never printed (users type company
 * and product names into it); a keyword profile shows how many keywords it has and what the canonical plan found.
 */
export function deidentifiedExample(p: ProfileAuditInput, a: ProfileAudit): Record<string, unknown> {
  return {
    tier: p.paid ? 'paid' : 'free',
    naics: p.naics.slice(0, 6),
    keywordCount: p.keywords.filter((k) => String(k).trim()).length,
    completedRuns: a.completedRuns,
    resultsPerCompletedRun: p.runs.filter((r) => runOutcome(r) === 'results' || runOutcome(r) === 'zero').map((r) => (runOutcome(r) === 'zero' ? 0 : r.count)),
    weeklyMatchesUncapped: p.weeklyMatchesUncapped,
    canonicalWouldSearch: p.canonical ? { status: p.canonical.status, naics: p.canonical.naics.slice(0, 6), psc: p.canonical.psc.slice(0, 6), termCount: p.canonical.terms.length } : null,
    retiredToSuccessor: Object.fromEntries(p.naics.filter((c) => c in p.retiredNaics).map((c) => [c, p.retiredNaics[c]])),
    registeredNaicsSample: p.registered ? p.registered.naics.slice(0, 6) : null,
    problems: a.problems,
  };
}
