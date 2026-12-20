/**
 * auto-merge-ready.yml merges unattended only LOW and MEDIUM pull requests (Eric, 2026-12-19:
 * "Limit to LOW MEDIUM"). HIGH, ERIC_ONLY and a missing merge-gate verdict wait for a person.
 *
 * This runs the workflow's own `run:` script under the shell GitHub Actions uses
 * (`bash --noprofile --norc -eo pipefail`) against a fake `gh` on PATH. The fake answers from
 * JSON fixtures and applies each call's own `-q` jq expression, exactly as `gh` does, so the
 * workflow's real jq queries (app filter, completed-only, newest run) are exercised.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(__dirname, '../../..');
const yml = readFileSync(join(root, '.github/workflows/auto-merge-ready.yml'), 'utf8');

/** The `run: |` block of the merge step, de-indented. */
function runScript(): string {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l));
  expect(start).toBeGreaterThan(-1);
  const indent = lines[start + 1].match(/^\s*/)![0].length;
  const body: string[] = [];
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

const APP = 'mindy-merge-gate';
/** A merge-gate check run. LOW and MEDIUM pass when green; HIGH and ERIC_ONLY are failures here. */
const run = (summary: string, completed_at: string | null, slug = APP, status = 'completed', conclusion: string | null = /^(LOW|MEDIUM):/.test(summary) ? 'success' : 'failure') => ({
  app: { slug },
  status,
  conclusion: status === 'completed' ? conclusion : null,
  completed_at,
  output: { summary },
});

const TIER_WAIT = 'merge-gate tier is not LOW or MEDIUM';
const page = (n: number, from = 0, extra: string[] = []) => [
  ...Array.from({ length: n - extra.length }, (_, i) => ({ filename: `src/lib/f${from + i}.ts` })),
  ...extra.map((filename) => ({ filename })),
];

interface Case {
  runs: unknown[];
  expect: 'merge' | 'wait';
  why: string;
  /** The log line a waiting PR must print. */
  wait?: string;
  labels?: string[];
  /** changed_files the PR reports, and the files API pages (default: one file, no database). */
  changedFiles?: number;
  pages?: unknown[][];
}

/** Every PR is open, non-draft, mergeable, with green verify and no database files unless a case says so. */
const cases: Record<number, Case> = {
  101: { runs: [run('LOW: verify green', '2025-06-01T10:00:00Z')], expect: 'merge', why: 'LOW' },
  102: { runs: [run('MEDIUM: verify green', '2025-06-01T10:00:00Z')], expect: 'merge', why: 'MEDIUM' },
  103: { runs: [run('HIGH: no owner approval', '2025-06-01T10:00:00Z')], expect: 'wait', why: 'HIGH' },
  104: { runs: [], expect: 'wait', why: 'no merge-gate verdict' },
  105: { runs: [run('ERIC_ONLY: owner approval missing', '2025-06-01T10:00:00Z')], expect: 'wait', why: 'ERIC_ONLY' },
  106: { runs: [run('HIGH (also eric-only): owner approval missing', '2025-06-01T10:00:00Z')], expect: 'wait', why: 'HIGH also eric-only' },
  107: { runs: [run('HIGH: problems\nLOW: a line that must not count', '2025-06-01T10:00:00Z')], expect: 'wait', why: 'multi-line HIGH summary' },
  108: {
    runs: [run('HIGH: real verdict', '2025-06-01T10:00:00Z'), run('LOW: spoofed', '2025-06-01T11:00:00Z', 'github-actions')],
    expect: 'wait',
    why: 'a LOW check from another app',
  },
  109: {
    runs: [run('HIGH: real verdict', '2025-06-01T10:00:00Z'), run('LOW: not finished', null, APP, 'in_progress')],
    expect: 'wait',
    why: 'a LOW check still in progress',
  },
  110: {
    runs: [run('LOW: older verdict', '2025-06-01T09:00:00Z'), run('HIGH: newest verdict', '2025-06-01T10:00:00Z')],
    expect: 'wait',
    why: 'the newest completed verdict is HIGH',
  },
  111: {
    runs: [run('LOW: earlier verdict', '2025-06-01T09:00:00Z'), run('', null, APP, 'in_progress')],
    expect: 'wait',
    why: 'a re-run on the same head is still in progress after an earlier LOW',
  },
  112: {
    runs: [run('MEDIUM: CHANGES_REQUESTED by a reviewer on this head', '2025-06-01T10:00:00Z', APP, 'completed', 'failure')],
    expect: 'wait',
    wait: 'merge-gate did not pass',
    why: 'a MEDIUM merge-gate that failed (unresolved changes requested)',
  },
  113: {
    runs: [run('LOW: verify green', '2025-06-01T10:00:00Z', APP, 'completed', null)],
    expect: 'wait',
    wait: 'merge-gate did not pass',
    why: 'a LOW merge-gate with no conclusion',
  },
  114: {
    runs: [run('LOW: verify green', '2025-06-01T10:00:00Z')],
    labels: ['lane:data', 'no-auto-merge'],
    expect: 'wait',
    wait: 'labelled no-auto-merge',
    why: 'a green LOW labelled no-auto-merge',
  },
  115: {
    runs: [run('LOW: verify green', '2025-06-01T10:00:00Z')],
    changedFiles: 150,
    pages: [page(100), page(50, 100, ['supabase/migrations/20261220_x.sql'])],
    expect: 'wait',
    wait: 'changes the database',
    why: 'a migration listed on the second page of files',
  },
  116: {
    runs: [run('LOW: verify green', '2025-06-01T10:00:00Z')],
    changedFiles: 150,
    pages: [page(100), []],
    expect: 'wait',
    wait: 'could read 100 of 150 changed files',
    why: 'the files API returned fewer files than the PR reports',
  },
  117: {
    runs: [run('MEDIUM: verify green', '2025-06-01T10:00:00Z')],
    changedFiles: 250,
    pages: [page(100), page(100, 100), page(50, 200)],
    labels: ['lane:data'],
    expect: 'merge',
    why: 'a green MEDIUM with 250 files and no database change, read across three pages',
  },
};

const dir = mkdtempSync(join(tmpdir(), 'auto-merge-ready-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Fake gh: find the fixture for the call, then apply its own -q expression with jq -r. */
const fakeGh = `#!/usr/bin/env bash
set -u
q='.'; args=("$@")
for i in "\${!args[@]}"; do [ "\${args[$i]}" = "-q" ] && q="\${args[$((i+1))]}"; done
all="$*"
case "$all" in
  "pr list"*) f="$FIX/pulls.json" ;;
  "pr merge"*) echo "MERGED $3" >> "$MERGE_LOG"; exit 0 ;;
  *check_name=verify*) f="$FIX/verify.json" ;;
  *check_name=merge-gate*) sha=$(printf '%s' "$all" | sed -E 's|.*commits/([^/]+)/check-runs.*|\\1|'); f="$FIX/mg-$sha.json" ;;
  */files*) pr=$(printf '%s' "$all" | sed -E 's|.*pulls/([0-9]+)/files.*|\\1|'); pg=$(printf '%s' "$all" | sed -E 's|.*[?&]page=([0-9]+).*|\\1|')
    f="$FIX/files-$pr-$pg.json"; [ -f "$f" ] || { [ "$pg" = 1 ] && f="$FIX/files.json" || f="$FIX/empty.json"; } ;;
  *pulls/*) pr=$(printf '%s' "$all" | sed -E 's|.*pulls/([0-9]+).*|\\1|'); f="$FIX/pull-$pr.json"; [ -f "$f" ] || f="$FIX/pull.json" ;;
  *) echo "unexpected gh call: $all" >&2; exit 2 ;;
esac
jq -r "$q" "$f"
`;

function runWorkflow(): { out: string; merged: string[] } {
  const fix = join(dir, 'fix');
  const bin = join(dir, 'bin');
  mkdirSync(fix, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const prs = Object.entries(cases).map(([n, c]) => ({
    number: Number(n),
    headRefOid: `sha${n}`,
    isDraft: false,
    mergeable: 'MERGEABLE',
    labels: (c.labels ?? []).map((name) => ({ name })),
  }));
  writeFileSync(join(fix, 'pulls.json'), JSON.stringify(prs));
  writeFileSync(join(fix, 'verify.json'), JSON.stringify({ check_runs: [{ status: 'completed', conclusion: 'success', completed_at: '2025-06-01T09:00:00Z' }] }));
  writeFileSync(join(fix, 'files.json'), JSON.stringify([{ filename: 'src/lib/x.ts' }]));
  writeFileSync(join(fix, 'empty.json'), '[]');
  writeFileSync(join(fix, 'pull.json'), JSON.stringify({ changed_files: 1 }));
  for (const [n, c] of Object.entries(cases)) {
    writeFileSync(join(fix, `mg-sha${n}.json`), JSON.stringify({ check_runs: c.runs }));
    if (c.changedFiles !== undefined) writeFileSync(join(fix, `pull-${n}.json`), JSON.stringify({ changed_files: c.changedFiles }));
    (c.pages ?? []).forEach((p, i) => writeFileSync(join(fix, `files-${n}-${i + 1}.json`), JSON.stringify(p)));
  }
  writeFileSync(join(bin, 'gh'), fakeGh);
  chmodSync(join(bin, 'gh'), 0o755);
  const log = join(dir, 'merged.log');
  writeFileSync(log, '');
  const out = execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', runScript()], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      REPO: 'o/r',
      GH_TOKEN: 'x',
      ALLOWED_TIER_RE: envValue('ALLOWED_TIER_RE'),
      MERGE_GATE_APP: envValue('MERGE_GATE_APP'),
      FIX: fix,
      MERGE_LOG: log,
    },
    encoding: 'utf8',
  });
  const merged = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.replace('MERGED ', ''));
  return { out, merged };
}

describe('auto-merge-ready merges only green LOW and MEDIUM pull requests without a hold', () => {
  let result: { out: string; merged: string[] } = { out: '', merged: [] };
  beforeAll(() => {
    result = runWorkflow();
  });

  it('merges exactly the green, unlabelled LOW and MEDIUM pull requests', () => {
    const want = Object.entries(cases).filter(([, c]) => c.expect === 'merge').map(([n]) => n);
    expect(result.merged.sort()).toEqual(want.sort());
  });

  for (const [n, c] of Object.entries(cases).filter(([, c]) => c.expect === 'wait')) {
    it(`#${n} waits for a person: ${c.why}`, () => {
      expect(result.merged).not.toContain(n);
      expect(result.out).toContain(`#${n}: ${c.wait ?? TIER_WAIT}`);
    });
  }

  it('trusts only the mindy-merge-gate app, on the exact head being merged', () => {
    expect(envValue('MERGE_GATE_APP')).toBe(APP);
    expect(runScript()).toMatch(/commits\/\$sha\/check-runs\?check_name=merge-gate/);
  });
});
