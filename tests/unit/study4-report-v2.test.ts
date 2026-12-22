import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Regression check for docs/research/forecast-clock/report_v2.py (Study 4 v2).
 *
 * The script only prints markdown and exits 0, so a version that silently drops a
 * table passes any "did it run" check. This test runs it against the committed
 * outcome_v2_*.json fixtures and compares what it prints with an independent
 * recomputation from those same fixtures: every publisher block of the original
 * sample, every holdout-vs-original comparison (all publishers and by publisher),
 * the 21 comparable rate pairs and the 4 flags Study 4 findings-v2.md reports.
 *
 * STUDY4_REPORT_V2_SCRIPT (optional) points at another copy of report_v2.py, for
 * example `git show origin/main:docs/research/forecast-clock/report_v2.py`, so the
 * test can be shown to fail on a version that omits those tables.
 */

const DIR = path.resolve(__dirname, '../../docs/research/forecast-clock');
const KINDS = ['contract', 'vehicle'] as const;
const ROWS: Array<[part: string, key: string]> = [
  ['headline1', 'already_running_past_plan'],
  ['headline1', 'within_90_days'],
  ['headline1', 'ended_before_or_then_extended'],
  ['headline2', 'kept_on'],
];

interface Rate {
  tier: string;
  pct?: number;
  wilson95?: [number, number];
}
type Table = Record<string, Record<string, Rate>>;
interface Outcome {
  [kind: string]: { all: Table & { headline1: { decided: number } }; by_publisher: Record<string, Table & { headline1: { decided: number } }> };
}

const readJson = (name: string): Outcome => JSON.parse(readFileSync(path.join(DIR, name), 'utf8'));
const holdout = readJson('outcome_v2_holdout.json');
const original = readJson('outcome_v2_original.json');

function inside(r: Rate, other: Rate): boolean | null {
  if (r.tier === 'counts_only' || other.tier === 'counts_only') return null;
  const [lo, hi] = other.wilson95!;
  return lo <= r.pct! && r.pct! <= hi;
}

/** Expected comparison verdicts for one pair of tables: 'consistent' | 'FLAG' | 'skip'. */
function verdicts(h: Table, o: Table): string[] {
  return ROWS.map(([part, key]) => {
    const a = h[part][key];
    const b = o[part][key];
    const x = inside(a, b);
    const y = inside(b, a);
    if (x === null || y === null) return 'skip';
    return x && y ? 'consistent' : 'FLAG';
  });
}

const sharedPublishers = (kind: string) =>
  Object.keys(holdout[kind].by_publisher)
    .filter((p) => p in original[kind].by_publisher)
    .sort();

let stdout = '';
let scratch = '';

beforeAll(() => {
  let script = path.join(DIR, 'report_v2.py');
  const override = process.env.STUDY4_REPORT_V2_SCRIPT;
  if (override) {
    scratch = mkdtempSync(path.join(tmpdir(), 'study4-report-v2-'));
    for (const f of ['outcome_v2_holdout.json', 'outcome_v2_original.json']) copyFileSync(path.join(DIR, f), path.join(scratch, f));
    script = path.join(scratch, 'report_v2.py');
    copyFileSync(path.resolve(override), script);
  }
  const run = spawnSync('python3', [script], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  expect(run.error, 'python3 must be available to run report_v2.py').toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
  stdout = run.stdout;
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** The text between a `### <title>` heading and the next `##`/`###` heading (or end). */
function section(title: string): string {
  const lines = stdout.split('\n');
  const start = lines.findIndex((l) => l === `### ${title}`);
  expect(start, `missing heading "### ${title}"`).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##+ /.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/** The comparison verdicts printed in a block, in order. */
function printedVerdicts(block: string): string[] {
  return block
    .split('\n')
    .filter((l) => /^\| .* \|$/.test(l) && !l.startsWith('| Measure') && !l.startsWith('|---'))
    .map((l) => {
      if (l.endsWith('| consistent |')) return 'consistent';
      if (l.endsWith('| FLAG: outside the other interval |')) return 'FLAG';
      if (l.endsWith('| not compared (counts only) |')) return 'skip';
      return `unrecognised: ${l}`;
    });
}

/** Split a by-publisher section into { publisher: block } on its `**PUB**` lines. */
function byPublisher(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const line of block.split('\n')) {
    const m = /^\*\*(.+)\*\*$/.exec(line);
    if (m) {
      current = m[1];
      out[current] = '';
    } else if (current) out[current] += `${line}\n`;
  }
  return out;
}

describe('Study 4 report_v2.py', () => {
  it('pins the counts findings-v2.md reports: 21 comparable pairs, 4 flags', () => {
    let pairs = 0;
    let flags = 0;
    let allPairs = 0;
    let allFlags = 0;
    for (const kind of KINDS) {
      const all = verdicts(holdout[kind].all, original[kind].all).filter((v) => v !== 'skip');
      allPairs += all.length;
      allFlags += all.filter((v) => v === 'FLAG').length;
      pairs += all.length;
      flags += all.filter((v) => v === 'FLAG').length;
      for (const p of sharedPublishers(kind)) {
        const v = verdicts(holdout[kind].by_publisher[p], original[kind].by_publisher[p]).filter((x) => x !== 'skip');
        pairs += v.length;
        flags += v.filter((x) => x === 'FLAG').length;
      }
    }
    expect({ pairs, flags, allPairs, allFlags }).toEqual({ pairs: 21, flags: 4, allPairs: 7, allFlags: 1 });
  });

  it('prints the holdout-vs-original comparison for all publishers and for every shared publisher', () => {
    for (const kind of KINDS) {
      const all = section(`${kind}s: holdout vs original, all publishers`);
      expect(printedVerdicts(all)).toEqual(verdicts(holdout[kind].all, original[kind].all));

      const perPublisher = byPublisher(section(`${kind}s: holdout vs original, by publisher`));
      expect(Object.keys(perPublisher).sort()).toEqual(sharedPublishers(kind));
      for (const p of sharedPublishers(kind)) {
        expect(printedVerdicts(perPublisher[p]), `${kind} ${p}`).toEqual(
          verdicts(holdout[kind].by_publisher[p], original[kind].by_publisher[p]),
        );
      }
    }
  });

  it('prints 21 comparable pairs and 4 flags anywhere in its output', () => {
    const rows = stdout.split('\n').filter((l) => /\| (consistent|FLAG: outside the other interval) \|$/.test(l));
    expect(rows).toHaveLength(21);
    expect(rows.filter((l) => l.includes('FLAG:'))).toHaveLength(4);
  });

  it('prints one summary table per holdout and original sample (all publishers and each publisher)', () => {
    const expected = KINDS.reduce(
      (n, kind) => n + 2 + Object.keys(holdout[kind].by_publisher).length + Object.keys(original[kind].by_publisher).length,
      0,
    );
    expect(stdout.match(/^Decided: \d+$/gm)).toHaveLength(expected);
  });

  it('prints the original-sample tables: all publishers and every publisher', () => {
    for (const kind of KINDS) {
      const block = section(`${kind}s: original (post hoc), all publishers and by publisher`);
      const blocks = byPublisher(block);
      expect(Object.keys(blocks).sort()).toEqual(['All', ...Object.keys(original[kind].by_publisher)].sort());
      expect(blocks.All).toContain(`Decided: ${original[kind].all.headline1.decided}`);
      for (const [p, t] of Object.entries(original[kind].by_publisher)) {
        expect(blocks[p], `${kind} ${p}`).toContain(`Decided: ${t.headline1.decided}`);
      }
    }
  });

  it('prints the holdout by-publisher tables for every publisher', () => {
    for (const kind of KINDS) {
      const blocks = byPublisher(section(`${kind}s: holdout by publisher`));
      expect(Object.keys(blocks).sort()).toEqual(Object.keys(holdout[kind].by_publisher).sort());
      for (const [p, t] of Object.entries(holdout[kind].by_publisher)) {
        expect(blocks[p], `${kind} ${p}`).toContain(`Decided: ${t.headline1.decided}`);
      }
    }
  });
});
