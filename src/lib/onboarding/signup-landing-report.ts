/**
 * The before/after count for "a finished signup lands on a question" (Eric, 2026-12-24). Pure: the script
 * scripts/report-signup-landing.mts reads the rows (read-only) and hands them here.
 *
 * For each 14-day window (BEFORE = the 14 days before the change, AFTER = the 14 days from it):
 *   - finishedSignup: distinct accounts whose onboarding completion succeeded (user_engagement onboarding_step,
 *     step=completion, status=success) in the window. If AFTER < BEFORE, the change is reverted.
 *   - trials: Mindy trials that started in the window (stripe_subscriptions.trial_start).
 *   - askedDayOne: of those trials, the ones that sent at least one chat message within 24 h of trial_start.
 *   - paidBy14: of those trials whose 14 days have ENDED, the ones with a completed purchase (amount > 0) in
 *     (trial_start, trial_start + 14 d]. A trial still inside its 14 days is `pending`, never counted as unpaid.
 */
const DAY = 86_400_000;

export interface TrialRow { email: string; customerId: string | null; trialStart: string }
export interface ChatRow { email: string; createdAt: string }
export interface PurchaseRow { email: string | null; customerId: string | null; amountCents: number | null; createdAt: string }
export interface CompletionRow { email: string; createdAt: string }

export interface WindowCounts {
  from: string;
  to: string;
  finishedSignup: number;
  trials: number;
  askedDayOne: number;
  /** Trials whose 14 days ended by `now` (the denominator of paidBy14). */
  trialsMatured: number;
  paidBy14: number;
  /** Trials still inside their 14 days: not yet known, never "unpaid". */
  pending: number;
}

export interface LandingReport {
  changeAt: string;
  before: WindowCounts;
  after: WindowCounts;
  /** The revert rule: fewer finished signups after the change than before. Null until the AFTER window is complete. */
  revert: boolean | null;
}

const t = (iso: string) => Date.parse(iso);
const norm = (e: string | null | undefined) => (e || '').trim().toLowerCase();

function countWindow(from: number, to: number, now: number, rows: {
  trials: TrialRow[]; chats: ChatRow[]; purchases: PurchaseRow[]; completions: CompletionRow[];
}): WindowCounts {
  const inWin = (ms: number) => ms >= from && ms < to;
  const finished = new Set(rows.completions.filter((c) => inWin(t(c.createdAt))).map((c) => norm(c.email)).filter(Boolean));
  const trials = rows.trials.filter((r) => inWin(t(r.trialStart)) && norm(r.email));

  const chatsByEmail = new Map<string, number[]>();
  for (const c of rows.chats) {
    const e = norm(c.email);
    if (!e) continue;
    (chatsByEmail.get(e) ?? chatsByEmail.set(e, []).get(e)!).push(t(c.createdAt));
  }

  let asked = 0, matured = 0, paid = 0, pending = 0;
  for (const tr of trials) {
    const start = t(tr.trialStart);
    if ((chatsByEmail.get(norm(tr.email)) ?? []).some((ms) => ms >= start && ms < start + DAY)) asked++;
    if (start + 14 * DAY > now) { pending++; continue; }
    matured++;
    const bought = rows.purchases.some((p) => (p.amountCents ?? 0) > 0
      && (norm(p.email) === norm(tr.email) || (!!tr.customerId && p.customerId === tr.customerId))
      && t(p.createdAt) > start && t(p.createdAt) <= start + 14 * DAY);
    if (bought) paid++;
  }
  return {
    from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    finishedSignup: finished.size, trials: trials.length, askedDayOne: asked,
    trialsMatured: matured, paidBy14: paid, pending,
  };
}

export function landingReport(changeAt: string, now: number, rows: {
  trials: TrialRow[]; chats: ChatRow[]; purchases: PurchaseRow[]; completions: CompletionRow[];
}): LandingReport {
  const c = t(changeAt);
  if (!Number.isFinite(c)) throw new Error(`invalid change date: ${changeAt}`);
  const before = countWindow(c - 14 * DAY, c, now, rows);
  const after = countWindow(c, c + 14 * DAY, now, rows);
  const afterComplete = now >= c + 14 * DAY;
  return { changeAt: new Date(c).toISOString(), before, after, revert: afterComplete ? after.finishedSignup < before.finishedSignup : null };
}
