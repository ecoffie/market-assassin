import { describe, it, expect } from 'vitest';
import { makeRulesLookupTool, LOOKUP_RULES, LOOKUP_RULES_TOOL_DEF, REGISTER_UNAVAILABLE } from './rules-lookup-tool';
import { chatToolPolicy } from './chat-tool-policy';

type Row = Record<string, unknown>;
const RULE = (o: Row = {}): Row => ({
  claim_id: 'KB-2', entry_no: 2, part: 'A', claim: 'The Rule of Two still decides most set-asides.', change: null, source_text: null, status_text: null, affects: null,
  common_mistake: 'Treating sources sought as optional.', how_to_use: 'Check for two capable small businesses.', practice_text: null, keywords: ['rule of two'],
  sources: [{ url: 'https://www.acquisition.gov/far/19.502-2', kind: 'official', passage: 'text', fetched_at: '2026-11-27' }],
  legal_status: 'class_deviation', effective_date: null, verified: true, caveats: [], recheck_interval_days: 60, status: 'current',
  verified_on: '2026-11-27', supersedes: null, superseded_by: null, notes: null, kb_doc: 'x', search_text: 'rule of two set-aside', ...o,
});
const MTEC: Row = RULE({
  claim_id: 'KB-C7', entry_no: 107, part: 'D', claim: 'MTEC (Medical Technology Enterprise Consortium, Army Medical Research and Development Command) is issuing requests for prototype proposals.',
  common_mistake: null, how_to_use: null, keywords: ['MTEC', 'Medical Technology Enterprise Consortium'], legal_status: 'operational_fact', recheck_interval_days: 0,
  sources: [{ url: 'https://www.mtec-sc.org/', kind: 'consortium_primary', passage: 'evidence', fetched_at: '2026-11-27' }],
  search_text: 'MTEC Medical Technology Enterprise Consortium medical prototype',
});
const db = (rows: Row[] | null, error: string | null = null) => () => ({
  from: () => ({ select: () => ({ order: async () => ({ data: rows, error: error ? { message: error } : null }) }) }),
}) as never;

describe('lookup_govcon_rules', () => {
  it('a current rule within its interval is usable as written, with sources and no verification date', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE(), MTEC]), today: () => '2026-12-01' }).execute({ query: 'Rule of Two' });
    expect(r.status).toBe('found');
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c).toMatchObject({ claim_id: 'KB-2', kind: 'rule', use: 'as_written', sources: [{ url: 'https://www.acquisition.gov/far/19.502-2', kind: 'official' }] });
    expect(JSON.stringify(r)).not.toMatch(/2026-11-27|verified_on|recheck_due|fetched_at/);
  });
  it('a consortium row (re-verify before every use) is not currently confirmed: name, sponsor and site only, never "issuing calls" as current', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE(), MTEC]), today: () => '2026-12-01' }).execute({ query: 'medical prototype consortium' });
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c).toMatchObject({ claim_id: 'KB-C7', kind: 'consortium', use: 'not_currently_confirmed' });
    expect(String(c.use_note)).toMatch(/^Not currently confirmed\. You may name this consortium, its sponsor and its site; do not say it is issuing calls now\./);
    expect(c.sources).toEqual([{ url: 'https://www.mtec-sc.org/', kind: 'consortium_primary' }]);
    expect(r.coverage).toBe('1 matching register entry; 0 usable as written today.');
  });
  it('a rule past its recheck interval, or unverified, is not currently confirmed', async () => {
    const stale = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2027-06-01' }).execute({ query: 'Rule of Two' });
    expect((stale.claims as Array<Record<string, unknown>>)[0]).toMatchObject({ use: 'not_currently_confirmed' });
    const unv = await makeRulesLookupTool({ db: db([RULE({ status: 'unverified', caveats: ['[Not fully verified: x]'] })]), today: () => '2026-12-01' }).execute({ query: 'Rule of Two' });
    expect((unv.claims as Array<Record<string, unknown>>)[0]).toMatchObject({ use: 'not_currently_confirmed', caveats: ['[Not fully verified: x]'] });
  });
  it('an unreadable register is unavailable (never "no rule applies"); no match says the register has no entry', async () => {
    const u = await makeRulesLookupTool({ db: db(null, 'relation does not exist'), today: () => '2026-12-01' }).execute({ query: 'Rule of Two' });
    expect(u).toMatchObject({ ok: false, status: 'unavailable' });
    expect(u.message).toBe(REGISTER_UNAVAILABLE);
    // Never invite rule facts from memory; point to the official source instead.
    expect(REGISTER_UNAVAILABLE).toMatch(/Do not state rule specifics \(thresholds, dates, deviations, consortium status\) from memory and do not say no rule applies\./);
    expect(REGISTER_UNAVAILABLE).toMatch(/point the customer to the official source \(acquisition\.gov for FAR\/DFARS, the consortium's own site\)/);
    expect(REGISTER_UNAVAILABLE).not.toMatch(/what you know/);
    const none = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2026-12-01' }).execute({ query: 'zebra husbandry' });
    expect(none).toMatchObject({ ok: true, status: 'none_found' });
    expect(await makeRulesLookupTool({ db: () => null }).execute({ query: 'x' })).toMatchObject({ status: 'unavailable' });
    // Table exists but the ingest has not run: not loaded, never "no entry matches".
    expect(await makeRulesLookupTool({ db: db([]), today: () => '2026-12-01' }).execute({ query: 'Rule of Two' })).toMatchObject({ ok: false, status: 'unavailable' });
    expect(await makeRulesLookupTool({ db: db([]) }).execute({})).toMatchObject({ status: 'invalid' });
  });
  it('is an allowed read in the chat policy, and its definition takes only a query', () => {
    expect(chatToolPolicy(LOOKUP_RULES, true).decision).toBe('allowed_read');
    expect(LOOKUP_RULES_TOOL_DEF.function.parameters.required).toEqual(['query']);
  });

  it('Codex on #2683: verified:false is never usable as written, even when status is current', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE({ status: 'current', verified: false, caveats: ['[Not fully verified: x]'] })]), today: () => '2026-11-28' }).execute({ query: 'Rule of Two' });
    expect((r.claims as Array<Record<string, unknown>>)[0]).toMatchObject({ use: 'not_currently_confirmed' });
  });

  it('a not-currently-confirmed claim is sent only as the wording last verified, never as a present-tense claim', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE({ status: 'unverified' })]), today: () => '2026-12-01' }).execute({ query: 'Rule of Two' });
    const c = (r.claims as Array<Record<string, unknown>>)[0];
    expect(c.claim).toBeUndefined();
    expect(c.claim_as_last_verified).toBe('The Rule of Two still decides most set-asides.');
    const ok = await makeRulesLookupTool({ db: db([RULE()]), today: () => '2026-11-28' }).execute({ query: 'Rule of Two' });
    expect((ok.claims as Array<Record<string, unknown>>)[0].claim).toBe('The Rule of Two still decides most set-asides.');
  });

  it('the register\u2019s "change" line (e.g. a moved threshold) is passed through', async () => {
    const r = await makeRulesLookupTool({ db: db([RULE({ change: 'Raised to $15,000 effective 2025-10-01.' })]), today: () => '2026-11-28' }).execute({ query: 'Rule of Two' });
    expect((r.claims as Array<Record<string, unknown>>)[0].change).toBe('Raised to $15,000 effective 2025-10-01.');
  });

  it('card chat offers the lookup its OTA answer rule requires', async () => {
    const { CARD_CHAT_TOOLS } = await import('./card-chat');
    expect(CARD_CHAT_TOOLS.has('lookup_govcon_rules')).toBe(true);
  });
});

