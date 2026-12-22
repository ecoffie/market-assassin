#!/usr/bin/env npx tsx
/**
 * One-time, reviewable backfill: promote legacy `agencies_source IS NULL` rows to
 * 'user_confirmed' where there is POSITIVE evidence the customer wrote the list.
 *
 * Why and what counts as evidence: src/lib/profile/agencies-legacy-provenance.ts.
 * A customer who answered "show me others too" (aggregated_profile.agency_list_decision.keep_others) is skipped
 * in the plan AND in the write, so this script can never override an explicit answer.
 * Rows without that evidence (Mindy's auto-derived lists, searched agencies, lists naming
 * DoD, lists with unresolvable entries) are never touched.
 *
 * Usage:
 *   npx tsx scripts/promote-legacy-agencies-source.ts                    # dry run (default)
 *   npx tsx scripts/promote-legacy-agencies-source.ts --go --limit 5     # canary
 *   npx tsx scripts/promote-legacy-agencies-source.ts --go               # every planned row
 *   npx tsx scripts/promote-legacy-agencies-source.ts --rollback <manifest.jsonl> [--go]
 *   (`--flag=value` and `--flag value` are both accepted; any other token is an error.)
 *
 * Safety:
 *   - Dry run by default: reads, plans, prints counts per reason and a hashed row id; writes nothing.
 *   - A write needs --go AND the operator's own env (.env.local). Never run it from an agent.
 *   - Every update is compare-and-set: `agencies_source IS NULL` AND the list still equals the one
 *     that was planned, so a customer who saved in the meantime is never overwritten.
 *   - --go writes a manifest (tmp/, never committed: it holds emails) BEFORE the first update, then
 *     appends one `written` line (with the exact `updated_at` the backfill stamped) after EACH update
 *     that changed a row, so a mid-run failure still leaves an exact record of what was written.
 *   - Rollback restores NULL only for rows recorded as written, and only while the row is still
 *     'user_confirmed', still has the written list AND still carries the backfill's exact
 *     `updated_at`: a customer save after the backfill (even an identical one) is never reverted.
 *   - Only `agencies_source` (and updated_at) is written; `agencies` is never modified.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  AGENCY_LIST_DECISION_KEY,
  planLegacyAgenciesPromotion,
  type LegacyPromotionReason,
} from '../src/lib/profile/agencies-legacy-provenance';
import { assertWriteAllowed, extractHost, isProductionSupabaseHost } from './set-agencies-source';

export interface LegacyRow {
  user_email: string;
  agencies: string[] | null;
  agencies_source: string | null;
  /** jsonb; only `agency_list_decision.keep_others` is read. */
  aggregated_profile?: unknown;
}

export interface PromotionArgs {
  go: boolean;
  limit: number | null;
  rollback: string | null;
}

export interface PlannedPromotion {
  user_email: string;
  agencies: string[];
  evidence: string[];
}

export interface SetSourceRequest {
  email: string;
  agencies: string[];
  from: 'user_confirmed' | null;
  to: 'user_confirmed' | null;
  /** The `updated_at` this write stamps. */
  updatedAt: string;
  /** When set, the row must still carry exactly this `updated_at` (rollback CAS). */
  expectUpdatedAt?: string;
}

export interface PromotionDb {
  readLegacyRows: () => Promise<LegacyRow[]>;
  /** lowercase email -> the customer's own agency searches. */
  readAgencySearches: () => Promise<Map<string, string[]>>;
  /** Compare-and-set (0 rows = the row changed since it was planned). */
  setSource: (req: SetSourceRequest) => Promise<SetSourceResult>;
}

export interface SetSourceResult {
  count: number;
  /**
   * The `updated_at` Postgres actually stored, read back from the UPDATE itself. A BEFORE UPDATE
   * trigger can rewrite the value the client sent, so rollback must CAS on this, not on the client clock.
   */
  updatedAt: string | null;
}

export interface PromotionReport {
  mode: 'dry-run' | 'execute';
  host: string;
  scanned: number;
  byReason: Record<LegacyPromotionReason, number>;
  planned: number;
  written: number;
  changedSincePlanned: number;
  manifestPath: string | null;
}

const USAGE =
  'Usage: npx tsx scripts/promote-legacy-agencies-source.ts [--go] [--limit <n>] | --rollback <manifest.jsonl> [--go]';

const VALUE_FLAGS = new Set(['limit', 'rollback']);
const BOOLEAN_FLAGS = new Set(['go']);

/** Fail closed: an unknown flag, a stray token or a conflicting combination throws instead of being ignored. */
export function parsePromotionArgs(argv: readonly string[]): PromotionArgs {
  const values = new Map<string, string>();
  let go = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const m = /^--([^=]+)(?:=([\s\S]*))?$/.exec(token);
    if (!m) throw new Error(`Unexpected argument ${JSON.stringify(token)}.\n${USAGE}`);
    const [, name, inline] = m;
    if (BOOLEAN_FLAGS.has(name)) {
      if (inline !== undefined) throw new Error(`--${name} takes no value.\n${USAGE}`);
      if (go) throw new Error(`--${name} was given twice.\n${USAGE}`);
      go = true;
    } else if (VALUE_FLAGS.has(name)) {
      if (values.has(name)) throw new Error(`--${name} was given twice.\n${USAGE}`);
      let value = inline;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) throw new Error(`--${name} needs a value.\n${USAGE}`);
        value = next;
        i++;
      }
      if (value === '') throw new Error(`--${name} needs a value.\n${USAGE}`);
      values.set(name, value);
    } else {
      throw new Error(`Unknown flag --${name}.\n${USAGE}`);
    }
  }

  const rawLimit = values.get('limit') ?? null;
  let limit: number | null = null;
  if (rawLimit !== null) {
    if (!/^[0-9]+$/.test(rawLimit) || Number(rawLimit) < 1 || !Number.isSafeInteger(Number(rawLimit))) {
      throw new Error(`--limit must be a positive integer.\n${USAGE}`);
    }
    limit = Number(rawLimit);
  }
  const rollback = values.get('rollback') ?? null;
  if (rollback !== null && limit !== null) {
    throw new Error(`--limit cannot be combined with --rollback (a rollback reverts every written row).\n${USAGE}`);
  }
  return { go, limit, rollback };
}

/**
 * A Postgres array literal for a text[] filter value: every element double-quoted, with `\` and `"`
 * escaped. PostgREST's array helpers join unquoted, so a comma ("COMMERCE, DEPARTMENT OF"), a quote or
 * a leading/trailing space would split or corrupt the value (22P02 or a CAS that never matches).
 */
export function toPgArrayLiteral(values: readonly string[]): string {
  return `{${values.map((v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
}

const hashId = (email: string) => crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 8);

const emptyReasons = (): Record<LegacyPromotionReason, number> => ({
  customer_authored: 0,
  has_provenance: 0,
  empty_list: 0,
  no_authorship_evidence: 0,
  includes_searched: 0,
  unresolved_entries: 0,
  includes_defense: 0,
  keeps_others: 0,
});

export async function planPromotions(
  db: PromotionDb,
): Promise<{ plan: PlannedPromotion[]; scanned: number; byReason: Record<LegacyPromotionReason, number> }> {
  const [rows, searches] = await Promise.all([db.readLegacyRows(), db.readAgencySearches()]);
  const byReason = emptyReasons();
  const plan: PlannedPromotion[] = [];
  for (const row of rows) {
    const result = planLegacyAgenciesPromotion(row, searches.get(row.user_email.toLowerCase()) ?? []);
    byReason[result.reason]++;
    if (result.promote) {
      plan.push({ user_email: row.user_email, agencies: (row.agencies ?? []).map((a) => String(a)), evidence: result.evidence });
    }
  }
  return { plan, scanned: rows.length, byReason };
}

export interface WrittenRow {
  user_email: string;
  agencies: string[];
  /** The exact `updated_at` the backfill stamped on this row. */
  updated_at: string;
}

const MANIFEST_VERSION = 2;

const appendLine = (file: string, entry: Record<string, unknown>) => fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);

export async function runPromotion(
  args: PromotionArgs,
  supabaseUrl: string,
  db: PromotionDb,
  opts: { manifestDir?: string; now?: () => Date; log?: (line: string) => void } = {},
): Promise<PromotionReport> {
  const log = opts.log ?? console.log;
  const now = opts.now ?? (() => new Date());
  const host = extractHost(supabaseUrl);
  const { plan: fullPlan, scanned, byReason } = await planPromotions(db);
  const plan = args.limit ? fullPlan.slice(0, args.limit) : fullPlan;

  const report: PromotionReport = {
    mode: args.go ? 'execute' : 'dry-run',
    host,
    scanned,
    byReason,
    planned: plan.length,
    written: 0,
    changedSincePlanned: 0,
    manifestPath: null,
  };

  log(JSON.stringify({ ...report, productionHost: isProductionSupabaseHost(supabaseUrl), sample: plan.slice(0, 5).map((p) => ({ id: hashId(p.user_email), agencies: p.agencies.length, evidence: p.evidence })) }, null, 2));

  if (!args.go) {
    log('DRY-RUN: nothing was written. Re-run with --go to apply.');
    return report;
  }
  assertWriteAllowed(supabaseUrl, args.go);

  const manifestDir = opts.manifestDir ?? path.resolve('tmp');
  fs.mkdirSync(manifestDir, { recursive: true });
  const manifestPath = path.join(manifestDir, `agencies-source-promotion-${now().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  // One JSON object per line. `planned` lines are what MAY be written; a rollback never trusts them.
  // A `written` line is appended only after an update changed a row.
  fs.writeFileSync(manifestPath, `${JSON.stringify({ kind: 'header', version: MANIFEST_VERSION, createdAt: now().toISOString(), host })}\n`);
  for (const p of plan) appendLine(manifestPath, { kind: 'planned', ...p });
  report.manifestPath = manifestPath;

  for (const p of plan) {
    const sent = now().toISOString();
    const { count: updated, updatedAt: stored } = await db.setSource({ email: p.user_email, agencies: p.agencies, from: null, to: 'user_confirmed', updatedAt: sent });
    if (updated > 1) {
      throw new Error(`Update matched ${updated} rows for one email; stopped before recording it. The manifest records every earlier write; inspect this email's rows by hand.`);
    }
    if (updated === 1) {
      if (!stored) throw new Error('Update succeeded but the stored updated_at was not returned; stopped. Rollback needs the exact value.');
      appendLine(manifestPath, { kind: 'written', written: true, user_email: p.user_email, agencies: p.agencies, updated_at: stored });
      report.written++;
    } else {
      report.changedSincePlanned++;
    }
  }
  log(JSON.stringify({ written: report.written, changedSincePlanned: report.changedSincePlanned, manifestPath }, null, 2));
  return report;
}

/** Reads the rows a backfill actually wrote. Planned-only rows are never returned. */
export function readWrittenRows(manifestPath: string): { host: string; written: WrittenRow[] } {
  const lines = fs.readFileSync(manifestPath, 'utf8').split('\n').filter((l) => l.trim() !== '');
  const parsed = lines.map((l, i) => {
    try {
      return JSON.parse(l) as Record<string, unknown>;
    } catch {
      throw new Error(`Manifest line ${i + 1} is not valid JSON; refusing to roll back.`);
    }
  });
  const header = parsed[0];
  if (!header || header.kind !== 'header' || header.version !== MANIFEST_VERSION || typeof header.host !== 'string') {
    throw new Error('Not a v2 promotion manifest (missing header); refusing to roll back.');
  }
  const written: WrittenRow[] = [];
  for (const entry of parsed.slice(1)) {
    if (entry.kind !== 'written' || entry.written !== true) continue;
    if (
      typeof entry.user_email !== 'string' ||
      typeof entry.updated_at !== 'string' ||
      !entry.updated_at ||
      !Array.isArray(entry.agencies)
    ) {
      throw new Error('Manifest has a malformed written row; refusing to roll back.');
    }
    written.push({ user_email: entry.user_email, agencies: entry.agencies.map((a) => String(a)), updated_at: entry.updated_at });
  }
  return { host: header.host, written };
}

export async function runRollback(
  manifestPath: string,
  args: PromotionArgs,
  supabaseUrl: string,
  db: PromotionDb,
  opts: { now?: () => Date; log?: (line: string) => void } = {},
): Promise<{ restored: number; skipped: number; mode: 'dry-run' | 'execute' }> {
  const log = opts.log ?? console.log;
  const now = opts.now ?? (() => new Date());
  if (args.limit !== null) throw new Error('--limit cannot be combined with --rollback.');
  const manifest = readWrittenRows(manifestPath);
  const host = extractHost(supabaseUrl);
  if (manifest.host !== host) {
    throw new Error(`Manifest was written for host ${manifest.host}, not ${host}; refusing to roll back.`);
  }
  if (!args.go) {
    log(`DRY-RUN: would restore agencies_source to NULL on up to ${manifest.written.length} written rows. Nothing was written.`);
    return { restored: 0, skipped: 0, mode: 'dry-run' };
  }
  assertWriteAllowed(supabaseUrl, args.go);
  let restored = 0;
  let skipped = 0;
  for (const w of manifest.written) {
    const { count: updated } = await db.setSource({
      email: w.user_email,
      agencies: w.agencies,
      from: 'user_confirmed',
      to: null,
      updatedAt: now().toISOString(),
      expectUpdatedAt: w.updated_at,
    });
    if (updated > 1) throw new Error(`Rollback matched ${updated} rows for one email; stopped after ${restored} restored.`);
    if (updated === 1) restored++;
    else skipped++;
  }
  log(JSON.stringify({ restored, skippedBecauseChanged: skipped }, null, 2));
  return { restored, skipped, mode: 'execute' };
}

const TABLE = 'user_notification_settings';
const KEEP_OTHERS_PATH = `aggregated_profile->${AGENCY_LIST_DECISION_KEY}->>keep_others`;
const PAGE = 500;

/** The slice of the supabase-js client this script uses (injectable for tests). */
export type PromotionSupabase = Pick<SupabaseClient, 'from'>;

export function createPromotionDb(sb: PromotionSupabase): PromotionDb {
  return {
    async readLegacyRows() {
      // Keyset pages under PostgREST's 1,000-row cap: unlike OFFSET, a row inserted or removed
      // between pages can neither repeat nor skip a neighbour. Deduped by email as a belt and braces.
      const byEmail = new Map<string, LegacyRow>();
      let last: string | null = null;
      for (;;) {
        let q = sb
          .from(TABLE)
          .select('user_email, agencies, agencies_source, aggregated_profile')
          .is('agencies_source', null)
          .not('agencies', 'is', null)
          .order('user_email', { ascending: true })
          .limit(PAGE);
        if (last !== null) q = q.gt('user_email', last);
        const { data, error } = await q;
        if (error) throw new Error(`Read failed: ${error.message}`);
        const page = (data ?? []) as LegacyRow[];
        for (const row of page) if (!byEmail.has(row.user_email)) byEmail.set(row.user_email, row);
        if (page.length < PAGE) return [...byEmail.values()];
        const next = page[page.length - 1].user_email;
        if (next === last) throw new Error('Read failed: pagination did not advance.');
        last = next;
      }
    },
    async readAgencySearches() {
      const map = new Map<string, string[]>();
      let lastId: number | string | null = null;
      for (;;) {
        let q = sb
          .from('user_search_history')
          .select('id, user_email, search_value')
          .eq('search_type', 'agency')
          .order('id', { ascending: true })
          .limit(PAGE);
        if (lastId !== null) q = q.gt('id', lastId);
        const { data, error } = await q;
        if (error) throw new Error(`Search history read failed: ${error.message}`);
        const page = (data ?? []) as { id: number | string; user_email: string; search_value: string }[];
        for (const r of page) {
          const key = String(r.user_email).toLowerCase();
          map.set(key, [...(map.get(key) ?? []), String(r.search_value ?? '')]);
        }
        if (page.length < PAGE) return map;
        const next = page[page.length - 1].id;
        if (next === lastId) throw new Error('Search history read failed: pagination did not advance.');
        lastId = next;
      }
    },
    async setSource({ email, agencies, from, to, updatedAt, expectUpdatedAt }) {
      const literal = toPgArrayLiteral(agencies);
      let q = sb
        .from(TABLE)
        .update({ agencies_source: to, updated_at: updatedAt }, { count: 'exact' })
        .eq('user_email', email)
        .contains('agencies', literal)
        .containedBy('agencies', literal);
      q = from === null ? q.is('agencies_source', null) : q.eq('agencies_source', from);
      // A promotion never overrides an answer given after the row was planned: keep_others must not be true
      // (a missing key reads NULL, which `neq` alone would drop, hence the is.null branch).
      if (from === null) q = q.or(`${KEEP_OTHERS_PATH}.is.null,${KEEP_OTHERS_PATH}.neq.true`);
      if (expectUpdatedAt !== undefined) q = q.eq('updated_at', expectUpdatedAt);
      // unranged-ok: RETURNING clause of an UPDATE scoped by user_email (unique) — at most 1 row
      const { data, error, count } = await q.select('updated_at');
      if (error) throw new Error(`Update failed: ${error.message}`);
      // An unknown count is never zero: treating it as 0/1 would mis-record what was written.
      if (count === null || count === undefined) {
        throw new Error(`Update for a row returned no count; the write cannot be confirmed. Stop and inspect.`);
      }
      const returned = (data ?? []) as { updated_at?: string }[];
      if (returned.length !== count) {
        throw new Error(`Update reported ${count} rows but returned ${returned.length}; the write cannot be confirmed. Stop and inspect.`);
      }
      return { count, updatedAt: count === 1 ? returned[0].updated_at ?? null : null };
    },
  };
}

function createSupabaseDb(supabaseUrl: string, serviceRoleKey: string): PromotionDb {
  return createPromotionDb(createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } }));
}

async function main(): Promise<void> {
  config({ path: '.env.local' });
  const args = parsePromotionArgs(process.argv.slice(2));
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
  }
  const db = createSupabaseDb(supabaseUrl, serviceRoleKey);
  if (args.rollback) await runRollback(args.rollback, args, supabaseUrl, db);
  else await runPromotion(args, supabaseUrl, db);
}

const isEntrypoint =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
