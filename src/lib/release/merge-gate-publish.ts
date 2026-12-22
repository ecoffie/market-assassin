/**
 * Evaluate and publish the `merge-gate` check for one pull request.
 *
 * Evaluation reads several slow sources (files, reviews, commits, check runs). Two runs can overlap on one head, and an
 * older snapshot must never publish a `success` over a newer failure. So the publisher re-reads the head and the newest
 * `verify` run immediately before the write, and starts over when either moved. If the inputs keep moving it publishes
 * nothing and throws: a missing check blocks the merge, a stale success would not.
 */

import { MERGE_GATE_CHECK, actionsCheckRuns, authorFamiliesFromCommits, evaluateMergeGate, type PullReview } from './merge-gate';
import { newestVerify } from './train';
import type { ChangedFile } from './risk-tier';

export interface GateCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  head_sha: string;
  app: { id: number; slug: string } | null;
  output?: { summary?: string | null };
}

export interface GatePull {
  state: string;
  merged: boolean;
  head: { sha: string };
  labels: Array<{ name: string }>;
  /** The PR description. Proof, Self-review and the factual claims in it are checked at the head (hard-gates.ts). A missing body reads as empty and fails them. */
  body?: string | null;
}

export interface GateCheckBody {
  name: string;
  head_sha: string;
  status: 'completed';
  conclusion: 'success' | 'failure';
  completed_at: string;
  output: { title: string; summary: string };
}

export interface GatePublishDeps {
  getPull(pr: number): Promise<GatePull>;
  files(pr: number): Promise<ChangedFile[]>;
  reviews(pr: number): Promise<PullReview[]>;
  /** Commit messages of the PR, for the `Co-Authored-By:` model trailers. A rejection fails the evaluation (nothing is posted). */
  commitMessages(pr: number): Promise<string[]>;
  checkRuns(sha: string): Promise<GateCheckRun[]>;
  /**
   * The hard gates for this head (Proof, Self-review, body claims, notice-verify), as problems. Required, not optional: a
   * publisher wired without it would post `success` with the gates silently off. It must not reject for a gate it could
   * not evaluate; that is a problem in the list (hard-gates.ts), because a missing check blocks the merge but says nothing.
   */
  hardGates(pr: number, ctx: { headSha: string; body: string; files: ChangedFile[] }): Promise<string[]>;
  postCheck(body: GateCheckBody): Promise<void>;
  appId: string | null;
  appSlug: string | null;
  now?: () => Date;
}

export type GatePublishOutcome =
  | { kind: 'not_open' }
  | { kind: 'unchanged'; code: number; conclusion: 'success' | 'failure'; headSha: string }
  | { kind: 'posted'; code: number; conclusion: 'success' | 'failure'; headSha: string; summary: string };

export const MAX_PUBLISH_ATTEMPTS = 3;

export async function evaluateAndPublish(pr: number, deps: GatePublishDeps): Promise<GatePublishOutcome> {
  for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt++) {
    const pull = await deps.getPull(pr);
    if (pull.merged || pull.state !== 'open') return { kind: 'not_open' };
    const headSha = pull.head.sha;
    const [files, reviews, messages, runs] = await Promise.all([deps.files(pr), deps.reviews(pr), deps.commitMessages(pr), deps.checkRuns(headSha)]);
    const verify = newestVerify(actionsCheckRuns(runs));
    const body = pull.body ?? '';
    const hardGateProblems = await deps.hardGates(pr, { headSha, body, files });
    const result = evaluateMergeGate({
      files,
      labels: pull.labels.map((l) => l.name),
      headSha,
      verify,
      reviews,
      authorFamilies: authorFamiliesFromCommits(messages),
      codexLogin: null,
      hardGateProblems,
    });

    const fresh = await deps.getPull(pr);
    if (fresh.merged || fresh.state !== 'open') return { kind: 'not_open' };
    const freshRuns = fresh.head.sha === headSha ? await deps.checkRuns(headSha) : [];
    // An edit to the description is a new input: the Proof, Self-review and claims it carries were read from `body`.
    if (fresh.head.sha !== headSha || (fresh.body ?? '') !== body || newestVerify(actionsCheckRuns(freshRuns)) !== verify) {
      console.log(`merge-gate inputs moved while evaluating #${pr} (attempt ${attempt}/${MAX_PUBLISH_ATTEMPTS}); evaluating again`);
      continue;
    }

    const conclusion = result.pass ? 'success' : 'failure';
    const code = result.pass ? 0 : 1;
    const existing = freshRuns
      .filter((r) => r.name === MERGE_GATE_CHECK && ((deps.appId && String(r.app?.id) === deps.appId) || (deps.appSlug && r.app?.slug === deps.appSlug)))
      .sort((a, b) => b.id - a.id)[0];
    if (existing && existing.conclusion === conclusion && (existing.output?.summary ?? '') === result.summary) {
      return { kind: 'unchanged', code, conclusion, headSha };
    }
    await deps.postCheck({
      name: MERGE_GATE_CHECK,
      head_sha: headSha,
      status: 'completed',
      conclusion,
      completed_at: (deps.now ?? (() => new Date()))().toISOString(),
      output: { title: result.pass ? `merge-gate passed (${result.tier})` : `merge-gate failed (${result.tier})`, summary: result.summary },
    });
    return { kind: 'posted', code, conclusion, headSha, summary: result.summary };
  }
  throw new Error(`merge-gate inputs for #${pr} kept changing across ${MAX_PUBLISH_ATTEMPTS} evaluations; nothing was posted`);
}
