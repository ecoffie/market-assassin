/**
 * Daily LLM spend / failure alert (#2970 Task 1).
 *
 * The last 24 hours are compared with the 7 days before them (daily average), from two first-party stores:
 *   - llm_usage_log: one row per LLM call, with cost. Spend is grouped by tool + provider. A row whose job ends in
 *     `_failed` / `_error` / contains `truncat` is a failed call that still cost money (e.g. `research_mode_failed`).
 *   - tool_errors: provider failures and fallbacks written by recordProviderEvent and logToolError. llm_usage_log has
 *     no status column, so this is where most failures and every fallback live.
 *
 * The two stores do not share tool names (llm_usage_log `chat` vs tool_errors `ask_mindy`), so failure and fallback
 * RATES are computed per PROVIDER, with attempts = calls + failures. Spend is per tool + provider.
 *
 * Triggers (each a finding):
 *   cost       24h spend > 2x the 7-day daily average AND > $5 (a tool+provider with no baseline spend and > $5 fires)
 *   error      24h failure rate > 2x the baseline rate AND > 5%, with at least MIN_ATTEMPTS attempts in 24h
 *   fallback   24h fallback rate > 2x the baseline rate, with at least MIN_FALLBACKS fallbacks in 24h
 *   billing    ANY credit / billing / quota refusal in 24h (first occurrence alerts; a credit outage is never a rate)
 *   truncated  ANY call that failed at the token ceiling in 24h
 *
 * Unknown is never zero: a read that failed or hit its page cap makes the run INCOMPLETE. The run then alerts that the
 * monitor is blind for that store instead of reporting a quiet day. Unpriced calls (cost NULL) are counted, never
 * priced at $0, and named in the finding.
 *
 * Pure evaluation (`evaluateSpendAlert`) + readers that never select user_email. No addresses ever reach an alert.
 */
import { isSpendHold } from './spend-hold-row';

export const COST_MULTIPLIER = 2;
export const COST_FLOOR_USD = 5;
export const ERROR_MULTIPLIER = 2;
export const ERROR_RATE_FLOOR = 0.05;
export const MIN_ATTEMPTS = 20;
export const FALLBACK_MULTIPLIER = 2;
export const MIN_FALLBACKS = 5;
export const BASELINE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export type UsageRow = { tool: string | null; provider: string | null; job: string | null; cost_usd: number | string | null; created_at: string };
export type ErrorRow = { tool_name: string | null; ai_provider: string | null; ai_model?: string | null; error_message: string | null; request_params: unknown; created_at: string };

export type StoreRead<T> = { rows: T[]; complete: boolean; error?: string };

export type FindingKind = 'cost' | 'error' | 'fallback' | 'billing' | 'truncated';
export type Finding = { kind: FindingKind; key: string; detail: string };

export type SpendAlertReport = {
  window: { recent_from: string; baseline_from: string; to: string };
  complete: boolean;
  /** Stores that could not be fully read: their numbers are unknown, not zero. */
  unknown: string[];
  findings: Finding[];
  totals: { recent_cost_usd: number; recent_calls: number; recent_unpriced_calls: number; recent_failures: number; recent_fallbacks: number };
};

/** One provider name across both stores. */
export function normalizeProvider(p: string | null | undefined): string {
  const s = (p || '').toLowerCase();
  if (!s) return 'unknown';
  if (/claude|anthropic/.test(s)) return 'anthropic';
  if (/groq/.test(s)) return 'groq';
  if (/openai|gpt/.test(s)) return 'openai';
  if (/gemini|google/.test(s)) return 'google';
  return s;
}

const BILLING = /credit[_ ]balance|insufficient[_ ]quota|billing|payment required|research_quota|exceeded your current quota/i;
const TRUNCATED = /truncat|max_tokens|finish_reason\W{0,4}length/i;

function kindOf(row: ErrorRow): string {
  const p = row.request_params as { kind?: unknown } | null;
  if (p && typeof p === 'object' && typeof p.kind === 'string') return p.kind;
  const m = /^([a-z_]+):/.exec(row.error_message || '');
  return m ? m[1] : '';
}

export type ErrorClass = 'fallback' | 'billing' | 'truncated' | 'failure';

/** A fallback is a recovered call (not a failure). Billing and truncation are failures with their own alert. */
export function classifyErrorRow(row: ErrorRow): ErrorClass {
  const kind = kindOf(row);
  const text = `${kind} ${row.error_message || ''}`;
  if (BILLING.test(text)) return 'billing';
  if (/fallback/.test(kind)) return 'fallback';
  if (TRUNCATED.test(text)) return 'truncated';
  return 'failure';
}

/** A usage row that is a failed call: 'failure' | 'truncated' | null (a normal call). */
export function classifyUsageRow(row: UsageRow): 'failure' | 'truncated' | null {
  const job = row.job || '';
  if (TRUNCATED.test(job)) return 'truncated';
  if (/_(failed|error)$/.test(job)) return 'failure';
  return null;
}

type Bucket = { cost: number; calls: number; unpriced: number };
type ProviderBucket = { calls: number; failures: number; fallbacks: number; billing: number; truncated: number; billingSample?: string };

function money(n: number): string { return `$${n.toFixed(2)}`; }
function pct(n: number): string { return `${(n * 100).toFixed(1)}%`; }

export function evaluateSpendAlert(usage: StoreRead<UsageRow>, errors: StoreRead<ErrorRow>, now: Date): SpendAlertReport {
  const to = now.getTime();
  const recentFrom = to - DAY_MS;
  const baselineFrom = recentFrom - BASELINE_DAYS * DAY_MS;

  const unknown: string[] = [];
  if (!usage.complete) unknown.push(`llm_usage_log${usage.error ? ` (${usage.error})` : ' (read incomplete)'}`);
  if (!errors.complete) unknown.push(`tool_errors${errors.error ? ` (${errors.error})` : ' (read incomplete)'}`);

  const spend = { recent: new Map<string, Bucket>(), base: new Map<string, Bucket>() };
  const prov = { recent: new Map<string, ProviderBucket>(), base: new Map<string, ProviderBucket>() };
  const pb = (m: Map<string, ProviderBucket>, k: string) => {
    let b = m.get(k);
    if (!b) { b = { calls: 0, failures: 0, fallbacks: 0, billing: 0, truncated: 0 }; m.set(k, b); }
    return b;
  };

  const which = (iso: string): 'recent' | 'base' | null => {
    const t = Date.parse(iso);
    if (!Number.isFinite(t) || t >= to || t < baselineFrom) return null;
    return t >= recentFrom ? 'recent' : 'base';
  };

  for (const r of usage.rows) {
    if (isSpendHold(r)) continue; // a turn's spending hold (spend-reservation.ts) is not an LLM call or a cost
    const w = which(r.created_at);
    if (!w) continue;
    const provider = normalizeProvider(r.provider);
    const key = `${r.tool || 'untagged'} / ${provider}`;
    let b = spend[w].get(key);
    if (!b) { b = { cost: 0, calls: 0, unpriced: 0 }; spend[w].set(key, b); }
    b.calls += 1;
    const cost = r.cost_usd == null ? null : Number(r.cost_usd);
    if (cost == null || !Number.isFinite(cost)) b.unpriced += 1; else b.cost += cost;

    const p = pb(prov[w], provider);
    const failed = classifyUsageRow(r);
    if (failed === 'truncated') { p.truncated += 1; p.failures += 1; }
    else if (failed === 'failure') p.failures += 1;
    else p.calls += 1;
  }

  for (const r of errors.rows) {
    const w = which(r.created_at);
    if (!w) continue;
    const params = r.request_params as { provider?: unknown } | null;
    const named = r.ai_provider || (params && typeof params === 'object' && typeof params.provider === 'string' ? params.provider : null) || r.ai_model;
    const p = pb(prov[w], normalizeProvider(named));
    const c = classifyErrorRow(r);
    if (c === 'fallback') p.fallbacks += 1;
    else {
      p.failures += 1;
      if (c === 'billing') { p.billing += 1; p.billingSample ??= (r.error_message || '').slice(0, 160); }
      if (c === 'truncated') p.truncated += 1;
    }
  }

  const findings: Finding[] = [];

  for (const [key, r] of spend.recent) {
    const baseDaily = (spend.base.get(key)?.cost ?? 0) / BASELINE_DAYS;
    if (r.cost > COST_FLOOR_USD && r.cost > COST_MULTIPLIER * baseDaily) {
      findings.push({
        kind: 'cost', key,
        detail: `${money(r.cost)} in 24h vs ${money(baseDaily)}/day over the prior ${BASELINE_DAYS} days (${r.calls} calls${r.unpriced ? `, ${r.unpriced} unpriced and not counted` : ''})`,
      });
    }
  }

  for (const [provider, r] of prov.recent) {
    const b = prov.base.get(provider) ?? { calls: 0, failures: 0, fallbacks: 0, billing: 0, truncated: 0 };
    const attempts = r.calls + r.failures;
    const baseAttempts = b.calls + b.failures;
    const rate = attempts ? r.failures / attempts : 0;
    const baseRate = baseAttempts ? b.failures / baseAttempts : 0;

    if (r.billing > 0) {
      findings.push({ kind: 'billing', key: provider, detail: `${r.billing} credit/billing refusal(s) in 24h (${b.billing} in the prior ${BASELINE_DAYS} days). Latest: ${r.billingSample}` });
    }
    if (r.truncated > 0) {
      findings.push({ kind: 'truncated', key: provider, detail: `${r.truncated} call(s) failed at the token ceiling in 24h (${b.truncated} in the prior ${BASELINE_DAYS} days)` });
    }
    if (attempts >= MIN_ATTEMPTS && rate > ERROR_RATE_FLOOR && rate > ERROR_MULTIPLIER * baseRate) {
      findings.push({ kind: 'error', key: provider, detail: `failure rate ${pct(rate)} (${r.failures}/${attempts}) in 24h vs ${pct(baseRate)} (${b.failures}/${baseAttempts}) over the prior ${BASELINE_DAYS} days` });
    }
    const fbRate = attempts ? r.fallbacks / attempts : 0;
    const baseFbRate = baseAttempts ? b.fallbacks / baseAttempts : 0;
    if (r.fallbacks >= MIN_FALLBACKS && fbRate > FALLBACK_MULTIPLIER * baseFbRate) {
      findings.push({ kind: 'fallback', key: provider, detail: `fallback rate ${pct(fbRate)} (${r.fallbacks}/${attempts}) in 24h vs ${pct(baseFbRate)} (${b.fallbacks}/${baseAttempts}) over the prior ${BASELINE_DAYS} days` });
    }
  }

  const order: FindingKind[] = ['billing', 'error', 'truncated', 'fallback', 'cost'];
  findings.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.key.localeCompare(b.key));

  const sum = <K extends keyof ProviderBucket>(k: K) => [...prov.recent.values()].reduce((s, b) => s + (b[k] as number), 0);
  return {
    window: { recent_from: new Date(recentFrom).toISOString(), baseline_from: new Date(baselineFrom).toISOString(), to: now.toISOString() },
    complete: unknown.length === 0,
    unknown,
    findings,
    totals: {
      recent_cost_usd: Number([...spend.recent.values()].reduce((s, b) => s + b.cost, 0).toFixed(5)),
      recent_calls: [...spend.recent.values()].reduce((s, b) => s + b.calls, 0),
      recent_unpriced_calls: [...spend.recent.values()].reduce((s, b) => s + b.unpriced, 0),
      recent_failures: sum('failures'),
      recent_fallbacks: sum('fallbacks'),
    },
  };
}

/** The alert to send, or null on a quiet, fully-read day. Never contains an email address (none is ever read). */
export function alertFor(report: SpendAlertReport): { subject: string; html: string } | null {
  if (report.complete && report.findings.length === 0) return null;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parts: string[] = [];
  if (report.unknown.length) {
    parts.push(`<p><b>Monitor incomplete</b>: could not fully read ${esc(report.unknown.join(', '))}. Those numbers are unknown, not zero.</p>`);
  }
  if (report.findings.length) {
    parts.push(`<ul>${report.findings.map((f) => `<li><b>${f.kind}</b> ${esc(f.key)}: ${esc(f.detail)}</li>`).join('')}</ul>`);
  }
  const t = report.totals;
  parts.push(`<p>Last 24h: ${t.recent_calls} logged calls, $${t.recent_cost_usd.toFixed(2)} priced spend${t.recent_unpriced_calls ? ` (+${t.recent_unpriced_calls} unpriced calls)` : ''}, ${t.recent_failures} failures, ${t.recent_fallbacks} fallbacks. Window ${report.window.recent_from} to ${report.window.to}.</p>`);
  const kinds = [...new Set(report.findings.map((f) => f.kind))];
  const subject = report.findings.length
    ? `LLM spend/failure alert: ${kinds.join(', ')} (${report.findings.length} finding${report.findings.length === 1 ? '' : 's'})${report.complete ? '' : ' + monitor incomplete'}`
    : 'LLM spend/failure monitor incomplete: data unknown, not zero';
  return { subject, html: parts.join('') };
}

// ── Readers ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PAGE_ROWS = 1000;
export const MAX_PAGES = 400;

type QueryResult<T> = { data: T[] | null; error: { message: string } | null };

/**
 * llm_usage_log newest-first by primary key (an index scan; created_at has no index of its own), stopping at the
 * first row older than `since`. Never selects user_email.
 */
export async function readUsageSince(
  page: (beforeId: number | null, limit: number) => PromiseLike<QueryResult<UsageRow & { id: number }>>,
  since: Date,
): Promise<StoreRead<UsageRow>> {
  const rows: UsageRow[] = [];
  let before: number | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(before, PAGE_ROWS);
    if (error) return { rows, complete: false, error: error.message.slice(0, 120) };
    const batch = data ?? [];
    for (const r of batch) {
      if (Date.parse(r.created_at) < since.getTime()) return { rows, complete: true };
      rows.push({ tool: r.tool, provider: r.provider, job: r.job, cost_usd: r.cost_usd, created_at: r.created_at });
    }
    if (batch.length < PAGE_ROWS) return { rows, complete: true };
    before = batch[batch.length - 1].id;
  }
  return { rows, complete: false, error: `page cap ${MAX_PAGES * PAGE_ROWS} rows reached` };
}

/** tool_errors since `since`, AI-provider rows only (created_at is indexed), paged by offset. Never selects user_email. */
export async function readErrorsSince(
  page: (offset: number, limit: number) => PromiseLike<QueryResult<ErrorRow>>,
): Promise<StoreRead<ErrorRow>> {
  const rows: ErrorRow[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(i * PAGE_ROWS, PAGE_ROWS);
    if (error) return { rows, complete: false, error: error.message.slice(0, 120) };
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_ROWS) return { rows, complete: true };
  }
  return { rows, complete: false, error: `page cap ${MAX_PAGES * PAGE_ROWS} rows reached` };
}
