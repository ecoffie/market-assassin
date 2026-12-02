/**
 * PR-declared production checks (Agent 4, 2026-11-29).
 *
 * A PR body may carry one or more fenced `prod-check` blocks. After the merge is serving in production,
 * scripts/release/prod-check.ts runs them and exits non-zero with a readable report.
 *
 *   ```prod-check
 *   # Lines: METHOD target -> step [-> step ...]. A step is: status [location] [clause ...]
 *   GET /prime-lookup -> 308 /prime-lookup.html -> 200
 *   GET /api/app/uei-check?email=probe@example.com -> 401 contains "Strong authentication"
 *   GET /trust -> 200 !contains "Lorem ipsum"
 *   GET /api/health -> 200 json ok = true
 *   ```
 *
 * v1 is read-only and unauthenticated by construction: GET/HEAD only, no headers or bodies from the PR, and only
 * Mindy's own production hosts (a PR body must not be able to point the release runner at another host).
 *
 * Pure parsing and evaluation live here (unit-tested); the network and GitHub calls live in the script.
 */

export const ALLOWED_HOSTS = ['getmindy.ai', 'www.getmindy.ai', 'mcp.getmindy.ai'] as const;
export const DEFAULT_BASE = 'https://getmindy.ai';

export type Clause =
  | { kind: 'contains'; text: string; negate: boolean }
  | { kind: 'json'; path: string; value: unknown };

export interface Step {
  status: number;
  /** For a 3xx step: the expected Location, resolved to an absolute URL. */
  location: string | null;
  clauses: Clause[];
}

export interface Check {
  line: number;
  source: string;
  method: 'GET' | 'HEAD';
  url: string;
  steps: Step[];
}

export interface ParseResult {
  checks: Check[];
  errors: string[];
  /** True when the body has at least one prod-check block (even an empty one). */
  hasBlock: boolean;
}

const FENCE = /```prod-check[^\n]*\n([\s\S]*?)```/g;

/** Resolve a path or absolute URL; returns null if it is not https on an allowed host. */
export function resolveTarget(raw: string, base = DEFAULT_BASE): string | null {
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  if (!(ALLOWED_HOSTS as readonly string[]).includes(u.hostname)) return null;
  if (u.username || u.password || u.port) return null;
  return u.toString();
}

/** Split on whitespace but keep "double quoted" strings (with \" and \\ escapes) as one token. */
export function tokenize(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i]!)) { i++; continue; }
    if (s[i] === '"') {
      let j = i + 1;
      let buf = '';
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) { buf += s[j + 1]; j += 2; continue; }
        buf += s[j];
        j++;
      }
      if (j >= s.length) throw new Error('unterminated quoted string');
      out.push(`"${buf}`); // leading quote marks a string token
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < s.length && !/\s/.test(s[j]!)) j++;
    out.push(s.slice(i, j));
    i = j;
  }
  return out;
}

const isQuoted = (t: string | undefined): t is string => typeof t === 'string' && t.startsWith('"');
const unquote = (t: string) => t.slice(1);

function parseStep(raw: string, base: string): Step {
  const toks = tokenize(raw);
  const statusTok = toks.shift();
  if (!statusTok || !/^[1-5]\d\d$/.test(statusTok)) throw new Error(`expected an HTTP status, got "${statusTok ?? ''}"`);
  const status = Number(statusTok);
  let location: string | null = null;
  if (status >= 300 && status < 400 && toks[0] && !isQuoted(toks[0]) && !['contains', '!contains', 'json'].includes(toks[0])) {
    const loc = resolveTarget(toks.shift()!, base);
    if (!loc) throw new Error('redirect location must be a path or an https URL on a Mindy host');
    location = loc;
  }
  const clauses: Clause[] = [];
  while (toks.length) {
    const kw = toks.shift()!;
    if (kw === 'contains' || kw === '!contains') {
      const t = toks.shift();
      if (!isQuoted(t)) throw new Error(`${kw} needs a "quoted string"`);
      clauses.push({ kind: 'contains', text: unquote(t), negate: kw === '!contains' });
    } else if (kw === 'json') {
      const path = toks.shift();
      const eq = toks.shift();
      const val = toks.shift();
      if (!path || eq !== '=' || val === undefined) throw new Error('json clause is: json <path> = <JSON value>');
      let value: unknown;
      try {
        value = isQuoted(val) ? unquote(val) : JSON.parse(val);
      } catch {
        throw new Error(`json value must be JSON (true, 12, null, "text"), got ${val}`);
      }
      clauses.push({ kind: 'json', path, value });
    } else {
      throw new Error(`unknown clause "${kw}" (use contains, !contains or json)`);
    }
  }
  return { status, location, clauses };
}

export function parseProdChecks(body: string | null | undefined, base = DEFAULT_BASE): ParseResult {
  const checks: Check[] = [];
  const errors: string[] = [];
  let hasBlock = false;
  const text = String(body ?? '').replace(/\r\n/g, '\n');
  for (const m of text.matchAll(FENCE)) {
    hasBlock = true;
    const blockStartLine = text.slice(0, m.index).split('\n').length + 1;
    m[1]!.split('\n').forEach((rawLine, i) => {
      const lineNo = blockStartLine + i;
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      try {
        const parts = line.split(/\s*(?:->|→)\s*/);
        if (parts.length < 2) throw new Error('expected "METHOD target -> status"');
        const head = tokenize(parts[0]!);
        const method = (head[0] || '').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') throw new Error(`only GET and HEAD are allowed in v1, got "${head[0] ?? ''}"`);
        if (head.length !== 2) throw new Error('expected "METHOD target" before the arrow');
        const url = resolveTarget(head[1]!, base);
        if (!url) throw new Error(`target must be a path or an https URL on ${ALLOWED_HOSTS.join(', ')}`);
        const steps = parts.slice(1).map((p) => parseStep(p, base));
        steps.slice(0, -1).forEach((s, k) => {
          if (s.status < 300 || s.status >= 400) throw new Error(`step ${k + 1} is followed by another step, so it must be a 3xx redirect`);
        });
        if (method === 'HEAD' && steps.some((s) => s.clauses.length)) throw new Error('HEAD has no body to check');
        checks.push({ line: lineNo, source: line, method, url, steps });
      } catch (e) {
        errors.push(`line ${lineNo}: ${(e as Error).message} — ${line}`);
      }
    });
  }
  return { checks, errors, hasBlock };
}

/** Read a dot path with optional [n] indexes: "a.b[0].c". */
export function readJsonPath(obj: unknown, path: string): { found: boolean; value: unknown } {
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || typeof cur !== 'object' || !(p in (cur as Record<string, unknown>))) return { found: false, value: undefined };
    cur = (cur as Record<string, unknown>)[p];
  }
  return { found: true, value: cur };
}

export interface ObservedResponse {
  url: string;
  status: number;
  location: string | null;
  body: string;
  /** Vercel Firewall's `x-vercel-mitigated` header (e.g. "challenge"), or null. */
  mitigated?: string | null;
}

/**
 * True when Vercel's firewall answered instead of the app (bot challenge or deny), e.g. a 403 with
 * `x-vercel-mitigated: challenge`. Measured 2026-11-29: about 1 in 4 rapid repeat requests to getmindy.ai/blog got
 * one. Such a response says nothing about the page, so it is retried and, if it persists, reported as UNVERIFIED,
 * never as a failed check.
 */
export function isFirewallResponse(res: Pick<ObservedResponse, 'mitigated'>): boolean {
  return !!res.mitigated;
}

/** Evaluate one step against what the server returned. Returns failure messages (empty = pass). */
export function evaluateStep(step: Step, res: ObservedResponse): string[] {
  const fails: string[] = [];
  if (res.status !== step.status) fails.push(`status ${res.status}, expected ${step.status}`);
  if (step.location) {
    let got: string | null = null;
    try { got = res.location ? new URL(res.location, res.url).toString() : null; } catch { got = res.location; }
    if (got !== step.location) fails.push(`Location ${got ?? '(none)'}, expected ${step.location}`);
  }
  let parsed: unknown;
  let parsedOk: boolean | null = null;
  for (const c of step.clauses) {
    if (c.kind === 'contains') {
      const has = res.body.includes(c.text);
      if (c.negate && has) fails.push(`body contains "${c.text}", expected it not to`);
      if (!c.negate && !has) fails.push(`body does not contain "${c.text}"`);
    } else {
      if (parsedOk === null) {
        try { parsed = JSON.parse(res.body); parsedOk = true; } catch { parsedOk = false; }
      }
      if (!parsedOk) { fails.push(`json ${c.path}: response is not JSON`); continue; }
      const got = readJsonPath(parsed, c.path);
      if (!got.found) fails.push(`json ${c.path}: missing, expected ${JSON.stringify(c.value)}`);
      else if (JSON.stringify(got.value) !== JSON.stringify(c.value)) fails.push(`json ${c.path} = ${JSON.stringify(got.value)}, expected ${JSON.stringify(c.value)}`);
    }
  }
  return fails;
}

/** The deployment id Vercel writes into every rendered page (<html data-dpl-id="dpl_…">). */
export function extractDeploymentId(html: string): string | null {
  const m = /data-dpl-id="(dpl_[A-Za-z0-9]+)"/.exec(html);
  return m ? m[1]! : null;
}
