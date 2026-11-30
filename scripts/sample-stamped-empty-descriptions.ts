/**
 * READ-ONLY. Estimate how many "checked, empty" sam_opportunities descriptions were wrongly closed by transient
 * failures (logic: src/lib/sam/stamped-empty-sample.ts). Re-fetches a random sample from SAM's noticedesc endpoint
 * (no cache holds noticedesc responses), writes NOTHING, prints aggregates only (no notice ids or text).
 *
 *   npx tsx scripts/sample-stamped-empty-descriptions.ts --n 100          # 100 per stratum (active, inactive)
 *
 * Prints, per stratum, the class counts, the estimate, WHY each unknown was unknown (key 401/403, quota 429, timeout,
 * 5xx, network, our own row read) and how many SAM calls were made. A run dominated by key/quota unknowns is not an
 * estimate: re-run it on a fresh quota day (after 00:00Z).
 *
 * Budget: 2 × n SAM calls (cap n = 150 → 300 calls of the shared 1,000/day quota). Get Release Bay's OK on n first.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { createClient } from '@supabase/supabase-js';
import { fetchNoticeDescription, isDescriptionLink } from '../src/lib/sam/notice-description';
import { getAllDistinctSAMKeys } from '../src/lib/sam/utils';
import { classifyFetch, estimateStratum, unknownReason, UNKNOWN_REASONS, type SampleClass, type UnknownReason } from '../src/lib/sam/stamped-empty-sample';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const N = Math.min(150, Math.max(1, Number(arg('--n') ?? 100)));

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('missing Supabase env');
  const keys = getAllDistinctSAMKeys();
  if (!keys.length) throw new Error('no SAM key');
  const sb = createClient(url, key);
  const out = [];
  for (const active of [true, false]) {
    const base = () => sb.from('sam_opportunities').select('notice_id, raw_data', { count: 'exact' })
      .eq('active', active).eq('description', '').not('description_checked_at', 'is', null);
    const { count, error: cErr } = await base().limit(1);
    if (cErr || count == null) throw new Error(`population count failed (${active ? 'active' : 'inactive'}): ${cErr?.message ?? 'null count'}`);
    // Random sample without a full sort: offsets spread uniformly over the population.
    const offsets = [...new Set(Array.from({ length: N }, () => Math.floor(Math.random() * count)))];
    const classes: SampleClass[] = [];
    const unknownBy = Object.fromEntries(UNKNOWN_REASONS.map((r) => [r, 0])) as Record<UnknownReason, number>;
    let call = 0;
    for (const off of offsets) {
      // Ordered so an offset names one stable row (unordered paging is not stable).
      const { data, error } = await base().order('id', { ascending: true }).range(off, off).maybeSingle();
      if (error || !data) { classes.push('unknown'); unknownBy[unknownReason({ rowRead: true })]++; continue; }
      const rawDesc = (data.raw_data as { description?: unknown } | null)?.description;
      const link = isDescriptionLink(rawDesc) ? String(rawDesc) : String(data.notice_id);
      try {
        // Spread the sample's quota across every available key (round-robin), not only the first.
        classes.push(classifyFetch({ text: await fetchNoticeDescription(link, keys[call++ % keys.length], 25_000) }));
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        const errorName = e instanceof Error ? e.name : undefined;
        const c = classifyFetch({ error });
        classes.push(c);
        if (c === 'unknown') unknownBy[unknownReason({ error, errorName })]++;
      }
    }
    const keyOrQuota = unknownBy.key_401 + unknownBy.key_403 + unknownBy.quota_429;
    out.push({
      ...estimateStratum(active ? 'active' : 'inactive', count, classes),
      unknownBy,
      samCalls: call,
      keyOrQuotaShare: classes.length ? keyOrQuota / classes.length : 0,
    });
  }
  const samCalls = out.reduce((a, s) => a + s.samCalls, 0);
  console.log(JSON.stringify({ readOnly: true, perStratumSample: N, keysAvailable: keys.length, samCalls, strata: out }, null, 2));
}

main().catch((e) => { console.error('sample FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
