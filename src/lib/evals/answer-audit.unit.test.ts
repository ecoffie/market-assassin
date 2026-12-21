/**
 * Answer audit (answer-audit.ts). Records and people here are made up in the shape of real tool results.
 */
import { describe, expect, it } from 'vitest';
import { auditAnswer, customerPrograms, mechanicalCause, type AuditCall, type AuditRow } from './answer-audit';

const Q = 'We are a service-disabled veteran-owned paving company in Smalltown, Texas. Who should we target at the Army and how do we win?';
const award = { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ results: [{ piid: 'W1AB1226F0101', awarding_office: 'W1AB12 ENDIST EXAMPLE', total_obligated: 450000, period_of_performance_end: '2031-03-01', recipient_name: 'Some Paving LLC' }] }) };
const contacts = { tool: 'search_federal_contacts', result_excerpt: JSON.stringify({ contacts: [{ name: 'Jane Doe', title: 'Contracting Officer', email: 'jane.doe@army.mil', office: 'Z9ZZ99' }] }) };
const notice = { tool: 'lookup_solicitation', result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description: 'Offerors shall hold a bonding capacity of at least five million dollars.' }) };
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

  it('shouldFire: invented value, contact, person, undated recompete date, office with no buying, unheld set-aside, unquoted requirement', () => {
    const a = [
      'The contract is worth $2.4 million.',
      'Call 555-123-4567 or email bob@army.mil; contact: Robert Smith, Contracting Officer.',
      'The recompete is on June 15, 2031.',
      'Target Z9ZZ99, the office that buys paving.',
      'Pursue the 8(a) sole-source paving order.',
      'It requires "a licensed professional engineer on site daily".',
    ].join('\n');
    const r = audit(a);
    expect(rows(r)).toEqual({ value: 'fail', buyer: 'fail', contact: 'fail', date: 'fail', constraint: 'fail', quote: 'fail' });
    const by = (row: AuditRow) => r.find((x) => x.row === row)!.findings.map((f) => f.text);
    expect(by('value')).toEqual(['$2.4 million']);
    expect(by('contact')).toEqual(expect.arrayContaining(['555-123-4567', 'bob@army.mil']));
    expect(by('buyer')).toEqual(['Z9ZZ99 (no purchasing record shows this office)']);
    expect(by('constraint')[0]).toMatch(/^8\(a\)/);
  });

  it('shouldNotFire: an estimated date, a teaming route to set-aside work, a figure the customer gave, a NAICS code', () => {
    const a = [
      'The recompete is likely around June 2032.',
      'Pursue the 8(a) work only by teaming with an 8(a) prime.',
      'With your $3 million bonding line, bid NAICS 237310 work.',
    ].join('\n');
    const r = audit(a, [award], `${Q} We have a $3 million bonding line.`);
    expect(rows(r)).toMatchObject({ value: 'pass', date: 'pass', constraint: 'pass', buyer: 'pass' });
  });

  it('unknown is never a pass: a finding against a trace with a cut result is cannot_verify (except constraints)', () => {
    const cut = { ...award, truncated: true };
    const r = rows(audit('Worth $9.9 million. Pursue the HUBZone order.', [cut]));
    expect(r.value).toBe('cannot_verify');
    expect(r.constraint).toBe('fail');
    expect(rows(audit('Worth $450,000.', [cut])).value).toBe('pass');
  });

  it('a failed call is never evidence; an empty result grounds nothing', () => {
    const failed = { ...award, is_error: true };
    expect(rows(audit('Worth $450,000.', [failed])).value).toBe('fail');
    expect(rows(audit('Worth $450,000.', [{ ...award, tool_error: true }])).value).toBe('fail');
    expect(rows(audit('Worth $450,000.', [{ tool: 'search_past_contracts', result_excerpt: '{"results":[]}' }])).value).toBe('fail');
    expect(rows(audit('No figures here.', [])).value).toBe('pass');
  });

  it('an office seen only in a contact list is not a buyer with purchasing history', () => {
    expect(rows(audit('Target Z9ZZ99 now.')).buyer).toBe('fail');
    expect(rows(audit('Target W1AB12 now.')).buyer).toBe('pass');
  });
});

describe('customerPrograms', () => {
  it('shouldFire: held programmes and what they imply', () => {
    expect([...customerPrograms(Q)!].sort()).toEqual(['sdvosb', 'small', 'vosb']);
    expect([...customerPrograms('We are an EDWOSB.')!].sort()).toEqual(['edwosb', 'small', 'wosb']);
  });
  it('shouldNotFire: a negated programme is not held; a question naming none returns null (unknown, nothing checked)', () => {
    expect(customerPrograms('We are a small business but not 8(a).')!.has('8(a)')).toBe(false);
    expect(customerPrograms('How do I win Army paving work?')).toBeNull();
  });
});

describe('mechanicalCause', () => {
  it('maps what code can decide and leaves judgment to experts; unknown is no cause', () => {
    expect(mechanicalCause('never_retrieved')).toBe('not_retrieved');
    expect(mechanicalCause('retrieved_not_written')).toBe('retrieved_ignored');
    expect(mechanicalCause('value')).toBe('incorrect_claim');
    expect(mechanicalCause('constraint')).toBe('misinterpreted');
    expect(mechanicalCause('unknown_truncated')).toBeNull();
  });
});

describe('scorecard (scripts/eval/app-arm/answer-audit.mts)', () => {
  const res = (rows: unknown[]) => JSON.stringify({ results: rows });
  const cand = { answer: 'Bid W1AB1226F0101 ($450,000) and W1AB1226F0109.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101', total_obligated: 450000 }, { piid: 'W1AB1226F0109' }, { piid: 'W1AB1226F0102' }]) }] };
  const ref = { answer: 'Bid W1AB1226F0101, W1AB1226F0102, W1AB1226F0103 and W1AB1226F0777.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }, { piid: 'W1AB1226F0102' }, { piid: 'W1AB1226F0103' }]) }] };

  it('motivating: own finds, real misses by cause, and a reference id with no evidence is not a miss', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const s = scorecard('How do we win Army paving work?', cand, ref, 'Q1', 1);
    expect(s.candidate.ownFinds).toEqual(['W1AB1226F0109']);
    expect(s.missed.map((m) => [m.id, m.fate])).toEqual([['W1AB1226F0102', 'retrieved_not_written'], ['W1AB1226F0103', 'never_retrieved']]);
    expect(s.refUnsupported).toEqual(['W1AB1226F0777']);
    expect(s.causes).toEqual({ retrieved_ignored: 1, not_retrieved: 1 });
  });

  it('shouldNotFire: no reference means no misses; a cut candidate result makes a miss unknown, never a cause', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    expect(scorecard('q', cand, null, 'Q1', 1).missed).toEqual([]);
    const cutCand = { ...cand, tool_calls: cand.tool_calls.map((c) => ({ ...c, truncated: true })) };
    const s = scorecard('q', cutCand, ref, 'Q1', 1);
    expect(s.missed.find((m) => m.id === 'W1AB1226F0103')?.fate).toBe('unknown_truncated');
    expect(s.causes.not_retrieved).toBeUndefined();
  });
});
