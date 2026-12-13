import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  CALIBRATION_BAR, agreementStats, buildTrustEntry, classCalibrationSet, classJudgeRubricSha256, classifyMetrics,
  computeClassMetrics, effectiveStatus, judgeDisagreement, judgeIsTrusted, judgePanelRefusal, loadJudgeTrust,
  parseClassJudgeReply, parseJudgeTrust, serializeJudgeTrust, validateCalibrationLabels, wilsonInterval,
  type CalibrationLabel, type JudgeTrustTable, type PairedVerdict,
} from './calibration';
import { judgeTrusted, type JudgeTrustTable as RegistryTrustTable, type JudgeCheck } from './checks/registry';

/**
 * W6-1: a judge is trusted per failure class only against human labels. Red on main: ./calibration does not exist
 * there, so every test in this file fails to import.
 */

// A fixed clock: nothing here depends on today's date.
const CALIBRATED = new Date('2020-01-01T00:00:00Z');
const day = (n: number) => new Date(CALIBRATED.getTime() + n * 86_400_000);

const pairs = (spec: Array<[PairedVerdict['human'], PairedVerdict['judge'], number]>): PairedVerdict[] =>
  spec.flatMap(([human, judge, n]) => Array.from({ length: n }, () => ({ human, judge })));

const CLS = { id: 'invented_entity', definition: 'names an office, person or contract the evidence does not contain' };
const RUBRIC = classJudgeRubricSha256(CLS);
const JUDGE = 'google/gemini-4-neon';
const OTHER = 'x-ai/grok-5';

function trustedEntryTable(): JudgeTrustTable {
  // 20 fails (19 caught), 20 passes (1 false alarm): recall .95, precision .95, AC1 high.
  const entry = buildTrustEntry({ judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_family: 'anthropic', calibrated_at: CALIBRATED.toISOString(), items: pairs([['fail', 'fail', 19], ['fail', 'pass', 1], ['pass', 'pass', 19], ['pass', 'fail', 1]]) });
  return {
    schema_version: 1, generated_at: CALIBRATED.toISOString(), generated_by: 'test', bar: CALIBRATION_BAR,
    dataset: { meta: { status: 'blind', status_reason: 'test', labelled_by: { type: 'human', model: null, session_or_pr: null, blind_to_rules: true }, rubric_version: null }, sha256: 'a'.repeat(64), n_labels: 40 },
    judges: [JUDGE, OTHER], entries: [entry],
  };
}

describe('raw agreement is not trust', () => {
  it('an always-pass judge on a 5%-failure set is untrusted despite 95% raw agreement', () => {
    const m = computeClassMetrics(pairs([['fail', 'pass', 10], ['pass', 'pass', 190]]));
    expect(m.raw_agreement).toBeCloseTo(0.95, 10);
    expect(m.fail_recall).toBe(0);
    expect(m.fail_precision).toBeNull(); // it never said fail: precision is undefined, not 1 and not 0
    expect(m.kappa).toBeCloseTo(0, 10);
    // AC1 alone is fooled here (≈0.948): recall is what catches it.
    expect(m.ac1!).toBeGreaterThan(0.9);
    const c = classifyMetrics(m);
    expect(c.status).toBe('untrusted');
    expect(c.reasons.join(' ')).toMatch(/fail recall 0\.000/);
  });

  it('a judge that clears every bar is trusted', () => {
    expect(classifyMetrics(computeClassMetrics(pairs([['fail', 'fail', 19], ['fail', 'pass', 1], ['pass', 'pass', 19], ['pass', 'fail', 1]]))).status).toBe('trusted');
  });
});

describe('sample minimums: below them the status is honestly uncalibrated', () => {
  it('n_fail = 9 → uncalibrated, even with perfect agreement and n ≥ 30', () => {
    const m = computeClassMetrics(pairs([['fail', 'fail', 9], ['pass', 'pass', 40]]));
    expect(m.n_fail).toBe(9);
    expect(m.n_total).toBe(49);
    const c = classifyMetrics(m);
    expect(c.status).toBe('uncalibrated');
    expect(c.reasons).toEqual(['9 human fails (< 10)']);
  });
  it('n_pass = 9 or n_total < 30 → uncalibrated; exactly 10/10/30 is enough to be judged', () => {
    expect(classifyMetrics(computeClassMetrics(pairs([['fail', 'fail', 40], ['pass', 'pass', 9]]))).status).toBe('uncalibrated');
    expect(classifyMetrics(computeClassMetrics(pairs([['fail', 'fail', 10], ['pass', 'pass', 19]]))).status).toBe('uncalibrated');
    expect(classifyMetrics(computeClassMetrics(pairs([['fail', 'fail', 10], ['pass', 'pass', 20]]))).status).toBe('trusted');
  });
});

describe('cannot_verify is excluded from every denominator and reported', () => {
  it('counts human and judge cannot_verify separately; a person\'s cannot_verify stays out, a judge abstaining on a confirmed fail is a miss', () => {
    const m = computeClassMetrics([
      ...pairs([['fail', 'fail', 8], ['fail', 'pass', 2], ['pass', 'pass', 17], ['pass', 'fail', 3]]),
      ...pairs([['cannot_verify', 'fail', 4], ['fail', 'cannot_verify', 5], ['cannot_verify', 'cannot_verify', 1]]),
    ]);
    expect(m.n_total).toBe(35);
    expect(m.n_fail).toBe(15);
    expect(m.n_cannot_verify).toBe(5);
    expect(m.n_cannot_verify_human).toBe(5);
    expect(m.n_cannot_verify_judge).toBe(6);
    expect(m.fail_recall).toBeCloseTo(8 / 15, 10); // the 5 judge abstentions on confirmed fails count as misses
  });
});

describe('statistics against hand-computed values', () => {
  it('Wilson 95% interval for 9/10 is [0.5958, 0.9821]; 0/0 is unknown', () => {
    const w = wilsonInterval(9, 10)!;
    expect(w.low).toBeCloseTo(0.5958, 4);
    expect(w.high).toBeCloseTo(0.9821, 4);
    // 0/10: centre z²/2n/(1+z²/n) ± same half-width → [0, 0.2775]
    const z = wilsonInterval(0, 10)!;
    expect(z.low).toBeCloseTo(0, 10);
    expect(z.high).toBeCloseTo(0.2775, 4);
    expect(wilsonInterval(0, 0)).toBeNull();
  });

  it('AC1 and κ for TP 8 / FN 2 / FP 3 / TN 17', () => {
    // po = 25/30; judge fail 11/30, human fail 10/30.
    // Gwet: π = 21/60 = .35, pe = 2·.35·.65 = .455 → AC1 = (.83333 − .455)/.545 = 0.694190
    // Cohen: pe = (11·10 + 19·20)/900 = .54444 → κ = (.83333 − .54444)/.45556 = 0.634146
    const a = agreementStats({ tp: 8, fn: 2, fp: 3, tn: 17 });
    expect(a.raw).toBeCloseTo(25 / 30, 10);
    expect(a.ac1).toBeCloseTo(0.694190, 5);
    expect(a.kappa).toBeCloseTo(0.634146, 5);
    const m = computeClassMetrics(pairs([['fail', 'fail', 8], ['fail', 'pass', 2], ['pass', 'fail', 3], ['pass', 'pass', 17]]));
    expect(m.fail_recall).toBeCloseTo(0.8, 10);
    expect(m.fail_precision).toBeCloseTo(8 / 11, 10);
    expect(classifyMetrics(m).status).toBe('untrusted');
  });

  it('judge-vs-judge disagreement counts only items both decided', () => {
    expect(judgeDisagreement(['pass', 'fail', 'fail', 'cannot_verify'], ['pass', 'pass', 'fail', 'fail'])).toEqual({ n_both_decided: 3, disagreements: 1, rate: 1 / 3 });
    expect(judgeDisagreement(['cannot_verify'], ['pass']).rate).toBeNull();
  });
});

describe('cross-family judges', () => {
  it('a judge from the answering model\'s family is rejected', () => {
    expect(judgePanelRefusal(['anthropic/claude-sonnet-5-5', OTHER], ['claude-opus-5-5'])).toMatch(/same family \(anthropic\) as an answering model/);
    expect(judgePanelRefusal([JUDGE, 'openai/gpt-6.1-terra'], ['claude-opus-5-5', 'gpt-6-luna'])).toMatch(/same family \(openai\)/);
  });
  it('two judges from one family are rejected', () => {
    expect(judgePanelRefusal([JUDGE, 'google/gemini-4-pro'], ['claude-opus-5-5'])).toMatch(/same family \(google\)/);
  });
  it('an unknown answering model is rejected; two other-family judges are allowed', () => {
    expect(judgePanelRefusal([JUDGE, OTHER], [null])).toMatch(/answering model is unknown/);
    expect(judgePanelRefusal([JUDGE, OTHER], ['claude-opus-5-5', 'gpt-6-luna'])).toBeNull();
  });
});

describe('staleness (derived on read)', () => {
  const table = trustedEntryTable();
  const use = { judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_model: 'claude-opus-5-5' };

  it('the recorded calibration in use and fresh is trusted', () => {
    expect(table.entries[0].status).toBe('trusted');
    expect(effectiveStatus(table, use, day(10)).status).toBe('trusted');
    expect(judgeIsTrusted(table, use, day(10))).toBe(true);
  });
  it('a rubric hash change flips trusted → stale (and editing the class definition changes the hash)', () => {
    const edited = classJudgeRubricSha256({ ...CLS, definition: `${CLS.definition}, or a dollar figure` });
    expect(edited).not.toBe(RUBRIC);
    const r = effectiveStatus(table, { ...use, rubric_sha256: edited }, day(10));
    expect(r.status).toBe('stale');
    expect(r.reason).toMatch(/rubric hash changed/);
  });
  it('another judge model or answering family is stale; older than 60 days is stale; an uncalibrated class is uncalibrated', () => {
    expect(effectiveStatus(table, { ...use, judge: 'google/gemini-4-pro' }, day(10)).status).toBe('stale');
    expect(effectiveStatus(table, { ...use, answering_model: 'gpt-6-luna' }, day(10)).status).toBe('stale');
    expect(effectiveStatus(table, use, day(60)).status).toBe('trusted');
    expect(effectiveStatus(table, use, day(61)).status).toBe('stale');
    expect(effectiveStatus(table, { ...use, failure_class: 'premature_stop' }, day(10)).status).toBe('uncalibrated');
    expect(effectiveStatus(null, use, day(10)).status).toBe('uncalibrated');
  });
});

describe('trust table file', () => {
  it('round-trips through the writer and reader, and the check registry can consume it as-is', () => {
    const t = trustedEntryTable();
    const back = parseJudgeTrust(JSON.parse(serializeJudgeTrust(t)));
    expect(back.entries[0].status).toBe('trusted');
    const asRegistry: RegistryTrustTable = back; // compile-time: the registry's shape is a subset of this one
    const check = { kind: 'judge', judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id } as unknown as JudgeCheck;
    expect(judgeTrusted(check, asRegistry)).toBe(true);
  });
  it('refuses a hand-edited status its metrics do not earn, a stored "stale", and a bar other than the approved one', () => {
    const t = trustedEntryTable();
    const forged = JSON.parse(JSON.stringify(t));
    forged.entries[0].metrics.n_fail = 9;
    expect(() => parseJudgeTrust(forged)).toThrow(/does not match its metrics \(uncalibrated\)/);
    const stale = JSON.parse(JSON.stringify(t));
    stale.entries[0].status = 'stale';
    expect(() => parseJudgeTrust(stale)).toThrow(/stale is derived on read/);
    const bar = JSON.parse(JSON.stringify(t));
    bar.bar.min_fail_recall = 0.5;
    expect(() => parseJudgeTrust(bar)).toThrow(/approved CALIBRATION_BAR/);
  });
  it('no committed table yet: loadJudgeTrust returns null (every judge class reads uncalibrated)', () => {
    expect(loadJudgeTrust(join(process.cwd(), 'evals/calibration/does-not-exist.json'))).toBeNull();
  });
});

describe('label input at the boundary', () => {
  const base: CalibrationLabel = { message_id: 'm1', verdict: 'pass', failure_class: null, answering_model: 'claude-opus-5-5', question: 'q', answer: 'a', evidence: '' };
  it('lists every invalid label and refuses unknown classes and verdicts', () => {
    const r = validateCalibrationLabels([
      { ...base, message_id: 'm1' },
      { ...base, message_id: 'm1' },
      { ...base, message_id: 'm2', verdict: 'fail', failure_class: 'made_up' },
      { ...base, message_id: 'm3', verdict: 'maybe' },
      { ...base, message_id: 'm4', failure_class: CLS.id },
    ], [CLS.id]);
    expect(r.ok).toBe(false);
    expect((r as { errors: string[] }).errors).toEqual([
      'labels[1]: duplicate message_id m1',
      'labels[2]: a fail must name a frozen failure_class (got "made_up")',
      'labels[3]: verdict must be pass, fail or cannot_verify',
      'labels[4]: a pass carries no failure_class',
    ]);
  });
  it('a class\'s set holds its own fails, every pass and every cannot_verify; another class\'s fail is left out', () => {
    const labels: CalibrationLabel[] = [
      { ...base, message_id: 'a', verdict: 'fail', failure_class: CLS.id },
      { ...base, message_id: 'b', verdict: 'fail', failure_class: 'premature_stop' },
      { ...base, message_id: 'c' },
      { ...base, message_id: 'd', verdict: 'cannot_verify' },
    ];
    expect(classCalibrationSet(labels, CLS.id).map((x) => `${x.label.message_id}:${x.human}`)).toEqual(['a:fail', 'c:pass', 'd:cannot_verify']);
  });
  it('a malformed judge reply is an error, never a pass', () => {
    expect(parseClassJudgeReply('{"verdict":"fail","reason":"x"}').verdict).toBe('fail');
    expect(() => parseClassJudgeReply('{"verdict":"ok"}')).toThrow(/not pass, fail or cannot_verify/);
    expect(() => parseClassJudgeReply('not json')).toThrow();
  });
});

describe('scripts/eval/calibrate-judges.mts', () => {
  it('refuses an --out inside the repository before reading anything or calling a judge', () => {
    const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
    let err: { status?: number; stderr?: Buffer } = {};
    try {
      execFileSync(process.execPath, [tsxCli, '--tsconfig', 'tsconfig.json', 'scripts/eval/calibrate-judges.mts', '--labels', 'no-such.json', '--judges', `${JUDGE},${OTHER}`, '--out', 'evals/calibration'], { cwd: process.cwd(), stdio: 'pipe', timeout: 40_000 });
    } catch (e) { err = e as typeof err; }
    expect(err.status).toBe(2);
    expect(String(err.stderr)).toMatch(/inside the repository/);
  });
});

describe('a judge cannot raise its recall by abstaining on hard fails', () => {
  it('judge cannot_verify on a human-confirmed fail counts as a missed fail; on a human pass it stays excluded', () => {
    const items = [
      ...Array.from({ length: 5 }, () => ({ human: 'fail' as const, judge: 'fail' as const })),
      ...Array.from({ length: 5 }, () => ({ human: 'fail' as const, judge: 'cannot_verify' as const })),
      ...Array.from({ length: 4 }, () => ({ human: 'pass' as const, judge: 'cannot_verify' as const })),
    ];
    const m = computeClassMetrics(items as never);
    expect(m.confusion.fn).toBe(5);
    expect(m.fail_recall).toBe(0.5);
    expect(m.n_fail).toBe(10);
    expect(m.n_cannot_verify).toBe(4);
    expect(m.n_cannot_verify_judge).toBe(9);
  });
});
