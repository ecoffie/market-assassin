/**
 * ORACLE: test the Pursuit Outcome Loop backwards from KNOWN WINS (read-only).
 *
 * For each firm (UEI argument), pull its contract awards from the warehouse (CONT_ only, each txn once). Every award
 * WITH a solicitation identifier is run through the REAL resolver as if the firm owned a pursuit of it (no pursuit
 * row, no write to pursuit_outcomes). Expected: "won". The report gives the coverage ceiling (share of awards that
 * carry a solicitation id), the won hit rate, every miss with its reason, false "lost" / "awarded_other" rows called
 * out loudly, and the awards with NO solicitation id by extent competed (the negotiated work this path can't see).
 *
 * UEIs are ARGUMENTS ONLY: they are customers, never committed. Reports go to git-ignored acceptance-out/.
 * Exits 1 if any loud false result is found (a wrong outcome is a correctness failure; a miss is coverage).
 *
 *   npx tsx scripts/acceptance/outcome-oracle.mts --uei <UEI> [--uei <UEI> ...] [--fy 2024,2025] [--out acceptance-out/oracle]
 */
import { config } from 'dotenv';
config({ path: '.env.local' });
import { createClient } from '@supabase/supabase-js';
import { argValue, argValues, createReport, defaultOut } from './lib/acceptance-report.mjs';

const { BQ_TABLES, bqJobOptions, bqQuery } = await import('../../src/lib/bigquery/client');
const { supabaseResolverDeps } = await import('../../src/lib/outcomes/store');
const { oracleAwardsSql, runOracleAward, summarizeOracle } = await import('../../src/lib/outcomes/oracle');
type OracleAward = import('../../src/lib/outcomes/oracle').OracleAward;
type OracleRow = import('../../src/lib/outcomes/oracle').OracleRow;

const ueis = argValues('--uei').map((u) => u.trim().toUpperCase()).filter((u) => /^[A-Z0-9]{12}$/.test(u));
if (!ueis.length) { console.error('Pass at least one --uei <12-character UEI>.'); process.exit(2); }
const fys = (argValue('--fy') || '').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 2000);
const out = argValue('--out') || defaultOut('outcome-oracle');

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const sam = supabaseResolverDeps(db); // only samNoticesFor and now are used: no pursuit, profile or outcome table read/write
const report = createReport('Outcome Loop oracle: known wins');
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

for (const [i, uei] of ueis.entries()) {
  const name = `Firm ${i + 1} (${uei})`;
  let awards: OracleAward[];
  try {
    const rows = await bqQuery<Record<string, unknown>>({
      query: oracleAwardsSql(BQ_TABLES.awards, fys.length > 0),
      params: { uei, ...(fys.length ? { fys } : {}) },
      ...bqJobOptions({ feature: 'pursuit-outcomes', tool: 'outcome-oracle', queryFamily: 'recipient-award-history', maximumBytesBilled: 4 * 1024 ** 3 }),
    });
    awards = rows.map((r) => ({
      award_id: String(r.award_id), piid: (r.piid as string) ?? null, parent_piid: (r.parent_piid as string) ?? null, agency: (r.agency as string) ?? null,
      solicitation_identifier: (r.solicitation_identifier as string) ?? null, extent_competed: (r.extent_competed as string) ?? null,
      set_aside: (r.set_aside as string) ?? null, first_action: (r.first_action as string) ?? null, last_action: (r.last_action as string) ?? null, obligated: num(r.obligated),
    }));
  } catch (e) {
    report.check(name, 'warehouse awards read', false, e instanceof Error ? e.message : String(e));
    continue;
  }
  report.check(name, 'warehouse awards read', true, { awards: awards.length });

  const rows: OracleRow[] = [];
  for (const a of awards.filter((x) => (x.solicitation_identifier ?? '').trim())) {
    rows.push(await runOracleAward(a, uei, { samNoticesFor: sam.samNoticesFor, now: () => new Date() }));
  }
  const s = summarizeOracle(awards, rows);
  const loud = rows.filter((r) => r.loud);
  report.check(name, 'no false "lost" / "awarded_other" / "cancelled" on the firm\'s own won awards', loud.length === 0,
    loud.map((r) => ({ award: r.award.award_id, solicitation: r.award.solicitation_identifier, outcome: r.outcome, reason: r.reason, detail: r.detail })));

  report.section(name, 'Summary', [
    `- Contract awards: ${s.awards}`,
    `- With a solicitation id: ${s.with_solicitation_id} (${s.coverage_ceiling_pct ?? 'n/a'}%, the coverage ceiling); valid solicitation numbers: ${s.with_valid_solicitation_number}`,
    `- Resolved "won": ${s.won} of ${rows.length} (${s.won_hit_rate_pct ?? 'n/a'}%)`,
    `- Misses by reason: ${Object.entries(s.misses).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
    `- Loud false results: ${s.loud}`,
    `- Without a solicitation id: ${s.without_solicitation_id}; by extent competed: ${Object.entries(s.without_id_by_extent_competed).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
    `- Negotiated / no-id majority: ${s.negotiated_majority ? 'YES' : 'no'}`,
  ].join('\n'));
  report.section(name, 'Every miss', rows.filter((r) => r.reason !== 'hit').map((r) =>
    `- ${r.loud ? '**LOUD** ' : ''}${r.award.award_id} | ${r.award.solicitation_identifier} | ${r.award.agency ?? ''} | ${r.award.first_action ?? ''} | ${r.outcome} | ${r.reason}${r.detail ? ` | ${r.detail}` : ''}`).join('\n') || '- none');
}

process.exit(report.finish(out));
