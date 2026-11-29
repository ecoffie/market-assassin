/**
 * Stuck-agent audit (adapted from pstack's hourly audit, MIT © 2026 Lauren Tan; docs/agents/pstack-practices.md).
 * REPORT ONLY: it classifies open PRs by their side effects (pushes, CI, mergeability), never by status text, and
 * changes nothing. The Watcher runs it hourly and routes the report.
 *
 *   stuck    red verify untouched > 2 h · verify pending > 90 min · conflict unresolved > 6 h · no push > 24 h and not green
 *   waiting  green and quiet: waiting on a reviewer or Eric. Not stuck; answer it.
 *   active   pushed recently, or CI still inside its normal window
 *   parked   no activity for > 14 days (listed as a count, not chased)
 */

export interface OpenPr {
  number: number;
  title: string;
  draft: boolean;
  headSha: string;
  /** ISO time of the head commit (the last push we can see). */
  headPushedAt: string;
  mergeable: boolean | null;
  verify: 'success' | 'failure' | 'pending' | 'missing';
  /** ISO time the verify run completed (failure) or started (pending), when known. */
  verifyAt: string | null;
  labels: string[];
}

export type AuditState = 'stuck' | 'waiting' | 'active' | 'parked';
export interface AuditRow { pr: number; title: string; state: AuditState; why: string; headSha: string }

const H = 3_600_000;
export const STUCK = { redUntouchedH: 2, pendingMin: 90, conflictH: 6, idleH: 24, parkedDays: 14 };

export function classifyPr(p: OpenPr, nowMs: number): AuditRow {
  const base = { pr: p.number, title: p.title, headSha: p.headSha.slice(0, 9) };
  const sincePush = (nowMs - Date.parse(p.headPushedAt)) / H;
  const sinceVerify = p.verifyAt ? (nowMs - Date.parse(p.verifyAt)) / H : null;
  if (sincePush > STUCK.parkedDays * 24) return { ...base, state: 'parked', why: `no push for ${Math.floor(sincePush / 24)} days` };
  if (p.verify === 'failure' && sinceVerify !== null && sinceVerify > STUCK.redUntouchedH) return { ...base, state: 'stuck', why: `verify red for ${sinceVerify.toFixed(1)} h with no new push` };
  if (p.verify === 'pending' && sinceVerify !== null && sinceVerify * 60 > STUCK.pendingMin) return { ...base, state: 'stuck', why: `verify pending for ${Math.round(sinceVerify * 60)} min` };
  if (p.mergeable === false && sincePush > STUCK.conflictH) return { ...base, state: 'stuck', why: `merge conflict, no push for ${sincePush.toFixed(1)} h` };
  if (p.verify !== 'success' && sincePush > STUCK.idleH) return { ...base, state: 'stuck', why: `no push for ${sincePush.toFixed(0)} h and verify is ${p.verify}` };
  if (p.verify === 'success' && p.mergeable !== false) return { ...base, state: 'waiting', why: `green${p.draft ? ' draft' : ''}, last push ${sincePush.toFixed(1)} h ago: waiting on review or Eric` };
  return { ...base, state: 'active', why: `last push ${sincePush.toFixed(1)} h ago, verify ${p.verify}` };
}

export function auditReport(rows: AuditRow[]): string {
  const by = (s: AuditState) => rows.filter((r) => r.state === s);
  const lines = [`Stuck-agent audit: ${by('stuck').length} stuck · ${by('waiting').length} waiting · ${by('active').length} active · ${by('parked').length} parked (report only)`];
  for (const s of ['stuck', 'waiting'] as const) for (const r of by(s)) lines.push(`  ${s === 'stuck' ? '✗' : '…'} #${r.pr} ${r.headSha} ${r.why} — ${r.title.slice(0, 70)}`);
  return lines.join('\n');
}

/** The newest non-skipped `verify` run decides (an older success never makes a later failure green). */
export function newestVerifyRun<T extends { id: number; status: string; conclusion: string | null; started_at: string | null }>(runs: T[]): T | null {
  return runs.filter((r) => r.conclusion !== 'skipped' && r.conclusion !== 'neutral')
    .sort((a, b) => (Date.parse(b.started_at ?? '') || 0) - (Date.parse(a.started_at ?? '') || 0) || b.id - a.id)[0] ?? null;
}
