/**
 * The hard gates, run by merge-gate on the PR head (docs/agents/release-trains.md, "Hard gates"). Each returns problems; any
 * problem makes the `merge-gate` check fail and the job exit non-zero. Nothing here is advice and none can be waived by
 * a label, a verdict header or a comment.
 *
 *   Principle 2   fresh Proof on HEAD             proof-gate.ts
 *   Principle 8   body claims vs the named files  body-claims.ts
 *   Principle 10  Proof and Self-review on HEAD   proof-gate.ts, self-review-gate.ts
 *   Principle 11  notice-verify on notice paths   notice-gate.ts
 *   P2 blocks     no PASS WITH NITS over a P1/P2  merge-gate.ts (`openPriorityFindings`)
 *   Undraft       red required check → draft      undraft-guard.ts (its own workflow)
 *
 * A gate that cannot run (a file read failed, the API was down) is a problem too: unknown is never a pass.
 * The merge-gate job runs main's copy of this code and only READS the PR's files through the API at the head sha; it never
 * checks the PR out or runs it.
 */
import { bodyClaimProblems, type ClaimDeps } from './body-claims';
import { noticeProblems, type NoticeDeps } from './notice-gate';
import { proofProblems, type ProofDeps } from './proof-gate';
import type { ChangedFile } from './risk-tier';
import { selfReviewProblems } from './self-review-gate';

export interface HardGateInput {
  prNumber: number;
  headSha: string;
  body: string;
  files: ChangedFile[];
  /** Paths `scripts/ma-skill-registry.json` lists for notice-verify (the path authority). */
  noticePaths: string[];
  noticeFixtureDir: string;
}

export interface HardGateDeps extends ClaimDeps, ProofDeps, NoticeDeps {}

async function guarded(label: string, run: () => Promise<string[]>): Promise<string[]> {
  try { return await run(); }
  catch (e) { return [`${label}: could not be checked (${(e as Error).message}); unknown is never a pass`]; }
}

export async function evaluateHardGates(input: HardGateInput, deps: HardGateDeps): Promise<string[]> {
  const gone = input.files.flatMap((f) => [...(f.status === 'removed' ? [f.filename] : []), ...(f.previous_filename ? [f.previous_filename] : [])]);
  const present = input.files.filter((f) => f.status !== 'removed').map((f) => ({ filename: f.filename, status: f.status }));
  const results = await Promise.all([
    guarded('Proof', () => proofProblems({ body: input.body, headSha: input.headSha, changedFiles: present }, deps)),
    guarded('Self-review', () => selfReviewProblems({ body: input.body, headSha: input.headSha, files: input.files, readFile: deps.readFile })),
    guarded('Claims', () => bodyClaimProblems({ body: input.body, headSha: input.headSha, goneFiles: gone }, deps)),
    guarded('Notice', () => noticeProblems({ files: input.files, registryPaths: input.noticePaths, fixtureDir: input.noticeFixtureDir }, deps)),
  ]);
  return results.flat();
}
