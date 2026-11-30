/**
 * READ-ONLY. Sizes the OBS-001 / RES-003 denominator change and the stale-cleanup decision (2026-11-30).
 * Writes nothing and changes no setting. SAM_STALE_CLEANUP stays an Eric decision.
 *
 *   npx tsx scripts/obs001-denominator-dry-count.ts
 *
 * Prints exact head-counts over sam_opportunities:
 *   active_all                 v1.0 denominator (every active row)
 *   stale_would_deactivate     what SAM_STALE_CLEANUP=apply would deactivate (the cron's own filter)
 *   active_solicitations       active, Solicitation / Combined Synopsis/Solicitation only
 *   obs001_v1_1                active solicitations minus stale rows (the new denominator)
 * plus the set-aside numerator and participation % under v1.0 and v1.1.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { createClient } from '@supabase/supabase-js';
import { staleCleanupOrFilters } from '../src/lib/sam/sync-upsert';
import { applyObs001Denominator, OBS001_NOTICE_TYPES, STALE_AFTER_DAYS } from '../src/lib/analytics/obs001-denominator';

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('missing Supabase env');
  const sb = createClient(url, key);
  const now = new Date();
  const head = () => sb.from('sam_opportunities').select('id', { count: 'exact', head: true });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const withSetAside = (q: any) => q.not('set_aside_code', 'is', null).neq('set_aside_code', '').neq('set_aside_code', 'NONE');
  const cutoff = new Date(now.getTime() - STALE_AFTER_DAYS * 86_400_000).toISOString();
  const [deadlineOver, archiveOver] = staleCleanupOrFilters(now);

  const queries = {
    active_all: head().eq('active', true),
    active_all_with_set_aside: withSetAside(head().eq('active', true)),
    stale_would_deactivate: head().eq('active', true).lt('synced_at', cutoff).or(deadlineOver).or(archiveOver),
    active_solicitations: head().eq('active', true).in('notice_type', [...OBS001_NOTICE_TYPES]),
    obs001_v1_1: applyObs001Denominator(head(), now),
    obs001_v1_1_with_set_aside: withSetAside(applyObs001Denominator(head(), now)),
  };
  const out: Record<string, number> = {};
  for (const [name, q] of Object.entries(queries)) {
    const { count, error } = await q;
    // Unknown is never zero: any failed or null count stops the run.
    if (error || count == null) throw new Error(`${name} count failed: ${error?.message ?? 'null count'}`);
    out[name] = count;
  }
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  console.log(JSON.stringify({
    readOnly: true,
    asOf: now.toISOString(),
    staleRule: `active AND synced_at < now-${STALE_AFTER_DAYS}d AND deadline over-or-null AND archive over-or-null`,
    noticeTypes: OBS001_NOTICE_TYPES,
    counts: out,
    participationPct: { v1_0: pct(out.active_all_with_set_aside, out.active_all), v1_1: pct(out.obs001_v1_1_with_set_aside, out.obs001_v1_1) },
    note: 'stale_would_deactivate is what SAM_STALE_CLEANUP=apply would deactivate (the cron caps a run at 30k rows). Not applied.',
  }, null, 2));
}

main().catch((e) => { console.error('dry count FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
