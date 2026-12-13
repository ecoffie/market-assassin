/**
 * Mindy Agent Harness v2 in research mode (ASK_MINDY_HARNESS). Pins the gate's decisions (continue / final step /
 * claim fix / accept), the status rules, the name check that v2 lacked, the flag, and the loop hook.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  uncitedToolContacts,
  harnessEnabledFor, harnessModel, harnessEffort, harnessRequirements, evidenceStatus, resultStatus, createHarnessGate, entityNames, ungroundedNames,
  HARNESS_TEMPLATES, HARNESS_MAX_CONTINUATIONS,
} from './harness';
import { runResearchLoop, RESEARCH_EXTRA_TOOLS } from './research-mode';
import { listPublicMcpTools } from '@/lib/mcp/public-catalog';
import { stagingModelConfig } from '@/lib/chat/staging-model-config';

const results = (rows: string) => JSON.stringify({ _meta: { result_state: 'results' }, rows });
const none = JSON.stringify({ _meta: { result_state: 'none_found', ignored_args: [] } });

describe('flag', () => {
  it('is off by default and on only for the allowlist, in any deployment', () => {
    expect(harnessEnabledFor('a@b.com', {})).toBe(false);
    expect(harnessEnabledFor('a@b.com', { ASK_MINDY_HARNESS: 'true' })).toBe(false);
    expect(harnessEnabledFor('a@b.com', { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: 'A@B.com' })).toBe(true);
    expect(harnessEnabledFor('x@y.com', { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: '*', VERCEL_ENV: 'preview' })).toBe(true);
    expect(harnessEnabledFor('x@y.com', { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: 'a@b.com', VERCEL_ENV: 'production' })).toBe(false);
    expect(harnessEnabledFor('a@b.com', { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: 'a@b.com', VERCEL_ENV: 'production' })).toBe(true);
    expect(harnessEnabledFor('a@b.com', { ASK_MINDY_HARNESS_ALLOWLIST: '*', VERCEL_ENV: 'production' })).toBe(false);
  });

  it('the preview benchmark arm turns it on only through the trace-gated staging header', () => {
    expect(stagingModelConfig('research-haiku-5.5-harness', false)).toBeNull();
    const env = stagingModelConfig('research-haiku-5.5-harness', true)!.config.env;
    expect(harnessModel(env)).toBe('claude-haiku-5-5');
    expect(harnessEffort(env)).toBe('medium');
    expect(harnessEnabledFor('t@x.com', { VERCEL_ENV: 'preview', ...env })).toBe(true);
    expect(harnessModel({})).toBeNull();
  });
});

describe('question types (v2 templates)', () => {
  it('matches plurals and phrasing variants, most specific first', () => {
    expect(harnessRequirements('Which companies won fire protection contracts at NASA centers?').type).toBe('competitor_landscape');
    expect(harnessRequirements('Who are my competitors in HVAC?').type).toBe('competitor_landscape');
    expect(harnessRequirements('Which fire protection contracts at NASA are coming back?').type).toBe('recompete');
    expect(harnessRequirements('Who should I contact at the Army about HVAC work?').type).toBe('contact');
    expect(harnessRequirements('Where is the least competition for plumbing in Florida?').type).toBe('competition');
    expect(harnessRequirements('Tell me about the weather').type).toBe('general');
  });

  it('every tool a requirement names is in the research catalog (a rename fails here)', () => {
    const catalog = new Set([...listPublicMcpTools().map((t) => (t as { function: { name: string } }).function.name), ...RESEARCH_EXTRA_TOOLS]);
    const missing = HARNESS_TEMPLATES.flatMap((t) => t.requirements.flatMap((r) => r.tools.filter((n) => !catalog.has(n)).map((n) => `${t.type}.${r.id}: ${n}`)));
    expect(missing).toEqual([]);
  });
});

describe('evidence status is set by code', () => {
  it('reads result_state; errors are unavailable, never zero', () => {
    expect(resultStatus({ tool: 't', content: results('x') })).toBe('confirmed');
    expect(resultStatus({ tool: 't', content: none })).toBe('confirmed_zero');
    expect(resultStatus({ tool: 't', content: 'boom', isError: true })).toBe('unavailable');
    expect(resultStatus({ tool: 't', content: JSON.stringify({ _meta: { result_state: 'partial' } }) })).toBe('partial');
  });

  it('takes the best status among the calls that bear on each requirement', () => {
    const { requirements } = harnessRequirements('Which fire protection contracts at NASA are coming back?');
    const st = evidenceStatus(requirements, [{ tool: 'get_expiring_contracts', content: none }, { tool: 'find_predecessor_award', content: results('a') }]);
    expect(st.find((s) => s.id === 'recompete')!.status).toBe('confirmed');
    expect(st.find((s) => s.id === 'detail')!.status).toBe('not_investigated');
  });
});

describe('the completion gate', () => {
  const q = 'Which fire protection contracts at NASA are coming back?';
  const ev = 'KEYSTONE FIRE SERVICES, L.L.C. holds NNK20 ending 2027-03-31 at Kennedy Space Center, $4,200,000.';

  it('sends the model back for an uninvestigated CORE requirement, carrying the draft forward', () => {
    const g = createHarnessGate(q);
    const note = g.review({ draft: 'My draft.', calls: [{ tool: 'get_expiring_contracts', content: results('a') }], evidence: ev, step: 2 });
    expect(note).toMatch(/size and how they were competed/);
    expect(note).toMatch(/--- CURRENT DRAFT ---\nMy draft\./);
    expect(note).not.toMatch(/related open or forecast/); // supporting requirement never forces a round
  });

  it('continues at most twice, then one final step, then the claim check, then accepts', () => {
    const g = createHarnessGate(q);
    const calls = [{ tool: 'get_expiring_contracts', content: results('a') }];
    expect(g.review({ draft: 'd', calls, evidence: ev, step: 1 })).toMatch(/evidence check/);
    expect(g.review({ draft: 'd', calls, evidence: ev, step: 2 })).toMatch(/evidence check/);
    expect(g.continuations).toBe(HARNESS_MAX_CONTINUATIONS);
    expect(g.review({ draft: 'd', calls, evidence: ev, step: 3 })).toMatch(/^Write the final answer/);
    const invented = 'Keystone Fire Services LLC holds NNK20. Call the Fort Worth District.';
    expect(g.review({ draft: invented, calls, evidence: ev, step: 4 })).toMatch(/claim check: .*Fort Worth District/);
    expect(g.review({ draft: invented, calls, evidence: ev, step: 5 })).toBeNull(); // one rewrite only
    expect(g.residual.join()).toMatch(/Fort Worth District/);
    expect(g.log.map((l) => l.action)).toEqual(['continue', 'continue', 'final_step', 'claim_fix', 'accept']);
  });

  it('accepts at once when every requirement is confirmed and the answer is grounded', () => {
    const g = createHarnessGate(q);
    const calls = [{ tool: 'get_expiring_contracts', content: results('a') }, { tool: 'get_award_detail', content: results('b') }, { tool: 'search_sam_opportunities', content: results('c') }];
    expect(g.review({ draft: 'Keystone Fire Services LLC holds NNK20 at Kennedy Space Center.', calls, evidence: ev, step: 1 })).toBeNull();
  });

  it('flags an invented dollar figure', () => {
    const g = createHarnessGate(q);
    const calls = [{ tool: 'get_expiring_contracts', content: results('a') }, { tool: 'get_award_detail', content: results('b') }, { tool: 'search_sam_opportunities', content: results('c') }];
    expect(g.review({ draft: 'NNK20 is worth $9,900,000.', calls, evidence: ev, step: 1 })).toMatch(/claim check/);
  });
});

describe('the name check (new in the port)', () => {
  it('finds installation, office and company names, not generic phrases or headings', () => {
    const names = entityNames('## Next Steps\nCall the Contracting Office and the Fort Worth District. Acme Fire Protection LLC is the incumbent. | Kennedy Space Center | Small Business Programs |');
    expect(names).toEqual(expect.arrayContaining(['Fort Worth District', 'Acme Fire Protection LLC', 'Kennedy Space Center']));
    expect(names).not.toContain('Contracting Office');
    expect(names).not.toContain('Small Business Programs');
    expect(names.some((n) => /Next Steps/.test(n))).toBe(false);
  });

  it('a name the evidence holds passes whatever its case, punctuation or corporate suffix', () => {
    const ev = 'ACME FIRE PROTECTION, INC. at FORT CAVAZOS; Mission and Installation Contracting Command';
    expect(ungroundedNames('Acme Fire Protection LLC works at Fort Cavazos.', ev)).toEqual([]);
    expect(ungroundedNames('Contact Fort Cavazos first.', ev)).toEqual([]);
    expect(ungroundedNames('The Fort Worth District buys it.', ev)).toEqual(['Fort Worth District']);
  });

  it('reads names out of JSON tool results (quotes and commas are separators) and keeps agency shorthand', () => {
    const ev = '{"incumbent_name":"ALLPRO STAFFNET LIMITED-LIABILITY COMPANY","place_of_performance_city":"FORT CAMPBELL","sub_agency":"FOREST SERVICE"},{"popCity":"MEMPHIS","agency":"VA"},{"title":"BRINE MAINTENANCE SVC - Base + 4 OY"}';
    expect(ungroundedNames('**Incumbent AllPro Staffnet LLC** at Fort Campbell; Forest Service; VA Memphis; [Brine Maintenance Service](https://sam.gov/x).', ev)).toEqual([]);
    // Calibration finds on 2026-12-12 OpenRouter transcripts: real units the evidence never named.
    expect(ungroundedNames('Range support for the 5th Special Forces Group, Fort Campbell. Memphis District awards since 2019.', ev)).toEqual(['Special Forces Group', 'Memphis District']);
  });

  it('possessives, "-area" forms and trailing common words name the same place; a place inside a longer run is still checked', () => {
    const ev = 'Who should I contact near Fort Bragg? FORESTRY SCIENCES LABORATORY';
    expect(ungroundedNames("Fort Bragg's buyers, Fort Bragg-area work, the Fort Bragg Army office, the Forestry Sciences Lab.", ev)).toEqual([]);
    expect(ungroundedNames('Call MICC Fort Liberty and the Army Teaming Partners.', ev)).toEqual(['Fort Liberty']);
  });
});

describe('the loop hook', () => {
  type Block = Record<string, unknown>;
  const msg = (content: Block[], stop: string) => ({ content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } });
  const base = { model: 'm', system: 's', conversation: [{ role: 'user' as const, content: 'q' }], tools: [{ name: 'get_expiring_contracts', description: 'd', input_schema: { type: 'object' } }] };

  it('a review note sends the model back with tools on; null accepts', async () => {
    const replies = [
      msg([{ type: 'text', text: 'Draft 1.' }], 'end_turn'),
      msg([{ type: 'tool_use', id: 't1', name: 'get_expiring_contracts', input: {} }], 'tool_use'),
      msg([{ type: 'text', text: 'Draft 2.' }], 'end_turn'),
    ];
    const create = vi.fn(async () => replies.shift()!);
    const review = vi.fn((a: { draft: string; calls: ReadonlyArray<{ tool: string }> }) => (a.calls.length ? null : 'Investigate more.'));
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'x'.repeat(30_000) })), review, resultCeilingChars: 24_000 });
    expect(r.text).toBe('Draft 2.');
    expect(review).toHaveBeenCalledTimes(2);
    const second = (create.mock.calls[1] as never[])[0] as { messages: Array<{ role: string; content: Block[] }>; tool_choice: { type: string } };
    expect(second.tool_choice.type).toBe('auto');
    expect(JSON.stringify(second.messages.at(-1))).toContain('Investigate more.');
    expect(r.resultsCut).toEqual([{ tool: 'get_expiring_contracts', chars: 6_000 }]);
  });

  it('without a review the loop ends at the first answer, as before', async () => {
    const create = vi.fn(async () => msg([{ type: 'text', text: 'Only.' }], 'end_turn'));
    const r = await runResearchLoop({ ...base, client: { messages: { create } } as never, execute: async () => [] });
    expect(r).toMatchObject({ text: 'Only.', steps: 1 });
  });
});

describe('gate run 2026-12-13 blockers', () => {
  const findResult = JSON.stringify({ result_state: 'partial', open_now: [{ notice: 'X' }], coming_back: { result_state: 'unavailable' } });
  it('a named solicitation id gets the record template: no market search is required', () => {
    const g = createHarnessGate('What is the status of N0018927Q0042?');
    expect(g.type).toBe('known_solicitation');
    expect(g.requirements.flatMap((x) => x.tools)).not.toContain('find_opportunities');
    // Record found: no continuation pushes a find.
    const note = g.review({ draft: 'It is open.', calls: [{ tool: 'lookup_solicitation', content: JSON.stringify({ result_state: 'confirmed' }) }], evidence: '', step: 1 });
    expect(note ?? '').not.toMatch(/find_opportunities/);
  });
  it('a past bid is a record question too', () => {
    expect(createHarnessGate('What happened to the bid we submitted for the Tinker roofing job?').type).toBe('known_solicitation');
  });
  it.each([
    'We do grounds maintenance and want to sell to the Air Force',
    "Where's the money for fire alarm inspection?",
    'Are there any opportunities for translation services?',
  ])('a broad find ask is first_value: one find, no extra passes, no qualification questions (%s)', (q) => {
    const g = createHarnessGate(q);
    expect(g.type).toBe('first_value');
    expect(g.prompt).toMatch(/Do not ask about the company, set-aside/);
    expect(g.prompt).not.toMatch(/set-asides\)/);
    const calls = [{ tool: 'find_opportunities', content: findResult }];
    expect(g.review({ draft: 'Here is where the money is. Which sounds closest?', calls, evidence: findResult, step: 2 })).toBeNull();
    expect(g.continuations).toBe(0);
    expect(g.log.map((x) => x.action)).toEqual(['accept']);
  });
  it('a specific ask keeps its own template even when it is a find', () => {
    expect(createHarnessGate('Which contracts for janitorial work at the VA are expiring next year?').type).toBe('recompete');
  });
  it('a tool-backed contact on a line without [n] gets one citation fix, never a removal', () => {
    const ev = '{"contacts":[{"name":"Dana Roe","email":"dana.roe@us.af.mil"}]}';
    const g = createHarnessGate('Who should I contact at Robins about painting?');
    const calls = [
      { tool: 'search_federal_contacts', content: JSON.stringify({ result_state: 'confirmed' }) },
      { tool: 'search_past_contracts', content: JSON.stringify({ result_state: 'confirmed' }) },
    ];
    let note: string | null = null;
    for (let step = 3; step < 8; step++) {
      note = g.review({ draft: 'Contact Dana Roe, dana.roe@us.af.mil.', calls, evidence: ev, step });
      if (!note || g.log.at(-1)?.action === 'claim_fix') break;
    }
    expect(g.log.at(-1)?.action).toBe('claim_fix');
    expect(note).toMatch(/citation check: .*dana\.roe@us\.af\.mil/);
    expect(note).not.toMatch(/Remove only these/);
    expect(g.review({ draft: 'Contact Dana Roe, dana.roe@us.af.mil [1].', calls, evidence: ev, step: 9 })).toBeNull();
    expect(g.residual).toEqual([]);
  });
  it('an email not in the evidence is not a citation issue (the fact check owns it)', () => {
    expect(uncitedToolContacts('Write to x.y@army.mil', '{"email":"a.b@army.mil"}')).toEqual([]);
  });
});
