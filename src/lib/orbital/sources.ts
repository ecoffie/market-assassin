/**
 * Server-only gathering for Mindy Orbital (admin). Every source fails to `unavailable(reason)`, never to 0.
 * GitHub: public REST, unauthenticated unless GITHUB_TOKEN is set (server env only; never returned to the client).
 * Production SHA: this deployment's own VERCEL_GIT_COMMIT_SHA (the route runs IN production).
 */
import { getReadClient } from '@/lib/supabase/server-clients';
import { inProdFromCompare, unavailable, type CredHealth, type CronSummary, type Gathered, type MergedPr, type OpenPr, type StatusRow, type Unavailable } from './state';

const REPO = 'ecoffie/market-assassin';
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

async function openPrs(): Promise<OpenPr[] | Unavailable> {
  try {
    const list = await gh<Array<{ number: number; title: string; draft: boolean; updated_at: string; head: { sha: string } }>>(`repos/${REPO}/pulls?state=open&sort=updated&direction=desc&per_page=40`);
    return await Promise.all(list.map(async (p) => {
      let verify: OpenPr['verify'] = 'unknown';
      try {
        const runs = (await gh<{ check_runs: Array<{ name: string; status: string; conclusion: string | null }> }>(`repos/${REPO}/commits/${p.head.sha}/check-runs?check_name=verify&per_page=10`)).check_runs.filter((c) => c.name === 'verify');
        verify = runs.some((c) => c.conclusion === 'success') ? 'success' : runs.some((c) => c.status !== 'completed') ? 'pending' : runs.some((c) => ['failure', 'cancelled', 'timed_out'].includes(c.conclusion ?? '')) ? 'failure' : 'missing';
      } catch { verify = 'unknown'; }
      return { number: p.number, title: p.title, draft: p.draft, head_sha: p.head.sha, verify, updated_at: p.updated_at };
    }));
  } catch (e) {
    return unavailable(`GitHub open PRs: ${(e as Error).message}`);
  }
}

async function mergedPrs(prodSha: string | null, nowMs: number): Promise<MergedPr[] | Unavailable> {
  try {
    const list = await gh<Array<{ number: number; title: string; merged_at: string | null; merge_commit_sha: string | null; base: { ref: string } }>>(`repos/${REPO}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=60`);
    const recent = list.filter((p) => p.merged_at && p.merge_commit_sha && nowMs - Date.parse(p.merged_at) <= DAY);
    return await Promise.all(recent.map(async (p) => {
      let in_prod: boolean | null = null;
      if (prodSha) {
        try { in_prod = inProdFromCompare((await gh<{ status: string }>(`repos/${REPO}/compare/${p.merge_commit_sha}...${prodSha}`)).status); } catch { in_prod = null; }
      }
      return { number: p.number, title: p.title, merged_at: p.merged_at!, merge_sha: p.merge_commit_sha!, in_prod };
    }));
  } catch (e) {
    return unavailable(`GitHub merged PRs: ${(e as Error).message}`);
  }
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

export async function gatherOrbital(nowMs = Date.now()): Promise<Gathered> {
  const prodSha = process.env.VERCEL_GIT_COMMIT_SHA || null;
  const since = new Date(nowMs - DAY).toISOString();
  const [open, merged, cron, cred, incidents, fires, status] = await Promise.all([
    openPrs(),
    mergedPrs(prodSha, nowMs),
    cronSummary(since).catch((e) => unavailable(`cron: ${(e as Error).message}`)),
    credentialHealth().catch((e) => unavailable(`credential-health: ${(e as Error).message}`)),
    countOrUnavailable('ops_incidents', (q) => q.select('incident_key', { count: 'exact', head: true }).eq('status', 'open')).catch((e) => unavailable(`ops_incidents: ${(e as Error).message}`)),
    countOrUnavailable('ops_alert_fires', (q) => q.select('*', { count: 'exact', head: true }).gte('created_at', since)).catch((e) => unavailable(`ops_alert_fires: ${(e as Error).message}`)),
    statusRows().catch((e) => unavailable(`orbital_status: ${(e as Error).message}`)),
  ]);
  const chat = process.env.ORBITAL_RELEASE_CHAT_URL;
  return {
    now: new Date(nowMs).toISOString(), prodSha, open, merged, cron, credentialHealth: cred, openIncidents: incidents, alertFires24h: fires, status,
    releaseChatUrl: chat && /^https:\/\/claude\.ai\//.test(chat) ? chat : null,
  };
}
