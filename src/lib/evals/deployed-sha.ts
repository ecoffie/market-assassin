/**
 * Which commit a deployment URL serves (#3034 item 2), so an eval run against a preview records the code it actually
 * ran against. A redeploy at the same URL used to be invisible: the fingerprint held only the URL's origin and the
 * LOCAL checkout's prompts, tools and models.
 *
 * Source: GitHub's deployments API for this (public) repo. Vercel records each deployment with environment `Preview`
 * or `Production`, the commit SHA, and a status whose `environment_url` is that deployment's UNIQUE URL
 * (`market-assassin-<hash>-….vercel.app`). So:
 *   - a unique deployment URL resolves to its exact commit;
 *   - a branch alias (`…-git-<branch>-….vercel.app`) or a custom domain does not appear there, so it is null (unknown):
 *     never a guess from "the latest deployment of this branch". The health endpoint publishes no commit by design.
 * Bounded: the newest `perEnvironment` deployments of each environment (unauthenticated GitHub calls are limited to
 * 60 an hour; GITHUB_TOKEN raises that). Any failure is null. Never throws.
 */
import { safeHost } from './fingerprint';

type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export const DEPLOYMENT_ENVIRONMENTS = ['Preview', 'Production'] as const;

export async function deployedShaFor(
  host: string | null | undefined,
  opts: { fetch?: FetchLike; repo?: string; token?: string | null; perEnvironment?: number } = {},
): Promise<string | null> {
  const origin = safeHost(host ?? null);
  if (!origin) return null;
  const doFetch = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const repo = opts.repo ?? 'ecoffie/market-assassin';
  const per = Math.min(Math.max(opts.perEnvironment ?? 10, 1), 30);
  const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'user-agent': 'mindy-eval-harness' };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const get = async (path: string): Promise<unknown> => {
    try {
      const r = await doFetch(`https://api.github.com/repos/${repo}/${path}`, { headers });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  for (const env of DEPLOYMENT_ENVIRONMENTS) {
    const list = await get(`deployments?environment=${encodeURIComponent(env)}&per_page=${per}`);
    if (!Array.isArray(list)) continue;
    for (const d of list as Array<{ id?: unknown; sha?: unknown }>) {
      if (typeof d?.id !== 'number' || typeof d?.sha !== 'string' || !/^[0-9a-f]{40}$/.test(d.sha)) continue;
      const statuses = await get(`deployments/${d.id}/statuses?per_page=5`);
      if (!Array.isArray(statuses)) continue;
      const urls = (statuses as Array<{ environment_url?: unknown }>).map((s) => (typeof s?.environment_url === 'string' ? safeHost(s.environment_url) : null));
      if (urls.includes(origin)) return d.sha;
    }
  }
  return null;
}
