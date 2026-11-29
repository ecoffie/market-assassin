#!/usr/bin/env node
/**
 * The data-integrity gates, in ONE runner, run by CI `verify` (.github/workflows/decision-chain.yml) as well as the
 * pre-push hook's individual steps. Rules: docs/agents/data-integrity.md. Each gate baselines its existing debt; only
 * NEW violations fail.
 *
 *   unknown-zero        a count/total/amount from a read coalesced to 0 (`?? 0` / `|| 0`)    scripts/audit-unknown-zero.mjs
 *                       + its allowlist count may not exceed origin/main's (label `allowlist-growth-reviewed` to grow)
 *   ops-alert-delivery  an ops alert whose delivery result ({ ok }) is discarded            scripts/audit-ops-alert-delivery.mjs
 *   supabase-errors     swallowed-error reads (rule A) and `count ?? 0` with no error (rule B)  scripts/audit-supabase-errors.mjs
 *   rank-then-filter    ranked-by-dollars + limited, filtered afterwards                    scripts/audit-rank-then-filter.mjs
 *   api-truncation      unpaginated population reads in API routes (1,000-row cap)          scripts/audit-api-truncation.mjs
 *   unranged-selects    unranged selects that can silently truncate                         scripts/audit-unranged-selects.mjs
 *
 * Run: node scripts/data-integrity-gates.mjs   (exit 1 when any gate fails; every gate runs, so one run shows all)
 */
import { spawnSync } from 'node:child_process';

const GATES = [
  ['unknown-zero (self-test)', ['scripts/audit-unknown-zero.mjs', '--self-test']],
  ['unknown-zero', ['scripts/audit-unknown-zero.mjs']],
  ['unknown-zero allowlist vs main', ['scripts/audit-unknown-zero.mjs', '--ratchet-base', 'origin/main']],
  ['ops-alert-delivery (self-test)', ['scripts/audit-ops-alert-delivery.mjs', '--self-test']],
  ['ops-alert-delivery', ['scripts/audit-ops-alert-delivery.mjs']],
  ['ops-alert-delivery allowlist vs main', ['scripts/audit-ops-alert-delivery.mjs', '--ratchet-base', 'origin/main']],
  ['supabase-errors', ['scripts/audit-supabase-errors.mjs']],
  ['rank-then-filter', ['scripts/audit-rank-then-filter.mjs']],
  ['api-truncation', ['scripts/audit-api-truncation.mjs']],
  ['unranged-selects', ['scripts/audit-unranged-selects.mjs']],
];

const failed = [];
for (const [name, args] of GATES) {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  const ok = r.status === 0;
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok) { failed.push(name); console.log(out.split('\n').map((l) => `    ${l}`).join('\n')); }
}
if (failed.length) {
  console.error(`\n${failed.length} data-integrity gate(s) failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\nall ${GATES.length} data-integrity gates passed`);
