import { describe, it, expect } from 'vitest';
import { makeRulesLookupTool, LOOKUP_RULES, LOOKUP_RULES_TOOL_DEF, REGISTER_UNAVAILABLE } from './rules-lookup-tool';
import { chatToolPolicy } from './chat-tool-policy';

type Row = Record<string, unknown>;
const RULE = (o: Row = {}): Row => ({
  claim_id: 'KB-2', entry_no: 2, part: 'A', claim: 'The Rule of Two still decides most set-asides.', change: null, source_text: null, status_text: null, affects: null,
  common_mistake: 'Treating sources sought as optional.', how_to_use: 'Check for two capable small businesses.', practice_text: null, keywords: ['rule of two'],
  sources: [{ url: 'https://www.acquisition.gov/far/19.502-2', kind: 'official', passage: 'text', fetched_at: '2015-11-27' }],
  legal_status: 'class_deviation', effective_date: null, verified: true, caveats: [], recheck_interval_days: 60, status: 'current',
  verified_on: '2015-11-27', supersedes: null, superseded_by: null, notes: null, kb_doc: 'x', search_text: 'rule of two set-aside', ...o,
});
const MTEC: Row = RULE({
  claim_id: 'KB-C7', entry_no: 107, part: 'D', claim: 'MTEC (Medical Technology Enterprise Consortium, Army Medical Research and Development Command) is issuing requests for prototype proposals.',
  common_mistake: null, how_to_use: null, keywords: ['MTEC', 'Medical Technology Enterprise Consortium'], legal_status: 'operational_fact', recheck_interval_days: 0,
  sources: [{ url: 'https://www.mtec-sc.org/', kind: 'consortium_primary', passage: 'evidence', fetched_at: '2015-11-27' }],
  search_text: 'MTEC Medical Technology Enterprise Consortium medical prototype',
});
const db = (rows: Row[] | null, error: string | null = null) => () => ({
  from: () => ({ select: () => ({ order: async () => ({ data: rows, error: error ? { message: error } : null }) }) }),
}) as never;

describe('lookup_govcon_rules', () => {
  it('a current rule within its interval is usable as written, with sources and no verification date', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE(), MTEC]), today: () => '2015-12-01' }).execute({ query: 'Rule of Two' });
    expect(r.status).toBe('found');
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c).toMatchObject({ claim_id: 'KB-2', kind: 'rule', use: 'as_written', sources: [{ url: 'https://www.acquisition.gov/far/19.502-2', kind: 'official' }] });
    expect(JSON.stringify(r)).not.toMatch(/2015-11-27|verified_on|recheck_due|fetched_at/);
  });
  it('a consortium row (re-verify before every use) is not currently confirmed: name, sponsor and site only, never "issuing calls" as current', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE(), MTEC]), today: () => '2015-12-01' }).execute({ query: 'medical prototype consortium' });
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c).toMatchObject({ claim_id: 'KB-C7', kind: 'consortium', use: 'not_currently_confirmed' });
    expect(String(c.use_note)).toMatch(/^Not currently confirmed\. You may name this consortium, its sponsor and its site; do not say it is issuing calls now\./);
    expect(c.sources).toEqual([{ url: 'https://www.mtec-sc.org/', kind: 'consortium_primary' }]);
    expect(r.coverage).toBe('1 matching register entry; 0 of those shown usable today.');
  });
  it('a rule past its recheck interval, or unverified, is not currently confirmed', async () => {
    const stale = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2027-06-01' }).execute({ query: 'Rule of Two' });
    expect((stale.claims as Array<Record<string, unknown>>)[0]).toMatchObject({ use: 'not_currently_confirmed' });
    const unv = await makeRulesLookupTool({ db: db([RULE({ status: 'unverified', caveats: ['[Not fully verified: x]'] })]), today: () => '2015-12-01' }).execute({ query: 'Rule of Two' });
    expect((unv.claims as Array<Record<string, unknown>>)[0]).toMatchObject({ use: 'not_currently_confirmed', caveats: ['[Not fully verified: x]'] });
  });
  it('an unreadable register is unavailable (never "no rule applies"); no match says the register has no entry', async () => {
    const u = await makeRulesLookupTool({ db: db(null, 'relation does not exist'), today: () => '2015-12-01' }).execute({ query: 'Rule of Two' });
    expect(u).toMatchObject({ ok: false, status: 'unavailable' });
    expect(u.message).toBe(REGISTER_UNAVAILABLE);
    // Never invite rule facts from memory; point to the official source instead.
    expect(REGISTER_UNAVAILABLE).toMatch(/Do not state rule specifics \(thresholds, dates, deviations, consortium status\) from memory and do not say no rule applies\./);
    expect(REGISTER_UNAVAILABLE).toMatch(/point the customer to the official source \(acquisition\.gov for FAR\/DFARS, the consortium's own site\)/);
    expect(REGISTER_UNAVAILABLE).not.toMatch(/what you know/);
    const none = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2015-12-01' }).execute({ query: 'zebra husbandry' });
    expect(none).toMatchObject({ ok: true, status: 'none_found' });
    expect(await makeRulesLookupTool({ db: () => null }).execute({ query: 'x' })).toMatchObject({ status: 'unavailable' });
    // Table exists but the ingest has not run: not loaded, never "no entry matches".
    expect(await makeRulesLookupTool({ db: db([]), today: () => '2015-12-01' }).execute({ query: 'Rule of Two' })).toMatchObject({ ok: false, status: 'unavailable' });
    expect(await makeRulesLookupTool({ db: db([]) }).execute({})).toMatchObject({ status: 'invalid' });
  });
  it('is an allowed read in the chat policy, and its definition takes only a query', () => {
    expect(chatToolPolicy(LOOKUP_RULES, true).decision).toBe('allowed_read');
    expect(LOOKUP_RULES_TOOL_DEF.function.parameters.required).toEqual(['query']);
  });

  it('Codex on #2683: verified:false is never PLAIN as_written; a field-level caveat travels and is never stated as fact', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE({ status: 'current', verified: false, caveats: ['[Not fully verified: x]'] })]), today: () => '2015-11-28' }).execute({ query: 'Rule of Two' });
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c).toMatchObject({ use: 'as_written_with_caveats', caveats: ['[Not fully verified: x]'] });
    expect(String(c.use_note)).toMatch(/never state a caveated detail as fact/);
    // a consortium row with verified:false is never confirmed at all
    const m = await makeRulesLookupTool({ db: db([{ ...MTEC, verified: false }]), today: () => '2015-11-27' }).execute({ query: 'MTEC' });
    expect((m.claims as Array<Record<string, unknown>>)[0]).toMatchObject({ use: 'not_currently_confirmed' });
  });

  it('a not-currently-confirmed claim is never a present-tense claim: stale = as last verified, never verified = unverified', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE({ status: 'unverified' })]), today: () => '2015-12-01' }).execute({ query: 'Rule of Two' });
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c.claim).toBeUndefined();
    expect(c.claim_unverified).toBe('The Rule of Two still decides most set-asides.');
    const st = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2027-06-01' }).execute({ query: 'Rule of Two' });
    expect((st.claims as Array<Record<string, unknown>>)[0].claim_as_last_verified).toBe('The Rule of Two still decides most set-asides.');
    const ok = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2015-11-28' }).execute({ query: 'Rule of Two' });
    expect((ok.claims as Array<Record<string, unknown>>)[0].claim).toBe('The Rule of Two still decides most set-asides.');
  });

  it('the register\u2019s "change" line (e.g. a moved threshold) is passed through', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE({ change: 'Raised to $15,000 effective 2025-10-01.' })]), today: () => '2015-11-28' }).execute({ query: 'Rule of Two' });
    expect((r.claims as Array<Record<string, unknown>>)[0].change).toBe('Raised to $15,000 effective 2025-10-01.');
  });

  it('card chat offers the lookup its OTA answer rule requires', async () => {
    const { CARD_CHAT_TOOLS } = await import('./card-chat');
    expect(CARD_CHAT_TOOLS.has('lookup_govcon_rules')).toBe(true);
  });
});

// The three guidance bugs from the independent Codex review of #2683, on the REAL register rows.
describe('lookup_govcon_rules on the real register (Codex on #2683)', async () => {
  const { readFileSync } = await import('fs');
  const { buildRegisterRows, buildVerificationRows, parseRulesKb, RULES_KB_CHECKED_ON, RULES_KB_DOC } = await import('@/lib/knowledge/rules-kb');
  const read = (p: string) => readFileSync(p, 'utf8');
  const rows = [
    ...buildRegisterRows(parseRulesKb(read(RULES_KB_DOC)), JSON.parse(read('docs/knowledge/how-government-buys-now-2026-11-27.sources.json'))),
    ...buildVerificationRows(JSON.parse(read('docs/knowledge/consortia-status-2026-11-27.json'))),
  ] as unknown as Row[];
  const run = (query: string, today: string) => makeRulesLookupTool({ db: db(rows), today: () => today }).execute({ query });
  const byId = async (query: string, id: string, today: string) =>
    ((await run(query, today)).claims as Array<Record<string, unknown>>).find((c) => c.claim_id === id)!;

  it('VA Veterans First is a statute in force: usable, with the dollar-limit caveat carried (not the whole rule unconfirmed)', async () => {
    const c = await byId('VA Veterans First rule of two', 'KB-4', RULES_KB_CHECKED_ON);
    expect(c.use).toBe('as_written_with_caveats');
    expect(c.claim).toBeTruthy();
    expect(JSON.stringify(c.caveats)).toMatch(/sole-source dollar limits were not checked/);
  });

  it('a STALE threshold row never tells the model to "use these figures" and labels its figures as last verified', async () => {
    const c = await byId('simplified acquisition threshold', 'KB-6', '2035-01-01');
    expect(c.use).toBe('not_currently_confirmed');
    expect(JSON.stringify(c)).not.toMatch(/Use these figures|Use the new ones/);
    expect(c.how_to_use).toBeUndefined();
    expect(c.change).toBeUndefined();
    expect(String(c.change_as_last_verified)).toMatch(/\$350,000/);
    // and when current it is FACT-ONLY: still no "use these figures" advice (Codex P0, round 2)
    const ok = await byId('simplified acquisition threshold', 'KB-6', RULES_KB_CHECKED_ON);
    expect(ok.how_to_use).toBeUndefined();
    expect(ok.fact_only).toBe(true);
  });

  it('ERDC has no consortium site on record: the note never sends the customer to one', async () => {
    const c = await byId('ERDC', 'KB-C12', RULES_KB_CHECKED_ON);
    expect(c.site).toBeNull();
    expect(String(c.use_note)).toMatch(/No consortium site is on record: do not give a site link/);
    expect(String(c.use_note)).not.toMatch(/Send the customer to its site/);
    // a consortium WITH its own site still names it
    const m = await byId('MTEC medical prototype consortium', 'KB-C7', '2035-01-01'); // past its re-verify date → note
    expect(m.site).toBe('https://www.mtec-sc.org/');
    expect(String(m.use_note)).toMatch(/Send the customer to its site to confirm/);
  });

  // Codex round 2 on #2683
  it('P0: thresholds (KB-6) are facts with a caveat, never advice ("first-award lane", "use simplified procedures")', async () => {
    const c = await byId('simplified acquisition threshold', 'KB-6', RULES_KB_CHECKED_ON);
    expect(c.use).not.toBe('not_currently_confirmed');
    expect(c.fact_only).toBe(true);
    expect(String(c.fact_note)).toMatch(/the contracting officer decides/);
    expect(c.how_to_use).toBeUndefined();
    expect(c.common_mistake).toBeUndefined();
    expect(JSON.stringify(c)).not.toMatch(/first-award lane|use simplified procedures\. That|which is the size a first award usually is/);
    expect(String(c.change)).toMatch(/\$350,000/); // the figures themselves still travel
  });

  it('never-verified wording (COBRA, unverified) is claim_unverified, not "as last verified"; stale wording keeps as_last_verified', async () => {
    const cobra = await byId('COBRA', 'KB-C3', RULES_KB_CHECKED_ON);
    expect(cobra.use).toBe('not_currently_confirmed');
    expect(cobra.claim_unverified).toBeTruthy();
    expect(cobra.claim_as_last_verified).toBeUndefined();
    const stale = await byId('simplified acquisition threshold', 'KB-6', '2035-01-01');
    expect(stale.claim_as_last_verified).toBeTruthy();
    expect(stale.claim_unverified).toBeUndefined();
  });

  it('"medical prototype consortium" never returns a consortium that only matches the generic words (ERDC)', async () => {
    const r = await run('medical prototype consortium', RULES_KB_CHECKED_ON);
    const ids = (r.claims as Array<Record<string, unknown>>).map((c) => c.claim_id);
    expect(ids).not.toContain('KB-C12');
    expect(ids).toContain('KB-C7'); // MTEC is medical
    for (const c of r.claims as Array<Record<string, unknown>>) if (c.kind === 'consortium') expect(JSON.stringify(c).toLowerCase()).toMatch(/medic/);
  });

  it('status/filler words never qualify a consortium: "open medical prototype consortium" does not return ERDC ("continuously open")', async () => {
    for (const q of ['open medical prototype consortium', 'which consortium is currently open for medical work', 'any active medical consortium']) {
      const r = await run(q, RULES_KB_CHECKED_ON);
      const ids = ((r.claims ?? []) as Array<Record<string, unknown>>).map((c) => c.claim_id);
      expect(ids, q).not.toContain('KB-C12');
      for (const c of (r.claims ?? []) as Array<Record<string, unknown>>) if (c.kind === 'consortium') expect(JSON.stringify(c).toLowerCase(), q).toMatch(/medic/);
    }
  });

  it('a register outage and an empty query are never billed as a success', async () => {
    const { classifyBillingOutcome } = await import('@/lib/mcp/credit-integrity');
    const down = await makeRulesLookupTool({ db: () => null }).execute({ query: 'Rule of Two' });
    expect(classifyBillingOutcome(down)).toBe('nonbillable_system_failure');
    const failed = await makeRulesLookupTool({ db: db(null, 'boom') }).execute({ query: 'Rule of Two' });
    expect(classifyBillingOutcome(failed)).toBe('nonbillable_system_failure');
    const empty = await makeRulesLookupTool({ db: db([]) }).execute({ query: 'Rule of Two' });
    expect(classifyBillingOutcome(empty)).toBe('nonbillable_system_failure');
    const invalid = await makeRulesLookupTool({ db: db(rows) }).execute({ query: '' });
    expect(classifyBillingOutcome(invalid)).toBe('nonbillable_invalid_input');
  });

  // Codex round 3 on #2683
  it('the coverage count is the TRUE number of matches, with "showing 3" when truncated', async () => {
    const many = [1, 2, 3, 4, 5].map((n) => RULE({ claim_id: `KB-${n}`, entry_no: n }));
    const r = await makeRulesLookupTool({ db: db(many), today: () => '2015-11-28' }).execute({ query: 'Rule of Two' });
    expect((r.claims as unknown[]).length).toBe(3);
    expect(r.coverage).toBe('5 matching register entries; showing 3; 3 of those shown usable today.');
  });
  it('2808a (a part-D row with verified:false) travels unverified, never stated as current', async () => {
    const c = await byId('2808a construction other transaction', 'KB-X1', RULES_KB_CHECKED_ON);
    expect(c.use).toBe('not_currently_confirmed');
    expect(c.claim).toBeUndefined();
    expect(c.claim_unverified).toBeTruthy();
  });
});

