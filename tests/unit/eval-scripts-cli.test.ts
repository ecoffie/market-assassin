import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scoreRows, undecidedCount, type CaseResult } from '../../scripts/incumbent-eval/score-rows.mjs';

const ROOT = process.cwd();
const FIX = join(ROOT, 'tests/fixtures/eval-scripts');
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const RECORD = join(ROOT, 'scripts/record-errors-eval/score-checks-by-rule.mts');
const REPLAY = join(ROOT, 'scripts/incumbent-eval/replay-followon-matcher.mts');
const FROZEN = join(ROOT, 'scripts/incumbent-eval/score-frozen-holdout.mts');

function run(script: string, args: string[]) {
  const r = spawnSync(TSX, [script, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

const recordArgs = (dir: string, ...extra: string[]) => ['--dir', join(FIX, dir), '--sets', 'heldout', ...extra];
const BLIND = join(FIX, 'incumbent/blind-labels.json');
const EMPTY = join(FIX, 'incumbent/empty-labels.json');

describe('importing the eval scripts is inert (Reviewer A on #3340)', () => {
  const realArgv = process.argv;
  afterEach(() => { process.argv = realArgv; vi.restoreAllMocks(); vi.resetModules(); });

  it('red check: importing the replay script with an unrelated or missing --labels neither throws nor exits', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('process.exit called on import'); }) as never);
    for (const argv of [['--labels', 'does-not-exist.json'], ['--labels'], ['--detail', '--piid', 'X']]) {
      process.argv = [realArgv[0], realArgv[1], ...argv];
      vi.resetModules();
      await expect(import('../../scripts/incumbent-eval/replay-followon-matcher.mts')).resolves.toBeDefined();
    }
    expect(exit).not.toHaveBeenCalled();
  });

  it('the frozen scorer takes scoreRows from the side-effect-free module, not the replay CLI', () => {
    const src = readFileSync(FROZEN, 'utf8');
    expect(src).toMatch(/from '\.\/score-rows\.mjs'/);
    expect(src).not.toMatch(/from '\.\/replay-followon-matcher/);
  });

  it('scoreRows and undecidedCount: a matcher abstention is a result, a failed or incomplete case is undecided', () => {
    const row = (label: CaseResult['label'], outcome: CaseResult['outcome']): CaseResult => ({ piid: 'p', label, outcome, found: null, exact_piid: false, winner_ok: false, sim: null, reasons: [] });
    const rows = [row('KEPT', 'kept'), row('LOST', 'unknown'), row('LOST', 'failed'), row('KEPT', 'incomplete')];
    expect(scoreRows(rows)).toMatchObject({ cases: 4, kept_right: 1, unknown: 1, failed: 1, incomplete: 1 });
    expect(undecidedCount(rows)).toBe(2);
  });
});

describe('score-checks-by-rule.mts (script level)', () => {
  it('blind set: scores without per-case flags (exit 0, no banner)', () => {
    const r = run(RECORD, recordArgs('record-blind'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/heldout: caught 0\/0, false alarms \d+\/2/);
    expect(r.out).not.toMatch(/DEV ONLY/);
  });

  it.each([
    ['--missed'], ['--alarms'], ['--rule', 'wrong_psc'], ['--rule=wrong_psc'],
  ])('blind set: %s is refused with exit 2', (...flags) => {
    const r = run(RECORD, recordArgs('record-blind', ...flags));
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/BLIND set/);
  });

  it('blind set: --write-results and --piid are refused with exit 2 (both forms)', () => {
    for (const flag of [['--write-results', 'x.json'], ['--write-results=x.json'], ['--piid', 'X'], ['--piid=X']]) {
      const r = run(RECORD, recordArgs('record-blind', ...flag));
      expect(r.code, flag.join(' ')).toBe(2);
    }
  });

  it('tripwire: a set where the checker could compare nothing exits 1, and --allow-high-unknown passes it through', () => {
    const tripped = run(RECORD, recordArgs('record-undecidable'));
    expect(tripped.code).toBe(1);
    expect(tripped.out).toMatch(/4 of 4 cases undecidable/);
    const allowed = run(RECORD, recordArgs('record-undecidable', '--allow-high-unknown'));
    expect(allowed.code).toBe(0);
  });
});

describe('replay-followon-matcher.mts (script level)', () => {
  it.each([
    [['--detail']], [['--write-results', 'x.json']], [['--write-results=x.json']], [['--piid', 'AAA1']], [['--piid=AAA1']],
    [['--rule=x']], [['--replay-out', 'x.json']], [['--replay-out=x.json']],
  ])('blind set: %j is refused with exit 2', (flags) => {
    const r = run(REPLAY, ['--labels', BLIND, ...flags]);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/BLIND set/);
  });

  it('tripwire: zero scored cases exits 1 without --require-win', () => {
    const r = run(REPLAY, ['--labels', EMPTY, '--baseline-ref', 'HEAD']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/TRIPWIRE .*no cases were scored/);
  });
});

describe('score-frozen-holdout.mts (script level)', () => {
  it.each([
    [['--detail']], [['--detail=1']], [['--piid', 'AAA1']], [['--piid=AAA1']], [['--write-results', 'x.json']], [['--rule=x']],
  ])('blind set: %j is refused with exit 2 against the labels file it loads', (flags) => {
    const r = run(FROZEN, ['--labels', BLIND, ...flags]);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/BLIND set/);
  });

  it('tripwire: zero scored cases exits 1', () => {
    const r = run(FROZEN, ['--labels', EMPTY, '--baseline-ref', 'HEAD']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/TRIPWIRE .*no cases were scored/);
  });
});

describe('blind runs leave no per-case file behind', () => {
  it('replay never writes a replay-out for a blind set (refused before any write)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'blind-'));
    const target = join(dir, 'replay.json');
    try {
      const r = run(REPLAY, ['--labels', BLIND, '--replay-out', target]);
      expect(r.code).toBe(2);
      expect(existsSync(target)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
