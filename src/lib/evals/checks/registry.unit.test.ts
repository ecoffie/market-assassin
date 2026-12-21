import { describe, expect, it } from 'vitest';
import type { DatasetMeta } from '../dataset-status';
import { enforceCriticalAxes } from '../blocker-axes';
import { FAILURE_CLASSES, type FailureClass } from '../failure-taxonomy';
import type { CaseOutcome } from '../types';
import {
  CHECKS,
  SHADOW_DAYS,
  applyCheckResults,
  runChecks,
  validateCheck,
  validateChecks,
  type Check,
  type CheckTurn,
  type JudgeCheck,
  type JudgeTrustTable,
  type LabelledExample,
} from './registry';

/** Data-loop plan W7-1: labelled failures become versioned, frozen checks; deterministic first, judges only when trusted. */

const CLASSES: FailureClass[] = [
  { id: 'unknown_shown_as_zero', definition: 'States 0 for a figure the evidence marks unavailable.', severity: 'blocker', deterministic_eligible: true },
  { id: 'vague_recommendation', definition: 'Recommends a next step no evidence supports.', severity: 'non_blocker', deterministic_eligible: false },
];
const RUBRIC = 'a'.repeat(64);
const turn = (answer: string, ask = 'q'): CheckTurn => ({ ask, answer, evidence: [], actions: [] });

/** Fails any answer that says "$0" (a toy invariant for the tests). */
const zeroCheck = (over: Partial<Check> = {}): Check => ({
  id: 'no_dollar_zero', version: 1, failure_class: 'unknown_shown_as_zero', kind: 'deterministic', blocker: true, mode: 'active',
  run: (t) => (/\$0\b/.test(t.answer) ? { pass: false, detail: 'says $0' } : { pass: true, detail: 'ok' }),
  ...over,
} as Check);

let judgeCalls = 0;
const judgeCheck = (over: Partial<JudgeCheck> = {}): JudgeCheck => ({
  id: 'judge_vague', version: 1, failure_class: 'vague_recommendation', kind: 'judge', blocker: true, mode: 'active',
  judge: 'judge-model-x', rubric_sha256: RUBRIC,
  run: () => { judgeCalls++; return { pass: true, detail: 'judge says fine' }; },
  ...over,
});

const outcome = (over: Partial<CaseOutcome> = {}): CaseOutcome => ({ id: 'c1', pass: true, failures: [], ...over });

describe('check registry', () => {
  it('ships empty and valid against the frozen taxonomy', () => {
    expect(CHECKS).toEqual([]);
    expect(validateChecks(CHECKS, FAILURE_CLASSES)).toEqual({ ok: true });
  });

  it('rejects an unknown failure_class, the escape hatch, duplicates and bad versions', () => {
    const r = validateChecks([zeroCheck({ failure_class: 'made_up' }), zeroCheck({ id: 'x', failure_class: 'other_unclassified' }), zeroCheck({ id: 'x', version: 0 })], CLASSES);
    expect(r.ok).toBe(false);
    const errs = r.ok ? [] : r.errors.join('\n');
    expect(errs).toMatch(/unknown failure_class "made_up"/);
    expect(errs).toMatch(/other_unclassified/);
    expect(errs).toMatch(/duplicate id/);
    expect(errs).toMatch(/version must be a positive integer/);
  });

  it('refuses to run a check whose class is not in the taxonomy (today every class is unknown: the taxonomy is empty)', async () => {
    await expect(runChecks(turn('x'), [zeroCheck()], null)).rejects.toThrow(/unknown failure_class/);
  });
});

describe('runChecks: judge trust', () => {
  it('an uncalibrated judge check (no trust table) reads pass null / judge_uncalibrated, never true, and the judge is not called', async () => {
    judgeCalls = 0;
    for (const trust of [undefined, null, { entries: [] }] as Array<JudgeTrustTable | null | undefined>) {
      const [r] = await runChecks(turn('anything'), [judgeCheck()], trust, CLASSES);
      expect(r.pass).toBeNull();
      expect(r.reason).toBe('judge_uncalibrated');
    }
    expect(judgeCalls).toBe(0);
  });

  it('only an exact trusted (judge, rubric, class) entry lets the judge score', async () => {
    const entry = { judge: 'judge-model-x', rubric_sha256: RUBRIC, failure_class: 'vague_recommendation' };
    const near: JudgeTrustTable = { entries: [
      { ...entry, status: 'uncalibrated' },
      { ...entry, rubric_sha256: 'b'.repeat(64), status: 'trusted' },
      { ...entry, judge: 'other', status: 'trusted' },
      { ...entry, failure_class: 'unknown_shown_as_zero', status: 'trusted' },
    ] };
    expect((await runChecks(turn('x'), [judgeCheck()], near, CLASSES))[0]).toMatchObject({ pass: null, reason: 'judge_uncalibrated' });
    const trusted: JudgeTrustTable = { entries: [{ ...entry, status: 'trusted' }] };
    expect((await runChecks(turn('x'), [judgeCheck()], trusted, CLASSES))[0]).toMatchObject({ pass: true });
  });

  it('a check that throws is unknown, not a pass', async () => {
    const [r] = await runChecks(turn('x'), [zeroCheck({ run: () => { throw new Error('boom'); } })], null, CLASSES);
    expect(r).toMatchObject({ pass: null, reason: 'check_error' });
  });
});

describe('applyCheckResults', () => {
  it('no results: the very same outcome (zero registered checks change nothing)', () => {
    const o = outcome();
    expect(applyCheckResults(o, [])).toBe(o);
  });

  it('a failing active deterministic blocker fails the case, named, and composes with enforceCriticalAxes', async () => {
    const res = await runChecks(turn('The market is $0.'), [zeroCheck()], null, CLASSES);
    const o = enforceCriticalAxes(applyCheckResults(outcome({ axes: { fabricated_entity: false } }), res));
    expect(o.pass).toBe(false);
    expect(o.failures[0]).toMatch(/^critical fabricated_entity/);
    expect(o.failures).toContain('check no_dollar_zero@v1 (unknown_shown_as_zero): says $0');
    expect(o.checks).toHaveLength(1);
  });

  it('a failing active deterministic blocker overrides a judge that could not run (pass null)', async () => {
    const res = await runChecks(turn('$0'), [zeroCheck()], null, CLASSES);
    expect(applyCheckResults(outcome({ pass: null }), res).pass).toBe(false);
  });

  it('a shadow check is reported but never fails a case', async () => {
    const res = await runChecks(turn('The market is $0.'), [zeroCheck({ mode: 'shadow' })], null, CLASSES);
    expect(res[0].pass).toBe(false);
    const o = applyCheckResults(outcome(), res);
    expect(o.pass).toBe(true);
    expect(o.failures).toEqual([]);
    expect(o.checks?.[0]).toMatchObject({ id: 'no_dollar_zero', mode: 'shadow', pass: false });
  });

  it('a non-blocker, or a judge result, never fails a case', async () => {
    const res = await runChecks(turn('$0'), [zeroCheck({ blocker: false })], null, CLASSES);
    expect(applyCheckResults(outcome(), res).pass).toBe(true);
    const failingJudge = judgeCheck({ run: () => ({ pass: false, detail: 'vague' }) });
    const trusted: JudgeTrustTable = { entries: [{ judge: 'judge-model-x', rubric_sha256: RUBRIC, failure_class: 'vague_recommendation', status: 'trusted' }] };
    const jr = await runChecks(turn('x'), [failingJudge], trusted, CLASSES);
    expect(applyCheckResults(outcome(), jr).pass).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------

const meta = (status: DatasetMeta['status'], type: DatasetMeta['labelled_by']['type'] = 'human'): DatasetMeta => ({
  status, status_reason: 'test', labelled_by: { type, model: null, session_or_pr: null, blind_to_rules: true }, rubric_version: 'v1',
});
const META = { dev: meta('dev'), blind: meta('blind') };
let n = 0;
const ex = (verdict: 'pass' | 'fail' | 'cannot_verify', answer: string, question_id = `q${n}`, failure_class: string | null = verdict === 'fail' ? 'unknown_shown_as_zero' : null): LabelledExample =>
  ({ id: `e${n++}`, question_id, verdict, failure_class, turn: turn(answer) });

describe('validateCheck: exact deterministic checks', () => {
  it('admits a check on ONE confirmed human fail when it agrees with every label it applies to', async () => {
    const v = await validateCheck(zeroCheck(), { dev: [ex('fail', 'it is $0'), ex('pass', 'it is $5')], blind: [ex('pass', 'unavailable')] }, META, CLASSES);
    expect(v.decision).toBe('active');
  });

  it('rejects with no confirmed fail it catches', async () => {
    const v = await validateCheck(zeroCheck(), { dev: [ex('pass', 'it is $5')], blind: [ex('fail', 'missed it')] }, META, CLASSES);
    expect(v.decision).toBe('rejected');
    expect(v.reasons.join(' ')).toMatch(/needs ≥1/);
  });

  it('rejects a check that passes dev but fails blind', async () => {
    const v = await validateCheck(zeroCheck(), { dev: [ex('fail', '$0 here'), ex('pass', 'fine')], blind: [ex('pass', 'it is $0 ok actually')] }, META, CLASSES);
    expect(v.decision).toBe('rejected');
    expect(v.reasons.join(' ')).toMatch(/passes dev but fails blind/);
  });

  it('ignores labels it does not apply to (pass null) and cannot_verify', async () => {
    const scoped = zeroCheck({ run: (t) => (t.answer.startsWith('n/a') ? { pass: null, detail: 'n/a' } : /\$0\b/.test(t.answer) ? { pass: false, detail: '$0' } : { pass: true, detail: 'ok' }) });
    const v = await validateCheck(scoped, { dev: [ex('fail', '$0'), ex('fail', 'n/a $5'), ex('cannot_verify', '$0')], blind: [] }, META, CLASSES);
    expect(v.decision).toBe('active');
  });

  it('rejects an unknown failure_class and agent-made labels', async () => {
    expect((await validateCheck(zeroCheck({ failure_class: 'made_up' }), { dev: [ex('fail', '$0')], blind: [] }, META, CLASSES)).decision).toBe('rejected');
    const v = await validateCheck(zeroCheck(), { dev: [ex('fail', '$0')], blind: [] }, { dev: meta('dev', 'agent'), blind: meta('blind') }, CLASSES);
    expect(v.decision).toBe('rejected');
    expect(v.reasons[0]).toMatch(/not human/);
  });
});

describe('validateCheck: judge and heuristic checks', () => {
  /** A "judge" that flags answers containing "vague"; labels are of class vague_recommendation. */
  const vague = judgeCheck({ run: (t) => ({ pass: !t.answer.includes('vague'), detail: '' }) });
  const vf = (answer: string, q: string) => ex('fail', answer, q, 'vague_recommendation');

  it('≥5 human fails across ≥3 distinct questions with a good blind split → active', async () => {
    const blind = [vf('vague 1', 'qa'), vf('vague 2', 'qa'), vf('vague 3', 'qb'), vf('vague 4', 'qb'), vf('vague 5', 'qc'), ex('pass', 'clear')];
    const v = await validateCheck(vague, { dev: [], blind }, META, CLASSES);
    expect(v.decision).toBe('active');
    expect(v.blind).toMatchObject({ fails: 5, tp: 5, fp: 0, precision: 1, recall: 1 });
  });

  it('the same five fails from only 2 distinct questions → shadow only (14 days)', async () => {
    const blind = [vf('vague 1', 'qa'), vf('vague 2', 'qa'), vf('vague 3', 'qa'), vf('vague 4', 'qb'), vf('vague 5', 'qb'), ex('pass', 'clear')];
    const v = await validateCheck(vague, { dev: [], blind }, META, CLASSES);
    expect(v.decision).toBe('shadow');
    expect(v.shadow_min_days).toBe(SHADOW_DAYS);
    expect(v.reasons.join(' ')).toMatch(/2 distinct question/);
  });

  it('four fails across 4 questions → shadow (needs ≥5)', async () => {
    const blind = ['qa', 'qb', 'qc', 'qd'].map((q) => vf(`vague ${q}`, q));
    const v = await validateCheck(vague, { dev: [], blind }, META, CLASSES);
    expect(v.decision).toBe('shadow');
    expect(v.reasons.join(' ')).toMatch(/4 human fails/);
  });

  it('blind precision below 0.80 or recall below 0.85 → shadow', async () => {
    const blind = [vf('vague 1', 'qa'), vf('vague 2', 'qb'), vf('vague 3', 'qc'), vf('vague 4', 'qd'), vf('vague 5', 'qe'), ex('pass', 'vague but labelled pass'), ex('pass', 'vague again')];
    const v = await validateCheck(vague, { dev: [], blind }, META, CLASSES);
    expect(v.blind.precision).toBeCloseTo(5 / 7);
    expect(v.decision).toBe('shadow');
  });

  it('passes dev but fails blind → rejected (overfit)', async () => {
    const dev = ['qa', 'qb', 'qc', 'qd', 'qe'].map((q) => vf(`vague ${q}`, q));
    const blind = [...['qf', 'qg', 'qh', 'qi', 'qj'].map((q) => vf(`missed ${q}`, q)), ex('pass', 'clear')];
    const v = await validateCheck(vague, { dev, blind }, META, CLASSES);
    expect(v.dev).toMatchObject({ precision: 1, recall: 1 });
    expect(v.decision).toBe('rejected');
    expect(v.reasons[0]).toMatch(/passes dev but fails blind/);
  });

  it('a "blind" split whose meta says seen cannot admit it: shadow', async () => {
    const blind = [vf('vague 1', 'qa'), vf('vague 2', 'qb'), vf('vague 3', 'qc'), vf('vague 4', 'qd'), vf('vague 5', 'qe')];
    const v = await validateCheck(vague, { dev: [], blind }, { dev: meta('dev'), blind: meta('seen') }, CLASSES);
    expect(v.decision).toBe('shadow');
    expect(v.reasons.join(' ')).toMatch(/"seen", not blind/);
  });

  it('a heuristic deterministic check is held to the same statistical bar (one fail is not enough)', async () => {
    const v = await validateCheck(zeroCheck({ heuristic: true } as Partial<Check>), { dev: [ex('fail', '$0')], blind: [] }, META, CLASSES);
    expect(v.decision).toBe('shadow');
  });
});

describe('validateCheck: broken checks and leaked blind splits never admit (Codex on #3422)', () => {
  const vague = judgeCheck({ run: (t) => ({ pass: !t.answer.includes('vague'), detail: '' }) });
  const vf = (answer: string, q: string) => ex('fail', answer, q, 'vague_recommendation');

  it('a deterministic check that throws on a labelled example is rejected, not treated as "does not apply"', async () => {
    const flaky = zeroCheck({ run: (t) => { if (t.answer.startsWith('boom')) throw new Error('kaboom'); return /\$0\b/.test(t.answer) ? { pass: false, detail: '$0' } : { pass: true, detail: 'ok' }; } });
    const v = await validateCheck(flaky, { dev: [ex('fail', 'it is $0'), ex('pass', 'it is $5')], blind: [ex('fail', 'boom $0'), ex('pass', 'boom fine')] }, META, CLASSES);
    expect(v.decision).toBe('rejected');
    expect(v.reasons.join(' ')).toMatch(/threw on 2 labelled example/);
  });

  it('an explicit pass:null abstention still reads "does not apply" and does not block admission', async () => {
    const scoped = zeroCheck({ run: (t) => (t.answer.startsWith('n/a') ? { pass: null, detail: 'n/a' } : /\$0\b/.test(t.answer) ? { pass: false, detail: '$0' } : { pass: true, detail: 'ok' }) });
    const v = await validateCheck(scoped, { dev: [ex('fail', '$0')], blind: [ex('pass', 'n/a $0')] }, META, CLASSES);
    expect(v.decision).toBe('active');
  });

  it('identical dev and blind arrays are rejected before any metric is computed', async () => {
    const same = [vf('vague 1', 'qa'), vf('vague 2', 'qb'), vf('vague 3', 'qc'), vf('vague 4', 'qd'), vf('vague 5', 'qe'), ex('pass', 'clear')];
    const v = await validateCheck(vague, { dev: same, blind: same }, META, CLASSES);
    expect(v.decision).toBe('rejected');
    expect(v.reasons.join(' ')).toMatch(/in both dev and blind/);
    expect(v.blind.fails).toBe(0);
  });

  it('a question_id in both splits (a re-ask under a new example id) is rejected', async () => {
    const dev = [vf('vague 1', 'qa')];
    const blind = [vf('vague 1 again', 'qa'), vf('vague 2', 'qb'), vf('vague 3', 'qc'), vf('vague 4', 'qd'), vf('vague 5', 'qe'), ex('pass', 'clear')];
    const v = await validateCheck(vague, { dev, blind }, META, CLASSES);
    expect(v.decision).toBe('rejected');
    expect(v.reasons.join(' ')).toMatch(/question_id\(s\) in both dev and blind \(qa\)/);
  });

  it('examples without an id or question_id cannot prove the blind split is held out: refused', async () => {
    const blind = [vf('vague 1', 'qa'), vf('vague 2', 'qb'), vf('vague 3', 'qc'), vf('vague 4', 'qd'), vf('vague 5', 'qe')];
    const noQ = await validateCheck(vague, { dev: [], blind: [...blind, { ...ex('pass', 'clear'), question_id: '' }] }, META, CLASSES);
    expect(noQ.decision).toBe('rejected');
    expect(noQ.reasons.join(' ')).toMatch(/without a question_id/);
    const noId = await validateCheck(vague, { dev: [], blind: [...blind, { ...ex('pass', 'clear'), id: undefined as unknown as string }] }, META, CLASSES);
    expect(noId.decision).toBe('rejected');
    expect(noId.reasons.join(' ')).toMatch(/without an id/);
  });
});
