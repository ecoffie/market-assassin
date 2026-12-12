/**
 * Pure helpers for scripts/recompete-followon-v2-sample.ts (read-only hand-check sampler). Kept out of the script so the
 * call logic is unit-tested without a database or network. Unknown is never a verdict: a failed lookup, a missing award,
 * or a missing UEI on either side is UNKNOWN, never LOST.
 */

export type ImpliedCall = 'KEPT' | 'LOST' | 'UNKNOWN';
export type CandidateCheck = 'MATCH' | 'MISMATCH' | 'UNKNOWN';

/** A USAspending lookup result: an award, an `{ error }` marker (HTTP or thrown), or null (not found). */
export type UsaLookup = Record<string, unknown> | { error: string } | null | undefined;

export function normUei(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  return s ? s : null;
}

function lookupError(l: UsaLookup): string | null {
  if (l && typeof l === 'object' && 'error' in l && (l as { error?: unknown }).error) return String((l as { error: unknown }).error);
  return null;
}

function awardUei(l: UsaLookup): string | null {
  if (!l || typeof l !== 'object' || lookupError(l)) return null;
  return normUei((l as Record<string, unknown>)['Recipient UEI']);
}

/** KEPT when the predecessor's recipient UEI equals the row's incumbent UEI; LOST when both are known and differ; else UNKNOWN. */
export function impliedCall(pred: UsaLookup, rowIncumbentUei: unknown): ImpliedCall {
  const p = awardUei(pred);
  const r = normUei(rowIncumbentUei);
  if (!p || !r) return 'UNKNOWN';
  return p === r ? 'KEPT' : 'LOST';
}

/** The follow-on's own USAspending recipient must be the row's stored winner; a known mismatch marks the candidate WRONG. */
export function candidateCheck(fol: UsaLookup, rowIncumbentUei: unknown): CandidateCheck {
  const f = awardUei(fol);
  const r = normUei(rowIncumbentUei);
  if (!f || !r) return 'UNKNOWN';
  return f === r ? 'MATCH' : 'MISMATCH';
}

export function unknownReason(pred: UsaLookup, fol: UsaLookup, rowIncumbentUei: unknown): string | null {
  const reasons: string[] = [];
  const pe = lookupError(pred), fe = lookupError(fol);
  if (pe) reasons.push(`predecessor lookup failed: ${pe}`);
  else if (!pred) reasons.push('predecessor award not found');
  else if (!awardUei(pred)) reasons.push('predecessor has no recipient UEI');
  if (fe) reasons.push(`follow-on lookup failed: ${fe}`);
  if (!normUei(rowIncumbentUei)) reasons.push('row has no incumbent_uei');
  return reasons.length ? reasons.join('; ') : null;
}

export function summarize(rows: Array<{ implied_call: ImpliedCall; candidate_check: CandidateCheck }>) {
  const n = (c: ImpliedCall) => rows.filter((x) => x.implied_call === c).length;
  return {
    kept: n('KEPT'), lost: n('LOST'), unknown: n('UNKNOWN'),
    wrongCandidate: rows.filter((x) => x.candidate_check === 'MISMATCH').length,
  };
}

export function summaryLine(s: ReturnType<typeof summarize>): string {
  return `implied calls: KEPT ${s.kept}, LOST ${s.lost}, UNKNOWN ${s.unknown} · follow-on winner mismatch (WRONG candidate) ${s.wrongCandidate}`;
}

/** --n must be a positive integer; anything else throws instead of silently slicing zero rows. */
export function parseSampleSize(raw: string): number {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) throw new Error(`--n must be a positive integer, got "${raw}"`);
  const n = Number(t);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`--n must be a positive integer, got "${raw}"`);
  return n;
}
