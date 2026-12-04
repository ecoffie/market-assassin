/**
 * flag:set — set ONE Vercel environment variable safely and on the record (2026-11-29).
 *
 * Why: on 2026-11-29 production flags (PURSUIT_OUTCOMES, PURSUIT_OUTCOMES_ALLOWLIST) were set by hand, and nobody could
 * say afterwards who set what, or whether the running build had picked it up. This makes the act refusable, recorded
 * and honest about liveness. Approval stays human: --approval carries Eric's words + the Agent 4 verdict reference.
 *
 * Refuses (nothing changed) when:
 *   - the cwd's .vercel/project.json is missing or does not name the market-assassin project (the CLI acts on the
 *     NEAREST project.json — a worktree without one walks up to another checkout);
 *   - the name is not UPPER_SNAKE_CASE, or --approval is missing / names an email address (the ledger is in a PUBLIC repo);
 *   - the variable already exists in that environment, unless --replace;
 *   - the value is '*' for any *_ALLOWLIST / *_ACCOUNTS variable, unless --allow-star.
 *   - --env production and the variable name is not typed back at a terminal: the runner opens /dev/tty and the operator
 *     must type the name back; with no terminal it refuses. This is an ACCIDENT GUARD against a mistyped --env, not an
 *     access control: any process can get a pseudo-terminal (e.g. `script`) and pass it. CLAUDE.md's never-list (agents
 *     never change production env vars or flags) is enforced by keeping production-capable Vercel credentials out of
 *     agent environments, not by this script. --approval alone is never enough for production.
 * Never redeploys. Reports that the change is NOT live until the next build of that environment.
 * --replace prefers the CLI's in-place `vercel env update`; when the CLI has no update command it falls back to rm then
 * add, and if the add fails after the rm, it prints REMOVED, NOT RE-ADDED and writes that state to the ledger.
 * A change whose post-add listing cannot confirm it is still recorded, flagged unconfirmed (never silently dropped).
 * --secret (key rotation): the value is read from stdin only (a value on argv is refused), never echoed or logged, and
 * the ledger records the name and "secret" — nothing about the value.
 *
 * Ledger (docs/ops/flag-ledger.md, public): name, environment, VALUE CLASS, approval, operator, time. The value itself
 * is written only for booleans and small integers; lists are recorded as a count; secrets and free text are never written.
 */

export const PROJECT_NAME = 'market-assassin';
const NAME = /^[A-Z][A-Z0-9_]{1,80}$/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PRIVATE|_KEY$|^KEY_|API_KEY|CREDENTIAL|DSN|DATABASE_URL|SERVICE_ROLE)/;
const STAR_GUARDED = /(_ALLOWLIST|_ACCOUNTS)$/;

export type Env = 'production' | 'preview' | 'development';
export type ValueClass = 'boolean' | 'integer' | 'star' | 'list' | 'secret' | 'text';

export interface FlagRequest {
  name: string;
  value: string;
  env: Env;
  approval: string;
  replace?: boolean;
  allowStar?: boolean;
  /** --secret: the value came from stdin, is never echoed, and the ledger records the name + "secret" only. */
  secret?: boolean;
}

export type Confirmation = 'confirmed' | 'mismatch' | 'no-tty';
export interface Listing { names: string[]; format: 'json' | 'text' }

export interface FlagDeps {
  /** Raw contents of ./.vercel/project.json in the CURRENT directory, or null when absent. */
  projectJson(): string | null;
  /** Variable names present in `env`: `vercel env ls <env> --format json` first, text parsing only as a fallback. */
  listNames(env: Env): Listing;
  /**
   * Production only: ask at the terminal (/dev/tty, not stdin) for `name` to be typed back. An accident guard, not an
   * access control (a pseudo-terminal passes it). 'no-tty' when no terminal can be opened; 'mismatch' when the typed
   * text differs.
   */
  confirmProduction(name: string, env: Env): Promise<Confirmation>;
  /** In-place `vercel env update NAME env`, value on stdin. 'unsupported' when the CLI has no update command; throws on a real failure. */
  update(name: string, env: Env, value: string): 'updated' | 'unsupported';
  /** `vercel env rm NAME env --yes`. */
  remove(name: string, env: Env): void;
  /** `vercel env add NAME env`, value on stdin (never on the command line). Throws on failure. */
  add(name: string, env: Env, value: string): void;
  /** The commit production is serving (build stamp), or null. */
  servingSha(): Promise<string | null>;
  appendLedger(line: string): void;
  operator(): string;
  now(): Date;
}

export function classifyValue(name: string, value: string): ValueClass {
  if (SECRET_NAME.test(name)) return 'secret';
  const v = value.trim();
  if (v === '*') return 'star';
  if (/^(true|false|on|off|yes|no|0|1)$/i.test(v)) return 'boolean';
  if (/^-?\d{1,9}$/.test(v)) return 'integer';
  if (v.includes(',')) return 'list';
  return 'text';
}

/** What the public ledger may say about the value. */
export function ledgerValue(cls: ValueClass, value: string): string {
  if (cls === 'boolean' || cls === 'integer') return `\`${value.trim()}\``;
  if (cls === 'star') return '`*` (everyone)';
  if (cls === 'list') return `list of ${value.split(',').map((s) => s.trim()).filter(Boolean).length} entries (not recorded)`;
  if (cls === 'secret') return 'secret (not recorded)';
  return `text, ${value.length} chars (not recorded)`;
}

export function validate(req: FlagRequest, projectJson: string | null): string[] {
  const problems: string[] = [];
  let project: { projectName?: string } | null = null;
  try { project = projectJson ? JSON.parse(projectJson) : null; } catch { project = null; }
  if (!project) problems.push('no .vercel/project.json in the current directory — the Vercel CLI would act on whatever project a parent directory links (run from a checkout linked to market-assassin)');
  else if (project.projectName !== PROJECT_NAME) problems.push(`.vercel/project.json names project ${JSON.stringify(project.projectName ?? null)}, not ${PROJECT_NAME}`);
  if (!NAME.test(req.name)) problems.push(`variable name ${JSON.stringify(req.name)} must be UPPER_SNAKE_CASE`);
  if (!['production', 'preview', 'development'].includes(req.env)) problems.push(`--env must be production, preview or development`);
  if (!req.approval || req.approval.trim().length < 10) problems.push(`--approval is required: ${APPROVAL_HINT}`);
  else if (EMAIL.test(req.approval)) problems.push(`--approval must not contain an email address (the flag ledger is in a public repo). ${APPROVAL_HINT}`);
  if (req.value.trim() === '*' && STAR_GUARDED.test(req.name) && !req.allowStar) problems.push(`'*' for ${req.name} opens it to EVERYONE — pass --allow-star only if that is the approved intent`);
  if (req.value.length === 0) problems.push('empty value');
  return problems;
}

/** The ledger is public: the approval cites references, not people. */
export const APPROVAL_HINT = 'cite references, not people: the PR / Agent 4 verdict reference and the approval message link. No email addresses and no names other than Eric\'s (the flag ledger is public)';

export interface FlagResult { ok: boolean; lines: string[] }

const cell = (s: string) => s.replace(/\|/g, '/').replace(/\n/g, ' ');

export async function setFlag(req: FlagRequest, deps: FlagDeps): Promise<FlagResult> {
  const lines: string[] = [];
  const problems = validate(req, deps.projectJson());
  if (problems.length) return { ok: false, lines: problems.map((p) => `✗ ${p}`) };

  if (req.env === 'production') {
    const c = await deps.confirmProduction(req.name, req.env);
    if (c === 'no-tty') return { ok: false, lines: ['✗ production needs the variable name typed back at a terminal: no TTY could be opened, so nothing was changed. Production env vars are changed by Eric or a named human operator (CLAUDE.md never-list); agents use preview and development. This check is an accident guard, not an access control.'] };
    if (c !== 'confirmed') return { ok: false, lines: [`✗ confirmation did not match ${req.name}; nothing was changed`] };
  }

  const exists = deps.listNames(req.env).names.includes(req.name);
  if (exists && !req.replace) return { ok: false, lines: [`✗ ${req.name} already exists in ${req.env} — pass --replace to overwrite it (the old value is not shown)`] };

  const cls: ValueClass = req.secret ? 'secret' : classifyValue(req.name, req.value);
  const ledgerLine = (change: string) => `| ${deps.now().toISOString()} | \`${req.name}\` | ${req.env} | ${change} | ${cls}: ${ledgerValue(cls, req.value)} | ${cell(req.approval)} | ${deps.operator()} |`;

  let change: string;
  if (exists) {
    let mode: 'updated' | 'unsupported';
    try { mode = deps.update(req.name, req.env, req.value); } catch (e) {
      return { ok: false, lines: [`✗ in-place update of ${req.name} in ${req.env} failed; nothing was removed: ${e instanceof Error ? e.message : String(e)}`] };
    }
    if (mode === 'updated') change = 'replaced (in place)';
    else {
      deps.remove(req.name, req.env);
      try { deps.add(req.name, req.env, req.value); } catch (e) {
        deps.appendLedger(ledgerLine('REMOVED, NOT RE-ADDED'));
        return { ok: false, lines: [
          `✗ REMOVED, NOT RE-ADDED: ${req.name} in ${req.env}. The old value is gone and the add failed (${e instanceof Error ? e.message : String(e)}). Re-add it now, before the next ${req.env} build ships without it.`,
          '  The ledger records this state in docs/ops/flag-ledger.md; commit it.',
        ] };
      }
      change = 'replaced';
    }
  } else {
    try { deps.add(req.name, req.env, req.value); } catch (e) {
      return { ok: false, lines: [`✗ adding ${req.name} to ${req.env} failed; nothing existed before, nothing recorded: ${e instanceof Error ? e.message : String(e)}`] };
    }
    change = 'added';
  }

  const after = deps.listNames(req.env);
  const confirmed = after.names.includes(req.name);
  if (!confirmed) change += ' (UNCONFIRMED: not in the post-change listing)';
  const serving = await deps.servingSha();
  deps.appendLedger(ledgerLine(change));
  lines.push(`✓ ${req.name} ${change} in ${req.env} (${cls}); ledger entry written to docs/ops/flag-ledger.md — commit it.`);
  if (!confirmed) lines.push(`⚠ ${req.name} is not in the ${req.env} listing (${after.format} format) after the change. The CLI reported success, so the change is recorded as UNCONFIRMED; check the Vercel dashboard.`);
  lines.push(req.env === 'production'
    ? `⚠ NOT LIVE YET: production is serving ${serving ? serving.slice(0, 12) : 'an unknown build'}, built before this change. Vercel reads env at build time, so it takes effect on the NEXT production build. This script never redeploys; a production deploy needs Eric's explicit OK (CLAUDE.md release control).`
    : `⚠ Takes effect on the next ${req.env} build. This script never redeploys.`);
  return { ok: true, lines };
}

export const LEDGER_HEADER = `# Flag ledger

Every Vercel environment-variable change made with \`scripts/release/flag-set.ts\`. **This file is public**: values are
recorded only for booleans and small integers; lists are a count, and secrets and free text are never written.
Production changes are Eric's or a named human operator's (CLAUDE.md never-list). The script's terminal type-back is an
accident guard, not an access control: the never-list is enforced by keeping production-capable Vercel credentials
out of agent environments.
Approvals cite references (PR, verdict, message link), never people other than Eric. A \`REMOVED, NOT RE-ADDED\` row means
a \`--replace\` lost the variable and it must be re-added; \`UNCONFIRMED\` means the CLI reported success but the listing did
not show the variable.

| When (UTC) | Name | Env | Change | Value class | Approval | Operator |
|---|---|---|---|---|---|---|
`;

/** The commit production is serving: the maps-account-build stamp on /opportunity-map (same reader as the apply guard). */
export function parseBuildStamp(html: string): string | null {
  const m = /maps-account-build:([a-fA-F0-9]{40})\b/.exec(html);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Names from `vercel env ls`. JSON (`--format json`) is authoritative; the text table is a fallback whose parse can
 * miss names if the CLI's layout changes, which is why an unlisted variable after a change is recorded UNCONFIRMED,
 * never dropped.
 */
export function parseEnvListing(out: string): Listing {
  const t = out.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const j = JSON.parse(t) as unknown;
      const rows = Array.isArray(j) ? j : ((j as { envs?: unknown[] }).envs ?? []);
      const names = rows.map((r) => (r && typeof r === 'object' ? (r as { key?: unknown; name?: unknown }).key ?? (r as { name?: unknown }).name : null))
        .filter((n): n is string => typeof n === 'string');
      return { names, format: 'json' };
    } catch { /* not JSON after all: fall through to the text parse */ }
  }
  const names = t.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((n) => /^[A-Z][A-Z0-9_]+$/.test(n));
  return { names, format: 'text' };
}
