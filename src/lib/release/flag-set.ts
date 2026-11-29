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
 * Never redeploys. Reports that the change is NOT live until the next build of that environment.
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

export interface FlagDeps {
  /** Raw contents of ./.vercel/project.json in the CURRENT directory, or null when absent. */
  projectJson(): string | null;
  /** Variable names present in `env` (from `vercel env ls <env>`). */
  existingNames(env: Env): string[];
  /** `vercel env rm NAME env --yes`. */
  remove(name: string, env: Env): void;
  /** `vercel env add NAME env`, value on stdin (never on the command line). */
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
  if (!req.approval || req.approval.trim().length < 10) problems.push('--approval is required: Eric\'s words + the Agent 4 verdict reference');
  else if (EMAIL.test(req.approval)) problems.push('--approval must not contain an email address (the flag ledger is in a public repo)');
  if (req.value.trim() === '*' && STAR_GUARDED.test(req.name) && !req.allowStar) problems.push(`'*' for ${req.name} opens it to EVERYONE — pass --allow-star only if that is the approved intent`);
  if (req.value.length === 0) problems.push('empty value');
  return problems;
}

export interface FlagResult { ok: boolean; lines: string[] }

export async function setFlag(req: FlagRequest, deps: FlagDeps): Promise<FlagResult> {
  const lines: string[] = [];
  const problems = validate(req, deps.projectJson());
  if (problems.length) return { ok: false, lines: problems.map((p) => `✗ ${p}`) };

  const exists = deps.existingNames(req.env).includes(req.name);
  if (exists && !req.replace) return { ok: false, lines: [`✗ ${req.name} already exists in ${req.env} — pass --replace to overwrite it (the old value is not shown)`] };

  if (exists) deps.remove(req.name, req.env);
  deps.add(req.name, req.env, req.value);
  const after = deps.existingNames(req.env).includes(req.name);
  if (!after) return { ok: false, lines: [`✗ ${req.name} is not listed in ${req.env} after the add — check the Vercel dashboard; nothing recorded`] };

  const cls: ValueClass = req.secret ? 'secret' : classifyValue(req.name, req.value);
  const at = deps.now().toISOString();
  const serving = await deps.servingSha();
  deps.appendLedger(`| ${at} | \`${req.name}\` | ${req.env} | ${exists ? 'replaced' : 'added'} | ${cls}: ${ledgerValue(cls, req.value)} | ${req.approval.replace(/\|/g, '/').replace(/\n/g, ' ')} | ${deps.operator()} |`);
  lines.push(`✓ ${req.name} ${exists ? 'replaced' : 'added'} in ${req.env} (${cls}); ledger entry written to docs/ops/flag-ledger.md — commit it.`);
  lines.push(req.env === 'production'
    ? `⚠ NOT LIVE YET: production is serving ${serving ? serving.slice(0, 12) : 'an unknown build'}, built before this change. Vercel reads env at build time, so it takes effect on the NEXT production build. This script never redeploys; a production deploy needs Eric's explicit OK (CLAUDE.md release control).`
    : `⚠ Takes effect on the next ${req.env} build. This script never redeploys.`);
  return { ok: true, lines };
}

export const LEDGER_HEADER = `# Flag ledger

Every Vercel environment-variable change made with \`scripts/release/flag-set.ts\`. **This file is public**: values are
recorded only for booleans and small integers; lists are a count, and secrets and free text are never written.

| When (UTC) | Name | Env | Change | Value class | Approval | Operator |
|---|---|---|---|---|---|---|
`;

/** The commit production is serving: the maps-account-build stamp on /opportunity-map (same reader as the apply guard). */
export function parseBuildStamp(html: string): string | null {
  const m = /maps-account-build:([a-fA-F0-9]{40})\b/.exec(html);
  return m ? m[1].toLowerCase() : null;
}
