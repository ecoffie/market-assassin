#!/usr/bin/env node
/**
 * SAM ACCEPTANCE: a company lookup reads `sam_entities` only (never live SAM), and never fabricates absence.
 * Read-only.
 *   npx tsx scripts/verify-sam-both-paths.mjs
 */
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env.local') });

const { lookupSamEntity } = await import('@/mcp/tools/sam-entity');

const PROBE = process.env.SAM_PROBE_NAME || 'Chugach';
let fail = 0;
const ok = (c, m) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`); };

// Any call to the SAM host during a lookup is the bug.
let samCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (new URL(typeof input === 'string' ? input : input.url ?? String(input)).hostname.endsWith('sam.gov')) samCalls++;
  return realFetch(input, init);
};

const found = await lookupSamEntity({ name: PROBE });
ok(found._meta.degraded === false, 'the copy was readable, and a stored row is not marked degraded');
ok(found._meta.grounded === true, `"${PROBE}": ${found._meta.match_count} match(es)`);
ok(!!found._meta.as_of, `dated (${String(found._meta.as_of).slice(0, 10)})`);

const absent = await lookupSamEntity({ name: 'ZZZQ-NO-SUCH-COMPANY-EXISTS-XYZ' });
ok(absent._meta.grounded === false && !absent.entity, 'an unknown company is not fabricated');
ok(samCalls === 0, `no live SAM.gov call (${samCalls})`);

console.log(fail ? `\n  ✗ ${fail} check(s) failed\n` : '\n  ✓ passed\n');
process.exit(fail ? 1 : 0);
