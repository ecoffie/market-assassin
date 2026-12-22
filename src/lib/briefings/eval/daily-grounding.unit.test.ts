import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agencyInitials, groundBriefing, idsIn, incumbentNames, longestOutputLine, type DailyBriefingOutput } from './daily-grounding';
import { agenciesOf, ceilingFor, loadCases, promptFor, requestFor, savedReplyPath } from '../../../../scripts/eval-briefing-daily';
import { DAILY_BRIEFING_MAX_TOKENS, SYSTEM_PROMPT } from '@/lib/briefings/delivery/ai-briefing-generator';
import { anthropicBriefingBody, claudeBriefingPrompt, openAiBriefingBody } from '@/lib/briefings/delivery/llm-router';

const cases = loadCases();
const va = cases.find((c) => c.id === 'health-it-va')!;
const evidence = promptFor(va);
const agencies = agenciesOf(va);

// Built from the fixture's first two recompete rows and its first R&D row (see cases.json, case health-it-va).
const clean: DailyBriefingOutput = {
  opportunities: [
    {
      rank: 1, contractName: 'VHA network IT support recompete (36C26120D0127)',
      agency: 'Department of Veterans Affairs / Veterans Health Administration', incumbent: 'Amberlode Construction, LLC',
      value: '$184.6M ceiling, $88.0M obligated', window: 'Expires within the year',
      displacementAngle: 'Network Contracting Office 21 runs it; standard recompete opportunity.',
    },
    {
      rank: 2, contractName: 'NIH IT services', agency: 'HHS / NIH', incumbent: 'Tarnwick Analytics Inc (incumbent)',
      value: '$85M', window: 'Recompete', displacementAngle: 'Standard recompete opportunity.',
    },
    {
      rank: 3, contractName: 'DARPA BAA HR0011SB20270449', agency: 'DARPA / Information Innovation Office', incumbent: 'None (new BAA)',
      value: '$275K', window: 'Rolling', displacementAngle: 'Greenfield R&D.',
    },
  ],
  teamingPlays: [
    { playNumber: 1, strategyName: 'Sub to the VA incumbent', targetPrimes: ['Amberlode Construction LLC', 'Northwind Primes Inc'], rationale: 'They need small business help at the Department of Veterans Affairs.', suggestedOpener: 'Hi, we support VHA programs.' },
  ],
};

describe('groundBriefing: no invented facts', () => {
  it('passes a briefing whose figures, ids, agencies and incumbents all come from the input', () => {
    const g = groundBriefing(clean, evidence, agencies);
    expect(g.invented).toEqual([]);
    // A suggested prime not in the input is advice: reported, not failed.
    expect(g.unsourced).toEqual(['Northwind Primes Inc']);
  });

  it('names every invented dollar amount, id, agency and incumbent', () => {
    const fabricated: DailyBriefingOutput = {
      opportunities: [
        { ...clean.opportunities![0], value: '$312.4M ceiling', contractName: 'Recompete W912DY-27-R-0099' },
        { ...clean.opportunities![1], agency: 'Department of Commerce / NOAA', incumbent: 'Phantom Federal Corp' },
      ],
      teamingPlays: [{ playNumber: 1, strategyName: 'x', targetPrimes: [], rationale: 'Talk to Naval Sea Systems Command and the Department of Labor.', suggestedOpener: 'Hi.' }],
    };
    const got = groundBriefing(fabricated, evidence, agencies).invented.map((f) => `${f.kind}:${f.value}`);
    expect(got).toEqual(expect.arrayContaining([
      'dollar:$312.4M', 'id:W912DY-27-R-0099', 'agency:Department of Commerce', 'agency:NOAA', 'incumbent:Phantom Federal Corp',
      'agency:Naval Sea Systems Command', 'agency:Department of Labor',
    ]));
    expect(got).toHaveLength(7);
  });

  it('an invented negative amount ("-$9.99M") is still a dollar finding (Codex review, PR #3496)', () => {
    const fabricated: DailyBriefingOutput = { opportunities: [{ ...clean.opportunities![0], value: 'Obligated -$9.99M' }], teamingPlays: [] };
    expect(groundBriefing(fabricated, evidence, agencies).invented.map((f) => `${f.kind}:${f.value}`)).toContain('dollar:-$9.99M');
  });

  it('reads agency initials, incumbent lists and id-shaped tokens conservatively', () => {
    expect(agencyInitials('Department of Veterans Affairs')).toEqual(expect.arrayContaining(['va', 'dva']));
    expect(agencyInitials('Department of Defense')).toContain('dod');
    expect(agencyInitials('Department of Health and Human Services')).toContain('hhs');
    expect(agencyInitials('Department of Agriculture')).toContain('usda');
    expect(agencyInitials('U.S. Customs and Border Protection')).toContain('cbp');
    expect(incumbentNames('Acme Systems, Inc; Beta Group LLC and Gamma Corp (since award)')).toEqual(['Acme Systems, Inc', 'Beta Group LLC', 'Gamma Corp']);
    expect(incumbentNames('No incumbent identified')).toEqual([]);
    expect(idsIn('Q2FY27 and FY2027, NAICS 541512, ISO-9001, solicitation 36C26120D0127')).toEqual(['36C26120D0127']);
  });
});

describe('longestOutputLine: unknown is never zero', () => {
  it('reports the longest output when every call reported usage', () => {
    expect(longestOutputLine([1200, 3400, 2900], 8000)).toBe('longest output: 3400 tokens over 3 call(s); ceiling 8000');
  });
  it('is unknown when any call reported no usage', () => {
    expect(longestOutputLine([1200, undefined], 4000)).toBe('longest output: unknown (1/2 calls reported usage); ceiling 4000');
    expect(longestOutputLine([], 4000)).toMatch(/^longest output: unknown/);
  });
});

describe('the eval sends the production prompt and the router params', () => {
  it('daily generation passes SYSTEM_PROMPT, the built user prompt and DAILY_BRIEFING_MAX_TOKENS to the router', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/briefings/delivery/ai-briefing-generator.ts'), 'utf8');
    expect(src).toMatch(/generateBriefingJson\(\s*'daily',\s*SYSTEM_PROMPT,\s*userPrompt,\s*DAILY_BRIEFING_MAX_TOKENS\s*\)/);
    expect(src).toMatch(/const userPrompt = buildUserPrompt\(/);
    expect(SYSTEM_PROMPT).toMatch(/^You are a senior GovCon capture strategist writing a daily market intelligence briefing/);
    expect(DAILY_BRIEFING_MAX_TOKENS).toBe(4000);
  });

  it('builds each case prompt with the production builder', () => {
    expect(cases).toHaveLength(10);
    expect(evidence).toMatch(/^Generate today's market intelligence briefing/);
    expect(evidence).toContain('RECOMPETE DATA (25 contracts expiring)');
    expect(evidence).toContain('36C26120D0127');
    expect(promptFor(va)).toBe(evidence); // lenses seeded by the case id: the same prompt every run
  });

  it('the ceiling is the router body: doubled for a reasoning-family model, with reasoning_effort none', () => {
    const luna = openAiBriefingBody('gpt-6-luna', 's', 'u', DAILY_BRIEFING_MAX_TOKENS);
    expect(luna).toMatchObject({ max_completion_tokens: 8000, reasoning_effort: 'none', response_format: { type: 'json_object' } });
    const mini = openAiBriefingBody('gpt-4o-mini', 's', 'u', DAILY_BRIEFING_MAX_TOKENS);
    expect(mini.max_completion_tokens).toBe(4000);
    expect(mini).not.toHaveProperty('reasoning_effort');
    expect(mini.messages[1].content).toBe('u\n\nRespond with valid JSON only.');
  });
});

describe('the reference (ceiling) arm sends the router Claude request', () => {
  it('a claude-* model goes to Anthropic with anthropicBriefingBody(claudeBriefingPrompt(SYSTEM_PROMPT, prompt))', () => {
    const { url, init } = requestFor('reference', 'claude-opus-5-5', evidence, 'k');
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'k', 'anthropic-version': '2023-06-01' });
    expect(init.body).toBe(JSON.stringify(anthropicBriefingBody('claude-opus-5-5', claudeBriefingPrompt(SYSTEM_PROMPT, evidence), DAILY_BRIEFING_MAX_TOKENS)));
    expect(JSON.parse(String(init.body)).messages[0].content).toBe(`${SYSTEM_PROMPT}\n\n${evidence}\n\nRespond with valid JSON only.`);
    expect(ceilingFor('reference', 'claude-opus-5-5')).toBe(10048); // 2 x 4,000 + 2,048 thinking headroom
  });

  it('candidate and floor arms keep the OpenAI body and ceiling', () => {
    const { url, init } = requestFor('candidate', 'gpt-6-luna', evidence, 'k');
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.body).toBe(JSON.stringify(openAiBriefingBody('gpt-6-luna', SYSTEM_PROMPT, evidence, DAILY_BRIEFING_MAX_TOKENS)));
    expect(ceilingFor('candidate', 'gpt-6-luna')).toBe(8000);
    expect(ceilingFor('floor', 'gpt-4o-mini')).toBe(4000);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Frozen from the 2026-12-22 slot-9 run (gpt-6-luna, gpt-4o-mini, claude-opus-5-5, 10 cases x 2): 252 flags, most of
// them true statements the checker misread. Each string below is what a model actually wrote, checked against the
// exact input of its case. The second block keeps the real inventions failing, so the fix cannot hide one.
// ---------------------------------------------------------------------------------------------------------------------
const byId = (id: string) => cases.find((c) => c.id === id)!;
const flagged = (caseId: string, b: DailyBriefingOutput) => {
  const c = byId(caseId);
  return groundBriefing(b, promptFor(c), agenciesOf(c)).invented.map((f) => `${f.kind}:${f.value}`);
};
const opp = (o: Record<string, unknown>): DailyBriefingOutput => ({ opportunities: [{ rank: 1, contractName: 'x', value: '', window: '', displacementAngle: '', ...o }], teamingPlays: [] });

describe('groundBriefing: misreads from the 2026-12-22 run are not inventions', () => {
  it.each([
    ['rd-heavy', 'DOE Office of Science'], // input: agency "Office of Science", department "Department of Energy"
    ['per-user-snapshot', 'VA Network Contracting Office'], // input: "NETWORK CONTRACTING OFFICE 21"
    ['security-guards-dhs', 'GSA Federal Acquisition Service'],
    ['environmental-remediation', 'Department of Energy Office'],
    ['rd-heavy', 'Air Force Life Cycle Management Center R&D'],
    ['rd-heavy', 'DOE Office of Science R&D Support'],
    ['rd-heavy', 'DOE Office of Science NAICS'],
    ['facilities-support', 'Forest Service NAICS'],
    ['facilities-support', 'National Operations Center Contract'],
    ['mixed-civilian-full', 'Computer Systems Design Services for Bureau of Land Management'],
    ['rd-heavy', 'SDVOSB Prime Partnership for DOE Office of Science'],
    ['rd-heavy', 'Department of Health and Human Services'], // input: NIH / National Cancer Institute, no "HHS"
    ['health-it-va', 'Department of Defense'], // input: DARPA and the Army, no "Department of Defense"
    ['engineering-af', 'ACC Aberdeen Proving Ground'], // input: "ARMY CONTRACTING COMMAND ABERDEEN PROVING GROUND"
    ['per-user-snapshot', 'NCO 21'], // input: "NETWORK CONTRACTING OFFICE 21"
    ['facilities-support', 'BLM NOC'], // input: Bureau of Land Management, "NATIONAL OPERATIONS CENTER"
    ['facilities-support', 'Office 12569'], // input: contracting office code 12569
    ['rd-heavy', 'FA8732 CO'], // input: contracting office FA8732
  ])('%s: agency "%s" passes', (caseId, agency) => {
    expect(flagged(caseId, opp({ agency, incumbent: 'None' }))).toEqual([]);
  });

  it.each([
    ['cloud-hosting', 'Not applicable'],
    ['rd-heavy', 'Not applicable — research grant opportunity'],
    ['rd-heavy', 'no contract incumbent identified'],
    ['rd-heavy', 'BAA research opportunity'],
    ['health-it-va', 'NIH research grant opportunity'],
    ['per-user-snapshot', 'Not identified in the provided signal'],
    ['per-user-snapshot', 'Not identified. The signal names no companies'],
    ['per-user-snapshot', "does not link to a contract number in today's recompete data"],
    ['engineering-af', 'Not applicable - new R&D opportunity'],
    ['engineering-af', 'None. Greenfield R&D award'],
    ['it-services-dod-full', 'None - greenfield R&D'],
    ['mixed-civilian-full', 'None. Competitive grant'],
    ['per-user-snapshot', 'Not Defined'],
    ['health-it-va', 'large business'],
    ['health-it-va', 'large business on this record'],
    ['mixed-civilian-full', 'other than small'],
    ['environmental-remediation', 'HUBZone small business'],
    ['health-it-va', 'coded 8(a)'],
    ['environmental-remediation', 'Brackenmoor Solutions LLC – HUBZone'], // the company is in the input
    ['health-it-va', 'Vesperline Technologies Corp (small business)'],
  ])('%s: incumbent "%s" is a placeholder or a label on a real name, not an invented holder', (caseId, incumbent) => {
    expect(flagged(caseId, opp({ agency: 'Department of Defense', incumbent }))).toEqual([]);
  });
});

describe('groundBriefing: the real inventions from that run still fail', () => {
  it('an incumbent the input never names (gpt-4o-mini, health-it-va)', () => {
    expect(flagged('health-it-va', opp({ agency: 'Department of Veterans Affairs', incumbent: 'PELUCID DATA GROUP LLC' }))).toEqual(['incumbent:PELUCID DATA GROUP LLC']);
  });
  it('a size label never rescues an invented company', () => {
    expect(flagged('environmental-remediation', opp({ agency: 'Department of Energy', incumbent: 'Phantom Federal Corp – HUBZone' }))).toEqual(['incumbent:Phantom Federal Corp']);
  });
  it('a placeholder word at the start of a real-looking name is still a name', () => {
    expect(flagged('health-it-va', opp({ agency: 'Department of Veterans Affairs', incumbent: 'Nonesuch Systems Inc' }))).toEqual(['incumbent:Nonesuch Systems Inc']);
  });
  it('a place the input never names (claude-opus-5-5, engineering-af)', () => {
    expect(flagged('engineering-af', opp({ agency: 'Wright-Patterson Region', incumbent: 'None' }))).toEqual(['agency:Wright-Patterson Region']);
  });
  it('a descriptor suffix or a "for" phrase never rescues an invented agency', () => {
    expect(flagged('health-it-va', opp({ agency: 'Naval Sea Systems Command R&D', incumbent: 'None' }))).toEqual(['agency:Naval Sea Systems Command R&D']);
    // Flagged as the field and again as the "Department of Labor" in the text.
    expect(flagged('health-it-va', opp({ agency: 'Professional Services for Department of Labor', incumbent: 'None' }))).toEqual(['agency:Professional Services for Department of Labor', 'agency:Department of Labor']);
  });
  it('initials and office codes pass only when the input has them', () => {
    expect(flagged('facilities-support', opp({ agency: 'XYZ Aberdeen', incumbent: 'None' }))).toEqual(['agency:XYZ Aberdeen']);
    expect(flagged('facilities-support', opp({ agency: 'Office 99999', incumbent: 'None' }))).toEqual(['agency:Office 99999']);
    expect(flagged('facilities-support', opp({ agency: 'NCO 99', incumbent: 'None' }))).toEqual(['agency:NCO 99']);
  });
  it('a parent department passes only when one of its components is in the input', () => {
    const civilian = 'RECOMPETES: [{"agency": "Bureau of Land Management", "department": "Department of the Interior"}]';
    const got = groundBriefing(opp({ agency: 'Department of Defense / Department of Health and Human Services', incumbent: 'None' }), civilian, ['Bureau of Land Management', 'Department of the Interior']);
    expect(got.invented.map((f) => `${f.kind}:${f.value}`)).toEqual(['agency:Department of Defense', 'agency:Department of Health and Human Services']);
  });
  it('a dollar amount that is in no row still fails (gpt-4o-mini, security-guards-dhs)', () => {
    expect(flagged('security-guards-dhs', opp({ agency: 'Customs and Border Protection', incumbent: 'None', value: '$246.9M' }))).toEqual(['dollar:$246.9M']);
  });
});

describe('--out saves every briefing where a person can read it', () => {
  it('one file per model, case and run; a model id is made path-safe', () => {
    expect(savedReplyPath('/tmp/x', 'gpt-6-luna', 'rd-heavy', 2)).toBe('/tmp/x/gpt-6-luna/rd-heavy-r2.json');
    expect(savedReplyPath('/tmp/x', 'openai/gpt 6:luna', 'rd-heavy', 1)).toBe('/tmp/x/openai_gpt_6_luna/rd-heavy-r1.json');
  });
});
