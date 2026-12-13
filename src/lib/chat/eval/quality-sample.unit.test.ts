import { describe, it, expect } from 'vitest';
import { judgeRubricSha256 } from './benchmark-judge';
import { evidenceTruncated, persistableUnknownReason, persistQualitySample, qualityAlert, qualityReport, qualitySampleRow, sampleEvidenceAnswers, scoreSample, withPersistence, type MessageRow, type SampleDb, type SessionRow } from './quality-sample';
import { BUSINESS_INFO_TOOLS, type PlanResolver } from '@/lib/chat/evidence-policy';

/** Synthetic addresses only (.invalid / the internal domain); no real account. */
const NOW = new Date('2026-12-05T12:00:00Z');
const SINCE = new Date(NOW.getTime() - 24 * 3600_000);
const at = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const EV = { evidence: ['find_opportunities: {"items":[]}'], evidence_basis: 'free_plan', tool_executions: [{ tool: 'find_opportunities', status: 'success' }] };

const ans = (id: string, session: string, h: number, trace: Record<string, unknown> | null = { ...EV, answer: { model: 'claude-opus-5-5', finish_reason: 'stop' } }, content = `answer ${id}`): MessageRow =>
  ({ id, session_id: session, role: 'assistant', content, created_at: at(h), trace });
const q = (id: string, session: string, h: number, content: string): MessageRow => ({ id, session_id: session, role: 'user', content, created_at: at(h), trace: null });

function fakeDb(answers: MessageRow[], sessions: SessionRow[], questions: MessageRow[] = [], err: Partial<Record<'answers' | 'sessions' | 'questions', string>> = {}): SampleDb {
  const r = <T,>(k: 'answers' | 'sessions' | 'questions', data: T[]) => (err[k] ? { data: null, error: { message: err[k]! } } : { data, error: null });
  return { evidenceAnswers: async () => r('answers', answers), sessions: async () => r('sessions', sessions), questions: async () => r('questions', questions) };
}
const plans = (m: Record<string, 'free' | 'paid' | 'unknown'>): PlanResolver => async (e) => m[e] ?? 'unknown';

describe('sampleEvidenceAnswers: only eligible owners, re-checked now; a paid customer is never selected', () => {
  it('internal, test and free-plan owners are sampled; paid and unknown owners are excluded and never scored', async () => {
    const db = fakeDb(
      [ans('m1', 's1', 2), ans('m2', 's2', 3), ans('m3', 's3', 4), ans('m4', 's4', 5), ans('m5', 's5', 6)],
      [
        { id: 's1', user_email: 'analyst@govcongiants.com' },
        { id: 's2', user_email: 'support-test@getmindy.invalid' },
        { id: 's3', user_email: 'free@customer.invalid' },
        { id: 's4', user_email: 'paid@customer.invalid' },
        { id: 's5', user_email: 'unknown@customer.invalid' },
      ],
      [q('q1', 's1', 2.5, 'Where do I start in Navy IT?')],
    );
    const r = await sampleEvidenceAnswers(db, { since: SINCE, now: NOW, limit: 10, plan: plans({ 'free@customer.invalid': 'free', 'paid@customer.invalid': 'paid' }), env: { QUALITY_SAMPLE_TEST_ACCOUNTS: 'support-test@getmindy.invalid' } });
    expect(r.complete).toBe(true);
    expect(r.samples.map((s) => [s.message_id, s.basis])).toEqual([['m1', 'internal'], ['m2', 'test'], ['m3', 'free_plan']]);
    expect(r.excluded).toEqual({ paid_plan: 1, plan_unknown: 1 });
    expect(r.samples[0]).toMatchObject({ account: 'account_1', question: 'Where do I start in Navy IT?', answering_model: 'claude-opus-5-5', evidence: EV.evidence });
    expect(JSON.stringify(r)).not.toMatch(/@/);
    expect(JSON.stringify(r)).not.toContain('answer m4');
  });

  it('plan change: an owner who was free at the turn but is paid now is excluded at sample time', async () => {
    const db = fakeDb([ans('m1', 's1', 2)], [{ id: 's1', user_email: 'upgraded@customer.invalid' }]);
    const r = await sampleEvidenceAnswers(db, { since: SINCE, now: NOW, limit: 5, plan: plans({ 'upgraded@customer.invalid': 'paid' }) });
    expect(r).toMatchObject({ samples: [], excluded: { paid_plan: 1 } });
  });

  it('a turn whose trace shows a business-information tool is excluded, even with evidence', async () => {
    const vault = ans('m1', 's1', 2, { ...EV, tool_executions: [{ tool: 'find_opportunities' }, { tool: 'search_my_vault' }] });
    const r = await sampleEvidenceAnswers(fakeDb([vault], [{ id: 's1', user_email: 'analyst@govcongiants.com' }]), { since: SINCE, now: NOW, limit: 5 });
    expect(r).toMatchObject({ samples: [], excluded: { business_info: 1 } });
  });

  it.each(Object.values(BUSINESS_INFO_TOOLS).flat().map((t) => [t]))('sample time: a stored turn whose trace shows %s is excluded', async (tool) => {
    const a = ans('m1', 's1', 2, { ...EV, tool_executions: [{ tool: 'find_opportunities' }, { tool }] });
    const r = await sampleEvidenceAnswers(fakeDb([a], [{ id: 's1', user_email: 'analyst@govcongiants.com' }]), { since: SINCE, now: NOW, limit: 5 });
    expect(r).toMatchObject({ samples: [], excluded: { business_info: 1 } });
  });

  it('fails closed on a malformed created_at and on a conversation that read private documents', async () => {
    const bad = { ...ans('m1', 's1', 2), created_at: 'not-a-date' };
    const priv = ans('m2', 's1', 3, { ...EV, private_docs_read: true });
    const r = await sampleEvidenceAnswers(fakeDb([bad, priv], [{ id: 's1', user_email: 'analyst@govcongiants.com' }]), { since: SINCE, now: NOW, limit: 5 });
    expect(r).toMatchObject({ samples: [], excluded: { older_than_retention: 1, business_info: 1 } });
  });

  it('evidence older than 30 days is never read, whatever window is asked for', async () => {
    const old = ans('m1', 's1', 24 * 31);
    const r = await sampleEvidenceAnswers(fakeDb([old], [{ id: 's1', user_email: 'analyst@govcongiants.com' }]), { since: new Date(NOW.getTime() - 60 * 86_400_000), now: NOW, limit: 5 });
    expect(r).toMatchObject({ samples: [], excluded: { older_than_retention: 1 } });
  });

  it('a row without evidence is not a sample', async () => {
    const r = await sampleEvidenceAnswers(fakeDb([ans('m1', 's1', 2, { answer: { model: 'x' } })], [{ id: 's1', user_email: 'analyst@govcongiants.com' }]), { since: SINCE, now: NOW, limit: 5 });
    expect(r).toMatchObject({ samples: [], excluded: { no_evidence: 1 } });
  });

  it('a question from a session the run did not keep is never used', async () => {
    const db = fakeDb([ans('m1', 's1', 2)], [{ id: 's1', user_email: 'analyst@govcongiants.com' }], [q('qx', 's9', 2.5, 'customer question')]);
    const r = await sampleEvidenceAnswers(db, { since: SINCE, now: NOW, limit: 5 });
    expect(r.samples[0].question).toBe('');
  });

  it.each(['answers', 'sessions', 'questions'] as const)('a failed %s read is incomplete, never an empty clean day', async (k) => {
    const db = fakeDb([ans('m1', 's1', 2)], [{ id: 's1', user_email: 'analyst@govcongiants.com' }], [], { [k]: 'timeout' });
    const r = await sampleEvidenceAnswers(db, { since: SINCE, now: NOW, limit: 5 });
    expect(r).toMatchObject({ complete: false, error: `${k}: timeout` });
    expect(qualityAlert(qualityReport(r, [], SINCE))?.subject).toBe('Ask Mindy quality sample incomplete: quality unknown, not clean');
  });
});

describe('scoreSample + report (fixture run)', () => {
  const base = { account: 'account_1', basis: 'internal', message_id: 'm', question: 'q', answering_model: 'claude-opus-5-5', finish_reason: 'stop' };

  it('with evidence: gates and the judge run; an invented entity fails the answer', async () => {
    const s = await scoreSample({ ...base, answer: 'Call the NAVSEA 05 office at 202-555-0100.', evidence: ['NAVSEA awarded the contract.'] },
      async () => ({ invented_entities: ['NAVSEA 05'], model: 'google/gemini-x' }));
    expect(s.gates?.map((g) => g.gate)).toEqual(['unsourced_contact']);
    expect(s).toMatchObject({ invented_entities: ['NAVSEA 05'], judge_model: 'google/gemini-x', unknown_reason: null, failed: true });
  });

  it('answer-only checks run; a judge failure is unknown, not a pass', async () => {
    const s = await scoreSample({ ...base, answer: 'Data current as of Nov 30.', evidence: ['e'] }, async () => { throw new Error('judge down'); });
    expect(s).toMatchObject({ freshness: ['Data current as of'], invented_entities: null, unknown_reason: 'judge failed', failed: true });
  });

  it('a cut-off answer fails', async () => {
    expect((await scoreSample({ ...base, answer: 'Start with', finish_reason: 'length', evidence: ['e'] }, null)).incomplete_answer).toBe(true);
  });

  it('only a fully-read day where every answer passed and none was unknown sends nothing; excluded rows are reported, never scored', async () => {
    const pass = await scoreSample({ ...base, answer: 'Fine answer.', evidence: ['e'] }, async () => ({ invented_entities: [], model: 'google/gemini-x' }));
    expect(qualityAlert(qualityReport({ samples: [], complete: true, excluded: {} }, [pass], SINCE))).toBeNull();
    const unknown = await scoreSample({ ...base, answer: 'Fine answer.', evidence: ['e'] }, null);
    const a = qualityAlert(qualityReport({ samples: [], complete: true, excluded: { paid_plan: 2 } }, [pass, unknown], SINCE));
    expect(a?.subject).toBe('Ask Mindy quality sample: 0 failed, 1 unknown of 2');
    expect(a?.html).toContain('Excluded, never scored: paid_plan 2');
    expect(`${a?.subject}${a?.html}`).not.toMatch(/@/);
  });
});

describe('cut evidence is flagged as truncated and never read as complete', () => {
  const base = { account: 'account_1', basis: 'free_plan', message_id: 'm', question: 'q', answering_model: 'claude-opus-5-5', finish_reason: 'stop' };
  const CUT = [`find_opportunities: ${'x'.repeat(50)}… [cut]`];

  it('the [cut] marker or more results than the cap mark the evidence truncated', () => {
    expect(evidenceTruncated(CUT)).toBe(true);
    expect(evidenceTruncated(['a', 'b'], 13)).toBe(true);
    expect(evidenceTruncated(['a', 'b'], 12)).toBe(false);
    expect(evidenceTruncated(null, 20)).toBe(false);
  });

  it('an invented entity or unsourced contact on cut evidence is unknown, not a hard fail', async () => {
    const s = await scoreSample({ ...base, answer: 'Call the NAVSEA 05 office at 202-555-0100.', evidence: CUT },
      async () => ({ invented_entities: ['NAVSEA 05'], model: 'google/gemini-x' }));
    expect(s).toMatchObject({ evidence_truncated: true, failed: false, invented_entities: ['NAVSEA 05'] });
    expect(s.gates?.map((g) => g.gate)).toEqual(['unsourced_contact']);
    expect(s.unknown_reason).toMatch(/^evidence truncated: 2 /);
    const r = qualityReport({ samples: [], complete: true, excluded: {} }, [s], SINCE);
    expect(r).toMatchObject({ failed: 0, unknown: 1, truncated: 1 });
    expect(qualityAlert(r)?.html).toContain('evidence truncated 1');
  });

  it('answer-only checks still fail a truncated sample', async () => {
    const s = await scoreSample({ ...base, answer: 'Start with', finish_reason: 'length', evidence: CUT }, null);
    expect(s).toMatchObject({ evidence_truncated: true, failed: true });
  });

  it('sampling reads the result count from the trace: more than 12 tool results is truncated', async () => {
    const tools = Array.from({ length: 13 }, () => ({ tool: 'find_opportunities', status: 'success' }));
    const read = await sampleEvidenceAnswers(fakeDb([ans('a1', 's1', 2, { ...EV, tool_executions: tools })], [{ id: 's1', user_email: 'free@customer.invalid' }]),
      { since: SINCE, now: NOW, limit: 5, plan: plans({ 'free@customer.invalid': 'free' }) });
    expect(read.samples[0]?.tool_result_count).toBe(13);
    expect((await scoreSample(read.samples[0], null)).evidence_truncated).toBe(true);
  });
});

describe('persisted verdict rows', () => {
  const base = { account: 'account_3', basis: 'free_plan', message_id: 'msg-1', answering_model: 'claude-opus-5-5', finish_reason: 'stop' };

  it('carries exactly these keys: no email, question, answer, evidence or finding text', async () => {
    const question = 'QUESTION TEXT owner@customer.invalid';
    const answer = 'Data current as of Nov 30. Email buyer@agency.invalid about it.';
    const score = await scoreSample({ ...base, question, answer, evidence: ['EVIDENCE TEXT only here'] }, async () => { throw new Error('upstream said: EVIDENCE TEXT'); });
    const row = qualitySampleRow('run-1', NOW.toISOString(), { account: 'account_3', basis: 'free_plan' }, score);
    expect(Object.keys(row).sort()).toEqual([
      'account_label', 'answering_model', 'deterministic_flags', 'evidence_basis', 'evidence_result_count', 'evidence_truncated',
      'failed', 'incomplete_answer', 'invented_entities_count', 'judge_model', 'judge_rubric_hash', 'message_id', 'run_id',
      'sampled_at', 'unknown_reason',
    ]);
    expect(row).toMatchObject({ message_id: 'msg-1', account_label: 'account_3', failed: true, invented_entities_count: null, unknown_reason: 'judge failed' });
    expect(row.deterministic_flags).toEqual({ freshness_date: 1, unsourced_contact: 1 });
    const json = JSON.stringify(row);
    for (const leak of ['@', 'QUESTION', 'Data current', 'EVIDENCE', 'buyer']) expect(json).not.toContain(leak);
  });

  it('a judge error with a ";" and an address never reaches unknown_reason, the row or the alert', async () => {
    const raw = 'OpenRouter 400; prompt echoed owner@customer.invalid and the ANSWER TEXT';
    const score = await scoreSample({ ...base, question: 'q', answer: 'Fine answer.', evidence: ['e'] }, async () => { throw new Error(raw); });
    expect(score.unknown_reason).toBe('judge failed');
    const row = qualitySampleRow('run-1', NOW.toISOString(), base, score);
    expect(row.unknown_reason).toBe('judge failed');
    const alert = qualityAlert(withPersistence(qualityReport({ samples: [], complete: true, excluded: {} }, [score], NOW), { written: 1, error: null }));
    for (const text of [JSON.stringify(row), JSON.stringify(score), alert?.html ?? '']) for (const leak of ['@', 'owner@', 'customer.invalid', 'echoed', 'ANSWER TEXT', 'OpenRouter']) expect(text).not.toContain(leak);
  });

  it('the persisted unknown_reason keeps only fixed categories, whatever text arrives', () => {
    expect(persistableUnknownReason(null)).toBeNull();
    expect(persistableUnknownReason('judge failed; evidence truncated: 2 not-in-evidence finding(s) cannot be confirmed against cut evidence'))
      .toBe('judge failed; evidence truncated: 2 not-in-evidence finding(s) cannot be confirmed against cut evidence');
    expect(persistableUnknownReason('judge failed: 400; echoed owner@customer.invalid')).toBe('unclassified');
    expect(persistableUnknownReason('judge failed; leaked owner@customer.invalid')).toBe('judge failed');
  });

  it('judge_rubric_hash is the judge rubric hash when a judge ran, null when it did not', async () => {
    const ran = await scoreSample({ ...base, question: 'q', answer: 'Fine answer.', evidence: ['e'] }, async () => ({ invented_entities: [], model: 'google/gemini-x' }));
    expect(qualitySampleRow('r', NOW.toISOString(), base, ran).judge_rubric_hash).toBe(judgeRubricSha256());
    const failed = await scoreSample({ ...base, question: 'q', answer: 'Fine answer.', evidence: ['e'] }, async () => { throw new Error('x'); });
    expect(qualitySampleRow('r', NOW.toISOString(), base, failed).judge_rubric_hash).toBeNull();
  });

  it('a write error is returned, and makes the report incomplete with an alert', async () => {
    const score = await scoreSample({ ...base, question: 'q', answer: 'Fine answer.', evidence: ['e'] }, async () => ({ invented_entities: [], model: 'google/gemini-x' }));
    const rows = [qualitySampleRow('run-1', NOW.toISOString(), base, score)];
    const p = await persistQualitySample({ upsert: async () => ({ error: { message: 'permission denied' } }) }, rows);
    expect(p).toEqual({ written: 0, error: 'permission denied' });
    const clean = qualityReport({ samples: [], complete: true, excluded: {} }, [score], SINCE);
    expect(qualityAlert(clean)).toBeNull();
    const r = withPersistence(clean, p);
    expect(r).toMatchObject({ complete: false, persisted: 0, write_error: 'permission denied' });
    expect(qualityAlert(r)?.subject).toBe('Ask Mindy quality sample incomplete: verdicts not stored');
    expect(await persistQualitySample({ upsert: async () => { throw new Error('socket hang up'); } }, rows)).toEqual({ written: 0, error: 'socket hang up' });
    expect(withPersistence(clean, await persistQualitySample({ upsert: async () => ({ error: null }) }, rows))).toMatchObject({ complete: true, persisted: 1 });
  });
});
