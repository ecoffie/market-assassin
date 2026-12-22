#!/usr/bin/env npx tsx
/**
 * One-time, reviewable backfill: promote legacy `agencies_source IS NULL` rows to
 * 'user_confirmed' where there is POSITIVE evidence the customer wrote the list.
 *
 * Why and what counts as evidence: src/lib/profile/agencies-legacy-provenance.ts.
 * Rows without that evidence (Mindy's auto-derived lists, searched agencies, lists naming
 * DoD, lists with unresolvable entries) are never touched.
 *
 * Usage:
 *   npx tsx scripts/promote-legacy-agencies-source.ts                    # dry run (default)
 *   npx tsx scripts/promote-legacy-agencies-source.ts --go --limit 5     # canary
 *   npx tsx scripts/promote-legacy-agencies-source.ts --go               # every planned row
 *   npx tsx scripts/promote-legacy-agencies-source.ts --rollback <manifest.json> [--go]
 *
 * Safety:
 *   - Dry run by default: reads, plans, prints counts per reason and a hashed row id; writes nothing.
 *   - A write needs --go AND the operator's own env (.env.local). Never run it from an agent.
 *   - Every update is compare-and-set: `agencies_source IS NULL` AND the list still equals the one
 *     that was planned, so a customer who saved in the meantime is never overwritten.
 *   - --go writes a manifest (tmp/, never committed: it holds emails) BEFORE the first update.
 *   - Rollback restores NULL only where the row is still 'user_confirmed' with the planned list.
 *   - Only `agencies_source` (and updated_at) is written; `agencies` is never modified.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import {
  planLegacyAgenciesPromotion,
  type LegacyPromotionReason,
} from '../src/lib/profile/agencies-legacy-provenance';
import { assertWriteAllowed, extractHost, isProductionSupabaseHost } from './set-agencies-source';

export interface LegacyRow {
  user_email: string;
  agencies: string[] | null;
  agencies_source: string | null;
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

export interface PromotionDb {
  readLegacyRows: () => Promise<LegacyRow[]>;
  /** lowercase email -> the customer's own agency searches. */
  readAgencySearches: () => Promise<Map<string, string[]>>;
  /** Compare-and-set. Returns the number of rows updated (0 = the row changed since it was planned). */
  setSource: (
    email: string,
    agencies: string[],
    from: 'user_confirmed' | null,
    to: 'user_confirmed' | null,
    updatedAt: string,
  ) => Promise<number>;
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
  'Usage: npx tsx scripts/promote-legacy-agencies-source.ts [--go] [--limit <n>] | --rollback <manifest.json> [--go]';

export function parsePromotionArgs(argv: readonly string[]): PromotionArgs {
  const value = (name: string): string | null => {
    const i = argv.indexOf(`--${name}`);
    if (i === -1) return null;
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) throw new Error(`--${name} needs a value.\n${USAGE}`);
    return next;
  };
  const rawLimit = value('limit');
  const limit = rawLimit === null ? null : Number(rawLimit);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error(`--limit must be a positive integer.\n${USAGE}`);
  }
  return { go: argv.includes('--go'), limit, rollback: value('rollback') };
}

const hashId = (email: string) => crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 8);

const emptyReasons = (): Record<LegacyPromotionReason, number> => ({
  customer_authored: 0,
  has_provenance: 0,
  empty_list: 0,
  no_authorship_evidence: 0,
  unresolved_entries: 0,
  includes_defense: 0,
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
  const manifestPath = path.join(manifestDir, `agencies-source-promotion-${now().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(manifestPath, JSON.stringify({ createdAt: now().toISOString(), host, rows: plan }, null, 2));
  report.manifestPath = manifestPath;

  for (const p of plan) {
    const updated = await db.setSource(p.user_email, p.agencies, null, 'user_confirmed', now().toISOString());
    if (updated === 1) report.written++;
    else report.changedSincePlanned++;
  }
  log(JSON.stringify({ written: report.written, changedSincePlanned: report.changedSincePlanned, manifestPath }, null, 2));
  return report;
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
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { host?: string; rows: PlannedPromotion[] };
  if (!Array.isArray(manifest.rows)) throw new Error('Manifest has no rows.');
  const host = extractHost(supabaseUrl);
  if (manifest.host !== host) {
    throw new Error(`Manifest was written for host ${String(manifest.host)}, not ${host}; refusing to roll back.`);
  }
  if (!args.go) {
    log(`DRY-RUN: would restore agencies_source to NULL on up to ${manifest.rows.length} rows. Nothing was written.`);
    return { restored: 0, skipped: 0, mode: 'dry-run' };
  }
  assertWriteAllowed(supabaseUrl, args.go);
  let restored = 0;
  let skipped = 0;
  for (const p of manifest.rows) {
    const updated = await db.setSource(p.user_email, p.agencies, 'user_confirmed', null, now().toISOString());
    if (updated === 1) restored++;
    else skipped++;
  }
  log(JSON.stringify({ restored, skippedBecauseChanged: skipped }, null, 2));
  return { restored, skipped, mode: 'execute' };
}

const TABLE = 'user_notification_settings';
const PAGE = 500;

function createSupabaseDb(supabaseUrl: string, serviceRoleKey: string): PromotionDb {
  const sb = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  return {
    async readLegacyRows() {
      const out: LegacyRow[] = [];
      // Pages under PostgREST's 1,000-row cap, ordered so a page boundary never drops or repeats a row.
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb
          .from(TABLE)
          .select('user_email, agencies, agencies_source')
          .is('agencies_source', null)
          .not('agencies', 'is', null)
          .order('user_email', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw new Error(`Read failed: ${error.message}`);
        out.push(...((data ?? []) as LegacyRow[]));
        if (!data || data.length < PAGE) return out;
      }
    },
    async readAgencySearches() {
      const map = new Map<string, string[]>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb
          .from('user_search_history')
          .select('user_email, search_value')
          .eq('search_type', 'agency')
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw new Error(`Search history read failed: ${error.message}`);
        for (const r of (data ?? []) as { user_email: string; search_value: string }[]) {
          const key = String(r.user_email).toLowerCase();
          map.set(key, [...(map.get(key) ?? []), String(r.search_value ?? '')]);
        }
        if (!data || data.length < PAGE) return map;
      }
    },
    async setSource(email, agencies, from, to, updatedAt) {
      let q = sb
        .from(TABLE)
        .update({ agencies_source: to, updated_at: updatedAt }, { count: 'exact' })
        .eq('user_email', email)
        .contains('agencies', agencies)
        .containedBy('agencies', agencies);
      q = from === null ? q.is('agencies_source', null) : q.eq('agencies_source', from);
      const { error, count } = await q;
      if (error) throw new Error(`Update failed: ${error.message}`);
      return count ?? 0;
    },
  };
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
