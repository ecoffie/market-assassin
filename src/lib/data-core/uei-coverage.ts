/**
 * Customer UEI coverage — a tracked daily number (2026-11-29).
 *
 * Why: the pursuit outcome loop (tasks/PRD-pursuit-outcome-loop.md) can only say "won" for an owner whose profile
 * UEI (user_identity_profile.uei) matches the awardee. Measured 2026-11-29 (Claude Local): 81 of 674 pursuit owners
 * had one (12%). PRD §5.5 (UEI capture at the first market map) exists to move this number, so it is snapshotted
 * daily into daily_metric_snapshots and shown on /admin/data-inventory with its denominator.
 *
 * Definitions (each count is DISTINCT lower-cased emails, metrics-excluded accounts removed):
 *   pursuit_owners            emails owning ≥1 user_pipeline row
 *   pursuit_owners_with_uei   …of those, with a well-formed UEI on user_identity_profile
 *   active_accounts           user_notification_settings rows with is_active = true
 *   active_accounts_with_uei  …of those, with a well-formed UEI
 * "Well-formed" = 12 letters/digits after trimming (SAM's UEI shape). Anything else is not counted as a UEI.
 *
 * Unknown is never zero: if any read fails the four keys are NOT written for that day, and the reader reports the
 * pair as null (unknown) unless both numerator and denominator exist for the same snapshot date.
 */

export const UEI_COVERAGE_KEYS = {
  pursuitOwners: 'pursuit_owners',
  pursuitOwnersWithUei: 'pursuit_owners_with_uei',
  activeAccounts: 'active_accounts',
  activeAccountsWithUei: 'active_accounts_with_uei',
} as const;

/**
 * Shown under the card. The timing caveat matters: snapshot-metrics stamps every row with YESTERDAY's date
 * (it runs just after midnight UTC and reports the day that just ended), but these four keys are read from the
 * live tables at run time. So the value under date D is the state at the START of D+1, not an average over D.
 */
export const UEI_COVERAGE_BASIS =
  'Distinct accounts with a well-formed UEI on user_identity_profile, out of pursuit owners (user_pipeline) and active accounts (user_notification_settings.is_active). Snapshotted daily by snapshot-metrics; metrics-excluded accounts removed. Timing: the row is dated the previous day (UTC) but measured when the job runs, so a date shows the state at the start of the following day. The outcome loop can only say "won" for an owner with a UEI.';

export type UeiCoverageKey = (typeof UEI_COVERAGE_KEYS)[keyof typeof UEI_COVERAGE_KEYS];

const UEI_SHAPE = /^[A-Z0-9]{12}$/;

export function isWellFormedUei(v: unknown): boolean {
  return UEI_SHAPE.test(String(v ?? '').trim().toUpperCase());
}

const norm = (e: unknown) => String(e ?? '').trim().toLowerCase();

export function computeUeiCoverage(input: {
  pursuitOwnerEmails: Iterable<string | null>;
  activeAccountEmails: Iterable<string | null>;
  profiles: Iterable<{ user_email: string | null; uei: string | null }>;
  isExcluded: (email: string) => boolean;
}): Record<UeiCoverageKey, number> {
  const keep = (src: Iterable<string | null>) => {
    const s = new Set<string>();
    for (const raw of src) { const e = norm(raw); if (e && !input.isExcluded(e)) s.add(e); }
    return s;
  };
  const withUei = new Set<string>();
  for (const p of input.profiles) if (isWellFormedUei(p.uei)) withUei.add(norm(p.user_email));
  const owners = keep(input.pursuitOwnerEmails);
  const active = keep(input.activeAccountEmails);
  const count = (s: Set<string>) => [...s].filter((e) => withUei.has(e)).length;
  return {
    [UEI_COVERAGE_KEYS.pursuitOwners]: owners.size,
    [UEI_COVERAGE_KEYS.pursuitOwnersWithUei]: count(owners),
    [UEI_COVERAGE_KEYS.activeAccounts]: active.size,
    [UEI_COVERAGE_KEYS.activeAccountsWithUei]: count(active),
  } as Record<UeiCoverageKey, number>;
}

export interface CoverageRatio { withUei: number; total: number }
export interface UeiCoverageReading {
  /** The snapshot date read (the latest date carrying the pursuit-owner pair), or null when none exists. */
  date: string | null;
  pursuitOwners: CoverageRatio | null;
  activeAccounts: CoverageRatio | null;
}

/**
 * Read the latest stored day. A pair is reported only when BOTH its numerator and denominator were stored for that
 * same date; otherwise it is null (unknown) — never 0 of N or N of 0.
 */
export function readUeiCoverage(rows: Array<{ snapshot_date: string; metric_key: string; value: number | string }>): UeiCoverageReading {
  const byDate = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const n = Number(r.value);
    if (!Number.isFinite(n)) continue;
    const m = byDate.get(r.snapshot_date) ?? new Map<string, number>();
    m.set(r.metric_key, n);
    byDate.set(r.snapshot_date, m);
  }
  const dates = [...byDate.keys()].sort();
  const date = [...dates].reverse().find((d) => {
    const m = byDate.get(d)!;
    return m.has(UEI_COVERAGE_KEYS.pursuitOwners) || m.has(UEI_COVERAGE_KEYS.activeAccounts);
  }) ?? null;
  if (!date) return { date: null, pursuitOwners: null, activeAccounts: null };
  const m = byDate.get(date)!;
  const pair = (num: string, den: string): CoverageRatio | null =>
    m.has(num) && m.has(den) && m.get(num)! <= m.get(den)! ? { withUei: m.get(num)!, total: m.get(den)! } : null;
  return {
    date,
    pursuitOwners: pair(UEI_COVERAGE_KEYS.pursuitOwnersWithUei, UEI_COVERAGE_KEYS.pursuitOwners),
    activeAccounts: pair(UEI_COVERAGE_KEYS.activeAccountsWithUei, UEI_COVERAGE_KEYS.activeAccounts),
  };
}

/** "81 of 674 (12%)" — or "unknown" when the pair was not stored. */
export function formatCoverage(r: CoverageRatio | null): string {
  if (!r) return 'unknown';
  if (r.total === 0) return '0 of 0';
  return `${r.withUei.toLocaleString('en-US')} of ${r.total.toLocaleString('en-US')} (${Math.round((100 * r.withUei) / r.total)}%)`;
}
