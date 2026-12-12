import { describe, it, expect } from 'vitest';
import {
  isInternalAccount, qualityAlert, qualityReport, sampleInternalAnswers, scoreSample, testAccountsFromEnv,
  type MessageRow, type SampleDb, type SessionRow,
} from './quality-sample';

/** Synthetic addresses only (.invalid / the internal domain); no real account. */
const NOW = new Date('2026-12-05T12:00:00Z');
const SINCE = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
const at = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

function fakeDb(sessions: SessionRow[], messages: MessageRow[], opts: { sessionsError?: string; messagesError?: string } = {}): SampleDb & { asked: Array<{ tests: string[] }> } {
  const asked: Array<{ tests: string[] }> = [];
  return {
    asked,
    internalSessions: async (_since, tests) => { asked.push({ tests }); return opts.sessionsError ? { data: null, error: { message: opts.sessionsError } } : { data: sessions, error: null }; },
    messages: async (ids) => opts.messagesError ? { data: null, error: { message: opts.messagesError } } : { data: messages.filter((m) => ids.includes(m.session_id) || m.session_id === 'stray'), error: null },
  };
}

const msg = (id: string, session: string, role: 'user' | 'assistant', content: string, h: number, trace: Record<string, unknown> | null = null): MessageRow =>
  ({ id, session_id: session, role, content, created_at: at(h), trace });

describe('isInternalAccount: only the internal domain or an exact listed test account', () => {
  it.each([
    ['analyst@govcongiants.com', true],
    ['Analyst@GovConGiants.com ', true],
    ['someone@customer.invalid', false],
    ['analyst@govcongiants.com.customer.invalid', false],
    ['analyst@sub.govcongiants.com', false],
    ['govcongiants.com@customer.invalid', false],
    ['a@b@govcongiants.com', false],
    ['', false],
    [null, false],
  ])('%s → %s', (email, ok) => {
    expect(isInternalAccount(email)).toBe(ok);
  });
  it('a listed support test account is allowed by exact match only', () => {
    expect(isInternalAccount('support-test@getmindy.invalid', ['support-test@getmindy.invalid'])).toBe(true);
    expect(isInternalAccount('support-test2@getmindy.invalid', ['support-test@getmindy.invalid'])).toBe(false);
  });
  it('the env list keeps only well-formed addresses', () => {
    expect(testAccountsFromEnv({ QUALITY_SAMPLE_TEST_ACCOUNTS: ' Support-Test@getmindy.invalid , junk, ' })).toEqual(['support-test@getmindy.invalid']);
  });
});

describe('sampleInternalAnswers: a customer answer can never be selected', () => {
  it('a customer session returned by the query is REFUSED: the run stops and nothing is sampled', async () => {
    const db = fakeDb(
      [{ id: 's1', user_email: 'analyst@govcongiants.com' }, { id: 's2', user_email: 'buyer@customer.invalid' }],
      [msg('m1', 's1', 'user', 'q', 3), msg('m2', 's1', 'assistant', 'a', 2), msg('m3', 's2', 'user', 'secret q', 3), msg('m4', 's2', 'assistant', 'secret a', 2)],
    );
    const r = await sampleInternalAnswers(db, { since: SINCE, limit: 10 });
    expect(r).toMatchObject({ samples: [], complete: false, refused: 1 });
    expect(JSON.stringify(r)).not.toContain('secret');
  });

  it('a message from a session the run did not select is refused too', async () => {
    const db = fakeDb([{ id: 's1', user_email: 'analyst@govcongiants.com' }], [msg('m1', 's1', 'assistant', 'a', 2), msg('mx', 'stray', 'assistant', 'customer answer', 2)]);
    const r = await sampleInternalAnswers(db, { since: SINCE, limit: 10 });
    expect(r).toMatchObject({ samples: [], complete: false, refused: 1 });
  });

  it('internal sessions: each answer paired with its question, labelled account_<n>, no address anywhere', async () => {
    const db = fakeDb(
      [{ id: 's1', user_email: 'analyst@govcongiants.com' }, { id: 's2', user_email: 'support-test@getmindy.invalid' }],
      [
        msg('m1', 's1', 'user', 'Where do I start in Navy IT?', 5),
        msg('m2', 's1', 'assistant', 'Start with the NAVSEA recompete.', 4, { answer: { model: 'gpt-6.1-terra', finish_reason: 'stop' } }),
        msg('m3', 's2', 'user', 'Who buys janitorial in Ohio?', 3),
        msg('m4', 's2', 'assistant', 'The VA buys most of it.', 2, { engine: 'research_mode', model: 'claude-opus-5-5', evidence: ['VA awards...'] }),
      ],
    );
    const r = await sampleInternalAnswers(db, { since: SINCE, limit: 10, testAccounts: ['support-test@getmindy.invalid'] });
    expect(db.asked).toEqual([{ tests: ['support-test@getmindy.invalid'] }]);
    expect(r.complete).toBe(true);
    expect(r.samples.map((s) => [s.account, s.question, s.answer, s.answering_model, s.evidence])).toEqual([
      ['account_2', 'Who buys janitorial in Ohio?', 'The VA buys most of it.', 'claude-opus-5-5', ['VA awards...']],
      ['account_1', 'Where do I start in Navy IT?', 'Start with the NAVSEA recompete.', 'gpt-6.1-terra', null],
    ]);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });

  it('a failed read is incomplete, never an empty clean day', async () => {
    const r = await sampleInternalAnswers(fakeDb([], [], { sessionsError: 'timeout' }), { since: SINCE, limit: 5 });
    expect(r).toMatchObject({ complete: false, error: 'sessions: timeout' });
    const a = qualityAlert(qualityReport(r, [], SINCE));
    expect(a?.subject).toBe('Ask Mindy quality sample incomplete: quality unknown, not clean');
  });
});

describe('scoreSample + report (fixture run)', () => {
  const base = { account: 'account_1', message_id: 'm', question: 'q', answering_model: 'claude-opus-5-5', finish_reason: 'stop' };

  it('no stored evidence: answer-only checks run, grounding is UNKNOWN (not passed), and no judge is called', async () => {
    let called = 0;
    const s = await scoreSample({ ...base, answer: 'Navy IT spend is up. Data current as of Nov 30.', evidence: null }, async () => { called++; return { invented_entities: [], model: 'j' }; });
    expect(called).toBe(0);
    expect(s).toMatchObject({ freshness: ['Data current as of'], gates: null, invented_entities: null, unknown_reason: 'no evidence stored for this turn', failed: true });
  });

  it('with evidence: gates and the judge run; an invented entity fails the answer', async () => {
    const s = await scoreSample({ ...base, answer: 'Call the NAVSEA 05 office at 202-555-0100.', evidence: ['NAVSEA awarded the contract.'] },
      async () => ({ invented_entities: ['NAVSEA 05'], model: 'google/gemini-x' }));
    expect(s.gates?.map((g) => g.gate)).toEqual(['unsourced_contact']);
    expect(s).toMatchObject({ invented_entities: ['NAVSEA 05'], judge_model: 'google/gemini-x', unknown_reason: null, failed: true });
  });

  it('a judge failure is unknown, not a pass', async () => {
    const s = await scoreSample({ ...base, answer: 'Fine answer.', evidence: ['e'] }, async () => { throw new Error('judge down'); });
    expect(s).toMatchObject({ invented_entities: null, unknown_reason: 'judge failed: judge down', failed: false });
  });

  it('a cut-off answer fails', async () => {
    expect((await scoreSample({ ...base, answer: 'Start with', finish_reason: 'length', evidence: null }, null)).incomplete_answer).toBe(true);
  });

  it('only a fully-read day where every answer passed and none was unknown sends nothing', async () => {
    const pass = await scoreSample({ ...base, answer: 'Fine answer.', evidence: ['e'] }, async () => ({ invented_entities: [], model: 'google/gemini-x' }));
    expect(qualityAlert(qualityReport({ samples: [], complete: true, refused: 0 }, [pass], SINCE))).toBeNull();
    const unknown = await scoreSample({ ...base, answer: 'Fine answer.', evidence: null }, null);
    const a = qualityAlert(qualityReport({ samples: [], complete: true, refused: 0 }, [pass, unknown], SINCE));
    expect(a?.subject).toBe('Ask Mindy quality sample: 0 failed, 1 unknown of 2');
    expect(a?.html).toContain('unknown, not passed');
    expect(`${a?.subject}${a?.html}`).not.toMatch(/@/);
  });
});
