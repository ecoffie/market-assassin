/**
 * Study 5: which decided cases may enter a headline. identify.mts can pick the wrong contract (it compares firm, office
 * and dates, not the work), so a case counts only when someone has read its contract against the GAO decision and
 * recorded RIGHT in contract-audit-v3.csv. Pure: no files, no network.
 */
export interface AuditRow { b_number: string; piid: string; verdict: string }
interface Scored { b_number: string; result: string; award?: { piid: string } | null }

export const isDecided = (r: Scored) => r.result === 'YES' || r.result === 'NO';

/**
 * Every undecided case, plus the decided ones whose exact contract was audited RIGHT. Throws when a decided case has no
 * audit row for that contract: an unchecked contract is unknown, and must not be counted or quietly dropped.
 */
export function confirmedOnly<T extends Scored>(rows: T[], audit: AuditRow[]): T[] {
  const key = (b: string, piid: string) => `${b}|${piid}`;
  const verdicts = new Map(audit.map((a) => [key(a.b_number, a.piid), a.verdict]));
  const verdict = (r: T) => verdicts.get(key(r.b_number, r.award?.piid ?? ''));
  const known = ['RIGHT', 'WRONG', 'DOUBTFUL'];
  const unchecked = rows.filter((r) => isDecided(r) && !known.includes(verdict(r) ?? ''));
  if (unchecked.length) {
    throw new Error(`no headline: ${unchecked.length} decided case(s) have no contract audit: ${unchecked.map((r) => `${r.b_number} (${r.award?.piid ?? 'no contract'})`).join(', ')}`);
  }
  return rows.filter((r) => !isDecided(r) || verdict(r) === 'RIGHT');
}
