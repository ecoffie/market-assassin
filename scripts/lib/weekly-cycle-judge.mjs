/**
 * Verdict for one weekly-alert cycle, judged on the CYCLE (did the drain finish and was everyone evaluated),
 * never on one window's status. Pure; shared by scripts/check-weekly-cycle.mjs and its unit test.
 *
 * The cycle is drained across several windows. Earlier windows hand off on purpose (`continuing`, or `partial`
 * from before that status existed), so their status is not a failure. What decides the cycle is its LAST run:
 *   success                     → drained (remaining = 0)
 *   continuing                  → still in progress: not a pass, not a failure (exit 2)
 *   error / partial / timeout   → the cycle ended with users pending: FAIL
 *   no run recorded             → cannot measure (exit 2), never a pass
 * plus: every active user who chose weekly has a row, and the cycle is not stuck at the legacy 750 ceiling.
 */
const PENDING = /(\d+) of (\d+) eligible/;

export function judgeWeeklyCycle({ runs, weeklyMissing, rowsCount }) {
  const ordered = [...runs].sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const last = ordered.at(-1) ?? null;
  const m = last?.error ? PENDING.exec(last.error) : null;
  const pending = last?.status === 'success' ? 0 : m ? Number(m[1]) : null;
  const eligible = m ? Number(m[2]) : null;
  const handoffs = ordered.slice(0, -1).filter((r) => r.status === 'continuing' || r.status === 'partial').length;

  const failures = [];
  if (weeklyMissing > 0) failures.push(`${weeklyMissing} explicit-weekly users never evaluated`);
  if (rowsCount === 750) failures.push('exactly 750 rows (still at the legacy ceiling)');

  if (!last) return { verdict: 'UNMEASURED', reason: 'no weekly-alerts run recorded for this cycle', pending, eligible, handoffs, failures };
  if (['error', 'partial', 'timeout'].includes(last.status)) {
    failures.unshift(`cycle ended with users pending (last run ${last.job_name} ${last.status}${pending != null ? `: ${pending} of ${eligible} pending` : ''})`);
  }
  if (failures.length) return { verdict: 'FAIL', pending, eligible, handoffs, failures, last };
  if (last.status === 'continuing') return { verdict: 'IN_PROGRESS', reason: `handoff in progress: ${pending ?? '?'} of ${eligible ?? '?'} pending; a later window continues`, pending, eligible, handoffs, failures, last };
  if (last.status === 'success') return { verdict: 'PASS', pending: 0, eligible, handoffs, failures, last };
  return { verdict: 'UNMEASURED', reason: `last run status '${last.status}' does not report completion`, pending, eligible, handoffs, failures, last };
}
