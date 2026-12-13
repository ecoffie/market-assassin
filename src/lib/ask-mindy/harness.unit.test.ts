/**
 * Mindy Agent Harness v2 in research mode (ASK_MINDY_HARNESS). Pins the gate's decisions (continue / final step /
 * claim fix / accept), the status rules, the name check that v2 lacked, the flag, and the loop hook.
 */
import { describe, it, expect, vi } from 'vitest';
import {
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

describe('acronym, office and people checks (calibrated on saved B/R transcripts, never V1-V8)', () => {
  const ev = '{"office":"MICC Fort Liberty","name":"Daphne Jean-Minter","email":"daphne.j@army.mil","note":"DOE-OREM","sol":"RCO-HI-SS-1","agency":"Department of Veterans Affairs"}';
  it('an organisation acronym in no result is named; one in the evidence, or inside a hyphenated code, is not', async () => {
    const { ungroundedAcronyms } = await import('./harness');
    expect(ungroundedAcronyms('Work with IMCOM and the DPW through MICC.', ev)).toEqual(['IMCOM', 'DPW']);
    expect(ungroundedAcronyms('DOE Oak Ridge (OREM) posted RCO-HI.', ev)).toEqual([]);
    // Evidence that writes an acronym only as a plural grounds the singular, but an ordinary word does not.
    expect(ungroundedAcronyms('Call the OSBP and the DPW.', 'The OSBPs can assist. Ask the DPWs.')).toEqual([]);
    expect(ungroundedAcronyms('Ask the QRT.', 'the qrts list')).toEqual(['QRT']);
  });
  it('vocabulary, state codes, big agencies, codes and shouted words are not claims', async () => {
    const { ungroundedAcronyms } = await import('./harness');
    expect(ungroundedAcronyms('Register in SAM with your UEI and NAICS for the NC RFP at the VA and EPA. START HERE. W912EQ FY2026 XXX', ev)).toEqual([]);
  });
  it('a generic office tied to a place no result names is flagged; advice about a kind of office is not', async () => {
    const { ungroundedOffices } = await import('./harness');
    expect(ungroundedOffices('Call the Fort Bragg Small Business Office first.', ev)).toEqual(['Fort Bragg Small Business Office']);
    // SAM's reordered spelling grounds the office in the same record; a full installation that starts with a service word is a place.
    expect(ungroundedOffices('Contact Fort Worth District small business office.', 'US ARMY ENGINEER DISTRICT FORT WORTH Small Business Office')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Marine Corps Base Camp Lejeune.', 'Marine Corps Base Camp Lejeune')).toEqual(['small business office at Marine Corps Base Camp Lejeune']);
    expect(ungroundedOffices('Contact the small business office at Marine Corps Base Camp Lejeune.', 'Marine Corps Base Camp Lejeune Small Business Office')).toEqual([]);
    expect(ungroundedOffices('Contact the Air Force small business office.', '')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Air Force Plant 42.', 'Air Force Plant 4 small business office')).toEqual(['small business office at Air Force Plant 42']);
    expect(ungroundedOffices('Contact the small business office at Air Force Plant 42.', 'Air Force Plant 42 small business office')).toEqual([]);
    expect(ungroundedOffices('Call the Air Force Plant 42 small business office.', 'Air Force Plant 4 small business office')).toEqual(['Air Force Plant 42 small business office']);
    expect(ungroundedOffices('Then visit the Directorate of Public Works at Fort Bragg.', ev)).toEqual(['Directorate of Public Works at Fort Bragg']);
    expect(ungroundedOffices("Ask the agency's small business office for a meeting.", ev)).toEqual([]);
    expect(ungroundedOffices('Dear Small Business Office,\nWe provide grounds work.', ev)).toEqual([]);
    expect(ungroundedOffices('The Army small business office runs the event.', ev)).toEqual([]);
  });
  it('a placeholder or invented person on a contact line is flagged; a returned one is not', async () => {
    const { ungroundedPeople } = await import('./harness');
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', ev)).toEqual(['John Doe']);
    // An undotted middle initial is still a name.
    expect(ungroundedPeople('Contact John Q Doe.', '')).toEqual(['John Q Doe']);
    expect(ungroundedPeople('Contact John Q Doe.', 'POC: John Q. Doe, contracting officer')).toEqual([]);
    expect(ungroundedPeople('Contact Daphne Jean-Minter at daphne.j@army.mil', ev)).toEqual([]);
    expect(ungroundedPeople('Contact the Bottom Line team, Small Business Specialist', ev)).toEqual([]);
  });
  it('a contact verb before the name does not hide it, and two records never combine into one person (Codex #3370)', async () => {
    const { ungroundedPeople } = await import('./harness');
    expect(ungroundedPeople('Contact John Doe, Small Business Specialist.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Email John Doe for details.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', 'John Smith (Contracting Officer); Jane Doe (Specialist)')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', 'POC: John Q. Doe')).toEqual([]);
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', 'POC: DOE, JOHN')).toEqual([]);
  });

  it('plural acronyms and sentence words before a place do not slip past (Codex #3370)', async () => {
    const { ungroundedAcronyms, ungroundedOffices } = await import('./harness');
    expect(ungroundedAcronyms('Contact the OSBPs at Fort Bragg.', 'Fort Bragg')).toEqual(['OSBPs']);
    expect(ungroundedAcronyms('Contact the OSBPs at Fort Bragg.', 'OSBP at Fort Bragg')).toEqual([]);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('The Fort Bragg small business office can help.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('The small business office can help.', 'Fort Bragg')).toEqual([]);
  });

  it('a possessive place is the same place, and another installation\'s record never grounds an office (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./harness');
    expect(ungroundedOffices("Contact Fort Bragg's small business office.", 'Fort Bragg small business office')).toEqual([]);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '{"installation":"Fort Bragg"}\n{"office":"Fort Liberty small business office"}')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '[{"installation":"Fort Bragg"},{"office":"Fort Liberty small business office"}]')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '{"office":"Small Business Office","installation":"Fort Bragg"}')).toEqual([]);
  });

  it('office names ground order-free inside one short evidence field, with SAM abbreviations spelled out', async () => {
    const { ungroundedNames } = await import('./harness');
    // SAM's reversed order and abbreviations (no held-out wording: Savannah, Bliss, Lejeune).
    expect(ungroundedNames('Call the Savannah District.', '{"office":"US ARMY ENGINEER DISTRICT SAVANNAH"}')).toEqual([]);
    expect(ungroundedNames('Call the Savannah District.', '{"office":"W072 ENDIST SAVANNAH"}')).toEqual([]);
    expect(ungroundedNames('Ask the Fort Bliss Garrison.', 'awarding office: FT BLISS GARRISON CONTRACTING')).toEqual([]);
    // Only the office code, or the words spread over different records or a long description: still flagged.
    expect(ungroundedNames('Call the Savannah District.', '{"office_code":"W912HN"}')).toEqual(['Savannah District']);
    expect(ungroundedNames('Call the Savannah Valley District.', '{"city":"Savannah"}\n{"name":"Valley Supply"}')).toEqual(['Savannah Valley District']);
    expect(ungroundedNames('Call the Savannah Valley District.', `{"description":"Work in Savannah ${'x '.repeat(80)} near the Valley"}`)).toEqual(['Savannah Valley District']);
    // "12 ft wide" stays feet; lower-case place-office names are seen too.
    expect(ungroundedNames('Contact the camp lejeune garrison.', 'NAICS 561720')).toEqual(['camp lejeune garrison']);
    expect(ungroundedNames('Contact the camp lejeune garrison.', 'CAMP LEJEUNE GARRISON')).toEqual([]);
    expect(ungroundedNames('Ask the Fort Wide District.', 'a 12 ft wide gate at the district')).toEqual(['Fort Wide District']);
  });

  it('"Call <name>" is a contact context (Codex #3370)', async () => {
    const { ungroundedPeople } = await import('./harness');
    expect(ungroundedPeople('Call John Doe.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Call John Doe.', 'John Doe')).toEqual([]);
  });

  it('upper-case section labels are not acronyms (Codex #3370)', async () => {
    const { ungroundedAcronyms } = await import('./harness');
    expect(ungroundedAcronyms('## CONTACT\nContact the agency.\n## SOURCES\nSee the linked records.\n**SUMMARY:** done', '')).toEqual([]);
    expect(ungroundedAcronyms('## CONTACT\nCall the DPW.', '')).toEqual(['DPW']);
  });

  it('an unsupported three-part name is checked whole; markdown does not split a name (Codex #3370)', async () => {
    const { ungroundedPeople } = await import('./harness');
    expect(ungroundedPeople('Contact John Quincy Smith, Small Business Specialist.', 'John Quincy Jones')).toEqual(['John Quincy Smith']);
    expect(ungroundedPeople('Contact John Quincy Smith, Small Business Specialist.', 'John Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John **Doe**, Small Business Specialist.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact [John Doe](mailto:jd@x.mil), Small Business Specialist.', 'John Doe')).toEqual([]);
  });

  it('a long installation name is read whole; a label colon still ties the place (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./harness');
    const ev = 'Naval Air Station Jacksonville small business office';
    expect(ungroundedOffices('Contact the small business office at Naval Air Station Pensacola.', ev)).toEqual(['small business office at Naval Air Station Pensacola']);
    expect(ungroundedOffices('Contact the small business office at Naval Air Station Jacksonville.', ev)).toEqual([]);
    expect(ungroundedOffices('**Fort Bragg:** Small Business Office', 'Fort Bragg')).toEqual(['Fort Bragg Small Business Office']);
    expect(ungroundedOffices('**Fort Bragg:** Small Business Office', 'Fort Bragg Small Business Office')).toEqual([]);
    expect(ungroundedOffices('Contact: Small Business Office', 'nothing')).toEqual([]);
  });

  it('FT in the evidence is Fort; a lone instruction word is not the place (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./harness');
    expect(ungroundedOffices('Contact Fort Bragg small business office.', 'FT BRAGG small business office')).toEqual([]);
    expect(ungroundedOffices('Contact Small Business Office at Fort Bragg.', 'Fort Bragg')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Contact Small Business Office at Fort Bragg.', 'Fort Bragg Small Business Office')).toEqual([]);
  });

  it('a following sentence does not join the place; a compound surname is checked whole (Codex #3370)', async () => {
    const { ungroundedOffices, ungroundedPeople } = await import('./harness');
    expect(ungroundedOffices('Contact the small business office at Fort Bragg. Email them for details.', 'Fort Bragg small business office')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Ft. Bragg today.', 'FT BRAGG small business office')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Fort Bragg. Email them.', 'Fort Liberty small business office')).toEqual(['small business office at Fort Bragg']);
    expect(ungroundedPeople('Contact John Doe-Smith, Small Business Specialist.', 'John Smith')).toEqual(['John Doe-Smith']);
    expect(ungroundedPeople('Contact John Doe-Smith, Small Business Specialist.', 'John Doe-Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John Doe-Smith, Small Business Specialist.', 'Doe-Smith, John')).toEqual([]);
  });

  it('order-free grounding is for office names only; pretty-printed JSON stays one record (Codex #3370)', async () => {
    const { ungroundedNames, ungroundedOffices } = await import('./harness');
    expect(ungroundedNames('River Stone LLC is the incumbent.', '{"company":"Stone River LLC"}')).toEqual(['River Stone LLC']);
    expect(ungroundedNames('River Stone Services is the incumbent.', '{"company":"Stone River Services"}')).toEqual(['River Stone Services']);
    expect(ungroundedNames('Call the Savannah District.', JSON.stringify({ office: 'US ARMY ENGINEER DISTRICT SAVANNAH' }, null, 2))).toEqual([]);
    const pretty = JSON.stringify({ office: 'Small Business Office', installation: 'Fort Bragg' }, null, 2);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', pretty)).toEqual([]);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', JSON.stringify([{ office: 'Small Business Office' }, { installation: 'Fort Bragg' }], null, 2)))
      .toEqual(['Fort Bragg small business office']);
    // An unclosed brace in prose leaves the lines as they were.
    expect(ungroundedOffices('Contact Fort Bragg small business office.', 'note {\nSmall Business Office\nFort Bragg')).toEqual(['Fort Bragg small business office']);
  });

  it('markdown around the place and full middle names do not change the result (Codex #3370)', async () => {
    const { ungroundedOffices, ungroundedPeople } = await import('./harness');
    expect(ungroundedOffices('Contact **Fort Bragg** small business office.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('Contact [Fort Bragg](https://x.mil) small business office.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedPeople('Contact John Michael Smith, Small Business Specialist.', 'Smith, John Michael')).toEqual([]);
    expect(ungroundedPeople('Contact John Michael Smith, Small Business Specialist.', 'John Michael Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John Michael Smith, Small Business Specialist.', 'NAICS 561720')).toEqual(['John Michael Smith']);
  });

  it('harnessViolations carries all three', async () => {
    const { harnessViolations } = await import('./harness');
    const v = harnessViolations('Contact: John Doe at the Fort Bragg Small Business Office via IMCOM.', ev);
    expect(v).toEqual(expect.arrayContaining(['acronym not in the tool results: IMCOM', 'office not named in the tool results: Fort Bragg Small Business Office', 'person not in the tool results: John Doe']));
  });
});
