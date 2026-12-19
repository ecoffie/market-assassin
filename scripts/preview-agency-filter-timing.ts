#!/usr/bin/env npx tsx
/**
 * Preview timing check for PR #3506 (profile agency filter load).
 *
 * Calls the read-only synthetic benchmark mode on a Vercel Preview deployment
 * (NEVER production, NEVER connects to the production database directly, NEVER
 * writes to any database or sends email) and reports p50 / p95 latency before
 * (capped limit query / auto-seeded) vs after (bounded 4,000-row scan + compiled
 * agency filter for customer-chosen lists) across briefing and alert workloads.
 *
 * Usage:
 *   CRON_SECRET=... npx tsx scripts/preview-agency-filter-timing.ts \
 *     --base https://market-assassin-git-fix-profile-ag-....vercel.app \
 *     [--runs 3] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  isAllowedPreviewOrigin,
  summarizeLatencies,
} from '../src/lib/briefings/agency-filter-benchmark';

interface BenchmarkSample {
  label: string;
  workload: 'briefing' | 'alert';
  before: {
    totalMs: number;
    cacheFetchMs: number;
    noticeSummaryMs: number;
    buildMs: number;
    rowsReturned: number;
    rowsScanned: number | null;
    scanTruncated: boolean;
    queryStatus: string;
  };
  after: {
    totalMs: number;
    cacheFetchMs: number;
    noticeSummaryMs: number;
    buildMs: number;
    rowsReturned: number;
    rowsScanned: number | null;
    scanTruncated: boolean;
    queryStatus: string;
  };
}

interface BenchmarkResponse {
  success: boolean;
  dryRun?: boolean;
  benchmark?: boolean;
  vercelEnv?: string;
  elapsedMs?: number;
  samples?: BenchmarkSample[];
  error?: string;
}

function argValue(argv: string[], flag: string): string | null {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1]! : null;
}

function readCronSecretFromEnvLocal(): string | null {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return null;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('CRON_SECRET=')) continue;
    const raw = trimmed.slice('CRON_SECRET='.length).trim();
    return raw.replace(/^['"]|['"]$/g, '') || null;
  }
  return null;
}

async function main() {
  const argv = process.argv.slice(2);
  const rawBase = argValue(argv, '--base') || argValue(argv, '--preview');
  const runs = Math.max(1, Math.min(10, Number(argValue(argv, '--runs') || '3') || 3));
  const asJson = argv.includes('--json');

  if (!rawBase) {
    console.error('Usage: npx tsx scripts/preview-agency-filter-timing.ts --base https://<preview>.vercel.app [--runs 3] [--json]');
    process.exit(2);
  }

  const hostCheck = isAllowedPreviewOrigin(rawBase);
  if (!hostCheck.ok) {
    console.error(`ERROR: ${hostCheck.reason}`);
    process.exit(2);
  }

  const cronSecret = process.env.CRON_SECRET || readCronSecretFromEnvLocal();
  if (!cronSecret) {
    console.error('ERROR: CRON_SECRET is required (pass via env or .env.local).');
    process.exit(2);
  }

  const endpoint = `${hostCheck.origin}/api/cron/send-briefings-fast?dry_run=1&benchmark=1&test=true`;
  const allSamples: BenchmarkSample[] = [];
  const roundWallMs: number[] = [];
  let vercelEnv = 'unknown';

  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${cronSecret}`,
        accept: 'application/json',
      },
    });
    const wallMs = Math.round((performance.now() - t0) * 10) / 10;
    const body = (await res.json().catch(() => ({}))) as BenchmarkResponse;
    if (!res.ok || !body.success || !Array.isArray(body.samples)) {
      console.error(`ERROR: Preview benchmark run ${i + 1}/${runs} failed (HTTP ${res.status}): ${body.error || 'unexpected response'}`);
      process.exit(1);
    }
    vercelEnv = body.vercelEnv || vercelEnv;
    roundWallMs.push(wallMs);
    allSamples.push(...body.samples);
  }

  const summarize = (subset: BenchmarkSample[]) => {
    const before = summarizeLatencies(subset.map((s) => s.before.totalMs));
    const after = summarizeLatencies(subset.map((s) => s.after.totalMs));
    const beforeCache = summarizeLatencies(subset.map((s) => s.before.cacheFetchMs));
    const afterCache = summarizeLatencies(subset.map((s) => s.after.cacheFetchMs));
    const afterErrors = subset.filter((s) => s.after.queryStatus !== 'ok').length;
    const beforeErrors = subset.filter((s) => s.before.queryStatus !== 'ok').length;
    const maxRowsScanned = subset.reduce((m, s) => Math.max(m, s.after.rowsScanned ?? 0), 0);
    const truncatedCount = subset.filter((s) => s.after.scanTruncated).length;
    return {
      before,
      after,
      beforeCacheFetch: beforeCache,
      afterCacheFetch: afterCache,
      deltaP50Ms:
        before.p50Ms !== null && after.p50Ms !== null
          ? Math.round((after.p50Ms - before.p50Ms) * 10) / 10
          : null,
      deltaP95Ms:
        before.p95Ms !== null && after.p95Ms !== null
          ? Math.round((after.p95Ms - before.p95Ms) * 10) / 10
          : null,
      beforeErrors,
      afterErrors,
      maxRowsScanned,
      truncatedCount,
    };
  };

  const report = {
    previewOrigin: hostCheck.origin,
    vercelEnv,
    runs,
    totalProfileSamples: allSamples.length,
    roundWallMs: summarizeLatencies(roundWallMs),
    all: summarize(allSamples),
    briefing: summarize(allSamples.filter((s) => s.workload === 'briefing')),
    alert: summarize(allSamples.filter((s) => s.workload === 'alert')),
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const fmt = (v: number | null) => (v === null ? 'n/a' : `${v.toFixed(1)} ms`);
  console.log(`\nPreview Agency Filter Timing (${hostCheck.origin}, env=${vercelEnv}, runs=${runs}, samples=${allSamples.length})`);
  console.log('Workload  | Before p50 | After p50  | Delta p50  | Before p95 | After p95  | Delta p95  | Max scanned');
  console.log('----------|------------|------------|------------|------------|------------|------------|------------');
  for (const [name, s] of [
    ['all', report.all],
    ['briefing', report.briefing],
    ['alert', report.alert],
  ] as const) {
    console.log(
      `${name.padEnd(9)} | ${fmt(s.before.p50Ms).padStart(10)} | ${fmt(s.after.p50Ms).padStart(10)} | ${fmt(s.deltaP50Ms).padStart(10)} | ${fmt(s.before.p95Ms).padStart(10)} | ${fmt(s.after.p95Ms).padStart(10)} | ${fmt(s.deltaP95Ms).padStart(10)} | ${String(s.maxRowsScanned).padStart(11)}`,
    );
  }
  console.log(`Function round wall time: p50=${fmt(report.roundWallMs.p50Ms)}, p95=${fmt(report.roundWallMs.p95Ms)}, max=${fmt(report.roundWallMs.maxMs)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
