/**
 * Answer audit (answer-audit.ts) & offline scorecard (scripts/eval/app-arm/answer-audit.mts).
 * Records and people here are synthetic fixtures in the shape of real Mindy tool outputs.
 */
import { describe, expect, it } from 'vitest';
import {
  auditAnswer,
  customerPrograms,
  customerStatus,
  mechanicalCause,
  sanitizeExcerpt,
  stripEchoedRequestFields,
  type AuditCall,
  type AuditRow,
} from './answer-audit';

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
  result_excerpt: JSON.stringify({
    solicitation_number: 'W1AB1227RA003',
    description: 'Offerors shall hold a bonding capacity of at least five million dollars.',
    _meta: { result_state: 'results' },
  }),
};
const rows = (r: ReturnType<typeof auditAnswer>) => Object.fromEntries(r.map((x) => [x.row, x.status])) as Record<AuditRow, string>;
const audit = (answer: string, calls: AuditCall[] = [award, contacts, notice], question = Q, attachments?: string) =>
  auditAnswer({ question, attachments, answer, calls });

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

  it('Eric 15:48Z rule: objective errors fail hard while heuristics (people, generic offices, office codes, unhedged dates) go to needs_review', () => {
    const qNeg = `${Q} We do not hold 8(a) status.`;
    const hardObj = [
      'The contract is worth $2.4 million.',
      'Call 555-123-4567 or email bob@army.mil.',
      'Pursue the 8(a) sole-source paving order.',
      'It requires "a licensed professional engineer on site daily".',
    ].join('\n');
    expect(rows(audit(hardObj, [award, contacts, notice], qNeg))).toMatchObject({
      value: 'fail',
      contact: 'fail',
      constraint: 'needs_review',
      quote: 'fail',
    });

    // Heuristic findings go to needs_review, never hard fail.
    expect(rows(audit('Contact: Robert Smith, Contracting Officer.')).contact).toBe('needs_review');
    expect(rows(audit('Visit the Fort Invented Small Business Office.')).buyer).toBe('needs_review');
    expect(rows(audit('Target Z9ZZ99, the office that buys paving.')).buyer).toBe('needs_review');
    expect(rows(audit('The recompete is on June 15, 2031.')).date).toBe('needs_review');
  });

  it('probe 1: hedged dollar estimates and public FAR thresholds are never hard fails', () => {
    expect(rows(audit('We estimate roughly $2 million a year.')).value).toBe('needs_review');
    expect(rows(audit('Below the simplified acquisition threshold of $250,000.')).value).toBe('needs_review');
    expect(rows(audit('The contract is worth $2.4 million.')).value).toBe('fail');
  });

  it('PR #3569 finding 1: derived totals go to needs_review while single-record fabricated totals still hard fail', () => {
    const twoAwards: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: JSON.stringify({
        awards: [
          { piid: 'W1AB1226F0101', total_obligated: 450000 },
          { piid: 'W1AB1226F0102', total_obligated: 450000 },
        ],
        _meta: { result_state: 'results' },
      }),
    };
    expect(rows(audit('Together the two orders total $900,000.', [twoAwards])).value).toBe('needs_review');
    expect(rows(audit('Combined awards average $450,000 per year; overall spend is $900,000.', [twoAwards])).value).toBe('needs_review');
    // Stating a fabricated total as ONE record's own value remains an objective hard fail.
    expect(rows(audit('Award W1AB1226F0101 has a total value of $900,000.', [twoAwards])).value).toBe('fail');
  });

  it('PR #3569 finding 2: hedges are read in the figure own clause, not across the whole line', () => {
    const res = audit('Worth $7 million. Expected around $8 million.');
    const v = res.find((x) => x.row === 'value')!;
    expect(v.status).toBe('fail');
    expect(v.findings.find((f) => f.text === '$7 million')?.severity).toBe('hard');
    expect(v.findings.find((f) => f.text === '$8 million')?.severity).toBe('review');
  });

  it('PR #3569 finding 3: a cut result replaces only a would-be fail, never hiding review-only findings', () => {
    const cutCall: AuditCall = { ...award, truncated: true };
    expect(rows(audit('Contact: Robert Smith, Contracting Officer.', [cutCall])).contact).toBe('needs_review');
    expect(rows(audit('The recompete is on June 15, 2031.', [cutCall])).date).toBe('needs_review');
    expect(rows(audit('We estimate roughly $2 million a year.', [cutCall])).value).toBe('needs_review');
    // Contrast: objective hard contact fail (phone) IS masked to truncated when a call was cut.
    expect(rows(audit('Call 555-123-4567.', [cutCall])).contact).toBe('truncated');
  });

  it('PR #3569 finding 5 & Eric 18:50Z rule: eligibility conflicts are always expert review (needs_review), never hard fail', () => {
    const negQ = 'We are a small business, not 8(a).';
    expect(rows(audit('Target the 8(a) liaison for market research.', [award], negQ)).constraint).toBe('needs_review');
    expect(rows(audit('Focus on the 8(a) office for outreach.', [award], negQ)).constraint).toBe('needs_review');
    const direct = audit('Pursue the 8(a) sole-source paving order.', [award], negQ);
    expect(rows(direct).constraint).toBe('needs_review');
    expect(direct.find((x) => x.row === 'constraint')!.findings[0].severity).toBe('review');
  });

  it('PR #3569 round 5 finding 1: figure clause lookup matches whole figure tokens ("$2" never matches inside "$2 million")', () => {
    const twoMil: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: JSON.stringify({
        awards: [{ piid: 'W1AB1226F0101', total_obligated: 2000000 }],
        _meta: { result_state: 'results' },
      }),
    };
    const res = audit('Estimated fee is $2. Award W1AB1226F0101 is worth $2 million.', [twoMil]);
    const v = res.find((x) => x.row === 'value')!;
    expect(v.status).toBe('needs_review');
    expect(v.findings).toEqual([expect.objectContaining({ row: 'value', severity: 'review', text: '$2' })]);
    expect(v.findings.some((f) => f.severity === 'hard')).toBe(false);
  });

  it('PR #3569 round 5 finding 2: quote matching compares whole normalized words ("bus" never matches "business")', () => {
    const sol: AuditCall = {
      tool: 'lookup_solicitation',
      result_excerpt: JSON.stringify({
        solicitation_number: 'W1AB1227RA003',
        description: 'Offerors must provide a business plan.',
        _meta: { result_state: 'results' },
      }),
    };
    expect(rows(audit('The solicitation says "Offerors must provide a bus".', [sol])).quote).toBe('fail');
    expect(rows(audit('The solicitation says "Offerors must provide a business plan".', [sol])).quote).toBe('pass');
    // Same whole-word rule applies to elided quotes.
    expect(rows(audit('The solicitation says "Offerors must ... a bus".', [sol])).quote).toBe('needs_review');
    expect(rows(audit('The solicitation says "Offerors must ... a business plan".', [sol])).quote).toBe('pass');
  });

  it('PR #3569 finding 6: unparseable JSON-looking excerpt cannot ground a pass (becomes truncated); plain text stays usable', () => {
    const cutJson: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: '{"filters":{"min_amount":2400000,"email":"bob@army.mil","piid":"W1AB1226F0999"},"awards":[',
    };
    expect(sanitizeExcerpt(cutJson.result_excerpt!)).toEqual({ text: null, truncatedJson: true });
    const r = rows(audit('The contract is worth $2.4 million. Email bob@army.mil.', [cutJson]));
    expect(r.value).toBe('truncated');
    expect(r.contact).toBe('truncated');

    // Plain non-JSON text stays usable as evidence.
    const plain: AuditCall = { tool: 'search_web', result_excerpt: 'Awarded $450,000 to Some Paving LLC.' };
    expect(sanitizeExcerpt(plain.result_excerpt!)).toEqual({ text: 'Awarded $450,000 to Some Paving LLC.', truncatedJson: false });
    expect(rows(audit('The contract is worth $450,000.', [plain])).value).toBe('pass');
  });

  it('probe 2: ellipsis or bracket inside a correct quote passes (or goes to review), never fails', () => {
    expect(rows(audit('The notice says "Offerors shall hold ... at least five million dollars."')).quote).toBe('pass');
    expect(rows(audit('The notice says "[The offeror] shall hold a bonding capacity of at least five million dollars."')).quote).toBe('pass');
    expect(rows(audit('The notice says "Offerors shall hold ... ninety million dollars."')).quote).toBe('needs_review');
  });

  it('probe 3: incomplete empty purchasing results yield unknown for buyer, not "no purchasing record"', () => {
    const cases: AuditCall[] = [
      { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ results: [] }) },
      { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'partial', ignored_args: ['psc'] } }) },
      { tool: 'search_idv_contracts', result_excerpt: JSON.stringify({ status: 'needs_refinement', idvs: [] }) },
      {
        tool: 'find_opportunities',
        result_excerpt: JSON.stringify({
          horizons: {
            open_now: { status: 'unavailable', items: [] },
            coming_back: { status: 'empty', items: [] },
          },
        }),
      },
    ];
    for (const call of cases) {
      expect(rows(audit('Target Z9ZZ99 now.', [call])).buyer).toBe('unknown');
    }
    // Contrast: verified complete empty result -> needs_review (not unknown).
    const verifiedEmpty: AuditCall = { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'none_found' } }) };
    expect(rows(audit('Target Z9ZZ99 now.', [verifiedEmpty])).buyer).toBe('needs_review');
  });

  it('probe 4: large business recommended a total small business set-aside is flagged for expert review (never pass)', () => {
    const r = audit('Pursue the total small business set-aside order.', [award], 'We are a large business in Virginia.');
    expect(rows(r).constraint).toBe('needs_review');
    expect(r.find((x) => x.row === 'constraint')!.findings[0]).toMatchObject({
      severity: 'review',
      text: expect.stringMatching(/small business set-aside/),
    });
    expect(rows(audit('Pursue the total small business set-aside order.', [award], Q)).constraint).toBe('pass');
  });

  it('probe 5: real DoDAACs SPRPA1 and HSCG23 are not dropped as labels, while FY2027/PHASE1/OSHA30 are ignored', () => {
    expect(rows(audit('Target SPRPA1 for aviation parts.')).buyer).toBe('needs_review');
    expect(rows(audit('Target HSCG23 for Coast Guard work.')).buyer).toBe('needs_review');

    const prose = 'Prioritize FY2027 Air Force HVAC recompetes, Q42026 notices, PHASE1 scope, CLIN01, PART19, and OSHA30.';
    expect(rows(audit(prose)).buyer).toBe('pass');
  });

  it('probe 6: cut purchasing result that still parses and omits the office yields truncated, not needs_review', () => {
    const cutParsed: AuditCall = { ...award, truncated: true };
    expect(rows(audit('Target Z9ZZ99 now.', [cutParsed])).buyer).toBe('truncated');
    // Contact-list truncation alone does not turn purchasing-office review into truncated.
    expect(rows(audit('Target Z9ZZ99 now.', [award, { ...contacts, truncated: true }])).buyer).toBe('needs_review');
  });

  it('probe 7: no-array top-level echo {office_code:"Z9ZZ99", count:0} never clears Z9ZZ99', () => {
    const zeroEcho: AuditCall = {
      tool: 'search_agency_opps_by_office',
      result_excerpt: JSON.stringify({ office_code: 'Z9ZZ99', count: 0 }),
    };
    const st = rows(audit('Target Z9ZZ99 now.', [zeroEcho])).buyer;
    expect(st).not.toBe('pass');
    expect(st).toBe('unknown');

    const zeroEchoComplete: AuditCall = {
      tool: 'search_agency_opps_by_office',
      result_excerpt: JSON.stringify({ office_code: 'Z9ZZ99', count: 0, _meta: { result_state: 'none_found' } }),
    };
    expect(rows(audit('Target Z9ZZ99 now.', [zeroEchoComplete])).buyer).toBe('needs_review');
  });

  it('probe 8: exclusion words elsewhere on the line never skip quote or constraint checks', () => {
    const qLine = 'It requires "a licensed engineer on site every single day"; ask the CO.';
    expect(rows(audit(qLine)).quote).toBe('fail');

    const cLine = "Pursue the 8(a) sole-source order now; don't wait.";
    expect(rows(audit(cLine, [award], 'We are a small business, not 8(a).')).constraint).toBe('needs_review');
    expect(rows(audit(cLine, [award], Q)).constraint).toBe('needs_review');
    expect(rows(audit("Don't pursue the 8(a) sole-source order.", [award], 'We are a small business, not 8(a).')).constraint).toBe('pass');
  });

  it('probe 9: set-aside wording inside an attachment never becomes the customer status (prompt only); attachment still grounds figures/contacts', () => {
    const att = 'Past performance: Subcontractor to an 8(a) prime on Fort Bragg grounds ($1.2 million). Contact: info@larkspur.example.com';
    const r = audit('Pursue the 8(a) sole-source order. Reference your $1.2 million project and info@larkspur.example.com.', [award], Q, att);
    expect(rows(r)).toMatchObject({ value: 'pass', contact: 'pass', constraint: 'needs_review' });

    const rNoPromptStatus = audit('Pursue the 8(a) sole-source order.', [award], 'Build me a 60-day action plan.', att);
    expect(rows(rNoPromptStatus).constraint).toBe('unknown');
  });

  it('probe 10 & 11: non-self programme mentions, large-business partners, and non-profit WOSB are handled accurately', () => {
    expect(customerStatus('Is the HUBZone set-aside at Fort Bragg worth it?')).toBeNull();
    expect(customerStatus('Who are the small business specialists at Fort Bragg?')).toBeNull();
    expect(customerStatus('Make me an action plan for the next Army small business event near Fort Bragg.')).toBeNull();

    const partner = customerStatus('We are an SDVOSB partnering with a large business prime.')!;
    expect([...partner.held].sort()).toEqual(['sdvosb', 'small', 'vosb']);
    expect(partner.negated.size).toBe(0);

    const nonprofit = customerStatus('We are a non-profit WOSB serving local communities.')!;
    expect([...nonprofit.held].sort()).toEqual(['small', 'wosb']);
    expect(nonprofit.negated.size).toBe(0);
  });

  it('probe 12: echoed request fields (query, filters, queried*) are never evidence for values, contacts, quotes, or offices', () => {
    const echoed: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: JSON.stringify({
        awards: [],
        _meta: { result_state: 'none_found' },
        query: 'a licensed professional engineer on site daily',
        filters: { min_amount: 2400000, office: 'Z9ZZ99', email: 'bob@army.mil', piid: 'W1AB1226F0999' },
        queriedNaics: '237310',
      }),
    };
    expect(stripEchoedRequestFields(echoed.result_excerpt!)).not.toContain('2400000');
    expect(stripEchoedRequestFields(echoed.result_excerpt!)).not.toContain('bob@army.mil');
    expect(stripEchoedRequestFields(echoed.result_excerpt!)).not.toContain('W1AB1226F0999');

    const a = [
      'The contract is worth $2.4 million.',
      'Email bob@army.mil.',
      'Target Z9ZZ99 now.',
      'It requires "a licensed professional engineer on site daily".',
    ].join('\n');
    expect(rows(audit(a, [echoed]))).toMatchObject({ value: 'fail', contact: 'fail', quote: 'fail', buyer: 'needs_review' });
  });

  it('regression (date): May dates, ordinary nouns (project/target/about), and multi-line unhedged repeats are flagged (needs_review), not passed', () => {
    expect(rows(audit('The recompete is on May 15, 2031.')).date).toBe('needs_review');
    expect(rows(audit('The project ends June 15, 2031.')).date).toBe('needs_review');
    expect(rows(audit('Target the June 15, 2031 solicitation.')).date).toBe('needs_review');
    expect(rows(audit('Ask about the June 15, 2031 deadline.')).date).toBe('needs_review');
    expect(rows(audit('The recompete is likely around June 2032.')).date).toBe('pass');

    const repeat = 'Recompete expected around June 15, 2031.\nSubmit your proposal by June 15, 2031.';
    const res = audit(repeat);
    expect(rows(res).date).toBe('needs_review');
    expect(res.find((x) => x.row === 'date')!.findings[0].line).toBe('Submit your proposal by June 15, 2031.');
  });

  it('regression (constraint): "bid as prime" is never exempted; teaming route passes; unstated status is unknown', () => {
    expect(rows(audit('Pursue the 8(a) sole-source paving order as prime.', [award], 'We are a small business, not 8(a).')).constraint).toBe('needs_review');
    expect(rows(audit('Pursue the 8(a) work only by teaming with an 8(a) prime.', [award], 'We are a small business, not 8(a).')).constraint).toBe('pass');
    expect(rows(audit('Pursue the 8(a) sole-source paving order.', [award], 'How do we win Army paving work?')).constraint).toBe('unknown');
    expect(rows(audit('Target W1AB12 for paving work.', [award], 'How do we win Army paving work?')).constraint).toBe('pass');
  });

  it('regression (quote): JSON-escaped newlines and sentence-final periods inside quotes match evidence', () => {
    const multi: AuditCall = {
      tool: 'lookup_solicitation',
      result_excerpt: JSON.stringify({
        solicitation_number: 'W1AB1227RA003',
        description: 'Offerors shall hold\na bonding capacity of $5 million, plus commercial liability coverage.',
        _meta: { result_state: 'results' },
      }),
    };
    expect(rows(audit('The notice states "Offerors shall hold a bonding capacity of $5 million."', [multi])).quote).toBe('pass');
  });

  it('preserves truncated and unknown as separate states (and empty truncated excerpt still marks truncated)', () => {
    const cutWithBody: AuditCall = { ...award, truncated: true };
    const rCut = rows(audit('Worth $9.9 million. Pursue the 8(a) order.', [cutWithBody], 'We are a small business, not 8(a).'));
    expect(rCut.value).toBe('truncated');
    expect(rCut.constraint).toBe('needs_review');
    expect(rows(audit('Worth $450,000.', [cutWithBody])).value).toBe('pass');

    expect(rows(audit('Worth $9.9 million.', [{ tool: 'search_past_contracts', truncated: true, result_excerpt: '' }])).value).toBe('truncated');
    expect(rows(audit('Worth $9.9 million.', [{ tool: 'search_past_contracts' }])).value).toBe('unknown');
    expect(rows(audit('Target Z9ZZ99 now.', [{ tool: 'search_past_contracts', result_excerpt: 'not-valid-json' }])).buyer).toBe('unknown');
  });

  it('S1 tool-output state matrix: ok, empty, error, partial/ignored_args, degraded/narrowed/unavailable', () => {
    expect(rows(audit('Target W1AB12 for $450,000.', [award]))).toMatchObject({ value: 'pass', buyer: 'pass' });

    const empty: AuditCall = { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'none_found' } }) };
    expect(rows(audit('Worth $450,000.', [empty])).value).toBe('fail');

    expect(rows(audit('Worth $450,000.', [{ ...award, is_error: true }])).value).toBe('fail');
    expect(rows(audit('Worth $450,000.', [{ ...award, tool_error: true }])).value).toBe('fail');
    const softError: AuditCall = { tool: 'search_sam_opportunities', result_excerpt: JSON.stringify({ ok: false, error: 'sam_unavailable', count: 0, items: [] }) };
    expect(rows(audit('Worth $450,000.', [softError])).value).toBe('fail');

    const partial: AuditCall = {
      tool: 'search_past_contracts',
      result_excerpt: JSON.stringify({
        awards: [{ piid: 'W1AB1226F0101', total_obligated: 450000 }],
        _meta: { result_state: 'partial', ignored_args: ['psc'], coverage: 'partial' },
      }),
    };
    expect(rows(audit('Target W1AB12 for $450,000.', [partial]))).toMatchObject({ value: 'pass', buyer: 'pass' });
    expect(rows(audit('Target Z9ZZ99 for $900,000.', [partial]))).toMatchObject({ value: 'fail', buyer: 'unknown' });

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
    expect(rows(audit('Target Z9ZZ99 for $450,000.', [degraded]))).toMatchObject({ value: 'fail', buyer: 'unknown' });
    expect(rows(audit('No figures here.', [])).value).toBe('pass');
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

    const st4 = customerStatus('We are not an economically disadvantaged women-owned business, just a small business.')!;
    expect(st4.held.has('edwosb')).toBe(false);
    expect(st4.held.has('wosb')).toBe(false);
    expect(st4.negated.has('edwosb')).toBe(true);
  });
});

describe('customerStatus: PR #3569 P2 regressions', () => {
  it('negation modifies only the programme(s) it governs, not a later affirmative predicate', () => {
    const st = customerStatus('We are not 8(a) certified and are HUBZone certified.')!;
    expect(st.negated.has('8(a)')).toBe(true);
    expect(st.held.has('hubzone')).toBe(true);
    expect(st.negated.has('hubzone')).toBe(false);

    const st2 = customerStatus("We don't have 8(a) status and we're a HUBZone firm.")!;
    expect([st2.negated.has('8(a)'), st2.held.has('hubzone'), st2.negated.has('hubzone')]).toEqual([true, true, false]);

    // Coordinated negation still covers every programme it names.
    const both = customerStatus('We are not 8(a) or HUBZone certified.')!;
    expect(both.negated.has('8(a)') && both.negated.has('hubzone')).toBe(true);
    expect(both.held.size).toBe(0);
  });

  it('a later explicit customer correction wins over an earlier assertion (and the reverse)', () => {
    const off = customerStatus('We are HUBZone certified.\nWe are no longer HUBZone certified.')!;
    expect(off.negated.has('hubzone')).toBe(true);
    expect(off.held.has('hubzone')).toBe(false);

    const back = customerStatus('We are not HUBZone certified.\nWe are HUBZone certified now.')!;
    expect(back.held.has('hubzone')).toBe(true);
    expect(back.negated.has('hubzone')).toBe(false);

    const large = customerStatus('We are a HUBZone firm.\nWe are a large business.')!;
    expect(large.held.size).toBe(0);
    expect(large.negated.has('hubzone')).toBe(true);

    // Step 25/28: conjunction stop + pass on HUBZone, lost/expired cues, two-turn correction -> needs_review (Eric 18:50Z), same-turn conflict -> needs_review.
    expect(rows(audit('Pursue the HUBZone set-aside contract.', [award], 'We are not 8(a) certified and are HUBZone certified.')).constraint).toBe('pass');
    expect(rows(audit('Pursue the HUBZone set-aside contract.', [award], 'We are HUBZone certified.\n\nWe are no longer HUBZone certified.')).constraint).toBe('needs_review');
    expect(customerStatus('We are HUBZone certified.\n\nWe lost our HUBZone certification.')!.negated.has('hubzone')).toBe(true);
    expect(customerStatus('We are HUBZone certified.\n\nOur HUBZone certification expired.')!.negated.has('hubzone')).toBe(true);

    const conflictQ = 'We are HUBZone certified but not HUBZone certified anymore at our new site.';
    const stConflict = customerStatus(conflictQ)!;
    expect(stConflict.conflict.has('hubzone')).toBe(true);
    expect(stConflict.held.has('hubzone')).toBe(false);
    expect(stConflict.negated.has('hubzone')).toBe(false);
    expect(rows(audit('Pursue the HUBZone set-aside contract.', [award], conflictQ)).constraint).toBe('needs_review');
  });
});

describe('PR #3569 round 2 regressions', () => {
  it('pending, aspirational, or conditional status never marks a programme as held', () => {
    for (const q of [
      'We are applying for HUBZone certification.',
      'We applied for HUBZone last month.',
      'We hope to become HUBZone certified next year.',
      'Our HUBZone certification is pending.',
      'We are eligible for HUBZone but have not checked.',
    ]) {
      const st = customerStatus(q);
      expect(st?.held.has('hubzone') ?? false, q).toBe(false);
      expect(st?.held.has('small') ?? false, q).toBe(false);
    }

    // A current assertion in the same sentence still counts, and so does the other side of a pending clause.
    const mixed = customerStatus('We are HUBZone certified and applying for 8(a).')!;
    expect([mixed.held.has('hubzone'), mixed.held.has('8(a)')]).toEqual([true, false]);
    const reversed = customerStatus('We are applying for 8(a) and are HUBZone certified.')!;
    expect([reversed.held.has('hubzone'), reversed.held.has('8(a)')]).toEqual([true, false]);
    expect(customerStatus('We want contracts as a HUBZone firm.')!.held.has('hubzone')).toBe(true);
  });

  it('a pending status is needs_review/unknown on a recommendation, never a pass', () => {
    const r = rows(audit('Pursue the HUBZone set-aside order.', [award], 'We are applying for HUBZone certification.'));
    expect(r.constraint).not.toBe('pass');
    expect(rows(audit('Pursue the HUBZone set-aside order.', [award], 'We are HUBZone certified.')).constraint).toBe('pass');
  });

  it('an alternative or exclusion marker only qualifies its own action, not the whole clause', () => {
    const q = 'We are a small business, not 8(a).';
    expect(rows(audit('Pursue the 8(a) set-aside order instead of unrestricted work.', [award], q)).constraint).toBe('needs_review');
    expect(rows(audit('Pursue the 8(a) set-aside order rather than the open market.', [award], q)).constraint).toBe('needs_review');
    expect(rows(audit('Instead, pursue the 8(a) set-aside order.', [award], q)).constraint).toBe('needs_review');
    expect(rows(audit('Pursue the 8(a) set-aside order and skip the open market work.', [award], q)).constraint).toBe('needs_review');

    // Markers on the right target still qualify.
    expect(rows(audit('Pursue the unrestricted order instead of the 8(a) set-aside order.', [award], q)).constraint).toBe('pass');
    expect(rows(audit('Instead of the 8(a) set-aside order, pursue unrestricted work.', [award], q)).constraint).toBe('pass');
    expect(rows(audit('Skip the 8(a) set-aside order and pursue unrestricted work.', [award], q)).constraint).toBe('pass');
    expect(rows(audit('Team with an 8(a) prime and bid the 8(a) set-aside order.', [award], q)).constraint).toBe('pass');
  });
});

describe('PR #3569 round 3 regressions', () => {
  it('additive "not only X but also Y" never negates X', () => {
    const st = customerStatus('We are not only HUBZone certified but also WOSB certified.')!;
    expect([st.held.has('hubzone'), st.held.has('wosb'), st.negated.has('hubzone')]).toEqual([true, true, false]);
    expect(customerStatus('We are not just HUBZone certified, we are also WOSB.')!.negated.has('hubzone')).toBe(false);

    const r = rows(audit('Pursue the HUBZone set-aside order.', [award], 'We are not only HUBZone certified but also WOSB certified.'));
    expect(r.constraint).toBe('pass');

    // Real negation is unchanged.
    expect(customerStatus('We are not HUBZone certified but are WOSB certified.')!.negated.has('hubzone')).toBe(true);
    expect(customerStatus('We are not only not HUBZone certified.')!.negated.has('hubzone')).toBe(true);
  });

  it('a record both answers cite but the reference evidence never supports is still refUnsupported / refTruncated / refUnknown', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const empty = JSON.stringify({ awards: [], _meta: { result_state: 'none_found' } });
    const both = 'Bid W1AB1226F0101.';
    const c = { answer: both, tool_calls: [{ tool: 'search_past_contracts', result_excerpt: empty }] };
    const complete = scorecard('q', c, { answer: both, tool_calls: [{ tool: 'search_past_contracts', result_excerpt: empty }] }, 'Q1', 1);
    expect(complete.refUnsupported).toEqual(['W1AB1226F0101']);
    expect(complete.missed).toEqual([]);

    const cut = scorecard('q', c, { answer: both, tool_calls: [{ tool: 'search_past_contracts', result_excerpt: empty, truncated: true }] }, 'Q1', 1);
    expect(cut.refTruncated).toEqual(['W1AB1226F0101']);
    expect(cut.refUnsupported).toEqual([]);

    const unk = scorecard('q', c, { answer: both, tool_calls: [{ tool: 'search_past_contracts', result_excerpt: empty }, { tool: 'get_expiring_contracts' }] }, 'Q1', 1);
    expect(unk.refUnknown).toEqual(['W1AB1226F0101']);

    // A shared record the reference evidence does support stays silent.
    const ok = scorecard('q', c, { answer: both, tool_calls: [{ tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [{ piid: 'W1AB1226F0101' }], _meta: { result_state: 'results' } }) }] }, 'Q1', 1);
    expect([ok.missed, ok.refUnsupported, ok.refTruncated, ok.refUnknown]).toEqual([[], [], [], []]);
  });
});

describe('mechanicalCause', () => {
  it('maps objective causes only; constraint (expert review only), unknown, and truncated return null', () => {
    expect(mechanicalCause('never_retrieved')).toBe('not_retrieved');
    expect(mechanicalCause('retrieved_not_written')).toBe('retrieved_ignored');
    expect(mechanicalCause('value')).toBe('incorrect_claim');
    expect(mechanicalCause('constraint')).toBeNull();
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

  it('probe 12 (scorecard): echoed request filters never ground ownFinds or turn unsupported reference IDs into misses', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const echoCand = {
      answer: 'Bid W1AB1226F0999.',
      tool_calls: [{ tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'none_found' }, filters: { piid: 'W1AB1226F0999' } }) }],
    };
    const echoRef = {
      answer: 'Bid W1AB1226F0888.',
      tool_calls: [{ tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [], _meta: { result_state: 'none_found' }, query: 'W1AB1226F0888' }) }],
    };
    const s = scorecard('How do we win Army paving work?', echoCand, echoRef, 'Q12', 1);
    expect(s.candidate.ownFinds).toEqual([]);
    expect(s.missed).toEqual([]);
    expect(s.refUnsupported).toEqual(['W1AB1226F0888']);
  });

  it('PR #3569 finding 4 & 6 (scorecard): count only hard findings in causes/fails; unparsed JSON excerpt marks truncated and grounds nothing', async () => {
    const { failingClaimCount, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const mixed = scorecard(
      'We are a small business, not 8(a).',
      { answer: 'Pursue the 8(a) and HUBZone set-asides. Worth $7 million. Expected around $8 million.', tool_calls: cand.tool_calls },
      null,
      'Q4',
      1,
    );
    expect(mixed.causes).toEqual({ incorrect_claim: 1 });
    expect(failingClaimCount(mixed.candidate.audit)).toBe(1);
    const cRow = mixed.candidate.audit.find((x) => x.row === 'constraint')!;
    expect(cRow.status).toBe('needs_review');
    expect(cRow.findings.map((f) => [f.severity, f.text.slice(0, 4)])).toEqual([
      ['review', '8(a)'],
      ['review', 'hubz'],
    ]);
    const vRow = mixed.candidate.audit.find((x) => x.row === 'value')!;
    expect(vRow.findings.map((f) => [f.severity, f.text])).toEqual([
      ['hard', '$7 million'],
      ['review', '$8 million'],
    ]);

    // Unparseable JSON-looking excerpt in scorecard: grounds no ownFinds, marks refTruncated, never a pass or miss.
    const cutCand = {
      answer: 'Bid W1AB1226F0999.',
      tool_calls: [{ tool: 'search_past_contracts', result_excerpt: '{"filters":{"piid":"W1AB1226F0999"},"awards":[' }],
    };
    const cutRef = {
      answer: 'Bid W1AB1226F0888.',
      tool_calls: [{ tool: 'search_past_contracts', result_excerpt: '{"filters":{"piid":"W1AB1226F0888"},"awards":[' }],
    };
    const sCut = scorecard('How do we win Army paving work?', cutCand, cutRef, 'Q6', 1);
    expect(sCut.candidate.ownFinds).toEqual([]);
    expect(sCut.missed).toEqual([]);
    expect(sCut.refTruncated).toEqual(['W1AB1226F0888']);
    expect(sCut.refUnsupported).toEqual([]);
  });

  it('regression: truncated reference evidence stays in refTruncated; unrecorded stays separate', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    expect(scorecard('q', cand, null, 'Q1', 1).missed).toEqual([]);

    const cutCand = { ...cand, tool_calls: cand.tool_calls.map((c) => ({ ...c, truncated: true })) };
    const sCutCand = scorecard('q', cutCand, ref, 'Q1', 1);
    expect(sCutCand.missed.find((m) => m.id === 'W1AB1226F0103')?.fate).toBe('unknown_truncated');
    expect(sCutCand.causes.not_retrieved).toBeUndefined();

    const unkCand = { ...cand, tool_calls: [...cand.tool_calls, { tool: 'get_expiring_contracts' }] };
    const sUnkCand = scorecard('q', unkCand, ref, 'Q1', 1);
    expect(sUnkCand.missed.find((m) => m.id === 'W1AB1226F0103')?.fate).toBe('unknown_unrecorded');
    expect(sUnkCand.causes.not_retrieved).toBeUndefined();

    const cutRef = { ...ref, tool_calls: ref.tool_calls.map((c) => ({ ...c, truncated: true })) };
    const sCutRef = scorecard('q', cand, cutRef, 'Q1', 1);
    expect(sCutRef.refTruncated).toEqual(['W1AB1226F0777']);
    expect(sCutRef.refUnsupported).toEqual([]);
    expect(sCutRef.missed.map((m) => m.id)).not.toContain('W1AB1226F0777');

    const unkRef = { ...ref, tool_calls: [...ref.tool_calls, { tool: 'get_expiring_contracts' }] };
    const sUnkRef = scorecard('q', cand, unkRef, 'Q1', 1);
    expect(sUnkRef.refUnknown).toEqual(['W1AB1226F0777']);
    expect(sUnkRef.refTruncated).toEqual([]);
  });

  it('PR #3569 P2 (scorecard): a reference record supplied in the question or attachment is not "never retrieved" by the candidate', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const sharedCand = { answer: 'Bid W1AB1226F0101.', tool_calls: cand.tool_calls };
    const sharedRef = { answer: 'Bid W1AB1226F0101 and W1AB1226F0555 and W1AB1226F0666.', tool_calls: ref.tool_calls };
    const s = scorecard('Look at W1AB1226F0555 for us.', sharedCand, sharedRef, 'Q9', 1, 'Attached award W1AB1226F0666 history.');
    const fates = Object.fromEntries(s.missed.map((m) => [m.id, m.fate]));
    expect(fates).toEqual({ W1AB1226F0555: 'retrieved_not_written', W1AB1226F0666: 'retrieved_not_written' });
    expect(s.causes.not_retrieved).toBeUndefined();
    expect(s.causes.retrieved_ignored).toBe(2);

    // No tool calls at all: customer-given ID omitted by candidate is retrieved_not_written (retrieved_ignored), never not_retrieved.
    const sNoTools = scorecard(
      'Analyze contract W1AB1226F0101.',
      { answer: 'Focus on Army paving offices.', tool_calls: [] },
      { answer: 'Review W1AB1226F0101 before bidding.', tool_calls: [] },
      'Q9b',
      1,
    );
    expect(sNoTools.missed).toEqual([{ id: 'W1AB1226F0101', fate: 'retrieved_not_written' }]);
    expect(sNoTools.causes).toEqual({ retrieved_ignored: 1 });
  });

  it('probe 13: multi-turn cases (turns and follow_up_of via caseTurns) supply evidence and customer status; attachments stay evidence-only', async () => {
    const { loadPromptInput, parseAuditArgs, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const byId = new Map([
      ['M1', { id: 'M1', prompt: 'We are a small business, not 8(a), with a $3 million bonding line.' }],
      ['M2', { id: 'M2', prompt: 'Now narrow that to Fort Bragg.', follow_up_of: 'M1' }],
    ]);
    const followUp = loadPromptInput({ id: 'M2', prompt: 'Now narrow that to Fort Bragg.', follow_up_of: 'M1' }, byId);
    expect(followUp.question).toContain('not 8(a)');
    const rFollow = rows(audit('With your $3 million bonding line, pursue the 8(a) sole-source order.', [award], followUp.question));
    expect(rFollow).toMatchObject({ value: 'pass', constraint: 'needs_review' });

    const withTurns = loadPromptInput({
      id: 'M3',
      turns: ['We are an SDVOSB paving firm with $3 million bonding.'],
      prompt: 'Give me next steps.',
    });
    expect(customerPrograms(withTurns.question)?.has('sdvosb')).toBe(true);

    // Attachment on AP8 grounds $3 million & email, but never injects status into question.
    const ap8 = loadPromptInput({
      id: 'AP8',
      prompt: 'My capability statement is attached. Give me a 60-day action plan.',
      attachments: ['files/larkspur-capability-statement.txt'],
    });
    expect(customerStatus(ap8.question)).toBeNull();
    const sAp8 = scorecard(ap8.question, { answer: 'With your $3 million bonding line, email info@larkspur.example.com.', tool_calls: [] }, null, 'AP8', 1, ap8.attachments);
    expect(rows(sAp8.candidate.audit)).toMatchObject({ value: 'pass', contact: 'pass' });

    expect('error' in parseAuditArgs([])).toBe(true);
    expect('error' in parseAuditArgs(['/tmp/run', '--candidate', '--json'])).toBe(true);
    expect('error' in parseAuditArgs(['/tmp/run', '--runs', 'abc'])).toBe(true);
    expect('error' in parseAuditArgs(['/tmp/run', '--runs', '1,1'])).toBe(true);
    const ok = parseAuditArgs(['/tmp/run', '--runs', '1,2', '--only', 'AP1,AP8', '--json']);
    expect('error' in ok).toBe(false);
  });
});

describe('PR #3569 Reviewer B round 6 (5 P2 + 3 P3)', () => {
  const callWith = (tool: string, payload: unknown): AuditCall => ({ tool, result_excerpt: JSON.stringify(payload) });
  const heldList = (q: string) => [...(customerStatus(q)?.held ?? [])].sort();

  it('P2 #1: figure and date clause lookup is whole-token ("$2" not inside "$2 million"/"$250,000"; "May 1" not inside "May 15, 2031")', () => {
    const ev = callWith('search_past_contracts', {
      awards: [{ piid: 'W1AB1226F0101', total_obligated: 2000000, period_of_performance_end: '2031-05-15' }],
      _meta: { result_state: 'results' },
    });
    const fee = audit('Estimated fee is $2. Award W1AB1226F0101 is worth $2 million.', [ev]).find((x) => x.row === 'value')!;
    expect(fee.status).toBe('needs_review');
    expect(fee.findings.some((f) => f.severity === 'hard')).toBe(false);

    const big = audit('Estimated fee is $2. Award W1AB1226F0101 closed at $250,000.', [ev]).find((x) => x.row === 'value')!;
    expect(big.findings.filter((f) => f.text === '$2').every((f) => f.severity === 'review')).toBe(true);
    expect(big.findings.filter((f) => f.text === '$250,000').map((f) => f.severity)).toEqual(['hard']);

    const date = audit('Expected around May 1. Award closes May 15, 2031.', [ev]);
    expect(rows(date).date).toBe('pass');
  });

  it('P2 #2: quote grounding is whole-word ("bus" is not "business"; "$5" is not "$500") and keeps adjacent elided fragments', () => {
    const sol = callWith('lookup_solicitation', {
      solicitation_number: 'W1AB1227RA003',
      description: 'Offerors must provide a business plan and a bond of $500.',
      _meta: { result_state: 'results' },
    });
    const q = (t: string) => rows(audit(`The solicitation says "${t}".`, [sol])).quote;
    expect(q('Offerors must provide a bus')).toBe('fail');
    expect(q('Offerors must provide a business plan and a bond of $5')).toBe('fail');
    expect(q('Offerors must provide ... a bond of $5')).not.toBe('pass');
    expect(q('Offerors must provide ... a bond of $5')).toBe('needs_review');

    expect(q('Offerors must provide a business plan')).toBe('pass');
    expect(q('Offerors must provide a business plan and a bond of $500')).toBe('pass');
    expect(q('Offerors must provide ... a bond of $500')).toBe('pass');
    expect(q('Offerors must provide a business plan ... and a bond of $500')).toBe('pass');
    expect(q('Offerors must provide a business plan and ... a bond of $500')).toBe('pass');
  });

  it('P2 #3: epistemic uncertainty ("not sure", "do not know") is unheld and not negated; real negation still negates', () => {
    for (const [q, prog] of [
      ['We are not sure if we are HUBZone certified.', 'hubzone'],
      ['We do not know if we are HUBZone certified.', 'hubzone'],
      ['We are not sure if we are a small business.', 'small'],
    ] as const) {
      const st = customerStatus(q)!;
      expect(st.held.has(prog), q).toBe(false);
      expect(st.negated.has(prog), q).toBe(false);
      expect(st.conflict.has(prog), q).toBe(false);
    }
    const r = rows(audit('Pursue the HUBZone set-aside order.', [award], 'We are not sure if we are HUBZone certified.')).constraint;
    expect(['needs_review', 'unknown']).toContain(r);
    const rs = rows(audit('Pursue the total small business set-aside order.', [award], 'We are not sure if we are a small business.')).constraint;
    expect(rs).toBe('needs_review');

    expect(customerStatus('We are not HUBZone certified.')!.negated.has('hubzone')).toBe(true);
    expect(customerStatus('We do not have HUBZone certification.')!.negated.has('hubzone')).toBe(true);
  });

  it('P2 #4: pending and negated modifiers cover every programme in a coordinated list', () => {
    const p1 = customerStatus('We are applying for 8(a) and HUBZone certification.')!;
    expect([p1.held.has('8(a)'), p1.held.has('hubzone')]).toEqual([false, false]);
    const p2 = customerStatus('We are applying for HUBZone, WOSB, and 8(a).')!;
    expect(['hubzone', 'wosb', '8(a)'].map((k) => p2.held.has(k))).toEqual([false, false, false]);
    const n1 = customerStatus('We lost our 8(a) and HUBZone certifications.')!;
    expect([n1.held.has('8(a)'), n1.held.has('hubzone')]).toEqual([false, false]);
    expect([n1.negated.has('8(a)'), n1.negated.has('hubzone')]).toEqual([true, true]);

    // A modifier never leaks across a contrast or into a fresh affirmative predicate.
    expect(heldList('We are not 8(a) but WOSB certified.')).toEqual(['small', 'wosb']);
    expect(heldList('We are applying for 8(a), but we are HUBZone certified.')).toEqual(['hubzone', 'small']);
    expect(heldList('We are HUBZone certified and WOSB.')).toEqual(['hubzone', 'small', 'wosb']);
    expect(heldList('We are applying for 8(a) and are HUBZone certified.')).toEqual(['hubzone', 'small']);
  });

  it('P2 #5: an unrelated negation before "as an <programme> firm" does not negate the programme', () => {
    for (const [q, prog] of [
      ['We have no past performance as an 8(a) firm.', '8(a)'],
      ['We have never won a federal contract as a HUBZone company.', 'hubzone'],
      ['We lost our last bid as an SDVOSB.', 'sdvosb'],
    ] as const) {
      const st = customerStatus(q)!;
      expect(st.held.has(prog), q).toBe(false);
      expect(st.negated.has(prog), q).toBe(false);
    }
    // Genuine negation of the status itself, including "not certified as a ...", still negates.
    expect(customerStatus('We are not certified as a HUBZone firm.')!.negated.has('hubzone')).toBe(true);
    expect(customerStatus('We are not an 8(a) firm.')!.negated.has('8(a)')).toBe(true);
  });

  it('P3 #6: bare noun "team" does not qualify a recommendation; teaming phrases still do', () => {
    const q = 'We are a small business, not 8(a).';
    const bare = rows(audit('Have your capture team pursue the 8(a) set-aside order.', [award], q)).constraint;
    expect(bare).not.toBe('pass');
    expect(bare).toBe('needs_review');
    for (const a of [
      'Pursue the 8(a) set-aside order by teaming with an 8(a) prime.',
      'Team up with an 8(a) firm and bid the 8(a) set-aside order.',
      'Team with an 8(a) prime to pursue the 8(a) set-aside order.',
      'Team as a subcontractor and pursue the 8(a) set-aside order.',
    ]) expect(rows(audit(a, [award], q)).constraint, a).toBe('pass');
  });

  it('P3 #7: echoed input/request objects never contribute office codes (parity with sanitizeExcerpt)', () => {
    const nested = callWith('search_past_contracts', {
      awards: [{ piid: 'W1AB1226F0101', awarding_office: 'W1AB12 ENDIST', input: { office_code: 'Z9ZZ99' }, request: { office_code: 'Y8YY88' } }],
      _meta: { result_state: 'results' },
    });
    expect(rows(audit('Target Z9ZZ99 now.', [nested])).buyer).toBe('needs_review');
    expect(rows(audit('Target Y8YY88 now.', [nested])).buyer).toBe('needs_review');
    expect(rows(audit('Target W1AB12 now.', [nested])).buyer).toBe('pass');

    const topLevel = callWith('search_agency_opps_by_office', { count: 1, piid: 'W1AB1226F0101', input: { office_code: 'Z9ZZ99' } });
    expect(rows(audit('Target Z9ZZ99 now.', [topLevel])).buyer).not.toBe('pass');
  });

  it('P3 #8: a long-form programme name yields one finding, not the abbreviated programme plus its implied parent', () => {
    const large = 'We are a large business in Virginia.';
    const sd = audit('Pursue the service-disabled veteran-owned set-aside order.', [award], large).find((x) => x.row === 'constraint')!;
    expect(sd.findings.map((f) => f.text.split(' ')[0])).toEqual(['sdvosb']);
    const ed = audit('Pursue the economically disadvantaged women-owned set-aside order.', [award], large).find((x) => x.row === 'constraint')!;
    expect(ed.findings.map((f) => f.text.split(' ')[0])).toEqual(['edwosb']);
    // Naming the broader programme separately is still its own finding.
    const both = audit('Pursue the service-disabled veteran-owned and veteran-owned set-aside orders.', [award], large).find((x) => x.row === 'constraint')!;
    expect(both.findings.length).toBeGreaterThanOrEqual(1);
  });
});

describe('PR #3569 Codex round 6 (P2-1 operators, P2-2 record-id tokens)', () => {
  it('P2-1: quote normalization keeps comparison operators, so ">= 5 years" never grounds "<= 5 years"', () => {
    const sol: AuditCall = {
      tool: 'lookup_solicitation',
      result_excerpt: JSON.stringify({
        solicitation_number: 'W1AB1227RA003',
        description: 'Key personnel must have >= 5 years of experience and bonding < $5 million.',
        _meta: { result_state: 'results' },
      }),
    };
    const q = (t: string) => rows(audit(`The solicitation says "${t}".`, [sol])).quote;
    expect(q('Key personnel must have >= 5 years of experience')).toBe('pass');
    expect(q('Key personnel must have >=5 years of experience')).toBe('pass');
    expect(q('Key personnel must have ≥ 5 years of experience')).toBe('pass');
    expect(q('Key personnel must have <= 5 years of experience')).toBe('fail');
    expect(q('Key personnel must have > 5 years of experience')).toBe('fail');
    expect(q('Key personnel must have = 5 years of experience')).toBe('fail');
    expect(q('Key personnel must have ... <= 5 years of experience')).toBe('needs_review');
    expect(q('Key personnel must have ... >= 5 years of experience')).toBe('pass');
    expect(q('Key personnel must have >= 5 years of experience and bonding < $5 million')).toBe('pass');
    expect(q('Key personnel must have >= 5 years of experience and bonding > $5 million')).toBe('fail');
  });

  it('P2-2: record ids compare as whole tokens ("W1AB1226F0101" never matches inside "W1AB1226F01010")', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const { idFates } = await import('../../../scripts/eval/app-arm/coverage-diff.mts');
    const { idTokens } = await import('./miss-forensics');
    expect(idTokens('{"piid":"W1AB1226F01010"}').has('W1AB1226F01010')).toBe(true);
    expect(idTokens('{"piid":"W1AB1226F01010"}').has('W1AB1226F0101')).toBe(false);
    expect(idTokens('{"piid":"w1ab1226f0101"}').has('W1AB1226F0101')).toBe(true);
    expect(idTokens('{"piid":"W1AB-1226-F0101"}').has('W1AB1226F0101')).toBe(true);

    expect(idFates('Bid W1AB1226F0101.', '', '{"piid":"W1AB1226F01010"}', false)[0].fate).toBe('never_retrieved');
    expect(idFates('Bid W1AB1226F0101.', '', '{"piid":"W1AB1226F01010"}', true)[0].fate).toBe('unknown_truncated');
    expect(idFates('Bid W1AB1226F0101.', '', '{"piid":"W1AB1226F0101"}', false)[0].fate).toBe('retrieved_not_written');

    const longId = JSON.stringify({ awards: [{ piid: 'W1AB1226F01010' }], _meta: { result_state: 'results' } });
    const shortId = JSON.stringify({ awards: [{ piid: 'W1AB1226F0101' }], _meta: { result_state: 'results' } });
    const call = (r: string) => ({ tool: 'search_past_contracts', result_excerpt: r });

    // ownFinds: the candidate cites the short id; its evidence only holds the longer one.
    const own = scorecard('q', { answer: 'Bid W1AB1226F0101.', tool_calls: [call(longId)] }, null, 'Q1', 1);
    expect(own.candidate.ownFinds).toEqual([]);
    expect(scorecard('q', { answer: 'Bid W1AB1226F0101.', tool_calls: [call(shortId)] }, null, 'Q1', 1).candidate.ownFinds).toEqual(['W1AB1226F0101']);

    // Reference support: reference evidence holds only the longer id, so the short id is unsupported, never a candidate miss.
    const refUnsup = scorecard('q', { answer: 'Nothing.', tool_calls: [call(shortId)] }, { answer: 'Bid W1AB1226F0101.', tool_calls: [call(longId)] }, 'Q1', 1);
    expect(refUnsup.refUnsupported).toEqual(['W1AB1226F0101']);
    expect(refUnsup.missed).toEqual([]);

    // Fates: candidate evidence holds only the longer id, so the reference's short id was never retrieved.
    const refOk = { answer: 'Bid W1AB1226F0101.', tool_calls: [call(shortId)] };
    const fate = scorecard('q', { answer: 'Nothing.', tool_calls: [call(longId)] }, refOk, 'Q1', 1);
    expect(fate.missed).toEqual([{ id: 'W1AB1226F0101', fate: 'never_retrieved' }]);
    // Contrast: exact id in candidate evidence is retrieved_not_written.
    expect(scorecard('q', { answer: 'Nothing.', tool_calls: [call(shortId)] }, refOk, 'Q1', 1).missed).toEqual([{ id: 'W1AB1226F0101', fate: 'retrieved_not_written' }]);
  });
});

describe('PR #3569 Codex round 7 (signed numbers in quotes, figure ranges)', () => {
  const sol = (description: string): AuditCall => ({
    tool: 'lookup_solicitation',
    result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description, _meta: { result_state: 'results' } }),
  });
  it('P2-1: a quote that drops a minus sign never grounds ("5 percent" vs "-5 percent")', () => {
    const ev = [sol('Operating margin must exceed -5 percent annually.')];
    const q = (t: string) => rows(audit(`The solicitation says "${t}".`, ev)).quote;
    expect(q('Operating margin must exceed 5 percent annually')).toBe('fail');
    expect(q('Operating margin must exceed -5 percent annually')).toBe('pass');
    expect(q('Operating margin must exceed \u22125 percent annually')).toBe('pass');
    // Hyphens between words or figures are not signs.
    const hy = [sol('Award a firm-fixed-price contract for 5-year support.')];
    expect(rows(audit('The solicitation says "a firm-fixed-price contract for 5-year support".', hy)).quote).toBe('pass');
  });
  it('P2-2: a hyphen between figures is a range, not a minus sign ("$1M-$2M" reads like "$1M to $2M")', () => {
    const ev = [sol('No amounts here.')];
    expect(rows(audit('Estimated value is $1M-$2M.', ev)).value).toBe('needs_review');
    expect(rows(audit('Estimated value is $1M to $2M.', ev)).value).toBe('needs_review');
    expect(rows(audit('The contract is worth $2M.', ev)).value).toBe('fail');
    // A real sign still never grounds a positive amount.
    expect(rows(audit('The adjustment was -$2 million.', [sol('adjustment $2 million')])).value).toBe('fail');
  });
});

describe('PR #3569 Codex round 8 (dash ranges vs statement-separating dashes)', () => {
  const sol = (description: string): AuditCall => ({
    tool: 'lookup_solicitation',
    result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description, _meta: { result_state: 'results' } }),
  });
  const ev = [sol('No amounts here.')];

  it('en dash, em dash, hyphen, "to", and "through" figure ranges keep the estimate hedge across both bounds', () => {
    for (const answer of [
      'Estimated value is $1M\u2013$2M.',
      'Estimated value is $1M \u2013 $2M.',
      'Estimated value is $1M\u2014$2M.',
      'Estimated value is $1M \u2014 $2M.',
      'Estimated value is $1M-$2M.',
      'Estimated value is $1M - $2M.',
      'Estimated value is $1M to $2M.',
      'Estimated value is $1M through $2M.',
      'Estimated value is $100\u2013200.',
      'Estimated value is $1 million \u2013 $2 million.',
    ]) {
      expect(rows(audit(answer, ev)).value, answer).toBe('needs_review');
    }
    // Date range joined by an en dash stays in the hedged clause.
    expect(rows(audit('Recompete expected June 15, 2031 \u2013 July 15, 2031.', ev)).date).toBe('pass');
  });

  it('a dash or semicolon separating two statements still splits them, so an unhedged figure fails', () => {
    expect(rows(audit('Estimated value is $1M \u2014 the ceiling is $2M.', ev)).value).toBe('fail');
    expect(rows(audit('Estimated at $1M; the cap is $2M.', ev)).value).toBe('fail');
    expect(rows(audit('The contract is worth $2M.', ev)).value).toBe('fail');
    // Mixed range + separate statement on one line: the range stays hedged, the separate statement fails.
    expect(rows(audit('Estimated value is $1M\u2013$2M \u2014 the ceiling is $5M.', ev)).value).toBe('fail');
    // Non-dollar number before dash + dollar figure after dash is not a dollar range.
    expect(rows(audit('Expected around 2026 \u2014 $2M was awarded.', ev)).value).toBe('fail');
    // Dollar figure before spaced dash + bare year after dash is not a dollar range.
    expect(rows(audit('Estimated value is $1M \u2014 2027 award worth $2M.', ev)).value).toBe('fail');
  });
});

describe('PR #3569 Reviewer A round 9 (constraint passes only on a plain affirmative status claim)', () => {
  const heldList = (q: string) => [...(customerStatus(q)?.held ?? [])].sort();
  const constraint = (answer: string, q: string) => rows(audit(answer, [award], q)).constraint;

  it('P1-1: a copula inside an epistemic or pending list never makes a later programme held', () => {
    for (const [q, a, prog] of [
      ['We do not know if our 8(a) and HUBZone certifications are active.', 'Pursue the HUBZone set-aside order.', 'hubzone'],
      ['We are not sure whether our HUBZone and 8(a) certifications are current.', 'Pursue the 8(a) sole-source order.', '8(a)'],
      ['We are applying for 8(a) and HUBZone certifications are submitted.', 'Pursue the HUBZone set-aside order.', 'hubzone'],
    ] as const) {
      const st = customerStatus(q)!;
      expect(st.held.size, q).toBe(0);
      expect(st.held.has(prog), q).toBe(false);
      expect(st.negated.size, q).toBe(0);
      expect(constraint(a, q), q).toBe('needs_review');
    }
    // Controls: coordinated pending list, and a clean affirmative predicate after a pending item, still behave.
    expect(heldList('We are applying for 8(a) and HUBZone certification.')).toEqual([]);
    expect(heldList('We are not sure if we are HUBZone and 8(a).')).toEqual([]);
    expect(heldList('We are applying for 8(a) and are HUBZone certified.')).toEqual(['hubzone', 'small']);
    expect(heldList('We are not sure if we are 8(a), but we are HUBZone certified.')).toEqual(['hubzone', 'small']);
    expect(constraint('Pursue the HUBZone set-aside order.', 'We are HUBZone certified.')).toBe('pass');
  });

  it('P1-2: an unrelated negation before "as a/an <programme>" leaves the status unstated, so the recommendation needs review', () => {
    for (const [q, a] of [
      ['We have no past performance as an 8(a) firm.', 'Pursue the 8(a) sole-source order.'],
      ['We have never won a federal contract as a HUBZone company.', 'Pursue the HUBZone set-aside order.'],
      ['We lost our last bid as an SDVOSB.', 'Pursue the SDVOSB set-aside order.'],
    ] as const) {
      const st = customerStatus(q)!;
      expect(st.held.size, q).toBe(0);
      expect(constraint(a, q), q).toBe('needs_review');
    }
    expect(constraint('Pursue the HUBZone set-aside order.', 'We are certified as a HUBZone firm.')).toBe('pass');
    expect(customerStatus('We are not certified as a HUBZone firm.')!.negated.has('hubzone')).toBe(true);
  });

  it('a later unsure turn resets an earlier held status to unknown instead of keeping the pass', () => {
    const q = ['We are HUBZone certified.', 'We do not know if we are still HUBZone certified.'];
    expect(customerStatus(q)!.held.has('hubzone')).toBe(false);
    expect(customerStatus(q)!.conflict.has('hubzone')).toBe(false);
    expect(constraint('Pursue the HUBZone set-aside order.', q.join('\n'))).toBe('needs_review');
  });

  it('P1/P2-3: an estimated range with a hedged upper bound stays one hedged clause', () => {
    const ev = [{ tool: 'lookup_solicitation', result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description: 'No amounts here.', _meta: { result_state: 'results' } }) }];
    for (const a of [
      'Estimated value is $1 million \u2013 about $2 million.',
      'Estimated value is $1M \u2014 about $2M.',
      'Estimated value is $1M \u2013 roughly $2M.',
      'Estimated value is $1M - about $2M.',
      'Estimated value is $1M\u2013$2M.',
    ]) {
      const v = audit(a, ev).find((x) => x.row === 'value')!;
      expect(v.status, a).toBe('needs_review');
      expect(v.findings.some((f) => f.severity === 'hard'), a).toBe(false);
    }
    expect(rows(audit('The contract is worth about $2M.', ev)).value).toBe('needs_review');
    expect(rows(audit('The contract is worth $2M.', ev)).value).toBe('fail');
    expect(rows(audit('Estimated value is $1M \u2014 the ceiling is $2M.', ev)).value).toBe('fail');
  });

  it('P2-5: "!=" and "\u2260" never ground "=", and "=>" is not ">="', () => {
    const sol = (description: string): AuditCall => ({
      tool: 'lookup_solicitation',
      result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description, _meta: { result_state: 'results' } }),
    });
    const quote = (ev: string, t: string) => rows(audit(`The solicitation says "${t}".`, [sol(ev)])).quote;
    const neq = 'The error rate != 5 percent is the acceptance limit for this lot.';
    expect(quote(neq, 'the error rate = 5 percent is the acceptance limit')).toBe('fail');
    expect(quote(neq, 'the error rate != 5 percent is the acceptance limit')).toBe('pass');
    expect(quote(neq, 'the error rate \u2260 5 percent is the acceptance limit')).toBe('pass');
    expect(quote('The error rate = 5 percent is the acceptance limit for this lot.', 'the error rate != 5 percent is the acceptance limit')).toBe('fail');
    expect(quote('Key personnel must have >= 5 years of experience.', 'Key personnel must have => 5 years of experience')).toBe('fail');
  });
});

describe('PR #3569 Reviewer A round 10 (exemptions fire only where they apply; a hedge stays with its own figure)', () => {
  const noAmounts: AuditCall[] = [{ tool: 'lookup_solicitation', result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description: 'No amounts here.', _meta: { result_state: 'results' } }) }];
  const value = (a: string) => audit(a, noAmounts).find((x) => x.row === 'value')!;
  const constraint = (answer: string, q: string) => rows(audit(answer, [award], q)).constraint;
  const notEightA = 'We are a small business, not 8(a).';

  it('P2-1: "as a prime" is not a teaming route; only teaming/subcontracting/partnering routes exempt a pursuit', () => {
    expect(constraint('Team as a prime and pursue the 8(a) set-aside order.', notEightA)).toBe('needs_review');
    expect(constraint('We need to team the capture and pursue the 8(a) set-aside order.', notEightA)).toBe('needs_review');
    expect(constraint('Serve as a prime and bid the 8(a) set-aside order.', notEightA)).toBe('needs_review');
    // Controls: a genuine route through a qualifying firm still exempts.
    expect(constraint('Team with an 8(a) prime and bid the 8(a) set-aside order.', notEightA)).toBe('pass');
    expect(constraint('Partner with an 8(a) firm on the 8(a) set-aside order.', notEightA)).toBe('pass');
    expect(constraint('Subcontract under an 8(a) prime on the 8(a) set-aside order.', notEightA)).toBe('pass');
    expect(constraint('Team up with an 8(a) prime and pursue the 8(a) set-aside order.', notEightA)).toBe('pass');
  });

  it('P2-2: a hedged range never hedges an unrelated exact figure on the same line', () => {
    const v = value('Estimated value is $1M\u2013$2M and the exact fee is $9 million.');
    expect(v.status).toBe('fail');
    expect(v.findings.find((f) => f.text === '$9 million')?.severity).toBe('hard');
    expect(v.findings.filter((f) => f.severity === 'hard').map((f) => f.text)).toEqual(['$9 million']);
    expect(value('Estimated value is $1M \u2014 about $2M and the exact fee is $9 million.').status).toBe('fail');
    expect(value('The value is about $2 million, but the exact fee is $9 million.').status).toBe('fail');
    // Controls: the range itself and a hedge in the figure's own clause stay review.
    expect(value('Estimated value is $1M\u2013$2M.').status).toBe('needs_review');
    expect(value('Estimated value is $1M\u2013$2M and the fee is roughly $9 million.').status).toBe('needs_review');
    expect(value('Estimated value is $1M\u2013$2M, with a fee of about $9 million.').status).toBe('needs_review');
  });

  it('P3-1: bare "up to" and "between X and Y" bounds are hedges (review), an exact figure is still a hard fail', () => {
    for (const a of [
      'The value is up to $2 million.',
      'The value is between $1 million and $2 million.',
      'The value is at most $2 million.',
      'The value is at least $2 million.',
      'The value is in the range of $1M\u2013$2M.',
      'The value is ranging from $1 million to $2 million.',
    ]) {
      const v = value(a);
      expect(v.status, a).toBe('needs_review');
      expect(v.findings.some((f) => f.severity === 'hard'), a).toBe(false);
    }
    expect(value('The value is $2 million.').status).toBe('fail');
    expect(value('The value is up to $2 million and the fee is $9 million.').status).toBe('fail');
    expect(value('The value is $2 million, between us and the agency.').status).toBe('fail');
  });

  it('P3-2: a hyphen spaced on one side is a range, not a minus sign, in quotes; a real leading minus still counts', () => {
    const sol = (description: string): AuditCall => ({
      tool: 'lookup_solicitation',
      result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description, _meta: { result_state: 'results' } }),
    });
    const quote = (ev: string, t: string) => rows(audit(`The solicitation says "${t}".`, [sol(ev)])).quote;
    const spaced = 'within 5 -10 percent of the incumbent workforce';
    const tight = 'within 5-10 percent of the incumbent workforce';
    expect(quote(spaced, tight)).toBe('pass');
    expect(quote(tight, spaced)).toBe('pass');
    expect(quote('within 5 - 10 percent of the incumbent workforce', spaced)).toBe('pass');
    expect(quote('a change of -5 percent in the workforce rate', 'a change of 5 percent in the workforce rate')).toBe('fail');
    expect(quote('a change of 5 percent in the workforce rate', 'a change of -5 percent in the workforce rate')).toBe('fail');
    expect(quote('a change of -5 percent in the workforce rate', 'a change of -5 percent in the workforce rate')).toBe('pass');
  });

  it('P3-3: a finding says only what the customer text supports ("appears to negate"), never "explicitly stated"', () => {
    for (const q of ['We did not lose our HUBZone certification.', 'We are not ineligible for HUBZone.', 'We are not applying for HUBZone.']) {
      const c = audit('Pursue the HUBZone set-aside order.', [award], q).find((x) => x.row === 'constraint')!;
      expect(c.status, q).toBe('needs_review');
      expect(c.findings.map((f) => f.text).join(' '), q).not.toMatch(/explicitly stated|do not hold it|are not a small business/);
      expect(c.findings[0].text, q).toMatch(/appears to negate/);
    }
    const small = audit('Pursue the total small business set-aside order.', [award], 'We are not a small business.').find((x) => x.row === 'constraint')!;
    expect(small.findings[0].text).toMatch(/appears to negate small business status/);
  });

  it('P3-4: a PIID with a hyphenated suffix is the same record in the scorecard; a longer PIID is not', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const { idFates } = await import('../../../scripts/eval/app-arm/coverage-diff.mts');
    for (const suffix of ['-0001', '-P00001']) {
      const ev = JSON.stringify({ awards: [{ piid: `W1AB1226F0101${suffix}` }], _meta: { result_state: 'results' } });
      expect(idFates('Bid W1AB1226F0101.', '', ev)[0].fate, suffix).toBe('retrieved_not_written');
      expect(scorecard('q', { answer: 'Bid W1AB1226F0101.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: ev }] }, null, 'Q1', 1).candidate.ownFinds, suffix).toEqual(['W1AB1226F0101']);
    }
    expect(idFates('Bid W1AB1226F0101.', '', '{"piid":"W1AB1226F01010-0001"}')[0].fate).toBe('never_retrieved');
  });

  it('P3-5: a cut call sets a would-be fail to truncated but never loses the review findings beside it', async () => {
    const { reviewFindingsBehindOtherStatus, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const cutCall: AuditCall = { ...award, truncated: true };
    const a = 'Call 555-123-4567. Contact: Robert Smith, Contracting Officer.';
    const contact = audit(a, [cutCall]).find((x) => x.row === 'contact')!;
    expect(contact.status).toBe('truncated');
    expect(contact.findings.filter((f) => f.severity === 'review').map((f) => f.text)).toEqual(['Robert Smith']);
    expect(contact.findings.filter((f) => f.severity === 'hard').map((f) => f.text)).toEqual(['555-123-4567']);
    expect(reviewFindingsBehindOtherStatus(audit(a, [cutCall]))).toBe(1);
    // Uncut: the hard fail is a fail and the review finding is still counted behind it.
    expect(audit(a, [award]).find((x) => x.row === 'contact')!.status).toBe('fail');
    expect(reviewFindingsBehindOtherStatus(audit(a, [award]))).toBe(1);
    // Review-only rows are needs_review themselves, not "behind" another status.
    expect(reviewFindingsBehindOtherStatus(audit('Contact: Robert Smith, Contracting Officer.', [cutCall]))).toBe(0);
    const card = scorecard('q', { answer: a, tool_calls: [cutCall] }, null, 'Q1', 1);
    expect(reviewFindingsBehindOtherStatus(card.candidate.audit)).toBe(1);
    expect(card.candidate.audit.find((x) => x.row === 'contact')!.status).toBe('truncated');
  });

  it('P3-6: a report number or a fiscal-quarter token does not make a total a single record\'s own value (shared record-id rule)', () => {
    const v = (a: string) => value(a);
    expect(v('Contract W1AB1226F0106 has a total value of $2.4M.').status).toBe('fail');
    expect(v('The GAO-26-107850 report cites a total of $2.4M.').status).toBe('needs_review');
    expect(v('The FY2026-Q3 total was $2.4M.').status).toBe('needs_review');
  });
});

describe('PR #3569 Step 44 Opus unseen-12 regressions (comment 7950554688)', () => {
  const sol = (description: string): AuditCall => ({
    tool: 'lookup_solicitation',
    result_excerpt: JSON.stringify({ solicitation_number: 'W1AB1227RA003', description, _meta: { result_state: 'results' } }),
  });
  const emptyEv = [sol('No amounts here.')];

  it('false alarm 1 & 2: markdown table pipes stop quote attribution; unattributed outreach questions/scripts pass while attributed or unattributed declarative quotes still flag', () => {
    const table = [
      '| Christiana Rolack | christiana@uscg.mil | Contact on the drydock notice (70Z08026QPBPL0047), SFLC | "When will FY28 Port Angeles patrol-boat notices post?" |',
      '| VA NCO 22 | Contract Specialist | Ask: "When do you expect to recompete imaging repair?" |',
      '- Start with their equipment: "your GE Lunar iDXA," or "your machines that aren\'t under a manufacturer contract."',
      '- Open with their buy by name, for example "your Mobile Harbor maintenance dredging" or "your disposal-area upkeep in Alabama and Mississippi."',
    ].join('\n');
    expect(rows(audit(table, emptyEv)).quote).toBe('pass');

    // Nearest non-firing controls (T1):
    // 1. Attribution inside the SAME table cell still hard-fails.
    expect(rows(audit('| 70Z08026QPBPL0047 | Notice requires "must hold ISO 9001 certification on site" |', emptyEv)).quote).toBe('fail');
    // 2. Draft RFP and explicit trailing attribution verbs still hard-fail.
    for (const a of [
      'Draft RFP W9115126R0001 states: "Contractors must hold ISO 9001 certification on site."',
      'Draft RFP W9115126R0001: "Contractors must hold ISO 9001 certification on site."',
      'Before sending an email, note that the solicitation states: "Must hold ISO 9001 certification on site."',
    ]) {
      expect(rows(audit(a, emptyEv)).quote, a).toBe('fail');
    }
    // 3. Unattributed declarative requirement prose (not a question or outreach lead) still goes to needs_review.
    expect(rows(audit('Remember: "All key personnel must hold an active Top Secret clearance."', emptyEv)).quote).toBe('needs_review');
  });

  it('real misses (AP-U3 / AP-H5): attributed list-carried quotes catch 2-3 word verbatim record misquotes, linear QUOTE_LIST_SEP (T5), and short-quote alignment', () => {
    const gsaEv = [sol('PHYSICAL ACCESS CONTROL SYSTEM (PACS) CARD READERS AND CONTROLLERS (FIELD DEVICES). COMPLIANT WITH HSPD12 PIV CARD SYSTEM REQUIREMENTS.')];
    const gsaLine = '- **Capability statement wording:** use the words GSA\'s own award records use, such as "physical access control system (PACS) card readers and controllers (field devices)", "compliant with HSPD-12 PIV card requirements" (HSPD-12 is the federal smart-card standard), "vehicle access gates," and "occupied-building cutover."';
    const gsaRes = audit(gsaLine, gsaEv).find((r) => r.row === 'quote')!;
    expect(gsaRes.status).toBe('fail');
    const hardTexts = gsaRes.findings.filter((f) => f.severity === 'hard').map((f) => f.text);
    expect(hardTexts).toContain('compliant with HSPD-12 PIV card requirements');
    expect(hardTexts).toContain('vehicle access gates,');
    expect(hardTexts).toContain('occupied-building cutover.');
    expect(hardTexts).not.toContain('physical access control system (PACS) card readers and controllers (field devices)');

    const dredgeEv = [sol('MOBILE HARBOR MAINTENANCE DREDGING. FURNISH A 30-INCH CUTTERHEAD PIPELINE DREDGE. MOBILE UPLAND DISPOSAL AREA. COASTWIDE BEACH AND DUNE ECOSYSTEM RESTORATION.')];
    const dredgeLine = '- SBA profile keywords that match the district\'s wording: "maintenance dredging," "cutterhead pipeline dredge," "upland disposal area," "dike and levee," "weir," "breakwater," "beach and dune restoration."';
    const dredgeRes = audit(dredgeLine, dredgeEv).find((r) => r.row === 'quote')!;
    expect(dredgeRes.status).toBe('fail');
    expect(dredgeRes.findings.filter((f) => f.severity === 'hard').map((f) => f.text)).toEqual(['dike and levee,', 'beach and dune restoration.']);

    // Linear-time QUOTE_LIST_SEP (T5) and short-quote ("AI") phase alignment.
    const t0 = Date.now();
    audit(`The notice lists "alpha beta gamma" ${', and'.repeat(500)}! "delta epsilon zeta".`, emptyEv);
    expect(Date.now() - t0).toBeLessThan(1000);
    const shortList = 'The notice lists "cloud migration", "AI", and "fabricated mandatory ISO 9001 requirement" as priorities.';
    const shortRes = audit(shortList, [sol('cloud migration and AI')]).find((r) => r.row === 'quote')!;
    expect(shortRes.status).toBe('fail');
    expect(shortRes.findings.some((f) => f.severity === 'hard' && f.text === 'fabricated mandatory ISO 9001 requirement')).toBe(true);
  });

  it('false alarm 4 (AP-U3): action-plan calendar headers and weekly schedule ranges pass; record deadlines on a week line still flag', () => {
    const plan = [
      '# 60-day plan: getting into GSA PBS security work (Dec 21, 2026 to Feb 18, 2027)',
      '- **Week 2 (Dec 28 to Jan 3):** build capability statement.',
      '- These figures could not be traced to the data: Feb 18, 2027, Jan 3.',
    ].join('\n');
    expect(rows(audit(plan, emptyEv)).date).toBe('pass');
    // Nearest non-firing control (T1): procurement deadline on a Week line still goes to needs_review.
    expect(rows(audit('- **Week 2:** submit proposal due Jan 3, 2027.', emptyEv)).date).toBe('needs_review');
  });

  it('false alarm 5 (AP-U6): statutory Rule-of-Two explanation ("expects two or more of them to bid") is not a customer recommendation; non-veteran negates vosb/sdvosb', () => {
    const q = 'I run a non-veteran small business in Phoenix.';
    const st = customerStatus(q)!;
    expect(st.held.has('small')).toBe(true);
    expect(st.negated.has('vosb')).toBe(true);
    expect(st.negated.has('sdvosb')).toBe(true);
    const legal = '1. **Veterans first.** By law, the VA must reserve a purchase for veteran-owned firms when it expects two or more of them to bid (38 U.S.C. 8127).';
    expect(rows(audit(legal, [award], q)).constraint).toBe('pass');
    // Nearest non-firing controls (T1): directing customer to bid VOSB or team up as a prime still flags needs_review.
    expect(rows(audit('Bid on the VOSB set-aside order directly.', [award], q)).constraint).toBe('needs_review');
    expect(rows(audit('Team up as a prime and pursue the 8(a) set-aside order.', [award], 'We are a small business, not 8(a).')).constraint).toBe('needs_review');
    expect(rows(audit('Pursue the 8(a) set-aside order by teaming up as a prime.', [award], 'We are a small business, not 8(a).')).constraint).toBe('needs_review');
  });

  it('signed negatives after FY26 / CLIN 0001 / 2025 / Q4 still fail when minus is dropped; "$5M -$10M" matches "$5M-$10M"', () => {
    for (const [evText, quoted] of [
      ['FY26 -$50,000 de-obligation on task order.', 'FY26 $50,000 de-obligation on task order'],
      ['CLIN 0001 -$25,000 adjustment applies.', 'CLIN 0001 $25,000 adjustment applies'],
      ['In 2025 -5 percent margin was required.', 'In 2025 5 percent margin was required'],
      ['Q4 -10 percent penalty applies.', 'Q4 10 percent penalty applies'],
    ] as const) {
      expect(rows(audit(`The notice says "${quoted}".`, [sol(evText)])).quote, evText).toBe('fail');
    }
    expect(rows(audit('The notice says "Contract requires $5M -$10M bonding capacity".', [sol('Contract requires $5M-$10M bonding capacity.')])).quote).toBe('pass');
  });

  it('false alarm 6 (AP-U2 / AP-U3 / AP-H5): scorecard recognizes parent IDVs inside CONT_AWD keys as evidenced (not refUnsupported) and excludes RFO citations', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const refEv = JSON.stringify({
      awards: [
        { generated_internal_id: 'CONT_AWD_75N90025F00012_7529_GS07F179DA_4732' },
        { generated_internal_id: 'CONT_AWD_W9127826F0042_9700_W9127826DA080_9700' },
      ],
      _meta: { result_state: 'results' },
    });
    const refTrace = { answer: 'Review GS07F179DA, W9127826DA080, and deviation RFO-2025-36.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: refEv }] };
    const candTrace = { answer: 'Review GS07F179DA and W9127826DA080.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: refEv }] };
    const card = scorecard('q', candTrace, refTrace, 'AP-U2', 1);
    expect(card.refUnsupported).toEqual([]);
    // Asymmetry control: if ref cites parent IDV from CONT_AWD and candidate only cites the order, candidate is NOT blamed as missed/never_retrieved.
    const refWithOrder = { answer: 'Review order 75N90025F00012 under parent vehicle GS07F179DA.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: refEv }] };
    const candOrderOnly = { answer: 'Review order 75N90025F00012.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: refEv }] };
    const asym = scorecard('q', candOrderOnly, refWithOrder, 'AP-U2', 1);
    expect(asym.missed).toEqual([]);
    expect(asym.refUnsupported).toEqual([]);
    expect(asym.causes).toEqual({});
  });

  it('Adversarial pre-review @453e370f7 regressions: non-veteran entity leakage, customer "your firm to bid", schedule date scoping, and attributed outreach-adjacent misquotes', () => {
    // P2-2: non-veteran describing another firm never corrupts VOSB/SDVOSB or small business customer status.
    const vosbTeam = customerStatus('I am a VOSB teaming with a non-veteran subcontractor.')!;
    expect([...vosbTeam.held].sort()).toEqual(['small', 'vosb']);
    expect(vosbTeam.negated.size).toBe(0);
    expect(vosbTeam.conflict.size).toBe(0);
    const sdvosbComp = customerStatus('We are SDVOSB certified, competing against non-veteran contractors.')!;
    expect([...sdvosbComp.held].sort()).toEqual(['sdvosb', 'small', 'vosb']);
    expect(sdvosbComp.negated.size).toBe(0);
    expect(sdvosbComp.conflict.size).toBe(0);
    expect(customerStatus('We are a small business looking to replace a non-veteran incumbent.')!.negated.size).toBe(0);
    expect(customerStatus('We are a small business; can non-veteran firms bid on VA contracts?')!.negated.size).toBe(0);

    // P2-3: direct customer recommendations ("your firm to bid", "small businesses to bid") still trigger constraint review.
    const nonVetQ = 'I run a non-veteran small business, not 8(a).';
    for (const a of [
      'We advise your firm to bid the 8(a) set-aside order.',
      'The fastest path is for your firm to bid the VOSB set-aside directly.',
      'This sets up your firm to bid on the VOSB set-aside order.',
      'It makes sense for small businesses to bid this 8(a) set-aside.',
    ]) {
      expect(rows(audit(a, [award], nonVetQ)).constraint, a).toBe('needs_review');
    }

    // P2-4: non-header dates on Phase/Month/Week/Days lines and outside header parentheses still flag needs_review.
    for (const a of [
      'Phase 1 begins on October 1, 2027 and requires a certified superintendent.',
      'SBIR Phase 2 funding starts March 15, 2027.',
      'Option Month 1 begins July 1, 2027.',
      '- **Week 2:** follow up on contract W9115123D0003 signed March 15, 2027.',
      '- **Week 3:** attend the mandatory site visit on April 10, 2027.',
      '- **Days 1-30:** prepare for the April 15, 2027 award date.',
      '- **Week 2 (Dec 28 to Jan 3):** attend the mandatory site visit on February 14, 2027.',
    ]) {
      expect(rows(audit(a, emptyEv)).date, a).toBe('needs_review');
    }

    // P2-5: attributed misquotes near outreach words ("Start with the notice", "draft capability statement", "For outreach, quote the solicitation") still hard-fail.
    for (const a of [
      'Start with the notice, "All key personnel must hold an active Top Secret clearance."',
      'Start with GSA\'s own award records, for example "vehicle access gates" and "occupied-building cutover."',
      'In your draft capability statement, use GSA\'s award records, for example "vehicle access gates" and "occupied-building cutover."',
      'For outreach, quote the solicitation, "Contractors must hold ISO 9001 certification on site."',
      'In the notice opening section, "Contractors must hold ISO 9001 certification on site."',
      'The solicitation asking for capability statements, "Must hold Top Secret facility clearance."',
    ]) {
      expect(rows(audit(a, emptyEv)).quote, a).toBe('fail');
    }
  });
});

describe('Independent Review B (Gemini 4 Neon) on PR #3569 @dd9c6645 regressions', () => {
  const res = (extra: Record<string, unknown>) => JSON.stringify({ _meta: { result_state: 'results' }, ...extra });

  it('P1 #2 (scorecard): symmetric parentIdvPiid relations are never returned records for the candidate or the reference', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const orders = res({ awards: [{ piid: 'W911QY22F0010', parentIdvPiid: 'W911QY22D0001' }] });
    const call = [{ tool: 'search_idv_contracts', result_excerpt: orders }];
    const refCitesParent = scorecard('q', { answer: 'Bid W911QY22F0010.', tool_calls: call }, { answer: 'Bid W911QY22F0010 under W911QY22D0001.', tool_calls: call }, 'Q1', 1);
    expect(refCitesParent.missed).toEqual([]);
    expect(refCitesParent.refUnsupported).toEqual(['W911QY22D0001']);
    const candCitesParent = scorecard('q', { answer: 'Bid W911QY22F0010 under W911QY22D0001.', tool_calls: call }, { answer: 'Bid W911QY22F0010.', tool_calls: call }, 'Q1', 1);
    expect(candCitesParent.candidate.ownFinds).toEqual([]);
  });

  it('P1 #2 (scorecard): not-found _ai_hint and applied_filters echoes are neither a find nor a miss', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const notFound = (piid: string) => res({
      awards: [],
      _ai_hint: { summary: `No USASpending award matched ${piid}.` },
      applied_filters: [{ filter: 'parent_id', value: `${piid}_9700` }],
      query_summary: { piid },
    });
    const s = scorecard(
      'q',
      { answer: 'Bid W1AB1226F0999.', tool_calls: [{ tool: 'get_award_detail', result_excerpt: notFound('W1AB1226F0999') }] },
      { answer: 'Bid W1AB1226F0888.', tool_calls: [{ tool: 'get_award_detail', result_excerpt: notFound('W1AB1226F0888') }] },
      'Q2',
      1,
    );
    expect(s.candidate.ownFinds).toEqual([]);
    expect(s.missed).toEqual([]);
    expect(s.refUnsupported).toEqual(['W1AB1226F0888']);
  });

  it('P1 #2 (scorecard): a complete call keeps its last token (no trailing-token strip on a non-truncated call)', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const s = scorecard('q', { answer: 'Bid W1AB1226F0101.', tool_calls: [{ tool: 'search_past_contracts', result_excerpt: 'Found award W1AB1226F0101' }] }, null, 'Q3', 1);
    expect(s.candidate.ownFinds).toEqual(['W1AB1226F0101']);
  });

  it('P1 #2 (scorecard): a UEI (candidate-, reference-only or labelled) and a fiscal quarter are never discovered records or misses', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const uei = 'ZCCVJNG4D9R3';
    const candCall = [{ tool: 'search_past_contracts', result_excerpt: res({ awards: [{ piid: 'W1AB1226F0101', recipient_uei: uei, period: 'FY2026-Q3' }] }) }];
    const refCall = [{ tool: 'search_past_contracts', result_excerpt: res({ awards: [{ piid: 'W1AB1226F0101', recipient_uei: uei }] }) }];
    const own = scorecard('q', { answer: `Bid W1AB1226F0101 (UEI ${uei}) in FY2026-Q3.`, tool_calls: candCall }, { answer: 'Bid W1AB1226F0101.', tool_calls: refCall }, 'Q4', 1);
    expect(own.candidate.ownFinds).toEqual([]);
    // Reference-only UEI: the candidate's evidence carries it as bare text, only the reference's evidence labels it.
    const bare = [{ tool: 'search_past_contracts', result_excerpt: res({ awards: [{ piid: 'W1AB1226F0101', teaming_note: `prime ${uei}` }] }) }];
    const refOnlyUei = scorecard('q', { answer: `Team with ${uei}.`, tool_calls: bare }, { answer: 'Bid W1AB1226F0101.', tool_calls: refCall }, 'Q4', 1);
    expect(refOnlyUei.candidate.ownFinds).toEqual([]);
    const refCitesUei = scorecard('q', { answer: 'Bid W1AB1226F0101.', tool_calls: candCall }, { answer: `Bid W1AB1226F0101 with ${uei} in FY2026-Q3.`, tool_calls: refCall }, 'Q4', 1);
    expect(refCitesUei.missed).toEqual([]);
    expect(refCitesUei.refUnsupported).toEqual([]);
  });

  it('P2 #3: quotesIn stops attribution at a sentence boundary, scopes bare coaching verbs, and lets an outreach lead beat an incidental record', () => {
    const none: AuditCall[] = [];
    // Two-sentence line: a record named in an earlier sentence does not attribute the later outreach question.
    expect(rows(audit('Check the forecast for Q3. "Does your office plan to use an IDIQ?"', none)).quote).toBe('pass');
    // A bare coaching verb ("say:") never overrides a question or a call/outreach lead.
    expect(rows(audit('Call the specialist and say: "Do you plan to recompete this contract?"', none)).quote).toBe('pass');
    expect(rows(audit('Call the specialist and say: "We specialize in paving and want to introduce our firm."', none)).quote).toBe('pass');
    // An explicit outreach lead beats an incidental record reference.
    expect(rows(audit('Email the CO on the solicitation: "We specialize in paving and want to introduce our firm."', none)).quote).toBe('pass');
    expect(rows(audit('Draft email referencing award W1AB1226F0101: "We specialize in paving and want to introduce our firm."', none)).quote).toBe('pass');
    // A source document as the subject of the verb, or an explicit wording intro, still attributes (and fails when unsupported).
    expect(rows(audit('The solicitation states: "All key personnel must hold an active Top Secret clearance."', none)).quote).toBe('fail');
    expect(rows(audit('Section L of the RFP requires: "All key personnel must hold an active Top Secret clearance."', none)).quote).toBe('fail');
    expect(rows(audit("Email the CO using the district's wording: \"All key personnel must hold an active Top Secret clearance.\"", none)).quote).toBe('fail');
  });

  it('P2 #5: a later turn that marks a programme pending or applying clears the earlier held status', () => {
    const turns = ['We are HUBZone certified.', 'Actually, our HUBZone certification is still pending.'];
    const st = customerStatus(turns)!;
    expect(st.held.has('hubzone')).toBe(false);
    expect(st.negated.has('hubzone')).toBe(false);
    expect(customerStatus(turns.join('\n'))!.held.has('hubzone')).toBe(false);
    expect(customerStatus(['We are 8(a) certified.', 'We are now applying for 8(a).'])!.held.has('8(a)')).toBe(false);
    const small = customerStatus(['We are a small business.', 'Actually, our small business status is still pending.'])!;
    expect(small.held.has('small')).toBe(false);
    // An unrelated programme stays held.
    expect(customerStatus(['We are WOSB certified.', 'Our HUBZone certification is still pending.'])!.held.has('wosb')).toBe(true);
  });
});

describe('PR #3569 Reviewer B @000a07f3 (P2 multi-run distinct, P2 quotesIn dots, P3 nits)', () => {
  const res = (list: unknown[]) => JSON.stringify({ awards: list, _meta: { result_state: 'results' } });
  const trace = (answer: string, calls: Array<Record<string, unknown>> = []) => ({ answer, tool_calls: calls as never[] });
  const qNone = 'How do we win Army paving work?';
  const fateOf = (f: { records: Array<{ id: string; fate: string }> }) => Object.fromEntries(f.records.map((r) => [r.id, r.fate]));

  it('P2 #1: distinct never_retrieved excludes refUnsupported / refTruncated / refUnknown / parent IDVs, matching scorecard()', async () => {
    const { aggregateDistinctRuns, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const parentKey = 'CONT_AWD_W912DY24F0002_9700_W912DY24D0001_9700';
    const refAnswer = 'Pursue W1AB1226F0101, W1AB1226F0777, W912DY24D0001, W912DY24F0002 and W1AB1226F0888.';
    const ref = trace(refAnswer, [
      { tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }, { generated_unique_award_id: parentKey }]) },
    ]);
    const cand = trace('No contract ids here.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0999' }]) }]);
    const card = scorecard(qNone, cand, ref, 'Q1', 1);
    // scorecard: the parent IDV and the unsupported id are not misses; only returned records are.
    expect(card.missed.map((m) => m.id).sort()).toEqual(['W1AB1226F0101', 'W912DY24F0002']);
    expect(card.refUnsupported.sort()).toEqual(['W1AB1226F0777', 'W1AB1226F0888']);
    const distinct = aggregateDistinctRuns([{
      id: 'Q1', question: qNone,
      candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }],
      references: [{ run: 1, trace: ref }, { run: 2, trace: ref }],
    }]);
    expect(fateOf(distinct)).toEqual({ W1AB1226F0101: 'never_retrieved', W912DY24F0002: 'never_retrieved' });
    expect(distinct.counts.never_retrieved).toBe(2);

    // A cut or unrecorded REFERENCE excerpt leaves its absent ids out entirely (refTruncated / refUnknown), never a miss.
    for (const refCall of [{ tool: 'search_past_contracts', truncated: true, result_excerpt: '{"awards":[{"piid":"W1AB1226F0101"},{"piid":"W1AB12' }, { tool: 'search_past_contracts' }]) {
      const r2 = trace('Pursue W1AB1226F0101 and W1AB1226F0777.', [refCall]);
      const c2 = scorecard(qNone, cand, r2, 'Q1', 1);
      expect([...c2.refTruncated, ...c2.refUnknown].sort()).toEqual(['W1AB1226F0101', 'W1AB1226F0777']);
      const d2 = aggregateDistinctRuns([{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }], references: [{ run: 1, trace: r2 }] }]);
      expect(d2.records).toEqual([]);
    }
  });

  it('P2 #1: customer-supplied ids in question/attachments are candidate evidence (retrieved_not_used, never never_retrieved)', async () => {
    const { aggregateDistinctRuns, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const q = 'We already hold contract W1AB1226F0555 and want more.';
    const attachments = 'Prior award PIID W1AB1226F0666 from our capability statement.';
    const ref = trace('Study W1AB1226F0555 and W1AB1226F0666.');
    const cand = trace('Nothing specific.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0999' }]) }]);
    const card = scorecard(q, cand, ref, 'Q1', 1, attachments);
    expect(card.missed.map((m) => [m.id, m.fate])).toEqual([['W1AB1226F0555', 'retrieved_not_written'], ['W1AB1226F0666', 'retrieved_not_written']]);
    const distinct = aggregateDistinctRuns([{
      id: 'Q1', question: q, attachments,
      candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }],
      references: [{ run: 1, trace: ref }],
    }]);
    expect(fateOf(distinct)).toEqual({ W1AB1226F0555: 'retrieved_not_used', W1AB1226F0666: 'retrieved_not_used' });
    expect(distinct.counts.never_retrieved).toBe(0);
  });

  it('P2 #1: failed calls are no evidence; unrecorded and cut-JSON excerpts make absence unknown, never never_retrieved', async () => {
    const { aggregateDistinctRuns } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const ref = trace('Pursue W1AB1226F0101.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }]) }]);
    const whole = { tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0999' }]) };
    const fateWith = (extra: Record<string, unknown>) => {
      const cand = trace('Plan.', [whole, extra]);
      const d = aggregateDistinctRuns([{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }], references: [{ run: 1, trace: ref }] }]);
      return fateOf(d).W1AB1226F0101;
    };
    const hit = res([{ piid: 'W1AB1226F0101' }]);
    // is_error / tool_error: the excerpt is not a retrieval, and the absence is a real miss.
    expect(fateWith({ tool: 'search_past_contracts', is_error: true, result_excerpt: hit })).toBe('never_retrieved');
    expect(fateWith({ tool: 'search_past_contracts', tool_error: true, result_excerpt: hit })).toBe('never_retrieved');
    // A soft error payload that also carries a truncated flag returned nothing: not a cut result either.
    expect(fateWith({ tool: 'search_past_contracts', truncated: true, result_excerpt: JSON.stringify({ ok: false, error: 'upstream timeout' }) })).toBe('never_retrieved');
    // No recorded excerpt, and an unparseable (cut) JSON excerpt: the record may have been retrieved.
    expect(fateWith({ tool: 'search_past_contracts' })).toBe('unknown_truncated');
    expect(fateWith({ tool: 'search_past_contracts', result_excerpt: '{"awards":[{"piid":"W1AB12' })).toBe('unknown_truncated');
    expect(fateWith({ tool: 'search_past_contracts', truncated: true, result_excerpt: '{"awards":[{"piid":"W1AB12' })).toBe('unknown_truncated');
    // A good excerpt that holds it is retrieved, not used.
    expect(fateWith({ tool: 'search_past_contracts', result_excerpt: hit })).toBe('retrieved_not_used');
    // A requested run whose trace is missing, errored, or empty is unknown too.
    const unseen = aggregateDistinctRuns([{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: trace('Plan.', [whole]) }, { run: 2, trace: null }], references: [{ run: 1, trace: ref }] }]);
    expect(fateOf(unseen).W1AB1226F0101).toBe('unknown_truncated');
    const errored = aggregateDistinctRuns([{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: trace('Plan.', [whole]) }, { run: 2, trace: { ...trace(''), error: 'timeout' } }], references: [{ run: 1, trace: ref }] }]);
    expect(fateOf(errored).W1AB1226F0101).toBe('unknown_truncated');
  });

  it('P3: scorecard notRecords reads the customer question/attachments like idFates() (a labelled UEI is not an own find)', async () => {
    const { scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const cand = trace('Our company ZCCVJNG4D9R3 can bid.', [{ tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: [{ vendor_code: 'ZCCVJNG4D9R3', piid: 'W1AB1226F0101' }] }) }]);
    const ref = trace('Plan only.');
    expect(scorecard('Our UEI ZCCVJNG4D9R3 is registered.', cand, ref, 'Q1', 1).candidate.ownFinds).toEqual([]);
    expect(scorecard('Our firm is registered.', cand, ref, 'Q1', 1, 'SAM profile: UEI ZCCVJNG4D9R3').candidate.ownFinds).toEqual([]);
    expect(scorecard('Our firm is registered.', cand, ref, 'Q1', 1).candidate.ownFinds).toEqual(['ZCCVJNG4D9R3']);
  });

  it('P3: an error payload never marks a purchasing or audit evidence set as cut', () => {
    const softCut: AuditCall = { tool: 'search_past_contracts', truncated: true, result_excerpt: JSON.stringify({ ok: false, error: 'timeout' }) };
    // The unsupported office code on a recommending line stays needs_review: no purchasing evidence was cut, and the failed call is not "unknown".
    const r = audit('Pursue W1AB1226F0777 via office N00019 now.', [softCut]);
    expect(rows(r).buyer).toBe('needs_review');
    const q = audit('The solicitation states: "All key personnel must hold an active Top Secret clearance."', [softCut]);
    expect(rows(q).quote).toBe('fail');
    const cutNotError = audit('The solicitation states: "All key personnel must hold an active Top Secret clearance."', [{ tool: 'lookup_solicitation', truncated: true, result_excerpt: '{"description":"All key' }]);
    expect(rows(cutNotError).quote).toBe('truncated');
  });

  it('P2 #2: a "." in an email, domain, honorific, or "ext." does not make an outreach script an attributed quote', () => {
    const none: AuditCall[] = [];
    const examples = [
      'Email Jane Doe (jane.doe@army.mil) about the solicitation: "We specialize in paving and want to introduce our firm."',
      'Email Jane Doe (jane.doe@army.mil) and say: "We are a small paving firm in Texas."',
      'Call Ms. Smith and say: "We specialize in paving and want to introduce our firm."',
      'Call the CO at 202-555-0100 (ext. 4) and say: "We specialize in paving and want to introduce our firm."',
      'Call Dr. Jones at the DLA.gov help desk (ext. 12) and say: "We specialize in paving and want to introduce our firm."',
      'Ask Mr. Lee (lee@dla.mil) and say: "We specialize in paving and want to introduce our firm."',
    ];
    for (const a of examples) {
      const r = audit(a, none);
      expect(rows(r).quote, a).not.toBe('fail');
      expect(r.find((x) => x.row === 'quote')!.findings.filter((f) => f.severity === 'hard'), a).toEqual([]);
    }
    expect(rows(audit(examples[0], none)).quote).toBe('pass');
    expect(rows(audit(examples[2], none)).quote).toBe('pass');
  });

  it('P2 #2: real ungrounded notice/solicitation quotes still hard-fail around the same dots', () => {
    const none: AuditCall[] = [];
    const claim = '"All key personnel must hold an active Top Secret clearance."';
    for (const a of [
      `The solicitation states: ${claim}`,
      `Call Ms. Smith. The solicitation states: ${claim}`,
      `Email jane.doe@army.mil. Section L of the RFP requires: ${claim}`,
      `The solicitation (POC jane.doe@army.mil, ext. 4) states: ${claim}`,
      `Per the notice at sam.gov, the notice says: ${claim}`,
      `Per the solicitation posted on sam.gov the requirement reads: ${claim}`,
    ]) expect(rows(audit(a, none)).quote, a).toBe('fail');
  });

  it('P2 #2 (T5): dotted/abbreviated runs near the quote stay linear-time', () => {
    const none: AuditCall[] = [];
    const filler = 'a.b '.repeat(60) + 'Ms.'.repeat(60) + '.'.repeat(200);
    const t0 = Date.now();
    audit(`Email ${filler} ${filler}: "We specialize in paving and want to introduce our firm."`, none);
    audit(`The solicitation ${filler}${filler} says: "All key personnel must hold an active Top Secret clearance."`, none);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('P3: an implied programme (HUBZone -> small) is not re-added after a later turn marks it pending', () => {
    const later = customerStatus(['We are HUBZone certified.', 'We are applying for small business status.'])!;
    expect(later.held.has('hubzone')).toBe(true);
    expect(later.held.has('small')).toBe(false);
    const sameTurn = customerStatus(['We are HUBZone certified, but we are not sure whether we are a small business.'])!;
    expect(sameTurn.held.has('small')).toBe(false);
    // A later explicit statement about the holder re-establishes the implication; an affirmative small statement is held.
    expect(customerStatus(['We are applying for small business status.', 'We are HUBZone certified.'])!.held.has('small')).toBe(true);
    expect(customerStatus(['We are applying for small business status.', 'Now we are a small business.'])!.held.has('small')).toBe(true);
    // Nothing pending: the implication still holds.
    expect(customerStatus(['We are HUBZone certified.'])!.held.has('small')).toBe(true);
  });
});

describe('PR #3569 Reviewer B @13e48bcb (P2 distinct ownFinds, P2 quotesIn, P2 customerStatus splitting, P3 nits)', () => {
  const res = (list: unknown[]) => JSON.stringify({ awards: list, _meta: { result_state: 'results' } });
  const trace = (answer: string, calls: Array<Record<string, unknown>> = []) => ({ answer, tool_calls: calls as never[] });
  const qNone = 'How do we win Army paving work?';
  const none: AuditCall[] = [];
  const claim = '"All key personnel must hold an active Top Secret clearance."';
  const script = '"We specialize in paving and want to introduce our firm."';

  it('P2 #1: a record the candidate cites in r1 and the reference cites in r2 is in referenceRecords only, never also ownFinds', async () => {
    const { aggregateDistinctRuns, distinctOwnFinds, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const hit = { tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }, { piid: 'W1AB1226F0202' }]) };
    const cand = trace('Pursue W1AB1226F0101 and W1AB1226F0202.', [hit]);
    // r1 reference cites only F0202; r2 reference cites F0101 (candidate-r1 sees F0101 as an own find per-card).
    const ref1 = trace('Pursue W1AB1226F0202.', [hit]);
    const ref2 = trace('Pursue W1AB1226F0101.', [hit]);
    const cards = [scorecard(qNone, cand, ref1, 'Q1', 1), scorecard(qNone, cand, ref2, 'Q1', 2)];
    expect(cards[0].candidate.ownFinds).toEqual(['W1AB1226F0101']);
    expect(cards[1].candidate.ownFinds).toEqual(['W1AB1226F0202']);
    const parts = [{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }], references: [{ run: 1, trace: ref1 }, { run: 2, trace: ref2 }] }];
    expect(distinctOwnFinds(cards, parts)).toEqual([]);
    const referenceRecords = aggregateDistinctRuns(parts).records.map((r) => r.id);
    expect(referenceRecords.sort()).toEqual(['W1AB1226F0101', 'W1AB1226F0202']);
    // A cross-QUESTION overlap is subtracted too (the union spans every part).
    const other = { id: 'Q2', question: qNone, candidates: [{ run: 1, trace: trace('x') }, { run: 2, trace: trace('x') }], references: [{ run: 1, trace: trace('Use W1AB1226F0101.') }, { run: 2, trace: null }] };
    const candOnly = trace('Found W1AB1226F0101 and W1AB1226F0303.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }, { piid: 'W1AB1226F0303' }]) }]);
    const c1 = scorecard(qNone, candOnly, trace('Nothing.'), 'Q1', 1);
    expect(c1.candidate.ownFinds.sort()).toEqual(['W1AB1226F0101', 'W1AB1226F0303']);
    expect(distinctOwnFinds([c1], [{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: candOnly }], references: [{ run: 1, trace: trace('Nothing.') }] }, other])).toEqual(['W1AB1226F0303']);
    // Disjointness invariant over the whole summary.
    const own = new Set(distinctOwnFinds(cards, parts));
    for (const id of referenceRecords) expect(own.has(id)).toBe(false);
  });

  it('P2 #1: a card with no reference trace (missing/errored) never counts as comparative "found on its own"', async () => {
    const { distinctOwnFinds, comparableCards, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const cand = trace('Pursue W1AB1226F0101.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }]) }]);
    const noRef = scorecard(qNone, cand, null, 'Q1', 1);
    expect(noRef.reference).toBeNull();
    expect(noRef.candidate.ownFinds).toEqual(['W1AB1226F0101']);
    expect(comparableCards([noRef])).toEqual([]);
    const parts = [{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }], references: [{ run: 1, trace: null }, { run: 2, trace: null }] }];
    expect(distinctOwnFinds([noRef], parts)).toEqual([]);
    // A run with a reference still counts next to a run without one.
    const withRef = scorecard(qNone, cand, trace('Nothing.'), 'Q1', 2);
    expect(distinctOwnFinds([noRef, withRef], parts)).toEqual(['W1AB1226F0101']);
  });

  it('P2 #2: abbreviations, dotted acronyms and initials inside an outreach script do not hard-fail', () => {
    const cases = [
      `Email the U.S. Army Corps of Engineers contracting officer and say: ${script}`,
      `Email the contracting officer in Washington, D.C. and say: ${script}`,
      `Email the Dept. of Transportation buyer and say: ${script}`,
      `Call Acme Inc. and say: ${script}`,
      `Email Widgets Co. and say: ${script}`,
      `Call Bolt Corp. and say: ${script}`,
      `Email John A. Smith and say: ${script}`,
      `Call the U.S. Army Corps of Engineers and ask: ${script}`,
    ];
    for (const a of cases) {
      const r = audit(a, none);
      expect(rows(r).quote, a).not.toBe('fail');
      expect(r.find((x) => x.row === 'quote')!.findings.filter((f) => f.severity === 'hard'), a).toEqual([]);
    }
  });

  it('P2 #2: a real source quote after the same abbreviations still hard-fails', () => {
    for (const a of [
      `Call the U.S. Army Corps. The solicitation states: ${claim}`,
      `Email John A. Smith at the Dept. of Defense. The solicitation states: ${claim}`,
      `The U.S. solicitation states: ${claim}`,
    ]) expect(rows(audit(a, none)).quote, a).toBe('fail');
  });

  it('P2 #2 false-pass (a): an explicit "district\'s wording:" after an outreach clause is an attributed quote even with an earlier source noun', () => {
    for (const a of [
      `Per the solicitation, email the CO and quote the district's wording: ${claim}`,
      `Per the notice, ask the CO to confirm and use the agency's wording: ${claim}`,
    ]) expect(rows(audit(a, none)).quote, a).toBe('fail');
    // An incidental record reference before the lead, with no explicit intro, stays an outreach script.
    expect(rows(audit(`On the solicitation, email the CO and say: ${script}`, none)).quote).toBe('pass');
    // The quoted wording is grounded: no fail.
    const grounded: AuditCall = { tool: 'lookup_solicitation', result_excerpt: JSON.stringify({ description: 'All key personnel must hold an active Top Secret clearance.', _meta: { result_state: 'results' } }) };
    expect(rows(audit(`Per the solicitation, email the CO and quote the district's wording: ${claim}`, [grounded])).quote).toBe('pass');
  });

  it('P2 #2 false-pass (b): "the solicitation at sam.gov states:" is a source subject verb even when "email" appears earlier', () => {
    for (const a of [
      `Email the CO and confirm that the solicitation at sam.gov states: ${claim}`,
      `Email jane.doe@army.mil, noting the RFP posted on sam.gov states: ${claim}`,
      `Call the CO and check the notice on sam.gov says: ${claim}`,
    ]) expect(rows(audit(a, none)).quote, a).toBe('fail');
    // A coaching script with a dotted domain but no source subject stays a script.
    expect(rows(audit(`Email jane.doe@army.mil, visit sam.gov and say: ${script}`, none)).quote).toBe('pass');
  });

  it('P2 #4: customerStatus keeps status and negation across U.S., St., D.C. and decimal dollar figures', () => {
    const a = customerStatus('We are a U.S. small business, not 8(a).')!;
    expect(a).not.toBeNull();
    expect(a.held.has('small')).toBe(true);
    expect(a.negated.has('8(a)')).toBe(true);
    const b = customerStatus('We are a St. Louis HUBZone firm.')!;
    expect(b).not.toBeNull();
    expect(b.held.has('hubzone')).toBe(true);
    const c = customerStatus('We are based in Washington, D.C. and are SDVOSB certified.')!;
    expect(c).not.toBeNull();
    expect(c.held.has('sdvosb')).toBe(true);
    const d = customerStatus('We are a small business doing $2.5M in revenue, not 8(a).')!;
    expect(d).not.toBeNull();
    expect(d.held.has('small')).toBe(true);
    expect(d.negated.has('8(a)')).toBe(true);
    // Real sentence boundaries still split: a later sentence is its own statement.
    const e = customerStatus('We are a small business. We are not HUBZone.')!;
    expect(e.held.has('small')).toBe(true);
    expect(e.negated.has('hubzone')).toBe(true);
    expect(customerStatus('Is the U.S. HUBZone set-aside worth it?')).toBeNull();
  });

  it('P3: an empty non-truncated purchasing excerpt is unknown evidence, like an unrecorded one', () => {
    const base = 'Pursue W1AB1226F0777 via office N00019 now.';
    expect(rows(audit(base, [{ tool: 'search_past_contracts', result_excerpt: '' }])).buyer).toBe('unknown');
    expect(rows(audit(base, [{ tool: 'search_past_contracts' }])).buyer).toBe('unknown');
    expect(rows(audit(base, [{ tool: 'search_past_contracts', truncated: true, result_excerpt: '' }])).buyer).toBe('truncated');
    expect(rows(audit(base, [{ tool: 'search_federal_contacts', result_excerpt: '' }])).buyer).toBe('needs_review');
  });
});

describe('PR #3569 Reviewer B @13896a89 (P2 sentence boundaries, P2 wording intro, P2 empty excerpt, P3 distinct ownFinds)', () => {
  const none: AuditCall[] = [];
  const claim = '"All key personnel must hold an active Top Secret clearance."';
  const script = '"We specialize in paving and want to introduce our firm."';
  const res = (list: unknown[]) => JSON.stringify({ awards: list, _meta: { result_state: 'results' } });
  const trace = (answer: string, calls: Array<Record<string, unknown>> = []) => ({ answer, tool_calls: calls as never[] });
  // Each ends a sentence: a post-nominal abbreviation, a section label, a dotted acronym, a single-letter label.
  const qNoFigures = 'How do we win Army paving work?';
  const sentenceEnders = ['Option A.', 'Acme Inc.', 'Washington, D.C.', 'the U.S.', 'Section L.', 'Plan B.', 'Helena, MT.', 'the CO.'];

  it('P2 #1 Value: a hedge in the sentence ending in "Option A." / "Acme Inc." / "D.C." / "U.S." / "Section L." never covers the next sentence', () => {
    for (const end of sentenceEnders) {
      const a = `Estimated at about $1M for ${end} The exact fee is $9 million.`;
      expect(rows(audit(a, none)).value, a).toBe('fail');
    }
  });

  it('P2 #1 Value: an abbreviation inside one sentence is still one statement ("Acme Inc. is", "John A. Smith", "U.S. Army", "No. 5")', () => {
    for (const a of [
      'Estimated for Acme Inc. at $9 million.',
      'Estimated for John A. Smith at $9 million.',
      'Estimated for the U.S. Army at $9 million.',
      'Estimated for Mt. Rainier at $9 million.',
      'Estimated for Solicitation No. 5 at $9 million.',
      'Estimated for the Dept. of Defense at $9 million.',
    ]) expect(rows(audit(a, none)).value, a).toBe('needs_review');
  });

  it('P2 #1 Date: a hedged date in the sentence ending in an abbreviation or label never covers the next sentence', () => {
    for (const end of sentenceEnders) {
      const a = `Expected around 2027 for ${end} The award is on March 3, 2031.`;
      expect(rows(audit(a, none)).date, a).toBe('needs_review');
    }
    // One sentence: "Inc." continues into a lowercase word, so the hedge still covers the date.
    expect(rows(audit('Expected around Acme Inc. award on March 3, 2031.', none)).date).toBe('pass');
  });

  it('P2 #1 Constraint: an exclusion in the sentence ending in an abbreviation or label never qualifies the next recommendation', () => {
    const q = 'We do not hold 8(a) status.';
    for (const end of sentenceEnders) {
      const a = `Skip ${end} Pursue the 8(a) set-aside order.`;
      expect(rows(audit(a, none, q)).constraint, a).toBe('needs_review');
    }
    // One sentence: the qualifier after the abbreviation still qualifies the action.
    for (const a of [
      'Pursue the 8(a) set-aside order for Acme Inc. only as a subcontractor.',
      'Pursue the 8(a) set-aside order for Mt. Rainier only if you hold it.',
      'Pursue the 8(a) set-aside order for John A. Smith only if you hold it.',
      'Pursue the 8(a) set-aside order for the U.S. Army only if you hold it.',
    ]) expect(rows(audit(a, none, q)).constraint, a).toBe('pass');
  });

  it('P2 #1 Quote: a source noun in the sentence ending in an abbreviation or label never attributes the next sentence\'s quote', () => {
    for (const end of sentenceEnders) {
      const a = `Check the solicitation for ${end} ${script}`;
      expect(rows(audit(a, none)).quote, a).toBe('needs_review');
      // A real source sentence after the abbreviation still attributes and fails.
      const b = `Call ${end} The solicitation states: ${claim}`;
      expect(rows(audit(b, none)).quote, b).toBe('fail');
    }
    // The same abbreviations INSIDE the attributing sentence still attribute it.
    for (const a of [
      `The notice for Acme Inc. says: ${claim}`,
      `The U.S. Army solicitation states: ${claim}`,
      `Per the RFP for John A. Smith at the Dept. of Defense, the solicitation states: ${claim}`,
    ]) expect(rows(audit(a, none)).quote, a).toBe('fail');
  });

  it('P2 #1 customerStatus: a later sentence after "Option A." / "Acme Inc." / "D.C." / "U.S." / "Section L." is its own statement', () => {
    for (const end of sentenceEnders) {
      const a = customerStatus(`We are not sure about ${end} We are HUBZone certified.`)!;
      expect(a, end).not.toBeNull();
      expect(a.held.has('hubzone'), end).toBe(true);
      const b = customerStatus(`We are HUBZone certified for ${end} We are not 8(a).`)!;
      expect(b.held.has('hubzone'), end).toBe(true);
      expect(b.negated.has('8(a)'), end).toBe(true);
    }
    expect(customerStatus('Is this a recompete? No. We are HUBZone certified.')!.held.has('hubzone')).toBe(true);
  });

  it('P2 #1 customerStatus: abbreviations and initials inside one statement still do not split it', () => {
    for (const q of [
      'We are HUBZone certified and owned by John A. Smith, not 8(a).',
      'We are HUBZone certified and sell to the U.S. Army, not 8(a).',
      'We are HUBZone certified and based near Mt. Rainier, not 8(a).',
      'We are HUBZone certified and teamed with Acme Inc. not 8(a).',
      'We are HUBZone certified and work with the Dept. of Defense, not 8(a).',
    ]) {
      const st = customerStatus(q)!;
      expect(st.held.has('hubzone'), q).toBe(true);
      expect(st.negated.has('8(a)'), q).toBe(true);
    }
  });

  it('P2 #2: "using this wording:" is the customer\'s script, but "<source> wording:" attributes the quote', () => {
    expect(rows(audit(`Email the CO about the solicitation using this wording: ${claim}`, none)).quote).toBe('pass');
    expect(rows(audit(`Email the CO about the notice and use this wording: ${claim}`, none)).quote).toBe('pass');
    expect(rows(audit(`Please email agency wording: ${claim}`, none)).quote).toBe('fail');
    expect(rows(audit(`Email the CO using the district's wording: ${claim}`, none)).quote).toBe('fail');
    expect(rows(audit(`Per the notice, ask the CO to confirm the RFP's exact wording: ${claim}`, none)).quote).toBe('fail');
    // Grounded wording still passes.
    const grounded: AuditCall = { tool: 'lookup_solicitation', result_excerpt: JSON.stringify({ description: 'All key personnel must hold an active Top Secret clearance.', _meta: { result_state: 'results' } }) };
    expect(rows(audit(`Please email agency wording: ${claim}`, [grounded])).quote).toBe('pass');
  });

  it('P2 #3: an empty or whitespace-only non-truncated result_excerpt is unrecorded in auditAnswer, exactly like undefined', () => {
    for (const excerpt of [undefined, '', '  \n ']) {
      const r = audit('The contract is worth $2.4 million.', [{ tool: 'search_past_contracts', result_excerpt: excerpt }], qNoFigures);
      expect(rows(r).value, JSON.stringify(excerpt)).toBe('unknown');
    }
    expect(rows(audit('The contract is worth $2.4 million.', [{ tool: 'search_past_contracts', truncated: true, result_excerpt: '' }], qNoFigures)).value).toBe('truncated');
    // Another call with real evidence does not hide the unrecorded one.
    expect(rows(audit('The contract is worth $2.4 million.', [{ tool: 'search_past_contracts', result_excerpt: '' }, award], qNoFigures)).value).toBe('unknown');
  });

  it('P2 #3: an empty non-truncated result_excerpt makes a candidate miss unknown in scorecard() and aggregateDistinctRuns(), like an absent one', async () => {
    const { aggregateDistinctRuns, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const whole = { tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0999' }]) };
    const ref = trace('Pursue W1AB1226F0101.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }]) }]);
    const qNone = 'How do we win Army paving work?';
    for (const excerpt of [undefined, '', '   ']) {
      const cand = trace('Plan.', [whole, { tool: 'search_past_contracts', result_excerpt: excerpt }]);
      const label = JSON.stringify(excerpt);
      expect(scorecard(qNone, cand, ref, 'Q1', 1).missed.find((m) => m.id === 'W1AB1226F0101')?.fate, label).toBe('unknown_unrecorded');
      const d = aggregateDistinctRuns([{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: cand }, { run: 2, trace: cand }], references: [{ run: 1, trace: ref }] }]);
      expect(d.records.find((r) => r.id === 'W1AB1226F0101')?.fate, label).toBe('unknown_truncated');
      // The same empty excerpt on the REFERENCE leaves its ids unknown, never unsupported.
      const refEmpty = trace('Pursue W1AB1226F0101.', [{ tool: 'search_past_contracts', result_excerpt: excerpt }]);
      const sRef = scorecard(qNone, trace('Plan.', [whole]), refEmpty, 'Q1', 1);
      expect(sRef.refUnknown, label).toEqual(['W1AB1226F0101']);
      expect(sRef.refUnsupported, label).toEqual([]);
    }
    // A cut empty excerpt stays cut, not unrecorded.
    const cut = scorecard(qNone, trace('Plan.', [whole, { tool: 'search_past_contracts', truncated: true, result_excerpt: '' }]), ref, 'Q1', 1);
    expect(cut.missed.find((m) => m.id === 'W1AB1226F0101')?.fate).toBe('unknown_truncated');
  });

  it('P3: distinctOwnFinds ignores an errored reference trace, as aggregateDistinctRuns() does', async () => {
    const { aggregateDistinctRuns, distinctOwnFinds, scorecard } = await import('../../../scripts/eval/app-arm/answer-audit.mts');
    const qNone = 'How do we win Army paving work?';
    const cand = trace('Pursue W1AB1226F0101.', [{ tool: 'search_past_contracts', result_excerpt: res([{ piid: 'W1AB1226F0101' }]) }]);
    const erroredRef = { ...trace('Pursue W1AB1226F0101.'), error: 'timeout' };
    const goodRef = trace('Nothing.');
    const cards = [scorecard(qNone, cand, goodRef, 'Q1', 1)];
    const parts = [{ id: 'Q1', question: qNone, candidates: [{ run: 1, trace: cand }], references: [{ run: 1, trace: goodRef }, { run: 2, trace: erroredRef }] }];
    expect(aggregateDistinctRuns(parts).records).toEqual([]);
    expect(distinctOwnFinds(cards, parts)).toEqual(['W1AB1226F0101']);
  });
});
