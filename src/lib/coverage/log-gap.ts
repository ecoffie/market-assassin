/**
 * Coverage gap logger (Phase 1 of docs/PLAN-data-coverage-loop.md).
 *
 * Counts DEMAND for data Mindy does not hold — "a customer asked for forecasts from X and we have none" — so the
 * coverage loop builds what is asked for. Contract:
 *   · Fire-and-forget. `logCoverageGaps` returns void synchronously; it can never throw, delay or change a response.
 *   · No user identity, ever. Only (domain, kind, normalized token, reason, surface) reaches the database, and a token
 *     that could be personal (an email, a long free-text string, a phone-like digit run) is replaced by REDACTED.
 *   · Dark until the migration exists: a missing function/table turns the logger off for this instance (one warn).
 *   · Bounded: at most MAX_GAPS_PER_CALL increments per call, deduplicated by key.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { after } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Non-demand scope. Evals, replays and other non-customer callers run inside withoutDemandLogging(), so their requests
 * never reach the demand log (a recurring eval would otherwise cross the >= 3 distinct days backlog rule on its own).
 */
const suppress = new AsyncLocalStorage<true>();
export function withoutDemandLogging<T>(fn: () => T): T {
  return suppress.run(true, fn);
}
export const demandLoggingSuppressed = (): boolean => suppress.getStore() === true;

export type CoverageDomain = 'forecast';
export type CoverageSurface = 'mcp' | 'api_forecasts' | 'maps' | 'find';

export interface CoverageGapInput {
  requested: string;
  reason: string;
}

export const REDACTED = '<redacted>';
export const MAX_GAPS_PER_CALL = 10;
const MAX_TOKEN = 80;

/** Uppercase, strip punctuation to spaces, collapse whitespace. Screens anything that could be personal. */
export function normalizeGapToken(raw: string): string | null {
  // NFKC folds full-width digits and compatibility forms, so a screen on ASCII digits sees them too.
  const s = String(raw ?? '').normalize('NFKC').trim();
  if (!s) return null;
  // Phone-like = 7+ digits in total, whatever separates them (non-breaking hyphen, en dash, dots, slashes,
  // spaces…). Counting digits instead of stripping a fixed separator list cannot be dodged by a new separator.
  // Agency codes stay readable: "FPI-1542", "Region 10", "FY2026" carry at most 6 digits.
  const digits = (s.match(/\d/g) ?? []).length;
  const urlish = /https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|gov|mil|org|net|io|us|edu)\b/i.test(s);
  if (/@/.test(s) || urlish || digits >= 7 || /\d{6,}/.test(s) || s.length > MAX_TOKEN) return REDACTED;
  const t = s.toUpperCase().replace(/[^A-Z0-9&/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, MAX_TOKEN) : null;
}

const SLUG = /^[a-z_]{1,48}$/;

type RpcClient = Pick<SupabaseClient, 'rpc'>;
let disabled = false;
let cached: RpcClient | null = null;

function defaultClient(): RpcClient | null {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  cached = createClient(url, key, { auth: { persistSession: false } });
  return cached;
}

/** True for "this database does not have the function/table yet" (migration not applied). */
function isMissingObject(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === 'PGRST202' || err.code === '42883' || err.code === '42P01' || /does not exist|could not find the function/i.test(err.message ?? '');
}

/** Build the deduplicated increments for one response. Pure — exported for tests. */
export function gapIncrements(domain: CoverageDomain, surface: CoverageSurface, gaps: readonly CoverageGapInput[] | null | undefined) {
  const out = new Map<string, { p_domain: string; p_gap_kind: string; p_token: string; p_reason: string; p_surface: string; p_hits: number }>();
  for (const g of gaps ?? []) {
    if (out.size >= MAX_GAPS_PER_CALL) break;
    const token = normalizeGapToken(g?.requested);
    if (!token || !SLUG.test(String(g?.reason ?? ''))) continue;
    const k = `${token}|${g.reason}`;
    if (!out.has(k)) out.set(k, { p_domain: domain, p_gap_kind: 'agency', p_token: token, p_reason: g.reason, p_surface: surface, p_hits: 1 });
  }
  return [...out.values()];
}

/**
 * Once-per-REQUEST gap indicators (the gap-rate numerators). gapIncrements() writes one row per distinct token —
 * backlog DEMAND — so a search naming two unresolved buyers would count twice against one request (rate 2.0). These
 * rows count the request once: one 'any' row if it hit any gap, plus one row per distinct gap reason it hit.
 * Pure — exported for tests.
 */
export const REQUEST_GAP_KIND = 'request_gap';
export function requestGapRows(domain: CoverageDomain, surface: CoverageSurface, increments: ReadonlyArray<{ p_reason: string }>) {
  if (!increments.length) return [];
  // One Set over everything: a gap reason that is itself 'any' can never write a second 'any' row.
  const reasons = [...new Set(['any', ...increments.map((i) => i.p_reason)])];
  return reasons.map((reason) => ({ p_domain: domain, p_gap_kind: REQUEST_GAP_KIND, p_token: '*', p_reason: reason, p_surface: surface, p_hits: 1 }));
}

/** The denominator: one per served request, so gap-rate = gap hits / requests is real and D4 needs served traffic. */
export const REQUEST_ROW = { p_gap_kind: 'request', p_token: '*', p_reason: 'served' } as const;

/**
 * The request row's reason carries whether the customer got anything back, so fill-rate (the customer outcome) is
 * measurable: 'served_rows' (>= 1 row), 'served_empty' (0 rows), 'served' (count unknown at the log site — never
 * guessed as 0 or 1).
 */
export function servedReason(servedRows: number | null | undefined): 'served_rows' | 'served_empty' | 'served' {
  if (typeof servedRows !== 'number' || !Number.isFinite(servedRows) || servedRows < 0) return 'served';
  return servedRows > 0 ? 'served_rows' : 'served_empty';
}

/**
 * Market-wide matches for a Maps search = rows WITH a coordinate + rows WITHOUT one (the latter are served in the
 * `unplaced` list). A missing geocode is not a missing forecast. Both known → their sum. One known and > 0 → that
 * value (a lower bound, enough to say rows were served). Otherwise UNKNOWN (null), never 0.
 */
export function marketWideMatches(mapped: number | null | undefined, unmapped: number | null | undefined): number | null {
  const ok = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (ok(mapped) && ok(unmapped)) return mapped + unmapped;
  if (ok(mapped) && mapped > 0) return mapped;
  if (ok(unmapped) && unmapped > 0) return unmapped;
  return null;
}

type GapRow = { p_domain: string; p_gap_kind: string; p_token: string; p_reason: string; p_surface: string; p_hits: number };

function writeRows(db: RpcClient, rows: GapRow[]): Promise<void> {
  const work = Promise.all(rows.map((r) => Promise.resolve(db.rpc('log_coverage_gap', r)).then(
    (res) => {
      const err = (res as { error?: { code?: string; message?: string } | null })?.error;
      if (err && isMissingObject(err) && !disabled) {
        disabled = true;
        console.warn('[coverage] gap log not migrated yet; logging disabled for this instance');
      }
    },
    () => { /* network failure: demand logging is best-effort */ },
  ))).then(() => undefined, () => undefined);
  try { after(work); } catch { /* no request scope (script / test): the plain promise still runs */ }
  return work;
}

/**
 * Record one served forecast request and the coverage gaps it reported. Never awaited by callers; never throws.
 * Inside a request scope the write is handed to Next's after(), so it completes after the response instead of being
 * cut off when a serverless function returns. Outside one (scripts, tests) it runs as a plain promise.
 * Returns the in-flight promise only so tests can settle it.
 */
export function logCoverageGaps(
  domain: CoverageDomain,
  surface: CoverageSurface,
  gaps: readonly CoverageGapInput[] | null | undefined,
  client?: RpcClient | null,
  servedRows?: number | null,
): Promise<void> {
  try {
    if (disabled || demandLoggingSuppressed()) return Promise.resolve();
    const increments = gapIncrements(domain, surface, gaps);
    const rows = [{ p_domain: domain, ...REQUEST_ROW, p_reason: servedReason(servedRows), p_surface: surface, p_hits: 1 }, ...increments, ...requestGapRows(domain, surface, increments)];
    const db = client ?? defaultClient();
    if (!db) return Promise.resolve();
    return writeRows(db, rows);
  } catch {
    return Promise.resolve();
  }
}

/** Record types a request reads from a Postgres copy. A key the copy does not hold is saved for the next ingest. */
export type MissedKeyDomain = 'award' | 'entity';
export type MissedKeySurface = 'mcp' | 'app';

/**
 * The public identifier to save, or null. Only a well-formed UEI, contract number or USAspending award id gets through:
 * normalizeGapToken redacts long digit runs, so these keys have their own strict shapes. A typed company name is never a
 * key (it could be a person's name). Both shapes need a letter AND a digit: digits alone could be a phone number, letters
 * alone a name.
 */
export function missedKeyToken(domain: MissedKeyDomain, key: string): string | null {
  const k = String(key ?? '').trim().toUpperCase();
  if (domain === 'entity') return /^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{12}$/.test(k) ? k : null;
  if (/^CONT_(AWD|IDV)_[A-Z0-9_-]{4,70}$/.test(k)) return k;
  return /^(?=.*[A-Z])(?=.*\d)[A-Z0-9-]{6,40}$/.test(k) ? k : null;
}

/** Save one missed key. Fire-and-forget like logCoverageGaps: never throws, never delays the answer, no user identity. */
export function saveMissedKey(domain: MissedKeyDomain, key: string, surface: MissedKeySurface, client?: RpcClient | null): Promise<void> {
  try {
    if (disabled || demandLoggingSuppressed()) return Promise.resolve();
    const token = missedKeyToken(domain, key);
    const db = token ? client ?? defaultClient() : null;
    if (!token || !db) return Promise.resolve();
    return writeRows(db, [{ p_domain: domain, p_gap_kind: 'record', p_token: token, p_reason: 'not_in_copy', p_surface: surface, p_hits: 1 }]);
  } catch {
    return Promise.resolve();
  }
}

/** Test seam: re-enable after a simulated missing-migration. */
export function __resetCoverageLoggerForTests(): void {
  disabled = false;
  cached = null;
}
