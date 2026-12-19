#!/usr/bin/env npx tsx
/**
 * Single-row provenance update for `user_notification_settings.agencies_source`.
 *
 * Sets `agencies_source` for exactly one profile (looked up by `user_email`) after
 * migration `20261216_agencies_source_provenance.sql` has been applied.
 *
 * Usage:
 *   npx tsx scripts/set-agencies-source.ts --email <addr> --source user_confirmed|auto_seeded [--go]
 *
 * Safety:
 *   - Dry-run by default: reads the target row, prints current `agencies` count and
 *     `agencies_source`, and writes nothing.
 *   - Refuses writes to a production host unless `--go` is explicitly passed.
 *   - Updates exactly one row by `user_email` (with `{ count: 'exact' }`), then
 *     re-reads the row to verify the stored `agencies_source` matches `--source`.
 *   - Never hardcodes any customer email; the operator passes `--email <addr>` on the CLI.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import type { AgenciesProvenance } from '../src/lib/profile/agencies-provenance';

export interface SetAgenciesSourceArgs {
  email: string;
  source: AgenciesProvenance;
  go: boolean;
}

export interface ProfileRowSnapshot {
  user_email: string;
  agencies: string[] | null;
  agencies_source: string | null;
}

export interface SetAgenciesSourceResult {
  mode: 'dry-run' | 'execute';
  host: string;
  productionHost: boolean;
  agenciesCount: number;
  currentAgenciesSource: string | null;
  nextAgenciesSource: AgenciesProvenance;
  wrote: boolean;
  refusedProductionHost: boolean;
  verified: boolean;
}

export interface SetAgenciesSourceDb {
  readByEmail: (email: string) => Promise<ProfileRowSnapshot[]>;
  updateByEmail: (email: string, source: AgenciesProvenance, updatedAt: string) => Promise<{ updatedCount: number | null }>;
}

const VALID_SOURCES = new Set<AgenciesProvenance>(['user_confirmed', 'auto_seeded']);
const USAGE = 'Usage: npx tsx scripts/set-agencies-source.ts --email <addr> --source user_confirmed|auto_seeded [--go]';

function readFlagValue(argv: readonly string[], name: string): string | null {
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === `--${name}`) {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) return null;
      return next;
    }
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return null;
}

export function parseSetAgenciesSourceArgs(argv: readonly string[]): SetAgenciesSourceArgs {
  const rawEmail = readFlagValue(argv, 'email');
  const rawSource = readFlagValue(argv, 'source');
  const go = argv.includes('--go');

  const email = (rawEmail || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Invalid or missing --email.\n${USAGE}`);
  }

  if (!rawSource || !VALID_SOURCES.has(rawSource as AgenciesProvenance)) {
    throw new Error(`Invalid or missing --source (expected user_confirmed or auto_seeded).\n${USAGE}`);
  }

  return {
    email,
    source: rawSource as AgenciesProvenance,
    go,
  };
}

export function extractHost(supabaseUrl: string): string {
  try {
    return new URL(supabaseUrl).hostname.toLowerCase();
  } catch {
    return 'invalid-url';
  }
}

/**
 * Fail-closed check: only explicit local/test hosts are considered non-production.
 * Remote Supabase URLs (e.g. *.supabase.co) and any unknown/invalid URLs are treated
 * as production hosts.
 */
export function isProductionSupabaseHost(supabaseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(supabaseUrl).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (
    host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host === '[::1]'
    || host === 'host.docker.internal'
    || host.endsWith('.local')
    || host.endsWith('.test')
  ) {
    return false;
  }
  return true;
}

export function assertWriteAllowed(supabaseUrl: string, go: boolean): void {
  if (!go) {
    const host = extractHost(supabaseUrl);
    if (isProductionSupabaseHost(supabaseUrl)) {
      throw new Error(`Refusing to write to production host (${host}) without --go.`);
    }
    throw new Error('Refusing to write in dry-run mode without --go.');
  }
}

export async function runSetAgenciesSource(
  args: SetAgenciesSourceArgs,
  supabaseUrl: string,
  db: SetAgenciesSourceDb,
  log: (line: string) => void = console.log,
): Promise<SetAgenciesSourceResult> {
  const host = extractHost(supabaseUrl);
  const productionHost = isProductionSupabaseHost(supabaseUrl);

  const rows = await db.readByEmail(args.email);
  if (rows.length === 0) {
    throw new Error('No row found in user_notification_settings for the supplied --email.');
  }
  if (rows.length !== 1) {
    throw new Error(`Expected exactly 1 row for --email, found ${rows.length}; refusing to update.`);
  }

  const current = rows[0]!;
  const agenciesCount = Array.isArray(current.agencies) ? current.agencies.length : 0;
  const currentAgenciesSource = current.agencies_source ?? null;

  log(JSON.stringify({
    mode: args.go ? 'execute' : 'dry-run',
    host,
    productionHost,
    agenciesCount,
    currentAgenciesSource,
    nextAgenciesSource: args.source,
  }, null, 2));

  if (!args.go) {
    if (productionHost) {
      log(`DRY-RUN: refusing write to production host (${host}) without --go. Nothing was written.`);
    } else {
      log('DRY-RUN: nothing was written. Re-run with --go to apply.');
    }
    return {
      mode: 'dry-run',
      host,
      productionHost,
      agenciesCount,
      currentAgenciesSource,
      nextAgenciesSource: args.source,
      wrote: false,
      refusedProductionHost: productionHost,
      verified: false,
    };
  }

  assertWriteAllowed(supabaseUrl, args.go);

  const { updatedCount } = await db.updateByEmail(args.email, args.source, new Date().toISOString());
  if (updatedCount !== 1) {
    throw new Error(`Expected to update exactly 1 row, updated ${updatedCount === null ? 'unknown' : updatedCount}.`);
  }

  const afterRows = await db.readByEmail(args.email);
  if (afterRows.length !== 1) {
    throw new Error(`Verification failed: expected 1 row on re-read, found ${afterRows.length}.`);
  }
  const after = afterRows[0]!;
  if (after.agencies_source !== args.source) {
    throw new Error(
      `Verification failed: expected agencies_source=${args.source}, read back ${String(after.agencies_source)}.`,
    );
  }

  const verifiedAgenciesCount = Array.isArray(after.agencies) ? after.agencies.length : 0;
  log(JSON.stringify({
    verified: true,
    host,
    agenciesCount: verifiedAgenciesCount,
    previousAgenciesSource: currentAgenciesSource,
    agenciesSource: after.agencies_source,
  }, null, 2));

  return {
    mode: 'execute',
    host,
    productionHost,
    agenciesCount: verifiedAgenciesCount,
    currentAgenciesSource,
    nextAgenciesSource: args.source,
    wrote: true,
    refusedProductionHost: false,
    verified: true,
  };
}

function createSupabaseDb(supabaseUrl: string, serviceRoleKey: string): SetAgenciesSourceDb {
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return {
    async readByEmail(email: string): Promise<ProfileRowSnapshot[]> {
      const { data, error } = await supabase
        .from('user_notification_settings')
        .select('user_email, agencies, agencies_source')
        .eq('user_email', email)
        .limit(2);
      if (error) {
        throw new Error(`Read failed: ${error.message}`);
      }
      return (data || []) as ProfileRowSnapshot[];
    },
    async updateByEmail(
      email: string,
      source: AgenciesProvenance,
      updatedAt: string,
    ): Promise<{ updatedCount: number | null }> {
      const { error, count } = await supabase
        .from('user_notification_settings')
        .update({ agencies_source: source, updated_at: updatedAt }, { count: 'exact' })
        .eq('user_email', email);
      if (error) {
        throw new Error(`Update failed: ${error.message}`);
      }
      return { updatedCount: count };
    },
  };
}

async function main(): Promise<void> {
  config({ path: '.env.local' });

  const args = parseSetAgenciesSourceArgs(process.argv.slice(2));
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
  }

  const db = createSupabaseDb(supabaseUrl, serviceRoleKey);
  await runSetAgenciesSource(args, supabaseUrl, db);
}

const isEntrypoint =
  typeof process.argv[1] === 'string'
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
