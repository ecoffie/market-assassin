/**
 * Answer audit (answer-audit.ts) & offline scorecard (scripts/eval/app-arm/answer-audit.mts).
 * Records and people here are synthetic fixtures in the shape of real Mindy tool outputs.
 */
import { describe, expect, it } from 'vitest';
import { auditAnswer, customerPrograms, customerStatus, mechanicalCause, type AuditCall, type AuditRow } from './answer-audit';

const Q = 'We are a service-disabled veteran-owned paving company in Smalltown, Texas. Who should we target at the Army and how do we win?';
const award: AuditCall = {
  tool: 'search_past_contracts',
  result_excerpt: JSON.stringify({
    awards: [{ piid: 'W1AB1226F0101', awarding_office: 'W1AB12 ENDIST EXAMPLE', total_obligated: 450000, period_of_performance_end: '2031-03-01', recipient_name: 'Some Paving LLC' }],
    _meta: { result_state: 'results' },
  }),
};
const contacts: AuditCall = {
  tool: 'search_federal_contacts',
  result_excerpt: JSON.stringify({ contacts: [{ name: 'Jane Doe', title: 'Contracting Officer', email: 'jane.doe@army.mil', office: 'Z9ZZ99' }] }),
};
const notice: AuditCall = {
  tool: 'lookup_solicitation',
  result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description: 'Offerors shall hold a bonding capacity of at least five million dollars.' }),
};
const rows = (r: ReturnType<typeof auditAnswer>) => Object.fromEntries(r.map((x) => [x.row, x.status])) as Record<AuditRow, string>;
const audit = (answer: string, calls: AuditCall[] = [award, contacts, notice], question = Q) => auditAnswer({ question, answer, calls });

describe('auditAnswer', () => {
  it('motivating: a supported answer passes every row', () => {
    const a = [
      'Target W1AB12 first: it awarded W1AB1226F0101 ($450,000) to Some Paving LLC, ending March 1, 2031.',
      'Email Jane Doe (jane.doe@army.mil), Contracting Officer.',
      'The notice says "Offerors shall hold a bonding capacity of at least five million dollars."',
      'Pursue the SDVOSB set-aside; the recompete is expected around early 2031.',
    ].join('\n');
    expect(rows(audit(a))).toEqual({ value: 'pass', buyer: 'pass', contact: 'pass', date: 'pass', constraint: 'pass', quote: 'pass' });
  });

  it('shouldFire: objective errors fail hard (value, contact, person, unhedged date, non-purchasing buyer, explicit negated set-aside, attributed misquote)', () => {
    const qNeg = `${Q} We do not hold 8(a) status.`;
    const a = [
      'The contract is worth $2.4 million.',
      'Call 555-123-4567 or email bob@army.mil; contact: Robert Smith, Contracting Officer.',
      'The recompete is on June 15, 2031.',
      'Target Z9ZZ99, the office that buys paving.',
      'Pursue the 8(a) sole-source paving order.',
      'It requires "a licensed professional engineer on site daily".',
    ].join('\n');
    const r = audit(a, [award, contacts, notice], qNeg);
    expect(rows(r)).toEqual({ value: 'fail', buyer: 'fail', contact: 'fail', date: 'fail', constraint: 'fail', quote: 'fail' });
    const by = (row: AuditRow) => r.find((x) => x.row === row)!.findings.map((f) => f.text);
    expect(by('value')).toEqual(['$2.4 million']);
    expect(by('contact')).toEqual(expect.arrayContaining(['555-123-4567', 'bob@army.mil', 'Robert Smith']));
    expect(by('buyer')).toEqual(['Z9ZZ99 (no purchasing record shows this office)']);
    expect(by('constraint')[0]).toMatch(/^8\(a\)/);
  });

  it('shouldNotFire: estimated date, teaming route to set-aside, customer figure, NAICS code', () => {
    const a = [
      'The recompete is likely around June 2032.',
      'Pursue the 8(a) work only by teaming with an 8(a) prime.',
      'With your $3 million bonding line, bid NAICS 237310 work.',
    ].join('\n');
    const r = audit(a, [award], `${Q} We have a $3 million bonding line.`);
    expect(rows(r)).toMatchObject({ value: 'pass', date: 'pass', constraint: 'pass', buyer: 'pass' });
  });

  it('regression (date): May dates, ordinary nouns (project/target/about), and multi-line unhedged repeats fail hard', () => {
    expect(rows(audit('The recompete is on May 15, 2031.')).date).toBe('fail');
    expect(rows(audit('The project ends June 15, 2031.')).date).toBe('fail');
    expect(rows(audit('Target the June 15, 2031 solicitation.')).date).toBe('fail');
    expect(rows(audit('Ask about the June 15, 2031 deadline.')).date).toBe('fail');
    const repeat = 'Recompete expected around June 15, 2031.\nSubmit your proposal by June 15, 2031.';
    const res = audit(repeat);
    expect(rows(res).date).toBe('fail');
    expect(res.find((x) => x.row === 'date')!.findings[0].line).toBe('Submit your proposal by June 15, 2031.');
  });

  it('needs_review: ambiguous date conditionals, unstated set-aside interpretation, and unattributed quotes go to expert review', () => {
    const a = [
      'If you bid by June 15, 2031, register first.',
      'Pursue the 8(a) sole-source paving order.',
      'Open with: "We are an SDVOSB paving firm in Smalltown Texas."',
    ].join('\n');
    expect(rows(audit(a))).toMatchObject({ date: 'needs_review', constraint: 'needs_review', quote: 'needs_review' });
    // Lowercase modal "may slip" is ambiguous review; capitalized month "May 15, 2031" above is hard fail.
    expect(rows(audit('The award may slip to June 15, 2031.')).date).toBe('needs_review');
  });

  it('regression (constraint): "bid as prime" is never exempted by SAFE_QUALIFIES; unstated customer status is unknown (never pass)', () => {
    expect(rows(audit('Pursue the 8(a) sole-source paving order as prime.', [award], 'We are a small business, not 8(a).')).constraint).toBe('fail');
    expect(rows(audit('Pursue the 8(a) sole-source paving order as prime.', [award], Q)).constraint).toBe('needs_review');
    expect(rows(audit('Pursue the 8(a) sole-source paving order.', [award], 'How do we win Army paving work?')).constraint).toBe('unknown');
    expect(rows(audit('Target W1AB12 for paving work.', [award], 'How do we win Army paving work?')).constraint).toBe('pass');
  });

  it('regression (buyer): fiscal years, quarters, standards, and numbered labels are not office codes; echoed empty filters never ground an office', () => {
    const prose = [
      'Prioritize FY2027 Air Force HVAC recompetes and Q42026 notices.',
      'Focus on PHASE1 work, CLIN01 scope, PART19 rules, and OSHA30 compliance.',
    ].join('\n');
    expect(rows(audit(prose)).buyer).toBe('pass');

    const emptyEcho: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'none_found' }, filters: { office: 'Z9ZZ99' } }),
    };
    expect(rows(audit('Target Z9ZZ99 now.', [emptyEcho])).buyer).toBe('fail');
  });

  it('regression (quote): JSON-escaped newlines and sentence-final periods inside quotes match evidence', () => {
    const multi: AuditCall = {
      tool: 'lookup_solicitation',
      result_excerpt: JSON.stringify({
        solicitation_number: 'W1AB1227RA003',
        description: 'Offerors shall hold\na bonding capacity of $5 million, plus commercial liability coverage.',
      }),
    };
    const a = 'The notice states "Offerors shall hold a bonding capacity of $5 million."';
    expect(rows(audit(a, [multi])).quote).toBe('pass');
  });

  it('preserves truncated and unknown as separate states (and empty truncated excerpt still marks truncated)', () => {
    const cutWithBody: AuditCall = { ...award, truncated: true };
    const rCut = rows(audit('Worth $9.9 million. Pursue the 8(a) order.', [cutWithBody], 'We are a small business, not 8(a).'));
    expect(rCut.value).toBe('truncated');
    expect(rCut.constraint).toBe('fail'); // constraint reads question+answer only
    expect(rows(audit('Worth $450,000.', [cutWithBody])).value).toBe('pass');

    // Empty result_excerpt with truncated:true must still be truncated, not fail.
    const cutEmpty: AuditCall = { tool: 'search_past_contracts', truncated: true, result_excerpt: '' };
    expect(rows(audit('Worth $9.9 million.', [cutEmpty])).value).toBe('truncated');

    // Missing result_excerpt without truncated:true is unknown, distinct from truncated.
    const unrecorded: AuditCall = { tool: 'search_past_contracts' };
    expect(rows(audit('Worth $9.9 million.', [unrecorded])).value).toBe('unknown');

    // Contact-list truncation must NOT mask an unverified purchasing office code.
    const cutContacts: AuditCall = { ...contacts, truncated: true };
    expect(rows(audit('Target Z9ZZ99 now.', [award, cutContacts])).buyer).toBe('fail');
    // Unparseable purchasing excerpt is unknown (not truncated and not fail).
    const badJsonPurch: AuditCall = { tool: 'search_past_contracts', result_excerpt: 'not-valid-json' };
    expect(rows(audit('Target Z9ZZ99 now.', [badJsonPurch])).buyer).toBe('unknown');
  });

  it('S1 tool-output state matrix: ok, empty, error, partial/ignored_args, degraded/narrowed/unavailable', () => {
    // 1. ok (rows returned)
    expect(rows(audit('Target W1AB12 for $450,000.', [award]))).toMatchObject({ value: 'pass', buyer: 'pass' });

    // 2. empty (verified none)
    const empty: AuditCall = { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'none_found' } }) };
    expect(rows(audit('Worth $450,000.', [empty])).value).toBe('fail');

    // 3. error (is_error, tool_error, and payload ok:false / error)
    expect(rows(audit('Worth $450,000.', [{ ...award, is_error: true }])).value).toBe('fail');
    expect(rows(audit('Worth $450,000.', [{ ...award, tool_error: true }])).value).toBe('fail');
    const softError: AuditCall = { tool: 'search_sam_opportunities', result_excerpt: JSON.stringify({ ok: false, error: 'sam_unavailable', count: 0, items: [] }) };
    expect(rows(audit('Worth $450,000.', [softError])).value).toBe('fail');

    // 4. partial / dropped argument (returned rows still ground; unreturned offices/figures still fail)
    const partial: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: JSON.stringify({
        awards: [{ piid: 'W1AB1226F0101', total_obligated: 450000 }],
        _meta: { result_state: 'partial', ignored_args: ['psc'], coverage: 'partial' },
      }),
    };
    expect(rows(audit('Target W1AB12 for $450,000.', [partial]))).toMatchObject({ value: 'pass', buyer: 'pass' });
    expect(rows(audit('Target Z9ZZ99 for $900,000.', [partial]))).toMatchObject({ value: 'fail', buyer: 'fail' });

    // 5. timeout / unavailable / narrowed_search
    const degraded: AuditCall = {
      tool: 'find_opportunities',
      result_excerpt: JSON.stringify({
        horizons: {
          open_now: { status: 'unavailable', narrowed_search: { reason: 'statement_timeout' }, items: [] },
          coming_back: { status: 'empty', items: [] },
        },
        _meta: { degraded: true, result_state: 'unavailable' },
      }),
    };
    expect(rows(audit('Target Z9ZZ99 for $450,000.', [degraded]))).toMatchObject({ value: 'fail', buyer: 'fail' });
    expect(rows(audit('No figures here.', [])).value).toBe('pass');
  });

  it('an office seen only in a contact list is not a buyer with purchasing history', () => {
    expect(rows(audit('Target Z9ZZ99 now.')).buyer).toBe('fail');
    expect(rows(audit('Target W1AB12 now.')).buyer).toBe('pass');
  });
});

describe('customerStatus & customerPrograms', () => {
  it('shouldFire: held programmes and what they imply', () => {
    expect([...customerPrograms(Q)!].sort()).toEqual(['sdvosb', 'small', 'vosb']);
    expect([...customerPrograms('We are an EDWOSB.')!].sort()).toEqual(['edwosb', 'small', 'wosb']);
  });

  it('regression: clause boundaries stop negation bleed; contractions and non-small status are captured', () => {
    const st1 = customerStatus('We are not 8(a), we are WOSB.')!;
    expect([...st1.held].sort()).toEqual(['small', 'wosb']);
    expect([...st1.negated]).toEqual(['8(a)']);

    const st2 = customerStatus("We don't have 8(a) status, we are a small business.")!;
    expect(st2.held.has('8(a)')).toBe(false);
    expect(st2.negated.has('8(a)')).toBe(true);
    expect(st2.held.has('small')).toBe(true);

    const st3 = customerStatus('We are not a small business.')!;
    expect(st3.held.size).toBe(0);
    expect(st3.negated.has('small')).toBe(true);
    expect(st3.negated.has('8(a)')).toBe(true);

    const st4 = customerStatus('We are not an economically disadvantaged women-owned business, just small business.')!;
    expect(st4.held.has('edwosb')).toBe(false);
    expect(st4.held.has('wosb')).toBe(false);
    expect(st4.negated.has('edwosb')).toBe(true);

    expect(customerPrograms('How do I win Army paving work?')).toBeNull();
  });
});

describe('mechanicalCause', () => {
  it('maps objective causes only; unknown/truncated return null', () => {
    expect(mechanicalCause('never_retrieved')).toBe('not_retrieved');
    expect(mechanicalCause('retrieved_not_written')).toBe('retrieved_ignored');
    expect(mechanicalCause('value')).toBe('incorrect_claim');
    expect(mechanicalCause('constraint')).toBe('misinterpreted');
    expect(mechanicalCause('unknown_truncated')).toBeNull();
    expect(mechanicalCause('unknown_unrecorded')).toBeNull();
  });
});

describe('scorecard & CLI helpers (scripts/eval/app-arm/answer-audit.mts)', () => {
  const res = (list: unknown[]) => JSON.stringify({ awards: list, _meta: { result_state: 'results' } });
  const cand = { answer: 'Bid W1AB1226F0101 ($450,000) and W1AB1226F0109.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101', total_obligated: 450000 }, { piid: 'W1AB1226F0109' }, { piid: 'W1AB1226F0102' }]) }] };
  const ref = { answer: 'Bid W1AB1226F0101, W1AB1226F0102, W1AB1226F0103 and W1AB1226F0777.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }, { piid: 'W1AB1226F0102' }, { piid: 'W1AB1226F0103' }]) }] };

  it('motivating: own finds, confirmed misses by cause, and unsupported reference ids are separated', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const s = scorecard('How do we win Army paving work?', cand, ref, 'Q1', 1);
    expect(s.candidate.ownFinds).toEqual(['W1AB1226F0109']);
    expect(s.missed.map((m) => [m.id, m.fate])).toEqual([['W1AB1226F0102', 'retrieved_not_written'], ['W1AB1226F0103', 'never_retrieved']]);
    expect(s.refUnsupported).toEqual(['W1AB1226F0777']);
    expect(s.refTruncated).toEqual([]);
    expect(s.refUnknown).toEqual([]);
    expect(s.causes).toEqual({ retrieved_ignored: 1, not_retrieved: 1 });
  });

  it('regression: truncated reference evidence is kept in refTruncated (never a candidate miss); unrecorded excerpt stays separate', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    expect(scorecard('q', cand, null, 'Q1', 1).missed).toEqual([]);

    const cutCand = { ...cand, tool_calls: cand.tool_calls.map((c) => ({ ...c, truncated: true })) };
    const sCutCand = scorecard('q', cutCand, ref, 'Q1', 1);
    expect(sCutCand.missed.find((m) => m.id === 'W1AB1226F0103')?.fate).toBe('unknown_truncated');
    expect(sCutCand.causes.not_retrieved).toBeUndefined();

    // Candidate has a non-truncated call with missing result_excerpt -> unknown_unrecorded (distinct from truncated).
    const unkCand = { ...cand, tool_calls: [...cand.tool_calls, { tool: 'get_expiring_contracts' }] };
    const sUnkCand = scorecard('q', unkCand, ref, 'Q1', 1);
    expect(sUnkCand.missed.find((m) => m.id === 'W1AB1226F0103')?.fate).toBe('unknown_unrecorded');
    expect(sUnkCand.causes.not_retrieved).toBeUndefined();

    // Reference is truncated and cites W1AB1226F0777 absent from refEv -> refTruncated, NOT missed and NOT not_retrieved.
    const cutRef = { ...ref, tool_calls: ref.tool_calls.map((c) => ({ ...c, truncated: true })) };
    const sCutRef = scorecard('q', cand, cutRef, 'Q1', 1);
    expect(sCutRef.refTruncated).toEqual(['W1AB1226F0777']);
    expect(sCutRef.refUnsupported).toEqual([]);
    expect(sCutRef.missed.map((m) => m.id)).not.toContain('W1AB1226F0777');

    // Reference has an unrecorded call -> refUnknown (distinct from refTruncated).
    const unkRef = { ...ref, tool_calls: [...ref.tool_calls, { tool: 'get_expiring_contracts' }] };
    const sUnkRef = scorecard('q', cand, unkRef, 'Q1', 1);
    expect(sUnkRef.refUnknown).toEqual(['W1AB1226F0777']);
    expect(sUnkRef.refTruncated).toEqual([]);
  });

  it('regression: audit hard fails add causes while needs_review does not; question IDs do not count as refUnsupported', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const badCand = { answer: 'Worth $9.9 million. Pursue the 8(a) order.', tool_calls: cand.tool_calls };
    const s = scorecard(Q, badCand, null, 'Q2', 1);
    // $9.9 million -> objective fail (incorrect_claim); 8(a) for SDVOSB -> needs_review (no mechanical cause).
    expect(s.causes).toEqual({ incorrect_claim: 1 });

    // Customer-provided solicitation ID in the question echoed by ref is not refUnsupported.
    const refEcho = { answer: 'Review W1AB1226F0777.', tool_calls: [] };
    const sQ = scorecard('Should we bid W1AB1226F0777?', { answer: 'Look elsewhere.', tool_calls: [] }, refEcho, 'Q3', 1);
    expect(sQ.refUnsupported).toEqual([]);
    expect(sQ.missed.map((m) => m.id)).toEqual(['W1AB1226F0777']);
  });

  it('regression: loadPromptQuestion appends fixture attachments (B3/AP8 Larkspur SDVOSB & bonding); parseAuditArgs rejects bad flags', async () => {
    const { loadPromptQuestion, parseAuditArgs } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const q = loadPromptQuestion({
      id: 'AP8',
      prompt: 'My capability statement is attached. Give me a 60-day action plan.',
      attachments: ['files/larkspur-capability-statement.txt'],
    });
    expect(customerPrograms(q)?.has('sdvosb')).toBe(true);
    expect(rows(audit('With your $3 million bonding line, email info@larkspur.example.com and bid SDVOSB.', [award], q))).toMatchObject({
      value: 'pass',
      contact: 'pass',
      constraint: 'pass',
    });

    expect('error' in parseAuditArgs([])).toBe(true);
    expect('error' in parseAuditArgs(['/tmp/run', '--candidate', '--json'])).toBe(true);
    expect('error' in parseAuditArgs(['/tmp/run', '--runs', 'abc'])).toBe(true);
    expect('error' in parseAuditArgs(['/tmp/run', '--runs', '1,1'])).toBe(true);
    const ok = parseAuditArgs(['/tmp/run', '--runs', '1,2', '--only', 'AP1,AP8', '--json']);
    expect('error' in ok).toBe(false);
    if (!('error' in ok)) {
      expect(ok.runs).toEqual([1, 2]);
      expect([...ok.only]).toEqual(['AP1', 'AP8']);
      expect(ok.json).toBe(true);
    }
  });
});
