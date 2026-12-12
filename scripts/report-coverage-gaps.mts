/**
 * Coverage loop report (read-only). Phase 2 of docs/PLAN-data-coverage-loop.md.
 *   npx tsx --env-file=.env.local scripts/report-coverage-gaps.mts
 *
 * 1. DEMAND — coverage_gap_backlog: tokens customers asked for that Mindy does not cover, ranked by distinct days.
 * 2. FLOORS — the latest data_coverage_census snapshot checked against every child identity's audited floor
 *    (the verify:forecast-agency verdicts, without a live query). Exit 1 if any child is below its audit or not a subset.
 * Reads only. Writes nothing.
 */
import { createClient } from '@supabase/supabase-js';
import { checkChildFloors } from '../src/lib/coverage/census-floor';
import type { CensusRow } from '../src/lib/coverage/bureau-census';

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

const backlog = await sb.from('coverage_gap_backlog')
  .select('domain,gap_kind,token,reason,days_seen_30d,hits_30d,surfaces,is_candidate')
  .order('days_seen_30d', { ascending: false }).order('hits_30d', { ascending: false }).limit(50);
if (backlog.error) { console.error('backlog read failed:', backlog.error.message); process.exit(2); }
console.log('\nDEMAND — last 30 days (candidate = hits on >= 3 distinct days)');
for (const b of backlog.data ?? []) {
  console.log(`${b.is_candidate ? '★' : ' '} ${String(b.token).padEnd(40)} ${String(b.reason).padEnd(28)} days=${b.days_seen_30d} hits=${b.hits_30d} ${(b.surfaces ?? []).join(',')}`);
}
if (!backlog.data?.length) console.log('  (no gaps logged yet)');

const latest = await sb.from('data_coverage_census').select('taken_at').eq('domain', 'forecast').order('taken_at', { ascending: false }).limit(1);
if (latest.error) { console.error('census read failed:', latest.error.message); process.exit(2); }
const takenAt = latest.data?.[0]?.taken_at;
if (!takenAt) { console.log('\nFLOORS — no census snapshot yet (the coverage-census cron has not run)'); process.exit(0); }

const census: CensusRow[] = [];
for (let from = 0; ; from += 900) {
  const page = await sb.from('data_coverage_census').select('source_agency,bureau,rows').eq('domain', 'forecast').eq('taken_at', takenAt)
    .order('source_agency').order('bureau').range(from, from + 899); // stable order, or pages can overlap or skip
  if (page.error) { console.error('census page failed:', page.error.message); process.exit(2); }
  census.push(...(page.data as CensusRow[]));
  if ((page.data?.length ?? 0) < 900) break;
}
console.log(`\nFLOORS — census ${takenAt} (${census.length} bureau groups)`);
const results = checkChildFloors(census);
for (const r of results) {
  const mark = r.verdict === 'ok' ? '✓' : r.verdict === 'not_checkable' ? '·' : '⚠';
  console.log(`${mark} ${r.key.padEnd(16)} ${r.parent.padEnd(9)} measured=${r.measured ?? 'n/a'} audited=${r.audited} parent=${r.parentRows} ${r.verdict}`);
}
const bad = results.filter((r) => r.verdict === 'below_audit' || r.verdict === 'not_subset');
console.log(`\n${bad.length ? `✗ ${bad.length} child identit${bad.length === 1 ? 'y' : 'ies'} failing` : '✓ every checkable child at or above its audited floor'}`);
process.exit(bad.length ? 1 : 0);
