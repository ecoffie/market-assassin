import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requirementsForV2, statusV2, continuationV2, finalStepV2, promptRequirementsV2, claimFixV2 } from './requirements';
import { namesIn, nameViolations } from './names';
import { createHarness, harnessEnabledFor, harnessModel, uncitedToolContacts, HARNESS_MAX_CONTINUATIONS } from './index';
import { runResearchLoop } from '../research-mode';

/** Harness v2 in Ask Mindy research mode (Eric 2026-12-12). Synthetic names and records only. */

const res = (tool: string, state: string, extra = '') => ({ tool, result_excerpt: `{"result_state":"${state}"${extra}}` });

describe('requirement matching: plural and phrasing variants', () => {
  it.each([
    ['Who are my competitors for Navy IT?', 'competitor_landscape'],
    ['Which competitor holds the VA janitorial contract?', 'competitor_landscape'],
    ['Which industry days should I attend?', 'event_plan'],
    ['Any upcoming industry day for USACE?', 'event_plan'],
    ['Are there set-asides for SDVOSBs in Texas?', 'eligibility_goal'],
    ['Which contracts are expiring next year?', 'recompete'],
    ['What contracts are coming back in Ohio?', 'recompete'],
    ['Which offices buy cyber services?', 'buyers'],
    // Broad finds are first value (P2) since the in-app gate run 2026-12-13.
    ['Where do I start as a new janitorial firm?', 'first_value'],
    ['Build a market report for my company', 'company_market'],
    ['Any open solicitations for roofing?', 'first_value'],
    ['Explain the FAR part 15 process', 'general'],
  ])('%s -> %s', (q, type) => {
    expect(requirementsForV2(q).type).toBe(type);
  });
  it('first match wins: an event question about competitors is an event plan', () => {
    expect(requirementsForV2('Which competitors attend the conferences?').type).toBe('event_plan');
  });
  it('the prompt lists core as required and supporting as optional, plus the name rule', () => {
    const p = promptRequirementsV2(requirementsForV2('Which contracts are expiring?').requirements);
    expect(p).toContain('- required: the contracts coming back, with end dates and incumbents');
    expect(p).toContain('- if useful: any related open or forecast notices');
    expect(p).toContain('Name only companies, offices, installations and programs that appear in the tool results.');
  });
});

describe('continuation only on a core gap', () => {
  const reqs = requirementsForV2('Which contracts are expiring?').requirements; // core: recompete, detail · supporting: open
  it('an uninvestigated CORE requirement continues; the message names it and its untried tools', () => {
    const m = continuationV2(statusV2(reqs, [res('get_expiring_contracts', 'results')]), 'DRAFT');
    expect(m).toContain('their size and how they were competed (set-aside, offers received): not investigated');
  });
  it('only a SUPPORTING gap never continues', () => {
    const st = statusV2(reqs, [res('get_expiring_contracts', 'results'), res('search_past_contracts', 'results')]);
    expect(st.find((s) => s.id === 'open')?.status).toBe('not_investigated');
    expect(continuationV2(st, 'DRAFT')).toBeNull();
  });
  it('a confirmed zero is an answer, not a gap', () => {
    expect(continuationV2(statusV2(reqs, [res('get_expiring_contracts', 'none_found'), res('search_past_contracts', 'none_found')]), 'DRAFT')).toBeNull();
  });
  it('a partial core requirement continues only while it has an untried tool', () => {
    const st = statusV2(reqs, [res('get_expiring_contracts', 'partial'), res('search_past_contracts', 'results')]);
    expect(continuationV2(st, 'DRAFT')).toContain('partial');
  });
});

describe('the draft is carried forward', () => {
  const reqs = requirementsForV2('Which contracts are expiring?').requirements;
  const DRAFT = 'VA janitorial at Fort Example, incumbent Acme Clean LLC, ends 2028-09-30, $1.2M.';
  it('the continuation shows the draft and tells the model to keep every record', () => {
    const m = continuationV2(statusV2(reqs, []), DRAFT)!;
    expect(m).toContain(`--- CURRENT DRAFT ---\n${DRAFT}\n--- END DRAFT ---`);
    expect(m).toContain('Keep every specific record in it');
  });
  it('the final step starts from the draft too', () => {
    const m = finalStepV2(statusV2(reqs, []), DRAFT);
    expect(m).toContain(`--- CURRENT DRAFT ---\n${DRAFT}\n--- END DRAFT ---`);
    expect(m).toContain('keep every specific record in it');
  });
});

describe('name check (new in the port)', () => {
  const evidence = '{"result_state":"results","items":[{"office":"USACE TULSA DISTRICT","awardee":"ACME FEDERAL SERVICES LLC"}]}';
  it('the v2 failure case: "Fort Worth District" named, but in no tool result -> flagged', () => {
    expect(nameViolations('Talk to the Fort Worth District about the levee work.', evidence)).toEqual(['name not in the tool results: Fort Worth District']);
  });
  it('control: names that ARE in the results pass, ignoring case', () => {
    expect(nameViolations('The Tulsa District awarded it to Acme Federal Services LLC.', evidence)).toEqual([]);
  });
  it('an invented company is flagged; generic role phrases are not names', () => {
    expect(nameViolations('Team with Ridgeline Digital Solutions and call the Small Business Office.', evidence)).toEqual(['name not in the tool results: Ridgeline Digital Solutions']);
  });
  it('plain capitalized words and agencies without an office word are not candidates', () => {
    expect(namesIn('The Navy and the Department of Veterans Affairs buy Janitorial Services.')).toEqual(['Janitorial Services']);
  });
});

describe('controller: the evaluated v2 sequence', () => {
  it('core gap -> continuation; then final step; then the claim check (figures + names) -> one rewrite; then accept', () => {
    const h = createHarness('Which contracts are expiring?');
    const good = [res('get_expiring_contracts', 'results', ',"office":"TULSA DISTRICT","value":"$1.2M"'), res('search_past_contracts', 'results')];
    expect(h.onAnswer('Draft one.', [res('get_expiring_contracts', 'results')])).toContain('Mindy evidence check');
    expect(h.onAnswer('Draft two.', good)).toContain('Write the final answer');
    const fix = h.onAnswer('The Fort Worth District contract is $9.9M.', good)!;
    expect(fix).toContain('name not in the tool results: Fort Worth District');
    expect(fix).toContain('$9.9M');
    expect(h.onAnswer('The Tulsa District contract is $1.2M.', good)).toBeNull();
    expect(h.log.map((l) => l.step)).toEqual(['status', 'status', 'final', 'status', 'claim_check', 'status', 'claim_check']);
  });
  it('at most two continuations, then the final step', () => {
    const h = createHarness('Which contracts are expiring?');
    for (let i = 0; i < HARNESS_MAX_CONTINUATIONS; i++) expect(h.onAnswer('d', [])).toContain('Mindy evidence check');
    expect(h.onAnswer('d', [])).toContain('Write the final answer');
  });
  it('the claim fix runs once; a second violation is accepted (no loop)', () => {
    const h = createHarness('Explain the FAR part 15 process');
    const ok = [res('search_past_contracts', 'results')];
    // Every requirement confirmed and no continuation ran: v2 goes straight to the claim check (no final step).
    expect(h.onAnswer('Fort Invented Base.', ok)).toContain('name not in the tool results: Fort Invented Base');
    expect(h.onAnswer('Fort Invented Base.', ok)).toBeNull();
    expect(h.log.filter((l) => l.step === 'claim_check').map((l) => (l as { rewrite: boolean }).rewrite)).toEqual([true, false]);
  });
});

describe('flag: off by default; preview + allowlist; production only with its own switch', () => {
  const env = { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: 'analyst@govcongiants.com', VERCEL_ENV: 'preview' };
  it.each([
    [{}, false],
    [{ ...env, ASK_MINDY_HARNESS: undefined }, false],
    [env, true],
    [{ ...env, VERCEL_ENV: 'production' }, false],
    [{ ...env, ASK_MINDY_HARNESS_ALLOWLIST: 'other@govcongiants.com' }, false],
  ])('%o -> %s', (e, on) => {
    expect(harnessEnabledFor('Analyst@GovConGiants.com', e as Record<string, string | undefined>)).toBe(on);
  });
  it('the model defaults to Haiku and follows its env var', () => {
    expect(harnessModel({})).toBe('claude-haiku-5-5');
    expect(harnessModel({ ASK_MINDY_HARNESS_MODEL: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5');
  });
});

describe('research loop hook', () => {
  type Block = Record<string, unknown>;
  const msg = (content: Block[], stop: string) => ({ content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } });
  const base = { model: 'claude-haiku-5-5', system: 'S', conversation: [{ role: 'user' as const, content: 'Which contracts are expiring?' }], tools: [{ name: 'get_expiring_contracts', description: 'd', input_schema: { type: 'object' } }] };

  it('the harness sends the model back with its message, sees the tool results, and the accepted answer is returned', async () => {
    const replies = [
      msg([{ type: 'tool_use', id: 't1', name: 'get_expiring_contracts', input: {} }], 'tool_use'),
      msg([{ type: 'text', text: 'First draft.' }], 'end_turn'),
      msg([{ type: 'text', text: 'Final answer.' }], 'end_turn'),
    ];
    const create = vi.fn(async (..._a: unknown[]) => replies.shift()!);
    const seen: Array<{ answer: string; tools: string[] }> = [];
    const r = await runResearchLoop({
      ...base, client: { messages: { create } } as never,
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: '{"result_state":"results"}' })),
      harness: { onAnswer: (answer, calls) => { seen.push({ answer, tools: calls.map((c) => c.tool) }); return seen.length === 1 ? 'GO BACK' : null; } },
    });
    expect(r.text).toBe('Final answer.');
    expect(seen).toEqual([{ answer: 'First draft.', tools: ['get_expiring_contracts'] }, { answer: 'Final answer.', tools: ['get_expiring_contracts'] }]);
    const lastSent = (create.mock.calls[2][0] as { messages: Array<{ role: string; content: unknown }> }).messages;
    expect(JSON.stringify(lastSent.at(-1))).toContain('GO BACK');
  });

  it('never after a forced stop (a limit reached): the forced answer is returned without consulting the harness', async () => {
    const replies = [
      msg([{ type: 'tool_use', id: 't1', name: 'get_expiring_contracts', input: {} }], 'tool_use'),
      msg([{ type: 'text', text: 'Forced answer.' }], 'end_turn'),
    ];
    const create = vi.fn(async (..._a: unknown[]) => replies.shift()!);
    const onAnswer = vi.fn(() => 'GO BACK');
    const r = await runResearchLoop({
      ...base, client: { messages: { create } } as never, maxCalls: 1,
      execute: async (cs) => cs.map((c) => ({ id: c.id, content: '{"result_state":"results"}' })),
      harness: { onAnswer },
    });
    expect(r.text).toBe('Forced answer.');
    expect(onAnswer).not.toHaveBeenCalled();
  });
});

/** Codex review of 119a159a (CHANGES REQUESTED): each reproduced case is a regression test. */
describe('review fixes: a failed tool is never evidence', () => {
  // The real refusal shape from chat-tool-executor (timeout / failure): isError true, no result_state.
  const timeout = '{"ok":false,"state":"unavailable","error_category":"tool_timeout","message":"This lookup timed out, so its data is unavailable. Do not treat it as an empty result."}';
  const reqs = requirementsForV2('Which contracts are expiring?').requirements;
  it('the app refusal JSON (ok:false / state unavailable) is unavailable, not confirmed, even without isError', () => {
    const st = statusV2(reqs, [{ tool: 'get_expiring_contracts', result_excerpt: timeout }, { tool: 'search_past_contracts', result_excerpt: timeout }]);
    expect(st.filter((s) => s.core).map((s) => s.status)).toEqual(['unavailable', 'unavailable']);
    expect(continuationV2(st, 'DRAFT')).toContain('unavailable');
  });
  it('a call flagged isError is unavailable whatever its text', () => {
    const st = statusV2(reqs, [{ tool: 'get_expiring_contracts', result_excerpt: 'x'.repeat(200), is_error: true }]);
    expect(st.find((s) => s.id === 'recompete')?.status).toBe('unavailable');
  });
});

describe('review fixes: the name check on real prose', () => {
  const evidence = '{"office":"USACE TULSA DISTRICT","awardee":"ACME FEDERAL SERVICES LLC","site":"FORT HOOD"}';
  it.each([
    'Contact Tulsa District for details.',
    'In the Tulsa District, awards totaled $1.2M.',
    "Fort Hood's contracting office handles this.",
    'Fort Hood’s office runs it.',
  ])('grounded, passes: %s', (answer) => {
    expect(nameViolations(answer, evidence)).toEqual([]);
  });
  it.each([
    ["The Savannah District's work is open.", ['Savannah District']],
    ['Team with Ridgeline, LLC or Acme Digital, Inc.', ['Ridgeline, LLC', 'Acme Digital, Inc']],
  ])('ungrounded, flagged: %s', (answer, names) => {
    expect(nameViolations(answer, evidence)).toEqual((names as string[]).map((n) => `name not in the tool results: ${n}`));
  });
  it('a markdown heading is not a name', () => {
    expect(nameViolations('## Janitorial Services\nThe Tulsa District buys it.', evidence)).toEqual([]);
  });
  it('a name the customer asked about, or their own company, is grounded by the question or profile (createHarness context)', () => {
    const h = createHarness('Is the Savannah District buying roofing?', { context: 'Company: Ridgeline Roofing LLC' });
    const ok = [{ tool: 'find_opportunities', result_excerpt: '{"result_state":"none_found"}' }, { tool: 'search_past_contracts', result_excerpt: '{"result_state":"none_found"}' }];
    h.onAnswer('d', ok); // status
    const next = h.onAnswer('The Savannah District has nothing open; Ridgeline Roofing LLC should watch.', ok);
    expect(next === null || !/name not in the tool results/.test(next)).toBe(true);
  });
});

describe('review fixes: a cut-off reply never reaches the harness', () => {
  it('stop_reason max_tokens: onAnswer is not called and the result is marked truncated', async () => {
    const create = vi.fn(async (..._a: unknown[]) => ({ content: [{ type: 'text', text: 'Partial answ' }], stop_reason: 'max_tokens', usage: { input_tokens: 1, output_tokens: 1 } }));
    const onAnswer = vi.fn(() => 'GO BACK');
    const r = await runResearchLoop({
      model: 'claude-haiku-5-5', system: 'S', conversation: [{ role: 'user', content: 'q' }], tools: [],
      client: { messages: { create } } as never, execute: async () => [], harness: { onAnswer },
    });
    expect(onAnswer).not.toHaveBeenCalled();
    expect(r).toMatchObject({ text: 'Partial answ', truncated: true });
  });
});

/** Gemini review of 6f4ff2dd (CHANGES REQUESTED): a name never runs across a sentence boundary. */
describe('review fixes 2: sentence boundaries', () => {
  const evidence = '{"office":"USACE TULSA DISTRICT","awardee":"ACME FEDERAL SERVICES LLC","site":"FORT HOOD"}';
  it.each([
    ['Team with Ridgeline Solutions LLC. They hold three awards.', ['Ridgeline Solutions LLC']],
    ['Incumbent is Ridgeline Digital Solutions. Consider reaching out.', ['Ridgeline Digital Solutions']],
    ['Focus on Texas. Fort Invented has two notices.', ['Fort Invented']],
  ])('ungrounded, flagged: %s', (answer, names) => {
    expect(nameViolations(answer, evidence)).toEqual((names as string[]).map((n) => `name not in the tool results: ${n}`));
  });
  it.each([
    'Work is at Fort Hood. The office is nearby.',
    'The incumbent is Acme Federal Services LLC. Contact Tulsa District.',
    'Focus on Texas. Tulsa District has two notices.',
    'If Tulsa District reissues it, bid.',
    'When Fort Hood posts the RFP, respond.',
  ])('grounded, passes: %s', (answer) => {
    expect(nameViolations(answer, evidence)).toEqual([]);
  });
  it('a dotted initialism and a legal-suffix period still belong to the name', () => {
    expect(namesIn('Acme Digital, Inc. won it.')).toEqual(['Acme Digital, Inc']);
  });
});

describe('review fixes 2: no continuation after the final step', () => {
  it('once the final step ran, a remaining core gap does not send the model back again', () => {
    const h = createHarness('Which contracts are expiring?');
    // Only the recompete tool confirmed; the core "detail" requirement stays not investigated.
    const calls = [{ tool: 'get_expiring_contracts', result_excerpt: '{"result_state":"results"}' }];
    expect(h.onAnswer('d1', calls)).toContain('Mindy evidence check'); // continuation 1
    expect(h.onAnswer('d2', calls)).toContain('Mindy evidence check'); // continuation 2 (cap)
    expect(h.onAnswer('d3', calls)).toContain('Write the final answer'); // final step
    const after = h.onAnswer('d4', calls);
    expect(after === null || !after.includes('Mindy evidence check')).toBe(true);
  });
});

describe('in-app gate run 2026-12-13 blockers', () => {
  it('general questions count any tool as evidence: a keyword answer is not pushed into a market search', () => {
    const h = createHarness('How should I think about pricing a court reporting bid');
    expect(h.type).toBe('general');
    expect(h.onAnswer('Rates run about the market median.', [res('get_pricing_intel', 'results')])).toBeNull();
    expect(h.log.map((x) => x.step)).toEqual(['status', 'claim_check']);
  });
  it('general with no tool call still gets one continuation', () => {
    const h = createHarness('Explain the FAR part 15 process');
    expect(h.onAnswer('From memory.', [])).toMatch(/still needs evidence/);
  });
  it('a named solicitation id gets the record template: no market search is required', () => {
    const h = createHarness('What is the status of N0018927Q0042?');
    expect(h.type).toBe('known_solicitation');
    expect(requirementsForV2('What is the status of N0018927Q0042?').requirements.flatMap((x) => x.tools)).not.toContain('find_opportunities');
    const note = h.onAnswer('It is open.', [res('lookup_solicitation', 'results')]);
    expect(note ?? '').not.toMatch(/find_opportunities/);
  });
  it('a past bid is a record question too', () => {
    expect(requirementsForV2('What happened to the bid we submitted for the Tinker roofing job?').type).toBe('known_solicitation');
  });
  it.each([
    'We do grounds maintenance and want to sell to the Air Force',
    "Where's the money for fire alarm inspection?",
    'Are there any opportunities for translation services?',
  ])('a broad find is first_value: one find, no extra passes, P2 rules (%s)', (q) => {
    const h = createHarness(q);
    expect(h.type).toBe('first_value');
    expect(h.systemAddition).toMatch(/Do not ask about the company, set-aside/);
    expect(h.systemAddition).not.toMatch(/Research like an experienced/);
    expect(h.onAnswer('Here is where the money is. Which sounds closest?', [res('find_opportunities', 'partial')])).toBeNull();
    expect(h.log.map((x) => x.step)).toEqual(['status', 'claim_check']);
  });
  it('a specific ask keeps its own template even when it is a find', () => {
    expect(createHarness('Which janitorial contracts at the VA are expiring next year?').type).toBe('recompete');
  });
  it('a tool-backed contact on a line without [n] gets one citation fix, never a removal', () => {
    const h = createHarness('Explain the FAR part 15 process');
    const calls = [{ tool: 'search_federal_contacts', result_excerpt: '{"result_state":"results","contacts":[{"name":"Dana Roe","email":"dana.roe@us.af.mil"}]}' }];
    let note: string | null = null;
    for (let i = 0; i < 5; i++) {
      note = h.onAnswer('Contact Dana Roe, dana.roe@us.af.mil.', calls);
      const last = h.log.at(-1);
      if (!note || (last?.step === 'claim_check')) break;
    }
    expect(note).toMatch(/citation check: .*dana\.roe@us\.af\.mil/);
    expect(note).not.toMatch(/Remove only these/);
    expect(h.onAnswer('Contact Dana Roe, dana.roe@us.af.mil [1].', calls)).toBeNull();
  });
  it('an email not in the evidence is not a citation issue (the fact check owns it)', () => {
    expect(uncitedToolContacts('Write to x.y@army.mil', '{"email":"a.b@army.mil"}')).toEqual([]);
  });
  it("allowlist '*' admits any account off production, never in production", () => {
    expect(harnessEnabledFor('anyone@example.com', { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: '*' })).toBe(true);
    expect(harnessEnabledFor('anyone@example.com', { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: '*', VERCEL_ENV: 'production' })).toBe(false);
  });
  describe('production needs ASK_MINDY_HARNESS_PRODUCTION as well', () => {
    const prod = { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: 'staff@govcongiants.com', VERCEL_ENV: 'production' };
    it.each([
      [{}, 'staff@govcongiants.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'yes' }, 'staff@govcongiants.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist' }, 'Staff@GovConGiants.com', true],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist' }, 'customer@example.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist', ASK_MINDY_HARNESS_ALLOWLIST: '*' }, 'customer@example.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'all' }, 'customer@example.com', true],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'all', ASK_MINDY_HARNESS: undefined }, 'customer@example.com', false],
      // Edge rows (Gemini 4 Neon review of #3433).
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist', ASK_MINDY_HARNESS_ALLOWLIST: undefined }, 'staff@govcongiants.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'all' }, '   ', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist' }, 'evil-staff@govcongiants.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist' }, 'staff@govcongiants.co', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist', ASK_MINDY_HARNESS_ALLOWLIST: '*,staff@govcongiants.com' }, 'staff@govcongiants.com', true],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist', ASK_MINDY_HARNESS_ALLOWLIST: '*,staff@govcongiants.com' }, 'customer@example.com', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'allowlist', ASK_MINDY_HARNESS_ALLOWLIST: '*' }, '*', false],
      [{ ASK_MINDY_HARNESS_PRODUCTION: ' ALLOWLIST ' }, 'staff@govcongiants.com', true],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'ALL' }, 'customer@example.com', true],
      [{ ASK_MINDY_HARNESS_PRODUCTION: 'all-users' }, 'customer@example.com', false],
    ])('%o for %s -> %s', (extra, email, on) => {
      expect(harnessEnabledFor(email, { ...prod, ...extra } as Record<string, string | undefined>)).toBe(on);
    });
  });
  it.each([
    ['Who won VA janitorial contracts last year?', 'competitor_landscape'],
    ['Which companies previously held Navy IT contracts expiring next year?', 'recompete'],
  ])('a market question in the past tense is not a solicitation record (%s)', (q, type) => {
    expect(requirementsForV2(q).type).toBe(type);
  });
  it('a standard number is not a solicitation id', () => {
    expect(requirementsForV2('Which open contracts require NIST-800-171?').type).not.toMatch(/known_solicitation/);
    expect(requirementsForV2('Do I need ISO-27001 for these bids?').type).not.toMatch(/known_solicitation/);
  });
  it('a known id with "what else" keeps the market requirement next to the record', () => {
    const q = requirementsForV2('What is the status of N0018927Q0042 and what else is out there for Navy painting?');
    expect(q.type).toBe('known_solicitation_plus');
    expect(q.requirements.map((x) => x.id)).toEqual(expect.arrayContaining(['record']));
    expect(q.requirements.flatMap((x) => x.tools)).toContain('find_opportunities');
  });
  it('a report ask that mentions open work keeps the full method', () => {
    const t = requirementsForV2('Build me a market report on open roofing opportunities for my company').type;
    expect(t).not.toBe('first_value');
  });
  it('a broad who-buys find is first value (it follows the planner class)', () => {
    expect(requirementsForV2('Who buys landscaping services in the federal government?').type).toBe('first_value');
  });
  it('first value with no find and no question back gets one nudge; a question back is accepted', () => {
    const h = createHarness("Where's the money for fire alarm inspection?");
    expect(h.onAnswer('Fire alarm work is common at bases.', [])).toMatch(/find_opportunities/);
    expect(h.onAnswer('Fire alarm work is common at bases.', [])).toBeNull();
    const h2 = createHarness('Where do I start? I want to sell to the government');
    expect(h2.onAnswer('Happy to help. What do you sell?', [])).toBeNull();
  });
  it('first value rules say to ask what they sell when unknown, and carry the [n] rule', () => {
    expect(createHarness("Where's the money for fire alarm inspection?").systemAddition).toMatch(/not said what they sell[\s\S]*\[n\]/);
  });
  it('citation check: every email on a line counts, and the customer\'s own email is exempt', () => {
    const ev = '{"a":"x.y@army.mil","b":"me@acme.example.com"}';
    expect(uncitedToolContacts('Write to z@other.mil or x.y@army.mil', ev)).toEqual(['x.y@army.mil']);
    expect(uncitedToolContacts('Sign as me@acme.example.com', ev, 'Profile: me@acme.example.com')).toEqual([]);
  });
  it('a spending comparison is not a first-value search (gate re-run r10:R9)', () => {
    expect(requirementsForV2('How much 238220 spending goes through GSA schedules vs Army IDIQs?').type).not.toBe('first_value');
    expect(requirementsForV2('What share of janitorial spending at the VA is small business?').type).not.toBe('first_value');
  });
  it('keyword asks need a keyword tool and say places are not keywords (gate re-run r10:R6)', () => {
    const q = requirementsForV2('Give me keywords for a court reporting company in Atlanta');
    expect(q.type).toBe('keywords');
    expect(q.requirements[0].tools).toContain('derive_company_keywords');
    expect(q.requirements[0].need).toMatch(/never place names/);
  });
  it('first value is offered only find_opportunities', () => {
    expect(createHarness("Where's the money for fire alarm inspection?").onlyTools).toEqual(['find_opportunities']);
    expect(createHarness('Which contracts are expiring?').onlyTools).toBeUndefined();
  });
  it('first value: terms the customer did not use and a second question get one plain-words fix', () => {
    const h = createHarness('I sell landscaping and want to sell to the Air Force');
    const find = [res('find_opportunities', 'results')];
    const note = h.onAnswer('Open now: grounds work at Dover (NAICS 561730). Which base matters most? Want me to set alerts?', find);
    expect(note).toMatch(/first-answer check: .*NAICS.*2 questions/);
    expect(h.onAnswer('Open now: grounds work at Dover. Which base matters most?', find)).toBeNull();
  });
  it('first value: a term the customer used is fine', () => {
    const h = createHarness('Where is the money for NAICS 561730 work?');
    expect(h.onAnswer('Open now: grounds work under NAICS 561730. Which state?', [res('find_opportunities', 'results')])).toBeNull();
  });
  it('an absence claim gets its own fix wording', () => {
    expect(claimFixV2(['unsupported_absence: the buyer stopped buying'])).toMatch(/Delete each claim, or say the records Mindy searched do not show it/);
  });
  it('an errored call does not ground a figure in the harness claim check', () => {
    const h = createHarness('Explain the FAR part 15 process');
    const calls = [{ tool: 'search_past_contracts', result_excerpt: 'ERROR: timeout; partial total 7700000', is_error: true }, res('get_pricing_intel', 'results')];
    let note: string | null = null;
    for (let i = 0; i < 4 && !(h.log.at(-1)?.step === 'claim_check'); i++) note = h.onAnswer('Worth $7.7M.', calls);
    expect(note).toMatch(/\$7\.7M/);
  });
});

describe('action plans need open notices, recompetes, past awards and contacts (action-plan benchmark 2026-12-19)', () => {
  const plans = JSON.parse(readFileSync(join(process.cwd(), 'docs/benchmarks/action-plan/prompts.json'), 'utf8')).prompts as Array<{ id: string; prompt: string }>;
  it.each(plans.map((p) => [p.id, p.prompt]))('%s: every plan dimension is a core requirement', (_id, q) => {
    const reqs = requirementsForV2(q).requirements;
    const core = (tool: string) => reqs.some((x) => x.core && x.tools.includes(tool));
    expect(core('find_opportunities')).toBe(true);
    expect(core('get_expiring_contracts')).toBe(true);
    expect(core('search_past_contracts')).toBe(true);
    expect(core('lookup_federal_osbp')).toBe(true);
  });
  it('8(a) before a space or at the end is a status question (AP3 fell to general: \\b never matched after ")")', () => {
    expect(requirementsForV2('I own an 8(a) IT services firm. Where are the set-aside contracts at DHS?').type).toBe('eligibility_goal');
    expect(requirementsForV2('Which DHS contracts are for 8(a)?').type).toBe('eligibility_goal');
    expect(requirementsForV2('I own an 8(a) IT services firm. Make me an action plan to win work at DHS.').type).toBe('eligibility_goal');
  });
  it('a plan with no template is its own type, and one search no longer satisfies it', () => {
    const q = requirementsForV2('Give me a 90-day action plan to win my first Air Force contract.');
    expect(q.type).toBe('action_plan');
    const st = statusV2(q.requirements, [{ tool: 'find_opportunities', result_excerpt: '{"result_state":"results","items":[1]}' }]);
    // find_opportunities also returns the coming-back horizon, so it counts for recompetes; past awards and contacts do not.
    expect(continuationV2(st, 'draft')).toMatch(/past awards[\s\S]*contact first/);
  });
  it('AP7: a none-found open search does not cover the buyer\'s past orders (Fable found the expired KSC order)', () => {
    const q = requirementsForV2('Give me an action plan for approaching NASA Kennedy Space Center about fire protection services: who to contact, what to send, and when.');
    const st = statusV2(q.requirements, [
      { tool: 'find_opportunities', result_excerpt: '{"result_state":"none_found"}' },
      { tool: 'lookup_federal_osbp', result_excerpt: '{"result_state":"results","office":"x"}' },
    ]);
    expect(st.find((s) => s.need.startsWith('who did this work'))).toMatchObject({ core: true, status: 'not_investigated' });
    expect(continuationV2(st, 'draft')).toMatch(/past awards and orders/);
  });
  it('a template dimension is replaced, not added twice, and a forecast alone no longer stands for open notices', () => {
    const q = requirementsForV2('The janitorial contract at the VA medical center in Tampa is coming up for recompete. Give me a step-by-step plan to compete for it.');
    expect(q.type).toBe('recompete');
    expect(q.requirements.filter((x) => x.tools.includes('find_opportunities') && x.tools.includes('search_sam_opportunities') && !x.tools.includes('get_expiring_contracts'))).toHaveLength(1);
    const st = statusV2(q.requirements, [{ tool: 'get_agency_forecasts', result_excerpt: '{"result_state":"results","items":[1]}' }]);
    expect(continuationV2(st, 'draft')).toMatch(/open notices from this buyer[^\n]*not investigated/);
  });
  it.each([
    'What should I do about a late payment from the Army?',
    'What are the first steps of FAR part 15?',
    'Which contracts are expiring this quarter?',
    'What industry days are happening this week?',
    "Show me this week's 8(a) notices",
    'What bids are due this week?',
    'Any competitive IT contracts open this week?',
    'Which competitors won VA awards this quarter?',
    'Which contracts are approaching expiration this quarter?',
    'What roofing contracts have a submission window this week?',
  ])('not a plan: %s', (q) => {
    expect(requirementsForV2(q).requirements.some((x) => x.need.startsWith('who did this work for this buyer'))).toBe(false);
  });
  it.each([
    "I'm an HVAC company in San Antonio. What should I do this week, this month and this quarter to win Air Force work there?",
    'Give me a step-by-step guide to win Air Force HVAC contracts in Texas',
    'We do environmental remediation. Which offices buy it at DOE and what are my first steps?',
  ])('a plan without the word "plan" is a plan, never first value: %s', (q) => {
    const t = requirementsForV2(q);
    expect(t.type).not.toBe('first_value');
    expect(t.requirements.some((x) => x.core && x.tools.includes('search_past_contracts'))).toBe(true);
  });
  it('a plan with no template drops the catch-all evidence line', () => {
    expect(requirementsForV2('Give me a 90-day action plan to win my first Air Force contract.').requirements.some((x) => x.tools.includes('*'))).toBe(false);
  });
  it('8(a)s is the status too', () => {
    expect(requirementsForV2('Which DHS contracts go to 8(a)s?').type).toBe('eligibility_goal');
  });
  it('questions that are not plans keep their templates unchanged', () => {
    expect(requirementsForV2('Which contracts are expiring?').requirements.find((x) => x.id === 'open')?.core).toBe(false);
    expect(requirementsForV2('Explain the FAR part 15 process').type).toBe('general');
    expect(requirementsForV2('Any open solicitations for roofing?').type).toBe('first_value');
  });
});
