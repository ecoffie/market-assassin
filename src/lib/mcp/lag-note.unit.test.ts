import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lagNoteFor, annotateLag, defenseScope, TIME_SERIES_LAG_TOOLS, DOD_LAG_TEXT, DOD_LAG_SOURCE_URL } from './lag-note';
import { listMcpTools } from './tool-registry';
import { DEFENSE_LAG_LINE } from '@/lib/ask-mindy/outreach-rules';

describe('structured lag note (_meta.lag)', () => {
  it('every listed tool is a real MCP tool; budget and SBA scorecard tools are not time-series award tools', () => {
    const names = new Set(listMcpTools().map((d) => (d as { function?: { name?: string } }).function?.name));
    for (const t of TIME_SERIES_LAG_TOOLS) expect(names.has(t), t).toBe(true);
    expect(TIME_SERIES_LAG_TOOLS.has('get_sba_goaling_share')).toBe(false);
    expect(TIME_SERIES_LAG_TOOLS.has('get_agency_budget_trends')).toBe(false);
  });
  it('carries source + rule + text with no date; the source is the one the answer line links', () => {
    const lag = lagNoteFor('get_recipient_annual_obligations', { _meta: {} });
    expect(lag).toMatchObject({ rule: 'dod_90_day', source: 'USAspending: About the Data', source_url: DOD_LAG_SOURCE_URL, applies: 'unknown' });
    expect(DOD_LAG_TEXT).not.toMatch(/\b20\d\d\b|\bas of\b|current through/i);
    expect(DEFENSE_LAG_LINE).toContain(DOD_LAG_SOURCE_URL);
  });
  it('applies follows the tool\'s own check', () => {
    expect(lagNoteFor('search_past_contracts', { _meta: { lag_note: 'x' } }, { date_from: '2015-10-01' })?.applies).toBe(true);
    expect(lagNoteFor('search_past_contracts', { _meta: {} }, { date_from: '2020-01-01', date_to: '2020-12-31' })?.applies).toBe(false);
    expect(lagNoteFor('search_past_contracts', { _meta: {} }, {})?.applies).toBe('unknown');
    expect(lagNoteFor('get_buying_offices', { _meta: { defense_lag: { applies: true } } })?.applies).toBe(true);
    expect(lagNoteFor('get_buying_offices', { _meta: { defense_lag: null } })?.applies).toBe(false);
    expect(lagNoteFor('get_vehicle_spend_mix', { _meta: {} })?.applies).toBe('unknown');
  });
  it('non-time-series tools get nothing; annotate is additive and never overwrites', () => {
    expect(lagNoteFor('find_opportunities', { _meta: {} })).toBeNull();
    const r: { _meta?: Record<string, unknown> } = {};
    annotateLag('get_contractor_award_history', r);
    expect((r._meta?.lag as { rule?: string })?.rule).toBe('dod_90_day');
    const own = { _meta: { lag: { custom: true }, lag_note: 'kept' } };
    annotateLag('get_agency_spending_detail', own);
    expect(own._meta).toEqual({ lag: { custom: true }, lag_note: 'kept' });
    expect(() => annotateLag('get_agency_spending_detail', null)).not.toThrow();
  });
  it('runMcpTool annotates every result (chat and hosted MCP share it)', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/mcp/tool-registry.ts'), 'utf8');
    const run = src.slice(src.indexOf('export async function runMcpTool('), src.indexOf('let PARAMS_BY_NAME'));
    expect(run).toMatch(/annotateLag\(name, run\.result, args\)/);
    expect(readFileSync(join(process.cwd(), 'src/lib/mcp/metered.ts'), 'utf8')).toMatch(/await runMcpTool\(/);
  });
});

describe('applies:false never invites a delay reason (Agent 4 review, 2026-11-29)', () => {
  it('annotateLag omits _meta.lag when the tool says the delay does not apply; keeps it for true and unknown', () => {
    const civilian: { _meta?: Record<string, unknown> } = { _meta: {} };
    annotateLag('search_past_contracts', civilian, { agency: 'GSA', date_from: '2020-01-01', date_to: '2020-12-31' });
    expect(civilian._meta?.lag).toBeUndefined();
    const offices: { _meta?: Record<string, unknown> } = { _meta: { defense_lag: null } };
    annotateLag('get_buying_offices', offices);
    expect(offices._meta?.lag).toBeUndefined();
    const dod: { _meta?: Record<string, unknown> } = { _meta: { lag_note: 'x' } };
    annotateLag('search_past_contracts', dod, { date_from: '2015-10-01' });
    expect((dod._meta?.lag as { applies?: unknown })?.applies).toBe(true);
    const unknown: { _meta?: Record<string, unknown> } = { _meta: {} };
    annotateLag('get_recipient_annual_obligations', unknown);
    expect((unknown._meta?.lag as { applies?: unknown })?.applies).toBe('unknown');
  });
  it('the answer rules trigger only on applies true/unknown and say plainly what false means', async () => {
    const { LAG_WINDOW_RULES } = await import('@/lib/ask-mindy/answer-trust-rules');
    expect(LAG_WINDOW_RULES).toMatch(/returned _meta\.lag \(applies true or "unknown"\), or the buyer is Defense and the months in question fall within the last 90 days, say recent awards "may not be published yet"/);
    expect(LAG_WINDOW_RULES).toMatch(/when _meta\.lag\.applies is false, or no lag is returned for a civilian buyer, do not cite the reporting delay or the Defense line; report what the data shows\. Still never say "no award was made" unless a record says so\./);
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).toMatch(/If a result has _meta\.lag with applies true or 'unknown' and the recent months look thin or empty \(a _meta\.lag_note alone, such as a warehouse freshness note, is not the Defense delay\)/);
    expect(route).toMatch(/When applies is false, or no lag is returned for a civilian buyer, do not cite the reporting delay: report what the data shows\./);
  });
});

describe('Defense scope decides applies for the three series tools (follow-up + Reviewer A, 2026-11-29)', () => {
  it('false only on positive civilian evidence: a resolved non-DoD toptier code, or rows naming only civilian agencies', () => {
    const civ: { _meta?: Record<string, unknown>; agency?: string; toptier_code?: string } = { agency: 'General Services Administration', toptier_code: '047', _meta: { grounded: true } };
    annotateLag('get_agency_spending_detail', civ, { agency: 'GSA' });
    expect(civ._meta?.lag).toBeUndefined();
    const civRows = { awards: [{ awarding_agency: 'Department of Veterans Affairs' }, { awarding_agency: 'General Services Administration' }], _meta: {} };
    expect(lagNoteFor('get_contractor_award_history', civRows, { company: 'Acme' })?.applies).toBe(false);
  });
  it('the raw argument alone is not proof: a civilian-looking argument with nothing resolved stays unknown', () => {
    expect(lagNoteFor('get_recipient_annual_obligations', { years: [{ fy: 2026, obligated: 10 }], _meta: {} }, { recipient: 'X', agency: 'VA' })?.applies).toBe('unknown');
  });
  it('toptier 097 (DoD) is unknown even when the argument looks civilian; a Defense row wins over a civilian argument', () => {
    expect(lagNoteFor('get_agency_spending_detail', { agency: 'Department of Defense', toptier_code: '097', _meta: {} }, { agency: 'something' })?.applies).toBe('unknown');
    expect(lagNoteFor('get_agency_spending_detail', { agency: 'Department of the Navy', toptier_code: 97, _meta: {} }, {})?.applies).toBe('unknown');
    const mixed = { top_agencies: [{ name: 'Department of Veterans Affairs' }], awards: [{ awarding_agency: 'Department of Defense' }], _meta: {} };
    expect(lagNoteFor('get_contractor_award_history', mixed, { company: 'Acme', agency: 'VA' })?.applies).toBe('unknown');
    expect(lagNoteFor('get_agency_spending_detail', { agency: 'General Services Administration', toptier_code: '047', _meta: {} }, { agency: 'Navy' })?.applies).toBe('unknown');
  });
  it('grounded=false or nothing resolved is unknown', () => {
    expect(lagNoteFor('get_agency_spending_detail', { agency: null, toptier_code: null, _meta: { grounded: false } }, { agency: 'GSA' })?.applies).toBe('unknown');
    expect(lagNoteFor('get_recipient_annual_obligations', { years: [], _meta: {} }, { recipient: 'Acme' })?.applies).toBe('unknown');
  });
  it('the widened Defense names (Reviewer A) are Defense, in rows and for search_past_contracts too', async () => {
    const { isDodAgency } = await import('@/lib/usaspending/freshness');
    for (const n of ['Department of War', 'War Department', 'USAF', 'USSOCOM', 'U.S. Special Operations Command', 'Corps of Engineers', 'Pentagon', 'DCMA', 'DTRA', 'DCSA', 'TRANSCOM', 'U.S. TRANSPORTATION COMMAND', 'WASHINGTON HEADQUARTERS SERVICES', 'DODEA', 'NGA', 'National Guard', 'Military Sealift Command', 'AFRL', 'USUHS']) {
      expect(isDodAgency(n), n).toBe(true);
      expect(lagNoteFor('get_contractor_award_history', { awards: [{ awarding_agency: n }], _meta: {} }, {})?.applies, n).toBe('unknown');
    }
    for (const n of ['Department of Veterans Affairs', 'General Services Administration', 'Department of Energy', 'NASA', 'Department of Homeland Security']) expect(isDodAgency(n), n).toBe(false);
  });
  it('the other tools keep their own checks (unchanged)', () => {
    expect(lagNoteFor('get_vehicle_spend_mix', { _meta: {}, rows: [{ agency: 'GSA' }] })?.applies).toBe('unknown');
  });
});

describe('echoed arguments are never scope evidence (Reviewer A on #2727)', () => {
  // The real get_recipient_annual_obligations shape: `queried` echoes the caller's arguments, including agency.
  const annual = (agency: string, extra: Record<string, unknown> = {}) => ({
    queried: { recipient: 'Example Co', agency },
    resolved: { name: 'EXAMPLE CO', is_parent: true },
    years: [{ fiscal_year: 2026, obligated: 1000 }],
    total: 1000,
    amount_status: 'positive',
    _meta: { grounded: true, degraded: false, years_returned: 1, rolled_up_to_parent: true, amount_status: 'positive' },
    ...extra,
  });
  it('a Defense argument echoed in `queried` stays unknown (never false)', () => {
    expect(defenseScope({ agency: 'MDA' }, annual('MDA'))).toBe('unknown');
    expect(lagNoteFor('get_recipient_annual_obligations', annual('MDA'), { agency: 'MDA' })?.applies).toBe('unknown');
  });
  it('a civilian argument echoed in `queried` is not proof either', () => {
    expect(defenseScope({ agency: 'Department of Education' }, annual('Department of Education'))).toBe('unknown');
  });
  it('resolved civilian evidence outside the echo still gives false', () => {
    expect(defenseScope({ agency: 'Department of Education' }, annual('Department of Education', { top_agencies: [{ agency: 'Department of Education', toptier_code: '091' }] }))).toBe(false);
  });

});

// Codex on #2648 (four P1s)
describe('lag note never shows the wrong caveat', () => {
  it('(1) a window inside the delay is not proof: no rule, tool note or research example asserts "not yet published"', async () => {
    const { LAG_WINDOW_RULES } = await import('@/lib/ask-mindy/answer-trust-rules');
    const { RESEARCH_MODE_INSTRUCTIONS } = await import('@/lib/ask-mindy/research-mode').catch(() => ({ RESEARCH_MODE_INSTRUCTIONS: '' }));
    for (const rel of ['src/lib/ask-mindy/research-mode.ts', 'src/lib/usaspending/freshness.ts', 'src/lib/mcp/tool-registry.ts', 'src/mcp/server.ts']) {
      expect(readFileSync(join(process.cwd(), rel), 'utf8'), rel).not.toMatch(/(?:is|are|as|say|report) "?not yet published/);
    }
    expect(LAG_WINDOW_RULES).toMatch(/never assert awards "are not yet published"/);
    void RESEARCH_MODE_INSTRUCTIONS;
  });
  it('(2) a generic warehouse freshness lag_note (defense_lag null) never triggers the Defense explanation', async () => {
    const { LAG_WINDOW_RULES } = await import('@/lib/ask-mindy/answer-trust-rules');
    expect(LAG_WINDOW_RULES).toMatch(/A _meta\.lag_note on its own \(for example a warehouse freshness note\) is not the Defense delay/);
    expect(LAG_WINDOW_RULES).not.toMatch(/, or _meta\.lag_note \(or the buyer is Defense\)/);
    const vehicle = { _meta: { lag_note: 'BigQuery warehouse freshness note', defense_lag: null } };
    annotateLag('get_vehicle_spend_mix', vehicle, {});
    expect(vehicle._meta).not.toHaveProperty('lag');
  });
  it('(3) a warehouse annual series whose own check found no Defense dollars gets no DoD lag (never "unknown")', () => {
    const va = { years: [], _meta: { grounded: true, source: 'warehouse' } };
    expect(lagNoteFor('get_recipient_annual_obligations', va, {})?.applies).toBe(false);
    annotateLag('get_recipient_annual_obligations', va, {});
    expect(va._meta).not.toHaveProperty('lag');
    const dod = { years: [], _meta: { grounded: true, source: 'warehouse', lag_note: 'Defense delay applies' } };
    expect(lagNoteFor('get_recipient_annual_obligations', dod, {})?.applies).toBe(true);
  });
});


// #3081: six lag-note edge refinements from #2648's Codex round 2. Each was red on main.
describe('#3081 lag-note edge refinements', () => {
  // (1) live USAspending obligations path: the tool ran assessPublicationLag itself.
  it('(1) live obligations: a lag_note is true; none (old window, or a civilian filter that returned rows) is false', () => {
    const live = (meta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ years: [{ fiscal_year: 2026, obligated: 5 }], ...extra, _meta: { source: 'usaspending_live', grounded: true, ...meta } });
    expect(lagNoteFor('get_recipient_annual_obligations', live({ lag_note: 'x' }), {})?.applies).toBe(true);
    expect(lagNoteFor('get_recipient_annual_obligations', live({}), { agency: 'Department of Veterans Affairs' })?.applies).toBe(false);
    expect(lagNoteFor('get_recipient_annual_obligations', live({}), {})?.applies).toBe(false);
    // a civilian-looking filter that returned nothing is not proof (could be an unrecognised name): unknown
    expect(lagNoteFor('get_recipient_annual_obligations', live({ grounded: false }, { years: [] }), { agency: 'Dept of Nothing' })?.applies).toBe('unknown');
    // degraded live series: never ruled out
    expect(lagNoteFor('get_recipient_annual_obligations', live({ degraded: true }), {})?.applies).toBe('unknown');
  });

  // (3) civilian rows shown, but the scope may hold Defense dollars beyond what is shown.
  it('(3) civilian-only VISIBLE rows on a truncated / top-N scope stay unknown; a complete civilian scope is false', () => {
    const topN = { history: { topAgencies: [{ agency: 'Department of Veterans Affairs', amount: 60, count: null, share: 0.6 }] }, _meta: { grounded: true } };
    expect(defenseScope({}, topN)).toBe('unknown');
    const partial = { history: { topAgencies: [{ agency: 'Department of Veterans Affairs', amount: 100, count: null, share: 1 }] }, _meta: { grounded: true, partial: true } };
    expect(defenseScope({}, partial)).toBe('unknown');
    const clipped = { history: { summary: { awardCount: 40 }, recentAwards: [{ agency: 'Department of Veterans Affairs' }, { agency: 'General Services Administration' }] }, _meta: { grounded: true } };
    expect(defenseScope({}, clipped)).toBe('unknown');
    const breakdown = { history: { series: [{ fiscalYear: 2026, totalObligations: 100, agencyBreakdown: [{ agency: 'Department of Veterans Affairs', amount: 70, count: 1 }] }] }, _meta: { grounded: true } };
    expect(defenseScope({}, breakdown)).toBe('unknown');
    // an explicitly capped list is never complete, even when its (net) shares sum to 1 (Codex pre-check on #3081)
    const capped = { history: { top_agencies_capped: true, topAgencies: [{ agency: 'Department of Veterans Affairs', amount: 100, count: null, share: 1 }] }, _meta: { grounded: true } };
    expect(defenseScope({}, capped)).toBe('unknown');
    const complete = { history: { topAgencies: [{ agency: 'Department of Veterans Affairs', amount: 100, count: null, share: 1 }] }, _meta: { grounded: true } };
    expect(defenseScope({}, complete)).toBe(false);
    // a resolved toptier code proves the scope even on a partial page (the agency itself is the scope)
    expect(defenseScope({}, { toptier_code: '036', _meta: { grounded: true, incomplete_reason: 'set-aside lookup failed' } })).toBe(false);
  });

  // (5) the "or the buyer is Defense" fallback must not override a tool that checked and ruled the delay out.
  it('(5) the Defense-buyer fallback never attaches the delay to a window a tool ruled out (an old Navy window)', async () => {
    const { LAG_WINDOW_RULES } = await import('@/lib/ask-mindy/answer-trust-rules');
    expect(LAG_WINDOW_RULES).toMatch(/the buyer is Defense and the months in question fall within the last 90 days/);
    expect(LAG_WINDOW_RULES).toMatch(/A time-series award tool that returns no _meta\.lag has checked and ruled the delay out \(an older window, or a civilian scope\): do not cite the delay then, even for a Defense buyer/);
  });

  // (6) the stdio MCP server registers tools directly, outside runMcpTool.
  it('(6) every time-series tool registered on the stdio server annotates _meta.lag like runMcpTool', () => {
    const src = readFileSync(join(process.cwd(), 'src/mcp/server.ts'), 'utf8');
    let checked = 0;
    for (const name of TIME_SERIES_LAG_TOOLS) {
      const at = src.indexOf(`server.registerTool(\n  '${name}',`);
      if (at < 0) continue;
      const next = src.indexOf('server.registerTool(', at + 1);
      const handler = src.slice(at, next < 0 ? undefined : next);
      expect(handler, name).toMatch(new RegExp(`annotateLag\\('${name}', result,`));
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(4);
  });
});
