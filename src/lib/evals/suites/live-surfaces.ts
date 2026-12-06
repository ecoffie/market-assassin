/**
 * `http` suite: read-only checks of a deployment's public surfaces (evals/cases/live-surfaces.json). GET only, no
 * credentials, no writes, no model calls, redirects not followed (a redirect to a login page is a status change, not a
 * pass). Every case is in the post-deploy subset (gap G1):
 *
 *   npm run eval -- --suite live-surfaces --base https://<preview>.vercel.app --compare
 *   npm run eval -- --suite live-surfaces --base https://getmindy.ai --post-deploy
 *
 * A case on the MCP origin needs --mcp-base unless the base is production (which serves MCP on mcp.getmindy.ai);
 * without one it is ungraded, never passed. --mcp-base passes the same host policy as --base.
 *
 * One retry: a request that fails in transport, or a response that misses only its latency budget, is tried once
 * more (a cold start or a network blip is not a regression). Any other failure is final on the first try.
 */
import { safeHost } from '../fingerprint';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from '../types';
import { allowedEvalHost, mcpOriginFor } from '../hosts';

export interface SurfaceExpect {
  status: number;
  /** Substring of the content-type header. */
  content_type?: string;
  /** Top-level JSON fields that must deep-equal these values. */
  json?: Record<string, unknown>;
  /** Top-level JSON fields that must be present. */
  json_keys?: string[];
  /** Substrings the body must contain. */
  text?: string[];
  /** Header name → substring its value must contain. */
  header?: Record<string, string>;
  /** Latency budget for the whole request. */
  max_ms?: number;
}
export interface SurfaceCase extends EvalCase { path: string; origin?: 'app' | 'mcp'; expect: SurfaceExpect }

export interface HttpResponseLike { status: number; headers: { get(name: string): string | null }; text(): Promise<string> }
export type HttpGet = (url: string, opts: { timeoutMs: number }) => Promise<HttpResponseLike>;

export const httpGet: HttpGet = async (url, { timeoutMs }) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { method: 'GET', redirect: 'manual', signal: controller.signal, headers: { 'user-agent': 'mindy-eval-live-surfaces' } });
  } finally { clearTimeout(timer); }
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Check one response against its expectation. Exported for tests. */
export function checkSurface(e: SurfaceExpect, r: { status: number; headers: { get(n: string): string | null }; body: string; ms: number }): { axes: Record<string, boolean>; failures: string[] } {
  const axes: Record<string, boolean> = {};
  const failures: string[] = [];
  const check = (axis: string, ok: boolean, why: string) => { axes[axis] = ok; if (!ok) failures.push(`${axis}: ${why}`); };
  check('status', r.status === e.status, `expected ${e.status}, got ${r.status}`);
  if (e.content_type) { const ct = r.headers.get('content-type') ?? ''; check('content_type', ct.includes(e.content_type), `expected ${e.content_type}, got "${ct}"`); }
  if (e.json || e.json_keys) {
    let body: Record<string, unknown> | null = null;
    try { const v = JSON.parse(r.body); body = v && typeof v === 'object' ? v : null; } catch { body = null; }
    if (!body) check('json', false, 'body is not a JSON object');
    else {
      const missing = (e.json_keys ?? []).filter((k) => !(k in body!));
      const wrong = Object.entries(e.json ?? {}).filter(([k, v]) => !same(body![k], v)).map(([k]) => k);
      check('json', !missing.length && !wrong.length, [missing.length ? `missing ${missing.join(', ')}` : '', wrong.length ? `unexpected ${wrong.map((k) => `${k}=${JSON.stringify(body![k])}`).join(', ')}` : ''].filter(Boolean).join('; '));
    }
  }
  if (e.text?.length) { const miss = e.text.filter((t) => !r.body.includes(t)); check('text', !miss.length, `missing ${miss.map((t) => JSON.stringify(t)).join(', ')}`); }
  for (const [h, sub] of Object.entries(e.header ?? {})) { const v = r.headers.get(h) ?? ''; check(`header:${h}`, v.includes(sub), `expected to contain ${JSON.stringify(sub)}, got ${JSON.stringify(v.slice(0, 120))}`); }
  if (e.max_ms !== undefined) check('latency', r.ms <= e.max_ms, `${r.ms} ms > ${e.max_ms} ms`);
  return { axes, failures };
}

export function liveSurfacesSuite(root = process.cwd(), get: HttpGet = httpGet, now: () => number = Date.now): Suite<SurfaceCase> {
  let cases: SurfaceCase[] | null = null;
  const all = () => (cases ??= (JSON.parse(readFileSync(join(root, 'evals/cases/live-surfaces.json'), 'utf8')) as { cases: SurfaceCase[] }).cases);
  return {
    name: 'live-surfaces',
    // Two deployments must never share a fingerprint: the target origins (origin only, never a token) and the mode.
    fingerprintInputs: (ctx) => ({ settings: { base: safeHost(ctx.args.base), mcp_base: safeHost(ctx.args['mcp-base']), post_deploy: ctx.args['post-deploy'] === 'true' } }),
    kind: 'http',
    description: 'Read-only GET checks of public surfaces (health, MCP OAuth discovery and auth challenge, main pages) on --base.',
    cases: all,
    // Every case is a GET with no credentials: nothing is written and nothing is spent.
    get postDeploy() { return { cases: all().map((c) => c.id), writes: false as const, note: 'GET only, no auth, no model calls' }; },
    async runCase(c: SurfaceCase, ctx: SuiteContext): Promise<CaseOutcome> {
      const base = ctx.args.base;
      if (!base) throw new Error('live-surfaces needs --base <deployment URL>');
      const postDeploy = ctx.args['post-deploy'] === 'true';
      if (!allowedEvalHost(base, { postDeploy })) throw new Error(`--base ${base} is not allowed: production needs --post-deploy; otherwise use a *.vercel.app preview or localhost`);
      const mcpBase = ctx.args['mcp-base'];
      if (mcpBase && !allowedEvalHost(mcpBase, { postDeploy })) throw new Error(`--mcp-base ${mcpBase} is not allowed: production needs --post-deploy; otherwise use a *.vercel.app preview or localhost`);
      const origin = c.origin === 'mcp' ? mcpOriginFor(base, mcpBase) : new URL(base).origin;
      if (!origin) return { id: c.id, pass: null, failures: [], error: 'no MCP origin for this base: pass --mcp-base', cost_usd: 0 };
      const attempt = async (): Promise<CaseOutcome> => {
        const t0 = now();
        let res: HttpResponseLike, body: string;
        try { res = await get(`${origin}${c.path}`, { timeoutMs: 15_000 }); body = await res.text(); }
        catch (e) { return { id: c.id, pass: null, failures: [], error: `request failed: ${e instanceof Error ? e.message : String(e)}`, cost_usd: 0 }; }
        const ms = now() - t0;
        const { axes, failures } = checkSurface(c.expect, { status: res.status, headers: res.headers, body, ms });
        return { id: c.id, pass: failures.length === 0, axes, failures, latency_ms: ms, cost_usd: 0 };
      };
      const first = await attempt();
      const retryable = first.error?.startsWith('request failed:') || (first.pass === false && Object.entries(first.axes ?? {}).every(([a, ok]) => ok || a === 'latency'));
      if (!retryable) return first;
      const second = await attempt();
      return { ...second, failures: [...second.failures, ...(second.pass === true ? [] : [`(retried once; first try: ${first.error ?? first.failures.join('; ')})`])] };
    },
  };
}
