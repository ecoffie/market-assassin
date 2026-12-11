/**
 * Evaluate and publish the `merge-gate` check for one pull request.
 *
 * Evaluation reads several slow sources (files, reviews, check runs). Two runs can overlap on one head, and an older
 * snapshot must never publish a `success` over a newer owner decline. So the publisher re-reads the head and the
 * newest owner-approval check immediately before the write, and starts over when either moved. If the inputs keep
 * moving it publishes nothing and throws: a missing check blocks the merge, a stale success would not.
 */

import { MERGE_GATE_CHECK, OWNER_APPROVAL_CHECK, actionsCheckRuns, evaluateMergeGate, type OwnerCheck, type PullReview } from './merge-gate';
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
  checkRuns(sha: string): Promise<GateCheckRun[]>;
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

function newestOwnerRun(runs: GateCheckRun[]): GateCheckRun | undefined {
  return runs
    .filter((r) => r.name === OWNER_APPROVAL_CHECK)
    .sort((a, b) => (Date.parse(b.started_at ?? '') || 0) - (Date.parse(a.started_at ?? '') || 0) || b.id - a.id)[0];
}

/** Anything about the newest owner decision that could change the verdict. */
function ownerFingerprint(run: GateCheckRun | undefined): string {
  return run ? `${run.id}:${run.head_sha}:${run.status}:${run.conclusion ?? ''}:${run.app?.id ?? ''}` : 'none';
}

export async function evaluateAndPublish(pr: number, deps: GatePublishDeps): Promise<GatePublishOutcome> {
  for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt++) {
    const pull = await deps.getPull(pr);
    if (pull.merged || pull.state !== 'open') return { kind: 'not_open' };
    const headSha = pull.head.sha;
    const [files, reviews, runs] = await Promise.all([deps.files(pr), deps.reviews(pr), deps.checkRuns(headSha)]);
    const ownerRun = newestOwnerRun(runs);
    const owner: OwnerCheck | null = ownerRun
      ? { name: ownerRun.name, sha: ownerRun.head_sha, conclusion: ownerRun.conclusion, status: ownerRun.status, appId: ownerRun.app?.id ?? null, appSlug: ownerRun.app?.slug ?? null }
      : null;
    const result = evaluateMergeGate({
      files,
      labels: pull.labels.map((l) => l.name),
      headSha,
      verify: newestVerify(actionsCheckRuns(runs)),
      owner,
      appId: deps.appId,
      appSlug: deps.appSlug,
      reviews,
      codexLogin: null,
    });

    const fresh = await deps.getPull(pr);
    if (fresh.merged || fresh.state !== 'open') return { kind: 'not_open' };
    const freshRuns = fresh.head.sha === headSha ? await deps.checkRuns(headSha) : [];
    if (fresh.head.sha !== headSha || ownerFingerprint(newestOwnerRun(freshRuns)) !== ownerFingerprint(ownerRun)) {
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
