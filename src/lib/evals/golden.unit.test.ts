import { describe, it, expect } from 'vitest';
import { cpSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertLoopMayWrite, draftFromTrace, gradeGolden, loadGolden, rejudgeGolden, validateGoldenCase, verifyGoldenManifest,
  GOLDEN_DIR, type GoldenCase, type GoldenSet,
} from './golden';
import { compareExitCode, compareToBaseline } from './harness';
import type { Baseline, CaseTraceFile, SuiteRun } from './types';

/** Loop 2 step 2 (#2970 LLMOps): the frozen golden set, read-only to the loop, graded on saved traces. */

const trace = (ask: string, tools: string[], answer: string, run = 1): CaseTraceFile => ({
  schema: 1, suite: 'ask-mindy', case_id: 'comp:x', config: 'current', run, sha: 'abc',
  outcome: { pass: false, failures: ['wrong first tool'] },
  turns: [{ role: 'user', content: ask }], tool_calls: tools.map((tool) => ({ tool, status: 'success', args: {} })), answer,
});

describe('the committed golden set', () => {
  it('is intact: every file matches its frozen hash (a change is a reviewed human commit that updates MANIFEST.json)', () => {
    expect(verifyGoldenManifest()).toEqual([]);
  });

  it('every case is well-formed, ids are unique, and the documented routing misses are in it', () => {
    const set = loadGolden('ask-mindy');
    expect(set.cases.flatMap(validateGoldenCase)).toEqual([]);
    expect(new Set(set.cases.map((c) => c.id)).size).toBe(set.cases.length);
    expect(set.cases.map((c) => c.id)).toEqual(expect.arrayContaining(['golden:R08', 'golden:R21', 'golden:R69']));
  });

  it('a changed, added or removed golden file is caught', () => {
    const root = mkdtempSync(join(tmpdir(), 'golden-'));
    cpSync(join(process.cwd(), GOLDEN_DIR), join(root, GOLDEN_DIR), { recursive: true });
    const f = join(root, GOLDEN_DIR, 'ask-mindy.json');
    writeFileSync(f, readFileSync(f, 'utf8').replace('evaluate_bid_decision', 'search_contractors'));
    writeFileSync(join(root, GOLDEN_DIR, 'extra.json'), '{}');
    expect(verifyGoldenManifest(root)).toEqual(['ask-mindy.json: changed since it was frozen', 'extra.json: not in the manifest']);
  });
});

describe('loop 2 may never write the golden set or the baselines', () => {
  it.each(['evals/golden/ask-mindy.json', 'evals/golden', './evals/golden/MANIFEST.json', 'evals/baselines/ask-mindy-routing.json', 'evals/x/../golden/a.json'])('%s is refused', (p) => {
    expect(() => assertLoopMayWrite(p)).toThrow(/read-only to the loop/);
  });
  it.each(['/tmp/out/traces/a.json', 'evals/goldenish/a.json', 'scripts/eval/patch.json'])('%s is allowed', (p) => {
    expect(() => assertLoopMayWrite(p)).not.toThrow();
  });
});

describe('gradeGolden / rejudgeGolden on saved traces (no answer call)', () => {
  const R69: GoldenCase = { id: 'g:R69', kind: 'first_tool', source: { type: 'documented', ref: 'x' }, blocker: true, ask: 'Should I bid?', expect: { first_tool_any_of: ['evaluate_bid_decision'] } };
  const FACT: GoldenCase = { id: 'g:f', kind: 'invented_fact', source: { type: 'trace', ref: 'y' }, blocker: false, ask: 'Who is the CO?', expect: { must_mention: ['NAVSEA'], must_not_mention: ['Office of Strategic Sourcing 7'] } };

  it('first tool, missed fact and invented fact are each graded', () => {
    expect(gradeGolden(R69, trace('Should I bid?', ['find_opportunities', 'evaluate_bid_decision'], 'a'))).toMatchObject({ pass: false, failures: ['first tool find_opportunities (expected one of evaluate_bid_decision)'], axes: { first_tool: false } });
    expect(gradeGolden(R69, trace('Should I bid?', ['evaluate_bid_decision'], 'a'))).toMatchObject({ pass: true });
    expect(gradeGolden(R69, trace('Should I bid?', [], 'a')).failures).toEqual(['first tool (none) (expected one of evaluate_bid_decision)']);
    expect(gradeGolden(FACT, trace('Who is the CO?', [], 'Call the Office of Strategic Sourcing 7.')).failures).toEqual(['missed: NAVSEA', 'invented: Office of Strategic Sourcing 7']);
    expect(gradeGolden(FACT, trace('Who is the CO?', [], 'navsea handles it.')).pass).toBe(true);
  });

  it('re-judge matches traces by ask, needs every run to pass, and a case with no trace is UNGRADED', () => {
    const set: GoldenSet = { suite: 'ask-mindy', frozen_at: 'x', cases: [R69, FACT] };
    const rows = rejudgeGolden(set, [
      trace('Should  I bid? ', ['evaluate_bid_decision'], 'a', 1),
      trace('Should I bid?', ['search_contractors'], 'a', 2),
    ]);
    expect(rows).toEqual([
      { id: 'g:R69', pass: false, runs: 2, failures: ['first tool search_contractors (expected one of evaluate_bid_decision)'], axes: { first_tool: true } },
      { id: 'g:f', pass: null, runs: 0, failures: [], axes: {} },
    ]);
  });

  it('a failed trace becomes a DRAFT (ask + failing turn copied, expect left to a human)', () => {
    const d = draftFromTrace(trace('Should I bid?', ['find_opportunities'], 'You should bid.'), 'first_tool');
    expect(d).toMatchObject({ draft: true, ask: 'Should I bid?', expect: {}, failed: { answer: 'You should bid.', first_tool: 'find_opportunities' }, source: { type: 'trace', ref: 'ask-mindy/comp:x/run1@abc' } });
    expect(validateGoldenCase(d)).toEqual([`${d.id}: no expectation`, `${d.id}: first_tool case without first_tool_any_of`]);
  });
});

describe('step 3: --compare blocks on a blocker drop (suite A r10 blockers)', () => {
  it('an r10 blocker that passed in the baseline and now fails exits 1; a non-blocker drop exits 0 unless --strict', () => {
    const base: Baseline = { suite: 'ask-mindy', config: 'current', sha: 'a', recorded_at: 'x', runs_per_case: 1, cases: { 'r10:R1': { pass: true, blocker: true, held_out: false }, 'comp:C1': { pass: true, blocker: false, held_out: false } } };
    const run = (r1: boolean, c1: boolean): SuiteRun => ({ suite: 'ask-mindy', kind: 'model', config: 'current', sha: 'b', at: 'x', runs_per_case: 1, stopped: null, fingerprint: null, results: [
      { id: 'r10:R1', pass: r1, failures: [], blocker: true, held_out: false, runs: 1, passes: r1 ? 1 : 0 },
      { id: 'comp:C1', pass: c1, failures: [], blocker: false, held_out: false, runs: 1, passes: c1 ? 1 : 0 },
    ] });
    expect(compareExitCode(compareToBaseline(base, run(false, true)), false)).toBe(1);
    expect(compareExitCode(compareToBaseline(base, run(true, false)), false)).toBe(0);
    expect(compareExitCode(compareToBaseline(base, run(true, false)), true)).toBe(1);
    expect(compareExitCode(compareToBaseline(base, run(true, true)), false)).toBe(0);
  });
});
