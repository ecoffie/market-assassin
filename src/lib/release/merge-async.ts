/**
 * Merge one PR through GitHub's ASYNC merge API (REST 2026-03-10), pinned to a head SHA.
 *
 *   PUT /repos/{o}/{r}/pulls/{n}/merge-async   { sha, merge_method, merge_action: "direct_merge" }
 *     200 → already merged (or already queued)        202 → accepted, details.uuid to poll
 *     409 → a request is already pending (its uuid)   400/403/404/422 → refused
 *   GET /repos/{o}/{r}/pulls/{n}/merge-async/{uuid}   status: pending | merged | enqueued | failed
 *
 * Why: the synchronous PUT .../merge refuses stacked PRs and merge-queue branches; the async endpoint is the
 * documented path for both. This module only MERGES; every guard (head == pinned SHA, green verify, revert guard,
 * trunk drift, read-back of merged + base + merge commit + main contains it) stays in the caller, unchanged.
 *
 * Rules this keeps, each a failure mode measured or documented:
 *  - direct_merge only. "enqueued" is NOT a merge (it is final for queue requests and never flips to merged), so it is
 *    refused here rather than reported as success.
 *  - a 409's pending request is reused ONLY when it targets the same head SHA; a stranger's request never counts.
 *  - a poll that never settles is UNKNOWN (a timeout), never success.
 *  - the docs do not name the merge-commit field on "merged"; details.sha is the only candidate, so it is used when
 *    present and otherwise the merge commit is read back from the PR. The caller's read-back is the final authority.
 */

export interface AsyncMergeHttpResult { status: number; body: unknown }

export interface MergeAsyncDeps {
  /** PUT pulls/{n}/merge-async with the given fields; MUST return non-2xx responses too (status + parsed body). */
  put(pr: number, fields: Record<string, string>): Promise<AsyncMergeHttpResult>;
  /** GET pulls/{n}/merge-async/{uuid}; MUST return non-2xx responses too. */
  get(pr: number, uuid: string): Promise<AsyncMergeHttpResult>;
  /** The PR's merged flag and merge commit (read-back for a "merged" result without details.sha). */
  readMerge(pr: number): Promise<{ merged: boolean; mergeCommitSha: string | null }>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/**
 * unknown: GitHub ACCEPTED the write (202/409) but the outcome could not be established (poll failed or timed out).
 * The PR may still land, so the caller must STOP and treat it like an unconfirmed merge — never as "refused, next".
 */
export type MergeAsyncResult = { ok: true; mergeSha: string } | { ok: false; reason: string; unknown?: true };

export const POLL_INTERVAL_MS = 3_000;
export const POLL_TIMEOUT_MS = 10 * 60_000;

interface AsyncBody { status?: unknown; details?: { uuid?: unknown; sha?: unknown; message?: unknown; expected_head_sha?: unknown; merge_method?: unknown; merge_action?: unknown; bypass_rules?: unknown }; message?: unknown }

const asBody = (b: unknown): AsyncBody => (b && typeof b === 'object' ? (b as AsyncBody) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const msgOf = (b: AsyncBody): string => str(b.details?.message) ?? str(b.message) ?? 'no message';

async function mergedSha(pr: number, b: AsyncBody, deps: MergeAsyncDeps): Promise<MergeAsyncResult> {
  const fromBody = str(b.details?.sha);
  if (fromBody) return { ok: true, mergeSha: fromBody };
  const back = await deps.readMerge(pr);
  if (back.merged && back.mergeCommitSha) return { ok: true, mergeSha: back.mergeCommitSha };
  return { ok: false, reason: 'merge-async reported merged but no merge commit could be read back (unknown)' };
}

async function poll(pr: number, uuid: string, deps: MergeAsyncDeps): Promise<MergeAsyncResult> {
  const deadline = deps.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const r = await deps.get(pr, uuid);
    const b = asBody(r.body);
    if (r.status === 404) return { ok: false, unknown: true, reason: `merge-async request ${uuid} not found (expired or unknown); the merge may still land` };
    if (r.status >= 400 || r.status === 0) return { ok: false, unknown: true, reason: `merge-async status read failed: HTTP ${r.status} ${msgOf(b)}; the merge may still land` };
    const s = str(b.status);
    if (s === 'merged') return mergedSha(pr, b, deps);
    if (s === 'failed') return { ok: false, reason: `merge failed: ${msgOf(b)}` };
    if (s === 'enqueued') return { ok: false, reason: 'enqueued in a merge queue, not merged (direct_merge was requested)' };
    if (s !== 'pending') return { ok: false, unknown: true, reason: `unexpected merge-async status: ${String(b.status)}` };
    if (deps.now() >= deadline) return { ok: false, unknown: true, reason: `merge-async still pending after ${POLL_TIMEOUT_MS / 60_000} min (unknown; check the PR by hand)` };
    await deps.sleep(POLL_INTERVAL_MS);
  }
}

export async function mergeAsync(pr: number, sha: string, deps: MergeAsyncDeps): Promise<MergeAsyncResult> {
  const r = await deps.put(pr, { sha, merge_method: 'merge', merge_action: 'direct_merge' });
  const b = asBody(r.body);
  const status = str(b.status);
  if (r.status === 200) {
    if (status === 'merged') return mergedSha(pr, b, deps);
    return { ok: false, reason: `merge-async returned 200 with status ${String(b.status)} (not a direct merge)` };
  }
  if (r.status === 202) {
    const uuid = str(b.details?.uuid);
    if (status === 'merged') return mergedSha(pr, b, deps);
    if (status === 'failed') return { ok: false, reason: `merge failed: ${msgOf(b)}` };
    if (!uuid) return { ok: false, reason: 'merge-async accepted (202) without a request uuid' };
    return poll(pr, uuid, deps);
  }
  if (r.status === 409) {
    const uuid = str(b.details?.uuid);
    const expected = str(b.details?.expected_head_sha);
    if (!uuid) return { ok: false, reason: `a merge request is already pending and its uuid was not returned: ${msgOf(b)}` };
    if (!expected || expected.toLowerCase() !== sha.toLowerCase()) {
      return { ok: false, reason: `a different merge request is already pending (head ${expected ?? 'unknown'}, not ${sha.slice(0, 9)})` };
    }
    // Same head is not enough: adopt only a request with OUR options (a merge-method change or a rules bypass is a
    // different merge, not ours to credit).
    const d = b.details ?? {};
    if (d.merge_method !== 'merge' || d.merge_action !== 'direct_merge' || d.bypass_rules === true) {
      return { ok: false, reason: `a pending merge request for this head has different options (method ${String(d.merge_method)}, action ${String(d.merge_action)}, bypass ${String(d.bypass_rules ?? false)})` };
    }
    return poll(pr, uuid, deps);
  }
  return { ok: false, reason: `merge-async refused: HTTP ${r.status} ${msgOf(b)}` };
}

/**
 * gh api with the HTTP status, for endpoints whose 4xx bodies matter (merge-async 409 carries the pending uuid).
 * `gh api -i` prints the status line + headers, a blank line, then the body; it exits non-zero on 4xx/5xx but still
 * prints the response, so a failed exit is parsed, not thrown away.
 */
export function parseGhInclude(out: string): AsyncMergeHttpResult {
  const m = out.match(/^HTTP\/[\d.]+\s+(\d{3})/m);
  const status = m ? Number(m[1]) : 0;
  const split = out.search(/\r?\n\r?\n/);
  const raw = split >= 0 ? out.slice(split).trim() : '';
  let body: unknown = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = { message: raw.slice(0, 200) }; }
  return { status, body };
}

/**
 * Files upstream main changed since its merge-base with `headSha` (trunk drift), via git, from the CANONICAL repo
 * (never `origin`, which may be a fork with a stale main). --no-renames so a rename on main reports BOTH the old and
 * the new path (a PR editing the old path must still collide). Throws on any failure: the caller treats that as
 * "drift unknown", never "no drift".
 */
export function trunkDriftFiles(run: (args: string[]) => string, repo: string, headSha: string): string[] {
  const url = `https://github.com/${repo}.git`;
  const ref = 'refs/release-train/upstream-main';
  run(['fetch', '-q', '--no-tags', url, `+refs/heads/main:${ref}`]);
  try { run(['cat-file', '-e', `${headSha}^{commit}`]); } catch { run(['fetch', '-q', '--no-tags', url, headSha]); }
  const base = run(['merge-base', headSha, ref]).trim();
  if (!/^[0-9a-f]{40}$/i.test(base)) throw new Error(`no merge-base for ${headSha.slice(0, 9)}`);
  const out = run(['diff', '--name-only', '--no-renames', base, ref]).trim();
  return out ? out.split('\n') : [];
}

