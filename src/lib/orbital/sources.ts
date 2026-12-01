/**
 * Server-only gathering for Mindy Orbital (admin). Every source fails to `unavailable(reason)`, never to 0.
 * GitHub: public REST. Anonymous access is capped at 60 requests/hour per IP, so the GitHub half is cached separately:
 * with a server GITHUB_TOKEN (read-only; never returned to the client) every 2 minutes with per-PR verify; without one,
 * every 10 minutes, about 7 calls, and verify reads "unknown" (never guessed).
 * Production SHA: this deployment's own VERCEL_GIT_COMMIT_SHA (the route runs IN production).
 */
import { getReadClient } from '@/lib/supabase/server-clients';
import { isRevert } from '@/lib/ops/process-benchmarks';
import { deriveStations, sessionFromMessage, stationForSession, type DerivedStation, type HeadCommit, type MainCommit } from './stations';
import { classifyMerge } from '@/lib/release/merge-tier';
import { actionsCheckRuns, codexApproved, displayOwnerApproval, unresolvedChangesRequested, type OwnerCheck, type PullReview } from '@/lib/release/merge-gate';
import { decisionBucket } from './buckets';
import { newestVerify } from '@/lib/release/train';
import { inProdFromProdCompare, nyDayStart, unavailable, type CredHealth, type CronSummary, type Gathered, type MergedPr, type OpenPr, type Shipped, type StatusRow, type Unavailable } from './state';

const REPO = 'ecoffie/market-assassin';
/** ops_alert_fires' timestamp column (supabase/migrations/20261129_ops_alert_fires.sql). Tested against the migration. */
export const ALERT_FIRES_TIME_COLUMN = 'sent_at';
const DAY = 86_400_000;

async function gh<T>(path: string): Promise<T> {
  const token = process.env.GITHUB_TOKEN;
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'mindy-orbital', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** A PostgREST/Postgres "relation does not exist" error means the table is not there yet: unavailable, not empty. */
function isMissingTable(err: { code?: string; message?: string } | null): boolean {
  return !!err && (err.code === '42P01' || err.code === 'PGRST205' || /does not exist|could not find the table/i.test(err.message ?? ''));
}

async function prFiles(n: number): Promise<Array<{ filename: string; status: string }>> {
  const out: Array<{ filename: string; status: string }> = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await gh<Array<{ filename: string; status: string }>>(`repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

interface GhActor { login: string; type?: string | null }
interface GhVia { slug?: string | null }

async function allReviews(n: number): Promise<PullReview[]> {
  const out: PullReview[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<Array<{ user: GhActor | null; state: string; commit_id: string | null; submitted_at: string | null; body?: string | null; performed_via_github_app?: GhVia | null }>>(`repos/${REPO}/pulls/${n}/reviews?per_page=100&page=${page}`);
    out.push(...batch.filter((r) => r.user && r.submitted_at).map((r) => ({
      login: r.user!.login, state: r.state, commitId: r.commit_id, submittedAt: r.submitted_at!, body: r.body ?? '', userType: r.user!.type ?? null, appSlug: r.performed_via_github_app?.slug ?? null,
    })));
    if (batch.length < 100) break;
  }
  return out;
}

async function allComments(n: number): Promise<PullReview[]> {
  const out: PullReview[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh<Array<{ user: GhActor | null; body?: string | null; created_at?: string; updated_at?: string; performed_via_github_app?: GhVia | null }>>(`repos/${REPO}/issues/${n}/comments?per_page=100&page=${page}`);
    out.push(...batch.filter((c) => c.user && (c.updated_at || c.created_at)).map((c) => ({
      login: c.user!.login, state: 'COMMENTED', commitId: null, submittedAt: c.updated_at || c.created_at!, body: c.body ?? '', userType: c.user!.type ?? null, appSlug: c.performed_via_github_app?.slug ?? null,
    })));
    if (batch.length < 100) break;
  }
  return out;
}

async function openPrs(withVerify: boolean): Promise<OpenPr[] | Unavailable> {
  try {
    const list = await gh<Array<{ number: number; title: string; draft: boolean; updated_at: string; head: { sha: string } }>>(`repos/${REPO}/pulls?state=open&sort=updated&direction=desc&per_page=40`);
    return await Promise.all(list.map(async (p, i) => {
      let verify: OpenPr['verify'] = 'unknown';
      let owner_approval: OpenPr['owner_approval'] = 'unknown';
      if (withVerify && i < 20) try {
        const runs: Array<{ id: number; name: string; status: string; conclusion: string | null; started_at: string | null; head_sha: string; app: { id: number; slug: string } | null }> = [];
        for (let page = 1; page <= 10; page++) {
          const batch = (await gh<{ check_runs: typeof runs }>(`repos/${REPO}/commits/${p.head.sha}/check-runs?per_page=100&page=${page}`)).check_runs;
          runs.push(...batch);
          if (batch.length < 100) break;
        }
        verify = newestVerify(actionsCheckRuns(runs));
        const owner: OwnerCheck[] = runs.filter((r) => r.name === 'orbital/owner-approval').map((r) => ({ name: r.name, sha: r.head_sha, conclusion: r.conclusion, status: r.status, appId: r.app?.id ?? null, appSlug: r.app?.slug ?? null, startedAt: r.started_at, id: r.id }));
        owner_approval = displayOwnerApproval(owner, { appId: process.env.GH_APP_ID || null, appSlug: process.env.GH_APP_SLUG || null });
        const [files, reviews, comments, pull] = await Promise.all([
          prFiles(p.number),
          allReviews(p.number),
          allComments(p.number),
          gh<{ mergeable: boolean | null; mergeable_state: string | null; user?: { login?: string }; labels?: Array<{ name: string }> }>(`repos/${REPO}/pulls/${p.number}`),
        ]);
        const mapped: PullReview[] = [...reviews, ...comments];
        const merge = classifyMerge(files.map((f) => ({ filename: f.filename, status: f.status })), (pull.labels ?? []).map((l) => l.name));
        const author = pull.user?.login ?? '';
        const decided = decisionBucket({
          verify, draft: p.draft, mergeable: pull.mergeable, behind: pull.mergeable_state === 'behind',
          changesRequested: unresolvedChangesRequested(mapped, p.head.sha) !== null,
          independentReview: mapped.some((r) => r.state === 'APPROVED' && r.commitId === p.head.sha && r.login.toLowerCase() !== author.toLowerCase()),
          codexApproved: codexApproved(mapped, process.env.CODEX_REVIEWER_LOGIN, p.head.sha).ok,
          tier: merge.tier, needsCodex: merge.needsCodex, needsOwner: merge.needsOwner, ownerApproval: owner_approval,
        });
        return { number: p.number, title: p.title, draft: p.draft, head_sha: p.head.sha, verify, owner_approval, bucket: decided.bucket, outstanding: decided.outstanding, tier_reason: decided.tierReason, updated_at: p.updated_at };
      } catch { verify = 'unknown'; owner_approval = 'unknown'; }
      return { number: p.number, title: p.title, draft: p.draft, head_sha: p.head.sha, verify, owner_approval, updated_at: p.updated_at };
    }));
  } catch (e) {
    return unavailable(`GitHub open PRs: ${(e as Error).message}`);
  }
}

async function mergedPrs(prodSha: string | null, nowMs: number): Promise<MergedPr[] | Unavailable> {
  try {
    const list = await gh<Array<{ number: number; title: string; merged_at: string | null; merge_commit_sha: string | null }>>(`repos/${REPO}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=60`);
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
    return recent.map((p) => {
      return { number: p.number, title: p.title, merged_at: p.merged_at!, merge_sha: p.merge_commit_sha!, in_prod: inProdFromProdCompare(status, notLive, p.merge_commit_sha!) };
    });
  } catch (e) {
    return unavailable(`GitHub merged PRs: ${(e as Error).message}`);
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

let ghCache: { at: number; prodSha: string | null; open: OpenPr[] | Unavailable; merged: MergedPr[] | Unavailable; shipped: Shipped | Unavailable; stations: { stations: Record<string, DerivedStation>; prStation: Record<number, string> } | Unavailable } | null = null;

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
    const [open, merged, ship] = await Promise.all([openPrs(withToken), mergedPrs(prodSha, nowMs), shipped(nowMs)]);
    const stations = await githubStations(open, nowMs);
    ghCache = { at: nowMs, prodSha, open, merged, shipped: ship, stations };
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
  };
}
