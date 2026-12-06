/**
 * Eval run history (Q14): every run appends ONE row to evals/history/<suite>.jsonl, oldest first, so a result can be
 * traced over time and Q15's `--explain` can diff the last passing run against the first failing one.
 *
 * ⚠️ THIS REPOSITORY IS PUBLIC. A row carries public data only: case ids, pass/fail per case and per axis, counts,
 * cost and latency numbers, and the run fingerprint (hashes, model ids, the staging config's name + hash). Never an
 * answer, a failure message, an error string, a prompt's text, a host, an email or a token. historyRow() builds the
 * row from an allowlist of fields (nothing is copied wholesale), and assertPublic() refuses to write a row that still
 * looks private.
 *
 * Unknown is never zero: an unmeasured cost is counted in `unmeasured`, never added as $0; no fingerprint → null.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { SuiteRun } from './types';
import type { RunFingerprint } from './fingerprint';

export const HISTORY_VERSION = 1;

/**
 * THE rule for an unmeasured model call (one rule for the spend tracker, per-case cost and history): no trace usage,
 * a trace with no token counts, or tokens priced at $0 (a model missing from the price table). Never counted as $0.
 */
export function isUnmeasuredUsage(u: { missing: boolean; prompt_tokens: number; completion_tokens: number; cost_usd: number; unpriced_steps?: number }): boolean {
  // …or ANY step was unpriced (a priced planner + an unpriced answer is a partial cost, not a measured one).
  return u.missing || u.prompt_tokens + u.completion_tokens === 0 || !(u.cost_usd > 0) || (u.unpriced_steps ?? 0) > 0;
}

/**
 * A config NAME is published only when it is PROVEN to be a known config: it equals the staging config the run
 * resolved (fingerprint.staging_config.name). Anything else, e.g. a pasted token, is "[set]". No pattern can
 * tell a lowercase token from a config id; a known-config match can.
 */
export function publicConfigName(c: string | null, resolvedStaging: string | null | undefined): string | null {
  return c === null ? null : resolvedStaging && c === resolvedStaging ? c : '[set]';
}

export interface HistoryCase {
  id: string;
  /** null = ungraded (unknown is not a pass). */
  pass: boolean | null;
  axes?: Record<string, boolean>;
  blocker: boolean;
}

export interface HistoryRow {
  v: typeof HISTORY_VERSION;
  at: string;
  suite: string;
  kind: SuiteRun['kind'];
  config: string | null;
  runs_per_case: number;
  stopped: boolean;
  fingerprint: (Omit<RunFingerprint, 'settings'> & { settings: Record<string, unknown> | null }) | null;
  totals: { cases: number; passed: number; failed: number; ungraded: number };
  axes: Record<string, { passed: number; total: number }>;
  /**
   * total_usd: every measured RUN's cost summed (not per-case means). unmeasured_runs: runs whose cost is unknown
   * (never $0). run_spend_usd: the process's measured spend for this run, including calls that are not graded cases
   * (a competition follow-up's parent turn); null = not supplied.
   */
  cost: { total_usd: number | null; unmeasured_runs: number; run_spend_usd: number | null };
  /** Percentiles over each case's MEAN time to first token (a case's runs are averaged first), not over attempts. */
  ttft_ms: { case_mean_p50: number | null; case_mean_p95: number | null };
  cases: HistoryCase[];
}

/**
 * Settings whose VALUE may be stored: numbers and model ids only. Every other key (host, base, email, token, bypass,
 * profile_trade, any future free-text flag) keeps its PRESENCE only ("[set]" / null). Allowlist, not denylist.
 */
// `judge` is NOT here: no pattern can tell a model id from a credential with a model-like prefix, so history keeps
// only judge_sha256 (Q15 still sees a change) and "[set]".
const PUBLIC_SETTINGS = new Set(['runs_per_case', 'budget_usd', 'post_deploy', 'snapshot_sha256', 'classification_sha256', 'profile_trade_sha256', 'judge_sha256']);
/** A string setting keeps its value only when it is a recognizable model id (a credential in the wrong env var never). */
const MODEL_ID = /^(?:claude|gpt|o\d|gemini|llama|mistral|grok|deepseek|qwen|openai|anthropic|groq)[\w.:\/-]{0,78}$/i;
/** A model id as it may be recorded anywhere (manifest, summary, history); anything else is "[set]". */
export function publicModelId(v: string): string {
  return MODEL_ID.test(v) && !v.includes('//') ? v : '[set]';
}

const quantile = (xs: number[], q: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};

function publicFingerprint(fp: RunFingerprint | null): HistoryRow['fingerprint'] {
  if (!fp) return null;
  // Every string setting whose VALUE is withheld (host, base, judge, …) also gets a `<key>_sha256`, so --explain still
  // sees that it CHANGED (e.g. a pass on one preview and a fail on another) without publishing the value.
  const withHashes = fp.settings
    ? { ...fp.settings, ...Object.fromEntries(Object.entries(fp.settings)
      .filter(([k, v]) => typeof v === 'string' && !k.endsWith('_sha256') && !PUBLIC_SETTINGS.has(k))
      .map(([k, v]) => [`${k}_sha256`, createHash('sha256').update(v as string).digest('hex')])) }
    : null;
  const keep = (k: string, v: unknown) => (k.endsWith('_sha256') ? typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
    : PUBLIC_SETTINGS.has(k) && (typeof v === 'number' || typeof v === 'boolean' || v === null || (typeof v === 'string' && MODEL_ID.test(v) && !v.includes('//'))));
  const settings = withHashes
    ? Object.fromEntries(Object.entries(withHashes).map(([k, v]) => [k, keep(k, v) ? v : (v === null || v === undefined ? null : '[set]')]))
    : null;
  return {
    id: fp.id, git_sha: fp.git_sha, git_dirty: fp.git_dirty, suite: fp.suite, config: publicConfigName(fp.config, fp.staging_config.name), models: fp.models,
    prompts: { ...fp.prompts }, tools: fp.tools, staging_config: { ...fp.staging_config }, cases: fp.cases, settings,
  };
}

/** One run → one public row. Field by field from an allowlist; free text (answers, failures, errors) never copied. */
export function historyRow(run: SuiteRun, opts: { runSpendUsd?: number | null } = {}): HistoryRow {
  const r = run.results;
  const axes: HistoryRow['axes'] = {};
  for (const x of r) for (const [k, v] of Object.entries(x.axes ?? {})) { axes[k] ??= { passed: 0, total: 0 }; axes[k].total++; if (v === true) axes[k].passed++; }
  // Per RUN: a case's total (cost_total_usd) when the harness aggregated it, else its single-run cost.
  // Without a harness total, cost_usd is the per-run MEAN: the total is mean × runs.
  const caseTotal = (x: (typeof r)[number]) => (x.cost_total_usd !== undefined ? x.cost_total_usd : typeof x.cost_usd === 'number' ? x.cost_usd * Math.max(1, x.runs || 1) : null);
  const costs = r.map(caseTotal).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const unmeasuredRuns = r.reduce((n, x) => n + (x.cost_unmeasured_runs !== undefined ? x.cost_unmeasured_runs : (typeof x.cost_usd === 'number' ? 0 : Math.max(1, x.runs || 1))), 0);
  const ttfts = r.map((x) => x.ttft_ms).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return {
    v: HISTORY_VERSION,
    at: run.at,
    suite: run.suite,
    kind: run.kind,
    config: publicConfigName(run.config, run.fingerprint?.staging_config.name),
    runs_per_case: run.runs_per_case,
    stopped: !!run.stopped,
    fingerprint: publicFingerprint(run.fingerprint ?? null),
    totals: { cases: r.length, passed: r.filter((x) => x.pass === true).length, failed: r.filter((x) => x.pass === false).length, ungraded: r.filter((x) => x.pass === null).length },
    axes,
    cost: {
      total_usd: costs.length ? Number(costs.reduce((a, b) => a + b, 0).toFixed(6)) : null,
      unmeasured_runs: unmeasuredRuns,
      run_spend_usd: typeof opts.runSpendUsd === 'number' && Number.isFinite(opts.runSpendUsd) ? Number(opts.runSpendUsd.toFixed(6)) : null,
    },
    ttft_ms: { case_mean_p50: quantile(ttfts, 0.5), case_mean_p95: quantile(ttfts, 0.95) },
    cases: r.map((x) => ({ id: x.id, pass: x.pass, ...(x.axes ? { axes: { ...x.axes } } : {}), blocker: !!x.blocker })),
  };
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const URL_RE = /\bhttps?:\/\/|\b[a-z0-9-]+\.vercel\.app\b/i;
const SECRET = /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/;

/** Throws when any string in the row looks like an email, a URL or a secret. The last line of defence. */
export function assertPublic(row: HistoryRow): void {
  const walk = (v: unknown, path: string): void => {
    if (typeof v === 'string') {
      if (EMAIL.test(v)) throw new Error(`history row is not public: email at ${path}`);
      if (URL_RE.test(v)) throw new Error(`history row is not public: URL at ${path}`);
      if (SECRET.test(v)) throw new Error(`history row is not public: secret-like value at ${path}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    // Keys too (an axis name or case id is a key): a private value must not hide there.
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { walk(k, `${path}{key}`); walk(x, `${path}.${k}`); }
  };
  walk(row, 'row');
}

export function historyPath(root: string, suite: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(suite)) throw new Error(`unsafe suite name for a history file: ${suite}`);
  return join(root, 'evals', 'history', `${suite}.jsonl`);
}

/** Append one row (after assertPublic). Creates the directory and file on first use. */
export function appendHistory(path: string, row: HistoryRow): void {
  assertPublic(row);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}

/**
 * Every row, oldest first. A malformed line throws (a corrupt history must not be read as a shorter one), and so does
 * valid JSON that is not a row (e.g. `null`). Line numbers are PHYSICAL (blank lines counted).
 */
export function readHistory(path: string): HistoryRow[] {
  if (!existsSync(path)) return [];
  const rows: HistoryRow[] = [];
  readFileSync(path, 'utf8').split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    let v: unknown;
    try { v = JSON.parse(l); } catch { throw new Error(`${path}: line ${i + 1} is not valid JSON`); }
    const r = v as Partial<HistoryRow> | null;
    if (!r || typeof r !== 'object' || r.v !== HISTORY_VERSION || typeof r.suite !== 'string' || !Array.isArray(r.cases)
      || !r.totals || typeof r.totals !== 'object' || !r.cost || typeof r.cost !== 'object' || typeof r.at !== 'string'
      // Every case entry is an object with a string id and a boolean-or-null pass (`cases: [null]` is not a row).
      || !r.cases.every((c) => !!c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string' && [true, false, null].includes((c as { pass?: unknown }).pass as boolean | null))) {
      throw new Error(`${path}: line ${i + 1} is not a history row (v${HISTORY_VERSION})`);
    }
    rows.push(r as HistoryRow);
  });
  return rows;
}
