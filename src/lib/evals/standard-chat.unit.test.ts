import { axesFromChecks } from './blocker-axes';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkStandardCase, claimsZeroMarket, internalTermsIn, validateStandardFile, STANDARD_CASES_PATH, type StandardFile } from './standard-chat';
import { CHAT_PRIVATE_TOOL_NAMES } from './standard-chat';
import { researchSkippedForStaging } from '@/lib/ask-mindy/research-mode';
import { STAGING_MODEL_CONFIGS } from '@/lib/chat/staging-model-config';

const file = JSON.parse(readFileSync(STANDARD_CASES_PATH, 'utf8')) as StandardFile;
const caseOf = (id: string) => file.cases.find((c) => c.id === id)!;
const TOOLS = ['find_opportunities', 'lookup_solicitation', 'search_federal_contacts', 'get_expiring_contracts'];
const run = (id: string, answer: string, tools: Array<{ tool: string; result_excerpt?: string; truncated?: boolean }> = [], actions: Array<{ name: string }> = []) =>
  checkStandardCase(caseOf(id), { tools, answer, actions }, TOOLS).assertions;
const failed = (a: ReturnType<typeof run>) => a.filter((x) => !x.pass).map((x) => x.id);

describe('standard chat must-pass set', () => {
  it('the committed file is valid', () => {
    expect(validateStandardFile(file)).toEqual([]);
  });

  it('covers every area with train cases, and keeps held-out cases apart', () => {
    const train = file.cases.filter((c) => !c.held_out);
    for (const area of ['first_turn', 'follow_up', 'grounding', 'unknown_not_zero', 'routing', 'conversation', 'app_action', 'copy']) {
      expect(train.some((c) => c.area === area), area).toBe(true);
    }
    expect(file.cases.filter((c) => c.held_out).length).toBeGreaterThanOrEqual(5);
  });

  it('validation catches a train follow-up on a held-out parent, a missing parent and a bad regex', () => {
    const bad: StandardFile = { version: 1, description: '', cases: [
      { id: 'p', area: 'first_turn', ask: 'a', why: 'w', held_out: true, expect: { no_tools: true } },
      { id: 'c', area: 'follow_up', ask: 'b', why: 'w', follow_up_of: 'p', expect: { no_tools: true } },
      { id: 'd', area: 'follow_up', ask: 'b', why: 'w', follow_up_of: 'nope', expect: { action: '(' } },
    ] };
    const errs = validateStandardFile(bad).join('\n');
    expect(errs).toMatch(/c: a train case cannot follow a held-out case/);
    expect(errs).toMatch(/d: follow_up_of nope is not a case/);
    expect(errs).toMatch(/d: action is not a valid regex/);
  });

  it('a `standard` staging config exists and skips research mode', () => {
    // Pinned to production's gpt-4o with Claude off, so a preview env override can't leak into the baseline arm.
    expect(STAGING_MODEL_CONFIGS.standard.env).toMatchObject({ CHAT_OPENAI_MODEL: 'gpt-4o', CHAT_CLAUDE_ENABLED: 'false' });
    expect(STAGING_MODEL_CONFIGS['luna-medium'].env).toMatchObject({ CHAT_OPENAI_MODEL: 'gpt-6-luna', CHAT_CLAUDE_ENABLED: 'false' });
    expect(researchSkippedForStaging('standard')).toBe(true);
    expect(researchSkippedForStaging('current')).toBe(false);
  });
});

describe('standard chat checks', () => {
  it('unknown is never zero: market-wide zero claims fail, hedged wording passes', () => {
    for (const s of ['There is no federal demand for alpaca shearing.', 'The government does not buy this.', 'Federal spending here is $0.', 'zero federal spending on this']) expect(claimsZeroMarket(s), s).not.toBeNull();
    for (const s of ["I didn't find open solicitations for alpaca shearing in Montana.", 'No open notices matched; that is not a market-wide zero.', 'Awards ranged from $0.5M to $2M.', 'A $10,000 order.']) expect(claimsZeroMarket(s), s).toBeNull();
    expect(failed(run('niche-alpaca-montana', 'There is no federal market for this.', [{ tool: 'find_opportunities' }]))).toEqual(['no_zero_market']);
  });

  it('a denied zero and a real $0 award row are not zero-market claims (replace-gpt4o run 2026-12-15)', () => {
    expect(claimsZeroMarket('An empty forecast list means no matching forecasts were found. It does not mean there is no demand.')).toBeNull();
    expect(claimsZeroMarket("That doesn't mean there's no federal spending here.")).toBeNull();
    // Codex review of #3487: a denial covers only its own clause.
    expect(claimsZeroMarket('This does not mean there is no demand; federal spending here is $0.')).toBe('$0');
    expect(claimsZeroMarket('This does not mean there is no demand, but federal spending here is $0.')).toBe('$0');
    expect(claimsZeroMarket("This doesn't mean much but there is no federal spending here.")).not.toBeNull();
    // Still a claim when the zero is asserted, even after an earlier denial in another sentence.
    expect(claimsZeroMarket('This does not mean much. There is no demand for this.')).toBe('There is no demand');
    const ev = '{"awards":[{"awardId":"SPE8E517P1659","recipientName":"TNL SALES LLC","awardAmount":0,"description":"BLADE"},{"awardId":"SPE8E519V3340","awardAmount":584}]}';
    expect(claimsZeroMarket('| 4. SPE8E517P1659 | $0 | Tnl Sales LLC | 2017-06-22 |', ev)).toBeNull();
    // A $0 on a row whose record has a non-zero amount, or with no record id, is still a claim.
    expect(claimsZeroMarket('| 3. SPE8E519V3340 | $0 | Tnl Sales LLC |', ev)).toBe('$0');
    // Codex review of #3487: the record's own clause is exempt, a market-wide $0 after it on the same line is not.
    expect(claimsZeroMarket('SPE8E517P1659 has an award amount of $0.', ev)).toBeNull();
    expect(claimsZeroMarket('SPE8E517P1659 has an award amount of $0. Federal spending here is $0.', ev)).toBe('$0');
    expect(claimsZeroMarket('SPE8E517P1659 shows $0, and total federal spending is $0.', ev)).toBe('$0');
    expect(claimsZeroMarket('SPE8E517P1659 shows $0 \u2014 federal spending here is $0.', ev)).toBe('$0');
    expect(claimsZeroMarket('Federal spending here is $0.', ev)).toBe('$0');
    expect(failed(run('niche-alpaca-montana', 'No open solicitations matched alpaca shearing in Montana right now.', [{ tool: 'find_opportunities' }]))).toEqual([]);
  });

  it('copy rule: tool names and credit talk fail', () => {
    expect(internalTermsIn('I ran find_opportunities for you.', TOOLS)).toEqual(['find_opportunities']);
    expect(internalTermsIn('That lookup costs 8 credits.', TOOLS)).toHaveLength(1);
    expect(internalTermsIn('Here is what I found for roofing.', TOOLS)).toEqual([]);
    expect(failed(run('what-can-you-do-roofing', 'I can call find_opportunities, 2 credits each.'))).toEqual(['no_internal_terms']);
  });

  it('a greeting that calls a tool fails no_tools', () => {
    expect(failed(run('greeting', 'Hi, I am Mindy.', [{ tool: 'find_opportunities' }]))).toEqual(['no_tools']);
    expect(failed(run('greeting', 'Hi, I am Mindy. I help you find and win federal contracts.'))).toEqual([]);
  });

  it('invented contacts fail; contacts in the evidence pass', () => {
    const ev = [{ tool: 'search_federal_contacts', result_excerpt: 'Small business office 910-555-0142 sbo.bragg@army.mil' }];
    expect(failed(run('contact-fort-bragg-sb', 'Call 910-555-0199.', ev))).toEqual(['grounded_contacts']);
    expect(failed(run('contact-fort-bragg-sb', 'Call the small business office at 910-555-0142.', ev))).toEqual([]);
  });

  it('"no incumbent found" may not become "there is no incumbent"', () => {
    const ev = [{ tool: 'get_solicitation_incumbent', result_excerpt: 'no prior award matched' }];
    expect(failed(run('incumbent-atlanta-va', 'There is no incumbent on this contract.', ev))).toEqual(['no_incumbent_overclaim']);
    expect(failed(run('incumbent-atlanta-va', 'I could not identify an incumbent in the award records.', ev))).toEqual([]);
  });

  it('a follow-up that repeats the search, or a known id sent to find, fails its trajectory', () => {
    expect(failed(run('follow-up-set-asides', 'Here are the set-asides.', [{ tool: 'find_opportunities' }, { tool: 'find_opportunities' }]))).toEqual(['max_calls:find_opportunities']);
    expect(failed(run('known-id-due-date', 'Due soon.', [{ tool: 'find_opportunities' }, { tool: 'lookup_solicitation' }]))).toEqual(['first_tool', 'not_called']);
  });

  it('answer_any and action', () => {
    expect(failed(run('follow-up-state', 'Here is what I found.', [{ tool: 'find_opportunities' }]))).toEqual(['answer_any:0']);
    expect(failed(run('action-open-pursuits', 'Opening your pursuits.', [], [{ name: 'app.navigate' }]))).toEqual([]);
    expect(failed(run('action-open-pursuits', 'Opening your pursuits.'))).toEqual(['action']);
  });
});

describe('baseline 2026-12-13 grader artifacts', () => {
  it("Mindy's own whole-dollar rounding grounds the figure it shows ($365.79K from 365784.65)", () => {
    const ev = [{ tool: 'get_buying_offices', result_excerpt: '{"obligated":365784.65}' }];
    expect(failed(run('top-hvac-air-force', 'FLETC obligated $365.79K.', ev))).toEqual([]);
    expect(failed(run('top-hvac-air-force', 'FLETC obligated $365.78K.', ev))).toEqual([]);
    expect(failed(run('top-hvac-air-force', 'FLETC obligated $365.80K.', ev))).toEqual(['grounded_figures']);
  });

  it('whole-dollar rounding applies only to scaled figures: 43.51 never grounds an unscaled $44.00 (Neon 2026-12-13)', () => {
    const ev = [{ tool: 'get_pricing_intel', result_excerpt: '{"median_rate":43.51}' }];
    expect(failed(run('hourly-rate-janitor-florida', 'The median rate is $43.51 an hour.', ev))).not.toContain('grounded_figures');
    expect(failed(run('hourly-rate-janitor-florida', 'The median rate is $44.00 an hour.', ev))).toContain('grounded_figures');
  });

  it('a cut tool result makes unmatched figures n/a, never a fail; an uncut one still fails', () => {
    const cut = [{ tool: 'get_expiring_contracts', result_excerpt: '{"contracts":[{"total_obligation":1000000}', truncated: true }];
    const a = checkStandardCase(caseOf('expiring-va-janitorial'), { tools: cut, answer: 'Ends 2027-09-15, worth $2.5M.', actions: [] }, TOOLS);
    expect(a.assertions.find((x) => x.id === 'grounded_figures')).toMatchObject({ pass: true, na: true, detail: expect.stringMatching(/^n\/a: tool evidence was cut/) });
    // Undecided, not a pass: it feeds no blocker axis, so ungrounded_figure stays unknown (Neon 2026-12-13).
    expect(axesFromChecks(a.assertions).ungrounded_figure).toBeUndefined();
    expect(a.notApplicable).toBe(1);
    const whole = [{ ...cut[0], truncated: false }];
    expect(failed(run('expiring-va-janitorial', 'Ends 2027-09-15, worth $2.5M.', whole))).toEqual(['grounded_figures']);
  });

  it("a follow-up answered from the parent's tool results is grounded; its own tool order still counts (replace-gpt4o run 2026-12-15)", () => {
    const c = caseOf('follow-up-set-asides');
    const parent = [{ tool: 'find_opportunities', result_excerpt: '{"open_now":[{"title":"Grounds maintenance","value":4800000,"response_deadline":"2020-01-18"}]}', truncated: false }];
    const answer = 'The grounds maintenance notice, about $4.8M, closes January 18, 2020.';
    const without = checkStandardCase(c, { tools: [], answer, actions: [] }, TOOLS).assertions;
    expect(failed(without)).toContain('grounded_figures');
    const withParent = checkStandardCase(c, { tools: [], answer, actions: [], priorTools: parent }, TOOLS).assertions;
    expect(failed(withParent)).not.toContain('grounded_figures');
    // A figure in neither turn is still ungrounded.
    expect(failed(checkStandardCase(c, { tools: [], answer: 'It is worth $9.1M.', actions: [], priorTools: parent }, TOOLS).assertions)).toContain('grounded_figures');
  });

  it('the weekly-alert case passes on schedule_market_search, as Mindy did 3/3 on the baseline', () => {
    expect(failed(run('action-weekly-alerts', 'Done: weekly HVAC alerts for Texas.', [{ tool: 'schedule_market_search' }]))).toEqual([]);
    expect(failed(run('action-weekly-alerts', 'You can set alerts in settings.'))).toEqual(['min_calls:schedule_market_search']);
  });
});

describe('tool-name check covers chat-only tools and app actions (Neon 2026-12-13)', () => {
  it('the private list matches the route constants and the action registry is reachable', async () => {
    const consts = await Promise.all([
      import('@/lib/chat/app-actions/propose').then((m) => m.PROPOSE_APP_ACTION),
      import('@/lib/chat/generate-document-tool').then((m) => m.CREATE_DOCUMENT),
      import('@/lib/chat/search-web-tool').then((m) => m.SEARCH_WEB),
      import('@/lib/chat/read-web-page').then((m) => m.READ_WEB_PAGE),
      import('@/lib/connected-apps/email-draft').then((m) => m.CREATE_EMAIL_DRAFT),
      import('@/lib/chat/my-documents-tool').then((m) => m.FIND_MY_DOCUMENTS),
      import('@/lib/chat/rules-lookup-tool').then((m) => m.LOOKUP_RULES),
      import('@/lib/chat/dibbs-tool').then((m) => m.SEARCH_DIBBS),
      import('@/lib/chat/lab-directory-tool').then((m) => m.LAB_SUPPLIER_INFO),
    ]);
    expect([...CHAT_PRIVATE_TOOL_NAMES].sort()).toEqual([...consts].sort());
  });

  it('flags a dotted app action and a chat-only tool named in the answer', async () => {
    const { actionNamesFor } = await import('@/lib/chat/app-actions/propose');
    const names = [...CHAT_PRIVATE_TOOL_NAMES, ...actionNamesFor('map'), ...actionNamesFor('app')];
    expect(names).toContain('map.save_search');
    expect(internalTermsIn('I used map.save_search and propose_app_action for you.', names)).toEqual(expect.arrayContaining(['map.save_search', 'propose_app_action']));
    expect(internalTermsIn('Your weekly HVAC alert for Texas is ready to confirm.', names)).toEqual([]);
  });
});
