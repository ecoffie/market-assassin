#!/usr/bin/env node
/**
 * Grade one probe's saved tool output with the jq predicates in probes.json (`asserts`, same order as `checks`).
 *
 *   node .claude/skills/mindy-self-improve/grade.mjs <probe-id> <output.json> [--now <ISO date>]
 *
 * Prints one line per check: PASS, FAIL, or UNGRADED (the predicate could not be evaluated on this output, e.g. a
 * field is missing). UNGRADED is not a pass. Exit 0 only when every check passes, 1 when any check does not, and 2
 * for a usage or input error (unknown probe, unreadable or invalid JSON, bad --now), so an input error is never
 * mistaken for a graded FAIL.
 *
 * The predicate is the check. A fluent answer that fails its predicate is a FAIL. `$now` (epoch seconds) is passed
 * in so a date-relative check is reproducible.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function loadProbes(path = join(here, 'probes.json')) {
  return JSON.parse(readFileSync(path, 'utf8')).probes;
}

/** Evaluate one jq predicate on a JSON value. Returns 'PASS' | 'FAIL' | 'UNGRADED'. */
export function evalAssert(predicate, output, nowEpoch) {
  try {
    const out = execFileSync('jq', ['-e', '--argjson', 'now', String(nowEpoch), predicate], {
      input: JSON.stringify(output),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return out.trim() === 'true' ? 'PASS' : 'FAIL';
  } catch (e) {
    // jq -e exits 1 for false/null, 5 for a runtime or compile error.
    return e.status === 1 ? 'FAIL' : 'UNGRADED';
  }
}

export function gradeProbe(probe, output, nowEpoch = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(probe.asserts) || probe.asserts.length !== probe.checks.length) {
    throw new Error(`${probe.id}: asserts must have one predicate per check`);
  }
  return probe.checks.map((check, i) => ({ check, result: evalAssert(probe.asserts[i], output, nowEpoch) }));
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch { // trap-ok: an unresolvable argv[1] means this module was imported, not run; no data is read here
    return false;
  }
}

function usage(msg) {
  console.error(`${msg}\nusage: grade.mjs <probe-id> <output.json> [--now <ISO date>]`);
  process.exit(2);
}

if (isMain()) {
  const args = process.argv.slice(2);
  const nowAt = args.indexOf('--now');
  let now = Math.floor(Date.now() / 1000);
  if (nowAt >= 0) {
    const ms = Date.parse(args[nowAt + 1] ?? '');
    if (!Number.isFinite(ms)) usage('--now needs an ISO date');
    now = Math.floor(ms / 1000);
    args.splice(nowAt, 2);
  }
  if (args.length !== 2 || args.some((a) => a.startsWith('--'))) usage(`expected exactly <probe-id> <output.json>, got: ${args.join(' ')}`);
  const [id, file] = args;
  const probe = loadProbes().find((p) => p.id === id);
  if (!probe || !file) usage(`unknown probe or missing output file: ${id ?? ''}`);
  let output;
  try {
    output = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    usage(`cannot read JSON from ${file}: ${e.message}`);
  }
  const rows = gradeProbe(probe, output, now);
  rows.forEach((r, i) => console.log(`${id} #${i + 1} ${r.result}  ${r.check}`));
  process.exit(rows.every((r) => r.result === 'PASS') ? 0 : 1);
}
