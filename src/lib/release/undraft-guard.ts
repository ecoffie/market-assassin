/**
 * Undraft guard. A pull request that leaves draft while `merge-gate` or any other required check on its head is not green
 * goes straight back to draft (#3627 left draft at fbb5dd80 while Codex's P1 had merge-gate red).
 *
 * GitHub has no server-side veto on "Ready for review", so the enforcement is a trusted workflow on main
 * (.github/workflows/undraft-guard.yml, started by merge-gate-on-review.yml on `ready_for_review`) that runs this decision
 * and converts the PR back to draft with the GraphQL `convertPullRequestToDraft` mutation. It never runs the PR's code.
 *
 * "Not green" is everything but success: failure, cancelled, timed out, still running, or no run at all. Unknown is never
 * green. The newest run of each required check on the head decides, queued or running re-runs included (trap T7).
 */
export interface RequiredCheck { context: string; integration_id?: number }

export interface UndraftRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at?: string | null;
  app: { id: number; slug?: string | null } | null;
}

export interface UndraftInput {
  isDraft: boolean;
  headSha: string;
  required: RequiredCheck[];
  runs: UndraftRun[];
}

export interface UndraftDecision {
  /** `redraft`: the PR left draft with a required check not green, so it must be converted back. */
  action: 'none' | 'redraft';
  reasons: string[];
  /** `red`: a required check on this head already failed, so waiting cannot help. `pending`: one is still running or has not reported. */
  blocking: 'red' | 'pending' | null;
}

/** The required checks the main ruleset names (docs/ops/main-ruleset.json is the record Eric applies in GitHub). */
export function requiredChecksFromRuleset(ruleset: unknown): RequiredCheck[] {
  const rules = (ruleset as { rules?: Array<{ type?: string; parameters?: { required_status_checks?: RequiredCheck[] } }> } | null)?.rules ?? [];
  return rules.filter((r) => r.type === 'required_status_checks').flatMap((r) => r.parameters?.required_status_checks ?? []).filter((c) => typeof c.context === 'string' && c.context.length > 0);
}

function stateOf(check: RequiredCheck, runs: UndraftRun[]): { ok: boolean; why: string; pending?: boolean } {
  // A skipped or neutral run (a duplicate trigger, a path filter) is not a verdict, same as newestVerify in train.ts.
  const mine = runs.filter((r) => r.conclusion !== 'skipped' && r.conclusion !== 'neutral' && r.name === check.context && (check.integration_id === undefined || String(r.app?.id ?? '') === String(check.integration_id)));
  // Newest by id: a queued re-run has `started_at: null`, which a timestamp sort would rank behind the older completed run.
  const newest = [...mine].sort((a, b) => b.id - a.id)[0];
  if (!newest) return { ok: false, pending: true, why: `${check.context} has not reported on this head` };
  if (newest.status !== 'completed') return { ok: false, pending: true, why: `${check.context} is still ${newest.status}` };
  if (newest.conclusion === 'success') return { ok: true, why: '' };
  return { ok: false, why: `${check.context} is ${newest.conclusion ?? 'unknown'}` };
}

export function undraftDecision(input: UndraftInput): UndraftDecision {
  if (input.isDraft) return { action: 'none', reasons: [], blocking: null };
  if (!input.required.length) return { action: 'redraft', reasons: ['no required checks could be read, so the head cannot be shown green'], blocking: 'red' };
  const bad = input.required.map((c) => stateOf(c, input.runs)).filter((st) => !st.ok);
  if (!bad.length) return { action: 'none', reasons: [], blocking: null };
  return { action: 'redraft', reasons: bad.map((st) => st.why), blocking: bad.some((st) => !st.pending) ? 'red' : 'pending' };
}

export function undraftComment(headSha: string, reasons: string[]): string {
  return [
    `Returned to draft: it left draft at \`${headSha}\` while a required check was not green (${reasons.join('; ')}).`,
    '',
    'A pull request leaves draft only when `merge-gate`, `verify` and every other required check are green on its head. Fix the head (a P1/P2 from a reviewer counts), wait for the checks, then mark it ready again.',
  ].join('\n');
}

export interface UndraftPull { draft: boolean; state: string; merged?: boolean; head: { sha: string }; node_id: string }

export interface UndraftRunDeps {
  getPull(): Promise<UndraftPull>;
  checkRuns(sha: string): Promise<UndraftRun[]>;
  required: RequiredCheck[];
  convertToDraft(nodeId: string): Promise<void>;
  comment(body: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** How long a still-running or silent required check may take before the PR goes back to draft. Red does not wait. */
  maxWaitMs: number;
  pollMs: number;
  log(line: string): void;
}

export type UndraftOutcome = 'not_applicable' | 'green' | 'returned_to_draft';

/**
 * One undraft event. A PR that is not open or is already a draft is not this guard's business. A red required check sends
 * it back at once; one still running gets `maxWaitMs` to finish (the checks usually started before the click), and the PR
 * goes back to draft if any required check is still not green then. A failure to convert or comment rejects: the job
 * fails loudly, it is never read as a pass.
 */
export async function runUndraftGuard(deps: UndraftRunDeps): Promise<UndraftOutcome> {
  const started = deps.now();
  for (;;) {
    const pull = await deps.getPull();
    if (pull.state !== 'open' || pull.merged || pull.draft) { deps.log('not an open, ready pull request; nothing to guard'); return 'not_applicable'; }
    const runs = await deps.checkRuns(pull.head.sha);
    const decision = undraftDecision({ isDraft: false, headSha: pull.head.sha, required: deps.required, runs });
    if (decision.action === 'none') { deps.log(`every required check is green on ${pull.head.sha.slice(0, 9)}`); return 'green'; }
    const waiting = decision.blocking === 'pending' && deps.now() - started < deps.maxWaitMs;
    if (waiting) { deps.log(`waiting on ${decision.reasons.join('; ')}`); await deps.sleep(deps.pollMs); continue; }
    await deps.convertToDraft(pull.node_id);
    await deps.comment(undraftComment(pull.head.sha, decision.reasons));
    deps.log(`returned to draft at ${pull.head.sha}: ${decision.reasons.join('; ')}`);
    return 'returned_to_draft';
  }
}
