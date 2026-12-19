import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CALIBRATION_BAR, agreementStats, buildTrustEntry, classCalibrationSet, classJudgeRubricSha256, classifyJudgeError, classifyMetrics,
  computeClassMetrics, effectiveStatus, isInsideDir, judgeDisagreement, judgeIsTrusted, judgePanelRefusal, loadJudgeTrust,
  nearestExisting, parseClassJudgeReply, parseJudgeTrust, serializeJudgeTrust, toRegistryTrustTable, validateCalibrationLabels,
  wilsonInterval, withAgeApplied,
  type CalibrationLabel, type JudgeTrustTable, type PairedVerdict,
} from './calibration';
import { judgeTrusted, type JudgeCheck } from './checks/registry';
import { openRouterJudgeClient } from '@/lib/chat/eval/benchmark-judge';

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
  const entry = buildTrustEntry({ judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_family: 'anthropic', calibrated_at: CALIBRATED.toISOString(), items: pairs([['fail', 'fail', 19], ['fail', 'pass', 1], ['pass', 'pass', 19], ['pass', 'fail', 1]]), other: { judge: OTHER, verdicts: Array.from({ length: 40 }, (_, i) => (i < 20 ? 'fail' : 'pass')) } });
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
  it('round-trips through the writer and reader', () => {
    const t = trustedEntryTable();
    const back = parseJudgeTrust(JSON.parse(serializeJudgeTrust(t)));
    expect(back.entries[0].status).toBe('trusted');
    expect(back).toEqual(t);
  });
  it('refuses a hand-edited status its metrics do not earn, a stored "stale", and a bar other than the approved one', () => {
    const t = trustedEntryTable();
    const forged = JSON.parse(JSON.stringify(t));
    forged.entries[0] = { ...buildTrustEntry({ judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_family: 'anthropic', calibrated_at: CALIBRATED.toISOString(), items: pairs([['fail', 'fail', 9], ['pass', 'pass', 40]]) }), status: 'trusted', reasons: [] };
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
      'labels[2]: a fail must name a frozen failure_class or other_unclassified (got "made_up")',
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
    expect(() => parseClassJudgeReply('{"verdict":"ok"}')).toThrow(/invalid_verdict/);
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

const CHECK = { kind: 'judge', judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id } as unknown as JudgeCheck;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe('review fix 1: no judge or provider text in a judge error', () => {
  const SECRET = 'Acme Corp contract N0001723D0042';
  it('a malformed or off-schema reply throws a fixed tag, never the judge\'s text', () => {
    for (const reply of [`Sure, ${SECRET} is`, `{"verdict":"${SECRET} looks fine","reason":"x"}`, `{"verdict":{"note":"${SECRET}"}}`, 'null', '[1]']) {
      let err: unknown;
      try { parseClassJudgeReply(reply); } catch (e) { err = e; }
      expect(err, reply).toBeInstanceOf(Error);
      expect((err as Error).message).not.toContain('Acme');
      expect((err as Error).message).not.toContain('N0001723D0042');
      expect(['invalid_json', 'invalid_verdict']).toContain(classifyJudgeError(err));
    }
    expect(classifyJudgeError((() => { try { parseClassJudgeReply('Sure, Acme'); } catch (e) { return e; } })())).toBe('invalid_json');
    expect(classifyJudgeError((() => { try { parseClassJudgeReply('{"verdict":"Acme"}'); } catch (e) { return e; } })())).toBe('invalid_verdict');
  });
  it('classifies every other failure into a fixed tag and keeps only matched digits of an HTTP status', () => {
    expect(classifyJudgeError(new Error(`OpenRouter judge HTTP 400: {"error":"moderation: ${SECRET}"}`))).toBe('http_400');
    expect(classifyJudgeError(new Error('OpenRouter judge HTTP 429: {}'))).toBe('http_429');
    expect(classifyJudgeError(new Error('judge stopped: refusal'))).toBe('judge_stopped:refusal');
    expect(classifyJudgeError(new Error('judge stopped: max_tokens'))).toBe('judge_stopped:max_tokens');
    expect(classifyJudgeError(new Error('judge stopped: ' + SECRET))).toBe('judge_error');
    expect(classifyJudgeError(new Error('OPENROUTER_API_KEY is not set (needed for an OpenRouter judge model)'))).toBe('missing_api_key');
    expect(classifyJudgeError(new TypeError('fetch failed'))).toBe('network_error');
    expect(classifyJudgeError(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))).toBe('network_error');
    expect(classifyJudgeError(new Error(SECRET))).toBe('judge_error');
    expect(classifyJudgeError(SECRET)).toBe('judge_error');
  });
  it('through the real OpenRouter client: a provider error body that echoes the prompt never reaches the tag', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: `blocked: ${SECRET}` } }), { status: 403 })) as typeof fetch;
    const client = openRouterJudgeClient('k', fetchImpl, { dataCollection: 'deny' });
    let err: unknown;
    try { await client.messages.create({ model: JUDGE, max_tokens: 10, system: 's', messages: [] } as never); } catch (e) { err = e; }
    expect((err as Error).message).toContain('HTTP 403'); // the shared client's own message is unchanged
    expect(classifyJudgeError(err)).toBe('http_403');
  });
});

describe('review fix 2: parseJudgeTrust verifies what it reads', () => {
  it('recomputes recall, precision and AC1 from the confusion table: forged metrics are refused', () => {
    const t = trustedEntryTable();
    const m = computeClassMetrics(pairs([['fail', 'pass', 20], ['pass', 'pass', 20]]));
    const forged = clone(t);
    forged.entries[0].metrics = { ...m, fail_recall: 0.95, fail_precision: 0.95, ac1: 0.9 };
    forged.entries[0].status = 'trusted';
    forged.entries[0].reasons = [];
    expect(() => parseJudgeTrust(forged)).toThrow(/metrics\.(raw_agreement|ac1|fail_recall|fail_precision) .* does not match its confusion table/);
    // The reviewer's own example: only the three named metrics forged over an honest all-miss table.
    const only = clone(forged);
    only.entries[0].metrics = { ...m, fail_recall: 0.95 };
    expect(() => parseJudgeTrust(only)).toThrow(/metrics\.fail_recall 0.95 does not match its confusion table \(0\)/);
    const ac1 = clone(forged);
    ac1.entries[0].metrics = { ...m, ac1: 0.9 };
    expect(() => parseJudgeTrust(ac1)).toThrow(/metrics\.ac1 0.9 does not match/);
    const prec = clone(forged);
    prec.entries[0].metrics = { ...m, fail_precision: 0.95 };
    expect(() => parseJudgeTrust(prec)).toThrow(/metrics\.fail_precision 0.95 does not match/);
  });
  it('refuses counts that disagree with the confusion table and non-integer or negative confusion counts', () => {
    const t = trustedEntryTable();
    const a = clone(t); a.entries[0].metrics.n_fail = 25;
    expect(() => parseJudgeTrust(a)).toThrow(/metrics\.n_fail 25 does not match its confusion table \(20\)/);
    const b = clone(t); b.entries[0].metrics.confusion.tp = -1;
    expect(() => parseJudgeTrust(b)).toThrow(/confusion\.tp must be a non-negative integer/);
    const c = clone(t); c.entries[0].metrics.confusion.fp = 1.5;
    expect(() => parseJudgeTrust(c)).toThrow(/confusion\.fp must be a non-negative integer/);
  });
  it('refuses a metric that is not a number or null; a metric that is missing is a clean refusal, not a TypeError', () => {
    const str = clone(trustedEntryTable()) as unknown as { entries: Array<{ metrics: Record<string, unknown> }> };
    str.entries[0].metrics.fail_recall = '0.95';
    expect(() => parseJudgeTrust(str)).toThrow(/metrics\.fail_recall must be a number or null \(got string\)/);
    const missing = clone(trustedEntryTable()) as unknown as { entries: Array<{ metrics: Record<string, unknown> }> };
    delete missing.entries[0].metrics.fail_recall;
    let err: unknown;
    try { parseJudgeTrust(missing); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(TypeError);
    expect((err as Error).message).toMatch(/metrics\.fail_recall must be a number or null/);
  });
  it('compares the bar by value, not by key order; an extra or changed key is refused', () => {
    const t = clone(trustedEntryTable()) as unknown as { bar: Record<string, number> };
    t.bar = Object.fromEntries(Object.entries(CALIBRATION_BAR).reverse());
    expect(() => parseJudgeTrust(t)).not.toThrow();
    const extra = clone(trustedEntryTable()) as unknown as { bar: Record<string, number> };
    extra.bar.extra = 1;
    expect(() => parseJudgeTrust(extra)).toThrow(/approved CALIBRATION_BAR/);
    const missing = clone(trustedEntryTable()) as unknown as { bar: Record<string, number> };
    delete missing.bar.max_age_days;
    expect(() => parseJudgeTrust(missing)).toThrow(/approved CALIBRATION_BAR/);
  });
  it('validates the dataset block like readDatasetMeta and requires human labels', () => {
    const agent = clone(trustedEntryTable());
    agent.dataset.meta.labelled_by.type = 'agent';
    expect(() => parseJudgeTrust(agent)).toThrow(/labelled_by.type is "agent": judges are calibrated against human labels only/);
    const noReason = clone(trustedEntryTable()) as unknown as { dataset: { meta: Record<string, unknown> } };
    delete noReason.dataset.meta.status_reason;
    expect(() => parseJudgeTrust(noReason)).toThrow(/dataset\.status_reason is required/);
    const badStatus = clone(trustedEntryTable()) as unknown as { dataset: { meta: Record<string, unknown> } };
    badStatus.dataset.meta.status = 'golden';
    expect(() => parseJudgeTrust(badStatus)).toThrow(/dataset\.status must be blind, seen or dev/);
    const nLabels = clone(trustedEntryTable()) as unknown as { dataset: Record<string, unknown> };
    nLabels.dataset.n_labels = '40';
    expect(() => parseJudgeTrust(nLabels)).toThrow(/dataset \{ meta, sha256, n_labels \} is required/);
  });
  it('applies the cross-family rule on read: a judge in the answers\' family, an unknown or same-family panel is refused', () => {
    const same = clone(trustedEntryTable());
    same.entries[0].answering_family = 'google';
    expect(() => parseJudgeTrust(same)).toThrow(/same family \(google\) as the answers/);
    const twins = clone(trustedEntryTable());
    twins.judges = [JUDGE, 'google/gemini-4-pro'];
    expect(() => parseJudgeTrust(twins)).toThrow(/judges: judges .* are the same family \(google\)/);
    const stranger = clone(trustedEntryTable());
    stranger.entries[0].judge = 'mistralai/mistral-9';
    expect(() => parseJudgeTrust(stranger)).toThrow(/is not in the table's judges/);
  });
  it('any missing or mistyped field is a clean refusal (an Error, never a TypeError)', () => {
    const base = trustedEntryTable() as unknown as Record<string, unknown>;
    const paths: Array<Array<string | number>> = [];
    const walk = (node: unknown, at: Array<string | number>) => {
      if (node && typeof node === 'object') {
        for (const k of Object.keys(node)) { paths.push([...at, k]); walk((node as Record<string, unknown>)[k], [...at, k]); }
      }
    };
    walk(base, []);
    expect(paths.length).toBeGreaterThan(50);
    const at = (root: unknown, path: Array<string | number>) => path.slice(0, -1).reduce((n, k) => (n as Record<string | number, unknown>)[k], root) as Record<string | number, unknown>;
    for (const path of paths) {
      const last = path[path.length - 1];
      const deleted = clone(base);
      const holder = at(deleted, path);
      if (Array.isArray(holder)) continue;
      delete holder[last];
      let err: unknown;
      try { parseJudgeTrust(deleted, 'f.json'); } catch (e) { err = e; }
      const label = `delete ${path.join('.')}`;
      if (path[0] === 'dataset' && path[1] === 'meta' && path[2] === 'labelled_by' && path[3] === 'note') continue;
      expect(err, label).toBeInstanceOf(Error);
      expect((err as Error).constructor, label).toBe(Error);
      expect((err as Error).message, label).toMatch(/^f\.json: /);
      for (const value of [null, 'x', 5, {}, []]) {
        const mutated = clone(base);
        at(mutated, path)[last] = value;
        try { parseJudgeTrust(mutated, 'f.json'); } catch (e) { expect((e as Error).constructor, `${path.join('.')} = ${JSON.stringify(value)}`).toBe(Error); }
      }
    }
    for (const junk of [null, 'x', 5, [], undefined]) expect(() => parseJudgeTrust(junk)).toThrow(/not an object/);
  });
});

describe('review fix 3: --out containment', () => {
  const root = resolve('/repo/root');
  it('a directory named "..foo" inside the repo is inside; "../foo" and a sibling are not', () => {
    expect(isInsideDir(root, join(root, '..foo'))).toBe(true);
    expect(isInsideDir(root, join(root, '..foo', 'deeper'))).toBe(true);
    expect(isInsideDir(root, join(root, '...'))).toBe(true);
    expect(isInsideDir(root, root)).toBe(true);
    expect(isInsideDir(root, join(root, 'evals', 'calibration'))).toBe(true);
    expect(isInsideDir(root, resolve(root, '..', 'foo'))).toBe(false);
    expect(isInsideDir(root, resolve(root, '..'))).toBe(false);
    expect(isInsideDir(root, '/repo/root-other')).toBe(false);
    expect(isInsideDir(root, '/tmp/out')).toBe(false);
  });
  it('nearestExisting keeps the whole name of the first missing folder, including directly under /', () => {
    expect(nearestExisting('/zz-no-such-top-dir/a/b')).toBe('/zz-no-such-top-dir/a/b');
    expect(nearestExisting('/')).toBe('/');
    const dir = mkdtempSync(join(tmpdir(), 'calib-'));
    try {
      mkdirSync(join(dir, 'real'));
      expect(nearestExisting(join(dir, 'real', 'new', 'x'))).toBe(join(nearestExisting(dir), 'real', 'new', 'x'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('the CLI refuses --out ..foo (a folder inside the repo whose name starts with two dots)', () => {
    const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
    let err: { status?: number; stderr?: Buffer } = {};
    try {
      execFileSync(process.execPath, [tsxCli, '--tsconfig', 'tsconfig.json', 'scripts/eval/calibrate-judges.mts', '--labels', 'no-such.json', '--judges', `${JUDGE},${OTHER}`, '--out', '..foo'], { cwd: process.cwd(), stdio: 'pipe', timeout: 40_000 });
    } catch (e) { err = e as typeof err; }
    expect(err.status).toBe(2);
    expect(String(err.stderr)).toMatch(/inside the repository/);
  });
});

describe('review fix 4: other_unclassified is a valid fail', () => {
  const base: CalibrationLabel = { message_id: 'm1', verdict: 'pass', failure_class: null, answering_model: 'claude-opus-5-5', question: 'q', answer: 'a', evidence: '' };
  it('is accepted on a fail, still refused on a pass, and creates no calibration task', () => {
    const ok = validateCalibrationLabels([{ ...base, verdict: 'fail', failure_class: 'other_unclassified' }], [CLS.id]);
    expect(ok.ok).toBe(true);
    const onPass = validateCalibrationLabels([{ ...base, failure_class: 'other_unclassified' }], [CLS.id]);
    expect(onPass.ok).toBe(false);
    const labels: CalibrationLabel[] = [
      { ...base, message_id: 'a', verdict: 'fail', failure_class: 'other_unclassified' },
      { ...base, message_id: 'b', verdict: 'fail', failure_class: CLS.id },
      { ...base, message_id: 'c' },
    ];
    expect(classCalibrationSet(labels, CLS.id).map((x) => x.label.message_id)).toEqual(['b', 'c']);
  });
});

describe('low notes', () => {
  it('toRegistryTrustTable applies the answering family and the age rule the registry cannot see', () => {
    const t = trustedEntryTable();
    const openai = buildTrustEntry({ judge: JUDGE, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_family: 'openai', calibrated_at: CALIBRATED.toISOString(), items: pairs([['fail', 'pass', 20], ['pass', 'pass', 20]]) });
    t.entries.push(openai);
    expect(openai.status).toBe('untrusted');
    // the raw table says "trusted" for anyone: the registry matches judge + rubric + class only
    expect(judgeTrusted(CHECK, t)).toBe(true);
    expect(judgeTrusted(CHECK, toRegistryTrustTable(t, 'claude-opus-5-5', day(10)))).toBe(true);
    expect(judgeTrusted(CHECK, toRegistryTrustTable(t, 'gpt-6-luna', day(10)))).toBe(false); // that family's entry is untrusted
    expect(judgeTrusted(CHECK, toRegistryTrustTable(t, 'grok-5', day(10)))).toBe(false); // no entry for that family
    expect(toRegistryTrustTable(t, 'claude-opus-5-5', day(10)).entries).toHaveLength(1);
    expect(judgeTrusted(CHECK, toRegistryTrustTable(t, 'claude-opus-5-5', day(61)))).toBe(false); // stale
    expect(toRegistryTrustTable(t, 'claude-opus-5-5', day(61)).entries[0].status).toBe('uncalibrated');
    expect(judgeTrusted(CHECK, toRegistryTrustTable(t, 'claude-opus-5-5', new Date('nope')))).toBe(false);
    expect(toRegistryTrustTable(null, 'claude-opus-5-5', day(1)).entries).toEqual([]);
  });
  it('withAgeApplied marks old, unreadable-date and invalid-clock entries stale and leaves fresh ones as recorded', () => {
    const t = trustedEntryTable();
    expect(withAgeApplied(t, day(60))[0].status).toBe('trusted');
    expect(withAgeApplied(t, day(61))[0].status).toBe('stale');
    expect(withAgeApplied(t, new Date('nope'))[0].status).toBe('stale');
    const bad = clone(t); bad.entries[0].calibrated_at = 'not a date';
    expect(withAgeApplied(bad, day(1))[0].status).toBe('stale');
    expect(t.entries[0].status).toBe('trusted'); // the table itself is not mutated
  });
  it('judgePanelRefusal treats a literal "unknown" (any case) answering model as unknown', () => {
    for (const m of ['unknown', 'Unknown', ' unknown ', '']) expect(judgePanelRefusal([JUDGE, OTHER], ['claude-opus-5-5', m]), JSON.stringify(m)).toMatch(/answering model is unknown/);
    expect(judgePanelRefusal([JUDGE, OTHER], ['claude-opus-5-5'])).toBeNull();
  });
  it('effectiveStatus: an invalid clock is stale, and the reason names the entry for the judge in use', () => {
    const t = trustedEntryTable();
    const second = buildTrustEntry({ judge: OTHER, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_family: 'anthropic', calibrated_at: CALIBRATED.toISOString(), items: pairs([['fail', 'fail', 19], ['fail', 'pass', 1], ['pass', 'pass', 19], ['pass', 'fail', 1]]) });
    t.entries.push(second);
    const use = { judge: OTHER, rubric_sha256: RUBRIC, failure_class: CLS.id, answering_model: 'claude-opus-5-5' };
    expect(effectiveStatus(t, use, day(10)).status).toBe('trusted');
    const changed = effectiveStatus(t, { ...use, rubric_sha256: 'b'.repeat(64) }, day(10));
    expect(changed.status).toBe('stale');
    expect(changed.reason).toMatch(/rubric hash changed/);
    expect(changed.reason).not.toMatch(/judge model/);
    expect(effectiveStatus(t, { ...use, answering_model: 'gpt-6-luna' }, day(10)).reason).toMatch(/answering family anthropic → openai/);
    expect(effectiveStatus(t, { ...use, judge: 'mistralai/mistral-9' }, day(10)).reason).toMatch(/judge model .* → mistralai\/mistral-9/);
    const bad = effectiveStatus(t, use, new Date('nope'));
    expect(bad.status).toBe('stale');
    expect(bad.reason).toMatch(/current time unreadable/);
  });
});
