/**
 * READ-ONLY. Replays `findOpportunities` (the shipped library behind MCP find_opportunities)
 * over the discovery fixture set and writes a NORMALIZED snapshot: per horizon status, matched
 * count, evidence counts, error class, and the ordered identities + evidence class of the
 * returned items. No hosted MCP call, no credits.
 *
 *   npx tsx --env-file=.env.local scripts/mcp-find-replay.ts out.json
 *
 * Run it on the old tree and the new tree, then diff with scripts/mcp-find-replay-diff.ts.
 */
import { writeFileSync } from 'node:fs';
import { findOpportunities } from '@/lib/opportunities/find-opportunities';
import { withoutDemandLogging } from '@/lib/coverage/log-gap';
import { MCP_FIXTURES, normalizeFindResult } from '@/lib/discovery/replay-fixtures';

export { MCP_FIXTURES };


/* eslint-disable @typescript-eslint/no-explicit-any */
(async () => {
  const outPath = process.argv[2];
  if (!outPath) throw new Error('usage: mcp-find-replay.ts <out.json>');
  const snap: Record<string, unknown> = {};
  for (const f of MCP_FIXTURES) {
    // A replay compares SEMANTICS, so a transient DB/network failure is retried (up to 2x) rather
    // than recorded as behaviour. A failure that persists is kept and reported as unavailable.
    let res: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      // Replay traffic is not customer demand: it never reaches the coverage gap log (gap-rate, fill-rate, backlog).
      try { res = normalizeFindResult(await withoutDemandLogging(() => findOpportunities(f.input))); }
      catch (e) { res = { thrown: (e as Error).message }; }
      const failed = res.thrown || Object.values(res.horizons || {}).some((h: any) => h.error === 'query_failed');
      if (!failed) break;
      console.error(`retry ${f.id} (${attempt + 1})`);
    }
    snap[f.id] = res;
    console.error(`done ${f.id}`);
  }
  writeFileSync(outPath, JSON.stringify(snap, null, 2));
})().catch((e) => { console.error(e); process.exit(1); });
