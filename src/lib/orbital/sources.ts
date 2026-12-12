/**
 * Server-only gathering for Mindy Orbital (admin). Every source fails to `unavailable(reason)`, never to 0.
 * GitHub: public REST. Anonymous access is capped at 60 requests/hour per IP, so the GitHub half is cached separately:
 * with a server GITHUB_TOKEN (read-only; never returned to the client) every 2 minutes with per-PR verify; without one,
 * every 10 minutes, about 7 calls, and verify reads "unknown" (never guessed).
 * Production SHA: this deployment's own VERCEL_GIT_COMMIT_SHA (the route runs IN production).
 */
import { getReadClient } from '@/lib/supabase/server-clients';
import { isRevert } from '@/lib/ops/process-benchmarks';
import { commitListQuery, detailPullNumbers, isCloudIssue, isCloudPull, issueMentions, lastPagePath, linksFromTimeline, newestCommentQuery, nextPageIsLast, pageIsComplete, reviewCommentListQuery, reviewListQuery, type CodexComment, type CodexCommit, type CodexIssue, type CodexPull, type CodexReaction, type CodexReview, type CodexReviewComment, type CodexSnapshot } from './codex-lanes';

/** Bounds on the Codex gather. A number past the cap is not read, so that lane stays unknown rather than working. */
export const CODEX_GATHER_CAPS = { cloudIssues: 5, localIssues: 5, commentThreads: 6, detailPulls: 3, reactionReads: 4, timelines: 3 } as const;
import { deriveStations, sessionFromMessage, stationForSession, type DerivedStation, type HeadCommit, type MainCommit } from './stations';
import { classifyMerge } from '@/lib/release/merge-tier';
import { readCodexThread } from '@/lib/release/codex-thread';
import { GITHUB_ACTIONS_APP_ID, codexApproved, displayOwnerApproval, unresolvedChangesRequested, type OwnerCheck } from '@/lib/release/merge-gate';
import { decisionBucket } from './buckets';
import { inProdFromProdCompare, nyDayStart, unavailable, type CredHealth, type CronSummary, type Gathered, type MergedPr, type OpenPr, type Shipped, type StatusRow, type Unavailable } from './state';

const REPO = 'ecoffie/market-assassin';
/** ops_alert_fires' timestamp column (supabase/migrations/20261129_ops_alert_fires.sql). Tested against the migration. */
export const ALERT_FIRES_TIME_COLUMN = 'sent_at';
const DAY = 86_400_000;

async function ghResponse(path: string): Promise<{ json: unknown; link: string | null }> {
  const token = process.env.GITHUB_TOKEN;
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'mindy-orbital', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  return { json: await res.json(), link: res.headers.get('link') };
}
async function gh<T>(path: string): Promise<T> {
  return (await ghResponse(path)).json as T;
}

/** A PostgREST/Postgres "relation does not exist" error means the table is not there yet: unavailable, not empty. */
function isMissingTable(err: { code?: string; message?: string } | null): boolean {
  return !!err && (err.code === '42P01' || err.code === 'PGRST205' || /does not exist|could not find the table/i.test(err.message ?? ''));
}

async function prFiles(n: number): Promise<Array<{ filename: string; status: string; patch?: string; previous_filename?: string }>> {
  const out: Array<{ filename: string; status: string; patch?: string; previous_filename?: string }> = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await gh<Array<{ filename: string; status: string; patch?: string; previous_filename?: string }>>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
    out.push(...batch.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch, ...(f.previous_filename ? { previous_filename: f.previous_filename } : {}) })));
    if (batch.length < 100) break;
  }
  return out;
}

interface GhPull {
  number: number; title?: string; body?: string | null; draft?: boolean; html_url?: string; created_at?: string; updated_at?: string;
  closed_at?: string | null; merged_at?: string | null; merge_commit_sha?: string | null; state?: string;
  user?: { login?: string; type?: string } | null; head?: { ref?: string; sha?: string };
}

function toPull(p: GhPull, verify: CodexPull['verify'], verifyRun: CodexPull['verifyRun']): CodexPull {
  const closed = p.state === 'closed' || !!p.closed_at || !!p.merged_at;
  return {
    number: p.number, title: p.title ?? '', body: typeof p.body === 'string' ? p.body : null, htmlUrl: p.html_url ?? null,
    headRef: p.head?.ref ?? '', headSha: p.head?.sha ?? p.merge_commit_sha ?? '',
    createdAt: p.created_at ?? p.updated_at ?? new Date(0).toISOString(), updatedAt: p.updated_at ?? p.created_at ?? new Date(0).toISOString(),
    closedAt: p.closed_at ?? p.merged_at ?? null, merged: !!p.merged_at, authorLogin: p.user?.login ?? '', authorType: p.user?.type ?? '',
    state: closed ? 'closed' : 'open', verify, verifyRun,
  };
}

/** The newest non-skipped `verify` run. A failed request is unknown, never a guessed green or red. */
async function readVerify(sha: string): Promise<{ verify: CodexPull['verify']; run: CodexPull['verifyRun'] }> {
  if (!sha) return { verify: 'unknown', run: null };
  try {
    const runs = (await gh<{ check_runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; html_url?: string | null; app?: { id: number } | null }> }>(`repos/${REPO}/commits/${sha}/check-runs?check_name=verify&per_page=20`)).check_runs
      .filter((c) => c.app?.id === GITHUB_ACTIONS_APP_ID && c.name === 'verify' && c.conclusion !== 'skipped' && c.conclusion !== 'neutral')
      .sort((a, b) => (Date.parse(b.started_at ?? '') || 0) - (Date.parse(a.started_at ?? '') || 0) || b.id - a.id);
    const v = runs[0];
    if (!v) return { verify: 'missing', run: null };
    return { verify: v.status !== 'completed' ? 'pending' : v.conclusion === 'success' ? 'success' : 'failure', run: { id: v.id, htmlUrl: v.html_url ?? null, at: v.started_at ?? new Date(0).toISOString() } };
  } catch { return { verify: 'unknown', run: null }; }
}

async function openPrs(withVerify: boolean): Promise<{ open: OpenPr[] | Unavailable; pulls: CodexPull[] | null }> {
  try {
    const list = await gh<GhPull[]>(`repos/${REPO}/pulls?state=open&sort=updated&direction=desc&per_page=40`);
    const pulls = await Promise.all(list.map(async (p, i) => {
      const got = withVerify && i < 20 && p.head?.sha ? await readVerify(p.head.sha) : { verify: 'unread' as const, run: null };
      return toPull(p, got.verify, got.run);
    }));
    return {
      pulls,
      open: await Promise.all(pulls.map(async (p, i): Promise<OpenPr> => {
        const open: OpenPr = { number: p.number, title: p.title, draft: list[i]?.draft === true, head_sha: p.headSha, verify: p.verify === 'unread' ? 'unknown' : p.verify, updated_at: p.updatedAt };
        if (!withVerify || i >= 20 || !p.headSha) return open;
        try {
          const [files, reviews, pull, checks] = await Promise.all([
            prFiles(p.number),
            readCodexThread(process.env.GITHUB_TOKEN ?? null, REPO, p.number),
            gh<{ head?: { sha: string }; mergeable: boolean | null; mergeable_state: string | null; labels?: Array<{ name: string }> }>(`repos/${REPO}/pulls/${p.number}`),
            gh<{ check_runs: Array<{ name: string; head_sha: string; conclusion: string | null; status: string; app: { id: number; slug: string } | null; started_at: string | null; id: number }> }>(`repos/${REPO}/commits/${p.headSha}/check-runs?check_name=orbital%2Fowner-approval&per_page=100`),
          ]);
          if (pull.head?.sha !== p.headSha) return { ...open, verify: 'unknown' };
          const owner: OwnerCheck[] = checks.check_runs.map((check) => ({
            name: check.name, sha: check.head_sha, conclusion: check.conclusion, status: check.status,
            appId: check.app?.id ?? null, appSlug: check.app?.slug ?? null, startedAt: check.started_at, id: check.id,
          }));
          const ownerApproval = displayOwnerApproval(owner, { appId: process.env.GH_APP_ID || null, appSlug: process.env.GH_APP_SLUG || null });
          const merge = classifyMerge(files.map(({ filename, status, patch, previous_filename }) => ({ filename, status, patch, previous_filename })), (pull.labels ?? []).map((label) => label.name));
          const decision = decisionBucket({
            verify: open.verify, draft: open.draft, mergeable: pull.mergeable, behind: pull.mergeable_state === 'behind',
            changesRequested: unresolvedChangesRequested(reviews, p.headSha) !== null,
            independentReview: reviews.some((r) => r.state === 'APPROVED' && r.commitId === p.headSha && r.login.toLowerCase() !== p.authorLogin.toLowerCase()),
            codexApproved: codexApproved(reviews, null, p.headSha).ok,
            tier: merge.tier, needsCodex: merge.needsCodex, needsOwner: merge.needsOwner, ownerApproval,
          });
          return { ...open, owner_approval: ownerApproval, bucket: decision.bucket, outstanding: decision.outstanding, tier_reason: decision.tierReason };
        } catch {
          return { ...open, owner_approval: 'unknown' };
        }
      })),
    };
  } catch (e) {
    return { open: unavailable(`GitHub open PRs: ${(e as Error).message}`), pulls: null };
  }
}

async function mergedPrs(prodSha: string | null, nowMs: number): Promise<{ merged: MergedPr[] | Unavailable; pulls: CodexPull[] | null }> {
  try {
    const list = await gh<GhPull[]>(`repos/${REPO}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=60`);
    const pulls = list.map((p) => toPull(p, 'unread', null));
    const recent = list.filter((p) => p.merged_at && p.merge_commit_sha && nowMs - Date.parse(p.merged_at) <= DAY);
    // ONE compare prod...main: the commits main has that production does not. A merge among them is not live yet;
    // any other merge is an ancestor of prod (in_prod). A failed compare is unknown for all, never false.
    let notLive: Set<string> | null = null;
    let status: string | null = null;
    if (prodSha) {
      try {
        const c = await gh<{ status: string; total_commits: number; commits: Array<{ sha: string }> }>(`repos/${REPO}/compare/${prodSha}...main?per_page=250`);
        status = c.status;
        if (c.total_commits <= c.commits.length) notLive = new Set(c.commits.map((x) => x.sha));
      } catch { status = null; }
    }
    return {
      pulls,
      merged: recent.map((p) => ({ number: p.number, title: p.title ?? '', merged_at: p.merged_at!, merge_sha: p.merge_commit_sha!, in_prod: inProdFromProdCompare(status, notLive, p.merge_commit_sha!) })),
    };
  } catch (e) {
    return { merged: unavailable(`GitHub merged PRs: ${(e as Error).message}`), pulls: null };
  }
}

/**
 * PRs shipped to main: GitHub search counts of PRs merged into main (merge commits and squash landings alike: the same
 * "PR landing" rule as the benchmark script), today (America/New_York), 7 and 30 days; reverts in 30 days by the
 * benchmark lib's isRevert rule applied to each merged PR's title. 4 search calls. Any failure is unavailable, never 0.
 */
async function shipped(nowMs: number): Promise<Shipped | Unavailable> {
  const today = nyDayStart(nowMs);
  const iso = (d: number) => new Date(nowMs - d * DAY).toISOString().slice(0, 19) + 'Z';
  const count = async (since: string): Promise<number | Unavailable> => {
    try { return (await gh<{ total_count: number; incomplete_results: boolean }>(`search/issues?q=${encodeURIComponent(`repo:${REPO} is:pr is:merged base:main merged:>=${since}`)}&per_page=1`)).total_count; }
    catch (e) { return unavailable(`GitHub search: ${(e as Error).message}`); }
  };
  const [t, d7, d30] = await Promise.all([count(today), count(iso(7)), count(iso(30))]);
  let reverts: number | Unavailable;
  try {
    const r = await gh<{ total_count: number; items: Array<{ number: number; title: string }> }>(`search/issues?q=${encodeURIComponent(`repo:${REPO} is:pr is:merged base:main merged:>=${iso(30)} Revert in:title`)}&per_page=100`);
    reverts = r.total_count > 100 ? unavailable('more than 100 Revert-titled PRs: count would be partial')
      : r.items.filter((i) => isRevert({ sha: String(i.number), date: '', subject: `Merge pull request #${i.number} from ${REPO.split('/')[0]}/pr`, body: i.title })).length;
  } catch (e) { reverts = unavailable(`GitHub search: ${(e as Error).message}`); }
  return { today: t, d7, d30, reverts_30d: reverts, today_starts_at: today };
}

async function cronSummary(sinceIso: string): Promise<CronSummary | Unavailable> {
  const db = getReadClient();
  // total runs: an exact count, never a row read (PostgREST returns at most 1,000 rows, silently)
  const total = await db.from('cron_job_runs').select('id', { count: 'exact', head: true }).gte('started_at', sinceIso);
  if (total.error) return unavailable(isMissingTable(total.error) ? 'cron_job_runs table missing' : `cron_job_runs count failed: ${total.error.message}`);
  if (total.count === null) return unavailable('cron_job_runs count unavailable');
  const { data, error } = await db.from('cron_job_runs').select('job_name,started_at').gte('started_at', sinceIso).in('status', ['error', 'timeout']).order('started_at', { ascending: false }).limit(1000);
  if (error) return unavailable(`cron_job_runs failures read failed: ${error.message}`);
  const fails = data ?? [];
  if (fails.length === 1000) return unavailable('1,000+ cron failures in 24 h; the per-job summary would be partial');
  const by = new Map<string, { failures: number; last_error_at: string }>();
  for (const f of fails) { const cur = by.get(f.job_name); if (cur) cur.failures++; else by.set(f.job_name, { failures: 1, last_error_at: f.started_at }); }
  return { runs: total.count, failures: fails.length, by_job: [...by].map(([job, v]) => ({ job, ...v })).sort((a, b) => b.failures - a.failures) };
}

async function credentialHealth(): Promise<CredHealth | null | Unavailable> {
  const { data, error } = await getReadClient().from('cron_job_runs').select('status,started_at,http_status').eq('job_name', 'credential-health').order('started_at', { ascending: false }).limit(1);
  if (error) return unavailable(isMissingTable(error) ? 'cron_job_runs table missing' : `credential-health read failed: ${error.message}`);
  const r = data?.[0];
  return r ? { status: r.status, at: r.started_at, http_status: r.http_status ?? null } : null; // null = never run (shown as such, not "healthy")
}

async function countOrUnavailable(table: string, build: (q: ReturnType<ReturnType<typeof getReadClient>['from']>) => PromiseLike<{ count: number | null; error: { code?: string; message?: string } | null }>): Promise<number | Unavailable> {
  const { count, error } = await build(getReadClient().from(table));
  if (error) return unavailable(isMissingTable(error) ? `${table} table missing` : `${table} read failed: ${error.message}`);
  return count === null ? unavailable(`${table} count unavailable`) : count;
}

async function statusRows(): Promise<StatusRow[] | Unavailable> {
  const { data, error } = await getReadClient().from('orbital_status').select('key,kind,state,job,data,updated_at,updated_by').order('updated_at', { ascending: false }).limit(200);
  if (error) return unavailable(isMissingTable(error) ? 'orbital_status table missing (migration not applied)' : `orbital_status read failed: ${error.message}`);
  return (data ?? []) as StatusRow[];
}

let ghCache: { at: number; prodSha: string | null; open: OpenPr[] | Unavailable; merged: MergedPr[] | Unavailable; shipped: Shipped | Unavailable; stations: { stations: Record<string, DerivedStation>; prStation: Record<number, string> } | Unavailable; codex: CodexSnapshot | Unavailable } | null = null;

/**
 * Codex facts for the three lanes. Anonymous mode adds no GitHub calls: pull requests already fetched are passed
 * through and every comment, reaction, review, and issue read stays unread (unknown, never working). With a token,
 * two issue searches (Codex Cloud, then Local Codex owner text) plus the caps in CODEX_GATHER_CAPS. No Codex or OpenAI API.
 */
function toCodexIssue(i: { number: number; title?: string; state?: string; body?: string | null; html_url?: string; created_at?: string; labels?: Array<{ name?: string }> }, nowIso: string): CodexIssue {
  return {
    number: i.number, title: i.title ?? '', labels: (i.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
    state: i.state === 'closed' ? 'closed' : 'open', htmlUrl: i.html_url ?? null, createdAt: i.created_at ?? nowIso, body: typeof i.body === 'string' ? i.body : null,
  };
}

async function loadCodex(openPulls: CodexPull[] | null, closedPulls: CodexPull[] | null, withToken: boolean, nowIso: string): Promise<CodexSnapshot> {
  const prs = openPulls === null && closedPulls === null ? null : [...(openPulls ?? []), ...(closedPulls ?? [])];
  const base = (): CodexSnapshot => ({ now: nowIso, issues: null, prs, comments: null, reactions: null, reviews: null, reviewComments: null, commits: null, links: null, localIssues: null, incomplete: { comments: [], commits: [] } });
  if (!withToken) return base();
  const pulls = (prs ?? []).map((p) => ({ ...p }));
  let issues: CodexIssue[] | null = null;
  try {
    const q = `repo:${REPO} is:issue "[Codex Cloud]" in:title OR repo:${REPO} is:issue label:codex-cloud`;
    const found = await gh<{ items?: Array<{ number: number; title?: string; state?: string; body?: string | null; html_url?: string; created_at?: string; labels?: Array<{ name?: string }>; pull_request?: unknown }> }>(`search/issues?q=${encodeURIComponent(q)}&per_page=${CODEX_GATHER_CAPS.cloudIssues}&sort=updated`);
    issues = (found.items ?? []).filter((i) => !i.pull_request).slice(0, CODEX_GATHER_CAPS.cloudIssues).map((i) => toCodexIssue(i, nowIso));
  } catch { issues = null; }
  let localIssues: CodexIssue[] | null = null;
  try {
    const q = `repo:${REPO} is:issue "Owner: Local Codex" in:body OR repo:${REPO} is:issue "assigned to local Codex" in:body`;
    const found = await gh<{ items?: Array<{ number: number; title?: string; state?: string; body?: string | null; html_url?: string; created_at?: string; labels?: Array<{ name?: string }>; pull_request?: unknown }> }>(`search/issues?q=${encodeURIComponent(q)}&per_page=${CODEX_GATHER_CAPS.localIssues}&sort=updated`);
    localIssues = (found.items ?? []).filter((i) => !i.pull_request).slice(0, CODEX_GATHER_CAPS.localIssues).map((i) => toCodexIssue(i, nowIso));
  } catch { localIssues = null; }
  const cloudNums = new Set((issues ?? []).filter(isCloudIssue).map((i) => i.number));
  for (const p of pulls.filter((p) => p.verify === 'unread' && (p.merged || p.state === 'closed') && (isCloudPull(p) || issueMentions(`${p.title}\n${p.body ?? ''}`).some((n) => cloudNums.has(n)) || /local codex/i.test(p.body ?? ''))).slice(0, CODEX_GATHER_CAPS.detailPulls)) {
    const got = await readVerify(p.headSha);
    p.verify = got.verify;
    p.verifyRun = got.run;
  }
  const commentNums: number[] = [];
  const pushNum = (n: number) => { if (!commentNums.includes(n) && commentNums.length < CODEX_GATHER_CAPS.commentThreads) commentNums.push(n); };
  for (const n of cloudNums) pushNum(n);
  for (const i of localIssues ?? []) pushNum(i.number);
  const ranked = [...pulls].sort((a, b) => Number(isCloudPull(b)) - Number(isCloudPull(a)) || b.updatedAt.localeCompare(a.updatedAt));
  for (const p of ranked) pushNum(p.number);
  const comments: Record<number, CodexComment[]> = {};
  const incomplete = { comments: [] as number[], commits: [] as number[], reviews: [] as number[], reviewComments: [] as number[] };
  for (const n of commentNums) {
    try {
      const res = await ghResponse(`repos/${REPO}/issues/${n}/comments?${newestCommentQuery()}`);
      if (!pageIsComplete(res.link)) { incomplete.comments.push(n); continue; }
      const list = res.json as Array<{ id: number; created_at: string; body?: string; html_url?: string; user?: { login?: string; type?: string } | null; reactions?: { eyes?: number } }>;
      comments[n] = list.map((c) => ({ id: c.id, at: c.created_at, userLogin: c.user?.login ?? '', userType: c.user?.type ?? '', body: c.body ?? '', htmlUrl: c.html_url ?? null, eyes: c.reactions && typeof c.reactions.eyes === 'number' ? c.reactions.eyes : null }));
    } catch { /* this number stays unread */ }
  }
  const linkMap: Record<number, ReturnType<typeof linksFromTimeline>> = {};
  for (const n of [...cloudNums].slice(0, CODEX_GATHER_CAPS.timelines)) {
    try { linkMap[n] = linksFromTimeline(await gh<unknown[]>(`repos/${REPO}/issues/${n}/timeline?per_page=40`)); } catch { /* unread */ }
  }
  const detail = detailPullNumbers(ranked, comments, cloudNums, CODEX_GATHER_CAPS.detailPulls);
  const reviews: Record<number, CodexReview[]> = {};
  const reviewComments: Record<number, CodexReviewComment[]> = {};
  const commits: Record<number, CodexCommit[]> = {};
  for (const n of detail) {
    try {
      type ReviewRow = { id: number; submitted_at?: string | null; commit_id?: string; body?: string; state?: string; html_url?: string; user?: { login?: string; type?: string } | null };
      const res = await ghResponse(`repos/${REPO}/pulls/${n}/reviews?${reviewListQuery()}`);
      let rows = res.json as ReviewRow[];
      let cut = false;
      if (!pageIsComplete(res.link)) {
        const last = nextPageIsLast(res.link) ? lastPagePath(res.link) : null;
        if (!last) cut = true;
        else {
          try {
            const more = await ghResponse(last);
            if (!pageIsComplete(more.link)) cut = true;
            else rows = rows.concat(more.json as ReviewRow[]);
          } catch { cut = true; }
        }
      }
      if (cut) incomplete.reviews.push(n);
      else reviews[n] = rows.map((r) => ({ id: r.id, at: r.submitted_at ?? nowIso, userLogin: r.user?.login ?? '', userType: r.user?.type ?? '', commitSha: r.commit_id ?? '', body: r.body ?? '', state: r.state ?? '', htmlUrl: r.html_url ?? null }));
    } catch { /* unread */ }
    try {
      type InlineRow = { id: number; pull_request_review_id?: number | null; created_at: string; commit_id?: string; body?: string; html_url?: string; user?: { login?: string; type?: string } | null };
      const res = await ghResponse(`repos/${REPO}/pulls/${n}/comments?${reviewCommentListQuery()}`);
      let rows = res.json as InlineRow[];
      let cut = false;
      if (!pageIsComplete(res.link)) {
        const last = nextPageIsLast(res.link) ? lastPagePath(res.link) : null;
        if (!last) cut = true;
        else {
          try {
            const more = await ghResponse(last);
            if (!pageIsComplete(more.link)) cut = true;
            else rows = rows.concat(more.json as InlineRow[]);
          } catch { cut = true; }
        }
      }
      if (cut) incomplete.reviewComments.push(n);
      else reviewComments[n] = rows.map((c) => ({ id: c.id, reviewId: c.pull_request_review_id ?? null, at: c.created_at, userLogin: c.user?.login ?? '', userType: c.user?.type ?? '', body: c.body ?? '', commitSha: c.commit_id ?? '', htmlUrl: c.html_url ?? null, resolved: null }));
    } catch { /* unread */ }
    try {
      const res = await ghResponse(`repos/${REPO}/pulls/${n}/commits?${commitListQuery()}`);
      if (!pageIsComplete(res.link)) {
        const last = lastPagePath(res.link);
        if (last) { try { await ghResponse(last); } catch { /* newest page unread; the list stays incomplete */ } }
        incomplete.commits.push(n);
        continue;
      }
      const list = res.json as Array<{ sha: string; html_url?: string; commit?: { message?: string; committer?: { date?: string }; author?: { date?: string } }; author?: { login?: string } | null }>;
      commits[n] = list.map((c) => ({ sha: c.sha, at: c.commit?.committer?.date ?? c.commit?.author?.date ?? nowIso, message: c.commit?.message ?? '', authorLogin: c.author?.login ?? null, htmlUrl: c.html_url ?? null }));
    } catch { /* unread */ }
  }
  const reactions: CodexReaction[] = [];
  let reactionsFailed = false;
  let reactionReads = 0;
  for (const list of Object.values(comments)) for (const c of list) {
    if (c.eyes == null || c.eyes <= 0 || reactionReads >= CODEX_GATHER_CAPS.reactionReads) continue;
    reactionReads++;
    try {
      const rows = await gh<Array<{ created_at?: string; content?: string; user?: { login?: string; type?: string } | null }>>(`repos/${REPO}/issues/comments/${c.id}/reactions?per_page=20`);
      for (const r of rows) reactions.push({ commentId: c.id, at: r.created_at ?? nowIso, userLogin: r.user?.login ?? '', userType: r.user?.type ?? '', content: r.content ?? '' });
    } catch { reactionsFailed = true; }
  }
  return {
    now: nowIso, issues, prs: prs === null ? null : pulls,
    comments: commentNums.length === 0 ? {} : Object.keys(comments).length ? comments : null,
    reactions: reactionsFailed ? null : reactions,
    reviews: detail.length === 0 ? {} : Object.keys(reviews).length ? reviews : null,
    reviewComments: detail.length === 0 ? {} : Object.keys(reviewComments).length ? reviewComments : null,
    commits: detail.length === 0 ? {} : Object.keys(commits).length ? commits : null,
    links: issues === null ? null : linkMap,
    localIssues,
    incomplete,
  };
}

/** head SHA → its commit's session trailer and date. A commit never changes, so this cache never goes stale. */
const headCommitCache = new Map<string, { session: string | null; committedAt: string }>();
/**
 * New head-commit lookups per refresh. Anonymous GitHub is 60 requests/hour per IP; a 10-minute refresh spends at most
 * 4 fixed calls + 5 lookups = 9 (54/hour). With a server token the budget is larger.
 */
const headLookupBudget = () => (process.env.GITHUB_TOKEN ? 20 : 5);

/**
 * Stations from commit trailers: open-PR head commits (cached by SHA, at most headLookupBudget() new lookups per
 * refresh, newest PRs first) plus ONE list of recent commits on main (merged branch commits carry their trailers).
 */
async function githubStations(open: OpenPr[] | Unavailable, nowMs: number): Promise<{ stations: Record<string, DerivedStation>; prStation: Record<number, string> } | Unavailable> {
  try {
    const heads: HeadCommit[] = [];
    let budget = headLookupBudget();
    for (const p of isUnavailableList(open) ? [] : open) {
      let c = headCommitCache.get(p.head_sha);
      if (!c && budget > 0) {
        budget--;
        try {
          const r = await gh<{ commit: { message: string; committer: { date: string } } }>(`repos/${REPO}/commits/${p.head_sha}`);
          c = { session: sessionFromMessage(r.commit.message), committedAt: r.commit.committer.date };
          headCommitCache.set(p.head_sha, c);
        } catch { /* skip this head this round */ }
      }
      if (c) heads.push({ pr: p.number, title: p.title, session: c.session, committedAt: c.committedAt });
    }
    const main = await gh<Array<{ commit: { message: string; committer: { date: string } } }>>(`repos/${REPO}/commits?sha=main&per_page=100`);
    const mainCommits: MainCommit[] = main.map((m) => ({ session: sessionFromMessage(m.commit.message), committedAt: m.commit.committer.date, subject: m.commit.message.split('\n')[0]!.slice(0, 120) }));
    const prStation: Record<number, string> = {};
    for (const h of heads) { const st = stationForSession(h.session); if (st) prStation[h.pr] = st; }
    return { stations: deriveStations(heads, mainCommits, nowMs), prStation };
  } catch (e) {
    return unavailable(`GitHub commits: ${(e as Error).message}`);
  }
}
const isUnavailableList = (x: unknown): x is Unavailable => !!x && typeof x === 'object' && !Array.isArray(x) && (x as Unavailable).unavailable === true;

export async function gatherOrbital(nowMs = Date.now()): Promise<Gathered> {
  const prodSha = process.env.VERCEL_GIT_COMMIT_SHA || null;
  const since = new Date(nowMs - DAY).toISOString();
  const withToken = !!process.env.GITHUB_TOKEN;
  const ghTtl = withToken ? 2 * 60_000 : 10 * 60_000;
  if (!ghCache || nowMs - ghCache.at > ghTtl || ghCache.prodSha !== prodSha) {
    const [openPack, mergedPack, ship] = await Promise.all([openPrs(withToken), mergedPrs(prodSha, nowMs), shipped(nowMs)]);
    const stations = await githubStations(openPack.open, nowMs);
    const codex = await loadCodex(openPack.pulls, mergedPack.pulls, withToken, new Date(nowMs).toISOString()).catch((e) => unavailable(`Codex lanes: ${(e as Error).message}`));
    ghCache = { at: nowMs, prodSha, open: openPack.open, merged: mergedPack.merged, shipped: ship, stations, codex };
  }
  const [cron, cred, incidents, fires, status] = await Promise.all([
    cronSummary(since).catch((e) => unavailable(`cron: ${(e as Error).message}`)),
    credentialHealth().catch((e) => unavailable(`credential-health: ${(e as Error).message}`)),
    countOrUnavailable('ops_incidents', (q) => q.select('incident_key', { count: 'exact', head: true }).eq('status', 'open')).catch((e) => unavailable(`ops_incidents: ${(e as Error).message}`)),
    countOrUnavailable('ops_alert_fires', (q) => q.select('id', { count: 'exact', head: true }).gte(ALERT_FIRES_TIME_COLUMN, since)).catch((e) => unavailable(`ops_alert_fires: ${(e as Error).message}`)),
    statusRows().catch((e) => unavailable(`orbital_status: ${(e as Error).message}`)),
  ]);
  const chat = process.env.ORBITAL_RELEASE_CHAT_URL;
  return {
    now: new Date(nowMs).toISOString(), prodSha, open: ghCache.open, merged: ghCache.merged, cron, credentialHealth: cred, openIncidents: incidents, alertFires24h: fires, status,
    releaseChatUrl: chat && /^https:\/\/claude\.ai\//.test(chat) ? chat : null,
    shipped: ghCache.shipped, githubMode: withToken ? 'token' : 'anonymous', githubStations: isUnavailableList(ghCache.stations) ? ghCache.stations : ghCache.stations.stations,
    prStation: isUnavailableList(ghCache.stations) ? {} : ghCache.stations.prStation,
    codex: ghCache.codex,
  };
}
