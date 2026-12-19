/**
 * auto-merge-ready.yml merges unattended only LOW and MEDIUM pull requests (Eric, 2026-12-19:
 * "Limit to LOW MEDIUM"). HIGH, ERIC_ONLY and a missing merge-gate verdict wait for a person.
 *
 * This runs the workflow's own shell script against a fake `gh` on PATH, so it tests what the
 * job does, not how the YAML reads.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(__dirname, '../../..');
const yml = readFileSync(join(root, '.github/workflows/auto-merge-ready.yml'), 'utf8');

/** The `run: |` block of the merge step, de-indented. */
function runScript(): string {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l));
  expect(start).toBeGreaterThan(-1);
  const body: string[] = [];
  const indent = lines[start + 1].match(/^\s*/)![0].length;
  for (const l of lines.slice(start + 1)) {
    if (l.trim() && l.match(/^\s*/)![0].length < indent) break;
    body.push(l.slice(indent));
  }
  return body.join('\n');
}

function envValue(name: string): string {
  const m = yml.match(new RegExp(`^\\s+${name}: '?([^'\\n]+)'?\\s*$`, 'm'));
  expect(m, `${name} is set in the workflow`).not.toBeNull();
  return m![1];
}

const dir = mkdtempSync(join(tmpdir(), 'auto-merge-ready-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Fake gh: four open, non-draft, green PRs. merge-gate summaries per head:
 * 101 LOW, 102 MEDIUM, 103 HIGH, 104 none (no verdict yet). 105 ERIC_ONLY. 106 HIGH (also eric-only).
 * The fake prints what the real `gh ... -q <jq>` would print for each call.
 */
const fakeGh = `#!/usr/bin/env bash
args="$*"
case "$args" in
  "pr list"*) printf '101 sha101\\n102 sha102\\n103 sha103\\n104 sha104\\n105 sha105\\n106 sha106\\n' ;;
  *"check_name=verify"*) echo success ;;
  *"check_name=merge-gate"*)
    case "$args" in
      *sha101*) echo "LOW: verify green" ;;
      *sha102*) echo "MEDIUM: verify green" ;;
      *sha103*) echo "HIGH: no orbital/owner-approval check on sha103" ;;
      *sha104*) echo "none" ;;
      *sha105*) echo "ERIC_ONLY: owner approval missing" ;;
      *sha106*) echo "HIGH (also eric-only): owner approval missing" ;;
    esac ;;
  *"/files"*) echo 0 ;;
  "pr merge"*) echo "MERGED $3" >> "$MERGE_LOG" ;;
esac
`;

function runWorkflow(): { out: string; merged: string[] } {
  const bin = join(dir, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'gh'), fakeGh);
  chmodSync(join(bin, 'gh'), 0o755);
  const log = join(dir, 'merged.log');
  writeFileSync(log, '');
  const out = execFileSync('bash', ['-c', runScript()], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      REPO: 'o/r',
      GH_TOKEN: 'x',
      ALLOWED_TIER_RE: envValue('ALLOWED_TIER_RE'),
      MERGE_GATE_APP: envValue('MERGE_GATE_APP'),
      MERGE_LOG: log,
    },
    encoding: 'utf8',
  });
  const merged = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.replace('MERGED ', ''));
  return { out, merged };
}

describe('auto-merge-ready merges only LOW and MEDIUM', () => {
  it('merges the LOW and MEDIUM pull requests and nothing else', () => {
    const { merged } = runWorkflow();
    expect(merged.sort()).toEqual(['101', '102']);
  });

  it('HIGH, ERIC_ONLY, HIGH (also eric-only) and a missing verdict wait for a person', () => {
    const { out } = runWorkflow();
    for (const pr of ['103', '104', '105', '106']) {
      expect(out).toMatch(new RegExp(`#${pr}: merge-gate tier is not LOW or MEDIUM`));
    }
  });

  it('trusts only the mindy-merge-gate app, on the exact head being merged', () => {
    expect(envValue('MERGE_GATE_APP')).toBe('mindy-merge-gate');
    const script = runScript();
    expect(script).toMatch(/commits\/\$sha\/check-runs\?check_name=merge-gate/);
    expect(script).toMatch(/\.app\.slug == \\"\$MERGE_GATE_APP\\"/);
    // The tier check comes before the merge command.
    expect(script.indexOf('ALLOWED_TIER_RE')).toBeLessThan(script.indexOf('gh pr merge'));
  });
});
