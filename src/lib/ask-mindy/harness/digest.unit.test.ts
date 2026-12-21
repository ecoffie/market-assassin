/**
 * Evidence digest (Eric 2026-12-20, priority 1). Fixtures copy the shape of the Dec 20 misses: the record Fable cited
 * sat deep inside a long Haiku result (Tampa VA 36C24823P0010 at 57%, Fort Hood W9115123D0003 at 67%).
 */
import { describe, it, expect } from 'vitest';
import { digestFocus, digestResult, keyRecords, placeFitOf, officeLeads, officeOf, tradeFitOf, workStates, searchArgsMethod, workPlaces, DIGEST_FROM_CHARS, DIGEST_TOP_ROWS } from './digest';
import { createHarness } from './index';

const TAMPA_Q = 'Build me an action plan to win VA janitorial contracts in Tampa, Florida for my small cleaning company over the next 12 months.';

/** One get_expiring_contracts-like row. */
const row = (i: number, over: Record<string, unknown> = {}) => ({
  contract_id: `36C25${i % 4}24P${1000 + i}`,
  description: `CUSTODIAL SERVICES BUILDING ${i}`,
  awarding_office: 'NETWORK CONTRACT OFFICE 16 (36C256)',
  place_of_performance: { city: 'Jackson', state: 'MS' },
  naics_code: '561720',
  recipient_name: `Vendor ${i} LLC`,
  current_end_date: '2031-03-31',
  total_obligated: 250000 + i,
  set_aside: 'SDVOSB',
  usaSpendingUrl: `https://www.usaspending.gov/award/CONT_AWD_X${i}`,
  ...over,
});

const big = (rows: unknown[]) => {
  const s = JSON.stringify({ total: rows.length, contracts: rows });
  expect(s.length).toBeGreaterThanOrEqual(DIGEST_FROM_CHARS);
  return s;
};

describe('digestFocus', () => {
  it('takes the place, state and trade words from the question and drops filler', () => {
    const f = digestFocus(TAMPA_Q);
    expect(f.states).toEqual(['FL']);
    expect(f.words).toEqual(expect.arrayContaining(['tampa', 'janitorial', 'cleaning']));
    expect(f.words).not.toEqual(expect.arrayContaining(['plan', 'contracts', 'company', 'florida']));
  });

  it('a state inside a longer state or a city name is not that state (Codex review of #3544)', () => {
    expect(digestFocus('HVAC work in Charleston, West Virginia').states).toEqual(['WV']);
    expect(digestFocus('Janitorial work in Washington DC').states).toEqual(['DC']);
    expect(digestFocus('Janitorial work in Kansas City, MO').states).toEqual(['MO']);
    expect(digestFocus('Janitorial work in New York City').states).toEqual(['NY']);
    expect(digestFocus('Roofing in Spokane, Washington').states).toEqual(['WA']);
    expect(digestFocus('Janitorial work in Washington, D.C.').states).toEqual(['DC']);
    expect(digestFocus('Janitorial work in Oklahoma City').states).toEqual(['OK']);
  });

  it('a year is not a code; a place word matches only as a whole word (Neon review of #3544)', () => {
    expect(digestFocus('HVAC work in San Antonio, TX in 2027 under NAICS 238220').codes).toEqual(['238220']);
    expect(digestFocus('HVAC work in San Antonio, TX').words).not.toContain('san');
  });

  it('reads a state code only in capitals after a comma or a city, and codes the question names', () => {
    expect(digestFocus('HVAC work at JBSA in San Antonio, TX under NAICS 238220 or PSC J041').states).toEqual(['TX']);
    expect(digestFocus('HVAC work at JBSA in San Antonio, TX under NAICS 238220 or PSC J041').codes).toEqual(expect.arrayContaining(['238220', 'J041']));
    expect(digestFocus('how do i win in or near the base').states).toEqual([]);
  });
});

describe('digestResult', () => {
  const rows = Array.from({ length: 60 }, (_, i) => row(i));
  // The Tampa award sits at row 35 of 60 (the miss: 57% of the way into the result).
  rows[35] = row(35, { contract_id: '36C24823P0010', awarding_office: 'NETWORK CONTRACT OFFICE 8 (36C248)', place_of_performance: { city: 'Tampa', state: 'FL' }, description: 'JANITORIAL SERVICES JAMES A. HALEY VAMC' });
  const content = big(rows);

  it('puts the record that fits the question first, with its decision facts on one line', () => {
    const d = digestResult('get_expiring_contracts', content, digestFocus(TAMPA_Q))!;
    const lines = d.split('\n');
    expect(lines[0]).toMatch(/^\[Digest of this get_expiring_contracts result: 60 records/);
    expect(lines[1]).toMatch(/^1\. 36C24823P0010 \| /);
    expect(lines[1]).toContain('2031-03-31');
    expect(lines[1]).toContain('$250,035');
    expect(lines[1]).toContain('Tampa');
    expect(lines[1]).toContain('561720');
    expect(lines[1]).toContain('Vendor 35 LLC');
    expect(lines[1]).toContain('SDVOSB');
    expect(d).not.toMatch(/usaspending/i);
    expect(d.endsWith('[Full result]')).toBe(true);
  });

  it('names every record: the top rows in full, every other record by number', () => {
    const d = digestResult('get_expiring_contracts', content, digestFocus(TAMPA_Q))!;
    for (const r of rows) expect(d).toContain(r.contract_id as string);
    expect(d.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(DIGEST_TOP_ROWS);
  });

  it('lists the buying office codes the records come from, most records first', () => {
    const d = digestResult('get_expiring_contracts', content, digestFocus(TAMPA_Q))!;
    expect(d).toMatch(/Buying office codes these records come from \(records each\): 36C250 \(15\), 36C251 \(15\), 36C252 \(15\), 36C253 \(14\), 36C248 \(1\)\./);
    expect(d).toContain('36C248 (1)');
  });

  it('with no fit, the tool\'s own order stands', () => {
    const d = digestResult('get_expiring_contracts', content, digestFocus('Help me grow.'))!;
    expect(d.split('\n')[1]).toMatch(/^1\. 36C25024P1000 \| /);
  });

  it('a missing value is left out of the line, never shown as zero', () => {
    const rs = Array.from({ length: 60 }, (_, i) => row(i, { total_obligated: null }));
    const d = digestResult('get_expiring_contracts', big(rs), digestFocus(TAMPA_Q))!;
    expect(d).not.toMatch(/\$0\b/);
    expect(d).not.toContain('$');
  });

  it('a small result, a non-JSON result or a result with too few records gets no digest', () => {
    expect(digestResult('t', JSON.stringify({ contracts: rows.slice(0, 3) }), digestFocus(TAMPA_Q))).toBeNull();
    expect(digestResult('t', 'x'.repeat(DIGEST_FROM_CHARS + 1), digestFocus(TAMPA_Q))).toBeNull();
    const few = JSON.stringify({ note: 'y'.repeat(DIGEST_FROM_CHARS), contracts: rows.slice(0, 4) });
    expect(digestResult('t', few, digestFocus(TAMPA_Q))).toBeNull();
  });

  it('timestamps, counts and officer contacts are not read as dates, values or offices', () => {
    const rs = Array.from({ length: 60 }, (_, i) => row(i, { updated_at: '2020-01-01T00:00:00Z', total_offers: 3, contracting_officer_email: 'co@va.gov' }));
    const line = digestResult('get_expiring_contracts', big(rs), digestFocus(TAMPA_Q))!.split('\n')[1];
    expect(line).not.toContain('updated_at');
    expect(line).not.toContain('$3');
    expect(line).toContain('co@va.gov');
    expect(line).toContain('NETWORK CONTRACT OFFICE 16 (36C256)');
  });

  it('the search\'s own filters are never shown as the record\'s codes (Codex review of #3544)', () => {
    const rs = Array.from({ length: 60 }, (_, i) => { const r: Record<string, unknown> = row(i, { queriedNaics: '999999', queriedPsc: 'Z999' }); delete r.naics_code; return r; });
    const d = digestResult('search_past_contracts', big(rs), digestFocus(TAMPA_Q))!;
    expect(d).not.toContain('999999');
    expect(d).not.toContain('Z999');
  });

  it('a vendor is not a date, a timestamp shows its whole day, the buying office and work place come first (Neon review of #3544)', () => {
    // search_past_contracts AwardRow order: agency, subAgency before awardingOffice; recipientState before popState.
    const rs = Array.from({ length: 60 }, (_, i) => ({ awardId: `36C25${i % 4}24P${1000 + i}`, vendorName: `Vendor ${i} LLC`, description: 'CUSTODIAL', startDate: '2030-01-01T00:00:00Z', endDate: '2031-03-31T00:00:00Z', agency: 'Department of Veterans Affairs', subAgency: 'Veterans Health Administration', awardingOffice: '248-NETWORK CONTRACT OFFICE 8', recipientState: 'GA', popState: 'FL', popCity: 'Tampa', awardAmount: 5 }));
    const line = digestResult('search_past_contracts', big(rs), digestFocus(TAMPA_Q))!.split('\n')[1];
    expect(line).toContain('startDate 2030-01-01; endDate 2031-03-31');
    expect(line).not.toMatch(/vendorName \d|2031-03-3…/);
    expect(line).toContain('Vendor 0 LLC');
    expect(line).toContain('248-NETWORK CONTRACT OFFICE 8; Department of Veterans Affairs');
    expect(line).toContain('FL; Tampa');
    expect(line).not.toContain('GA');
  });

  it('the award\'s own description is the title, never the NAICS description (Codex review of #3544)', () => {
    // get_expiring_contracts COLUMNS put naics_description before description.
    const rs = Array.from({ length: 60 }, (_, i) => { const r = row(i); return { contract_id: r.contract_id, naics_description: 'Janitorial Services', description: `CLEANING AT THE KILLEEN BARRACKS ${i}`, naics_code: '561720', current_end_date: '2031-03-31' }; });
    const line = digestResult('get_expiring_contracts', big(rs), digestFocus(TAMPA_Q))!.split('\n')[1];
    expect(line).toContain('CLEANING AT THE KILLEEN BARRACKS');
    expect(line).toMatch(/561720/);
  });

  it('records in sibling lists all count (Neon review of #3544)', () => {
    const s = JSON.stringify({ open_now: rows.slice(0, 30), coming_back: rows.slice(30) });
    expect(digestResult('find_opportunities', s, digestFocus(TAMPA_Q))).toMatch(/: 60 records/);
  });

  it('the same record twice is listed once', () => {
    const dup = [...rows, rows[35]];
    const d = digestResult('get_expiring_contracts', big(dup), digestFocus(TAMPA_Q))!;
    expect(d.match(/36C24823P0010/g)).toHaveLength(1);
    expect(d).toMatch(/: 60 records/);
  });
});

describe('harness feature digest', () => {
  const content = big(Array.from({ length: 60 }, (_, i) => row(i)));

  it('is offered only when switched on, and only for action plans', () => {
    expect(createHarness(TAMPA_Q).digest).toBeUndefined();
    const h = createHarness(TAMPA_Q, { features: new Set(['digest']) });
    expect(h.digest!('get_expiring_contracts', content)).toMatch(/^\[Digest/);
    expect(createHarness('What is NAICS 561720?', { features: new Set(['digest']) }).digest).toBeUndefined();
  });

  it('logs one entry per turn listing each digested tool', () => {
    const h = createHarness(TAMPA_Q, { features: new Set(['digest']) });
    h.digest!('get_expiring_contracts', content);
    h.digest!('search_past_contracts', content);
    h.digest!('search_past_contracts', 'small');
    expect(h.log.filter((e) => e.step === 'feature' && e.feature === 'digest')).toEqual([
      { step: 'feature', feature: 'digest', detail: ['get_expiring_contracts', 'search_past_contracts'] },
    ]);
  });
});

const HOOD_Q = 'Give me an action plan to win construction work at Fort Hood in Killeen, TX for my 8(a) general contractor.';
/** A search_past_contracts-like row (Fort Hood: office W91151; elsewhere: W9126G Fort Worth district). */
const award = (piid: string, city: string, state = 'TX') => ({ piid, description: 'BARRACKS RENOVATION', pop_city: city, pop_state: state, naics: '236220', recipient: 'Builder LLC', amount: 1_000_000 });

describe('officeOf', () => {
  it('is the first six characters of a federal contract number, else null', () => {
    expect(officeOf('W9115123D0005')).toBe('W91151');
    expect(officeOf('FA301625P0168')).toBe('FA3016');
    expect(officeOf('36C24823P0010')).toBe('36C248');
    expect(officeOf('GS21F0185X')).toBeNull();
  });
});

describe('officeLeads (feature leads)', () => {
  const result = JSON.stringify({ awards: [award('W9115123D0005', 'Fort Hood'), award('W9115126CA011', 'Killeen'), award('W9126G24D0010', 'Fort Worth'), award('W912DY25C0001', 'Huntsville', 'AL')] });
  const calls = [{ tool: 'search_past_contracts', result_excerpt: result, args: { keyword: 'barracks', state: 'TX' } }];

  it('names offices whose records are at the customer\'s place, most records first', () => {
    const leads = officeLeads(calls, digestFocus(HOOD_Q));
    expect(leads.map((l) => l.office)).toEqual(['W91151', 'W9126G']);
    expect(leads[0]).toMatchObject({ records: 2, example: 'W9115123D0005' });
  });

  it('never names an office a call already used, an office elsewhere, or an office from a failed call', () => {
    expect(officeLeads([...calls, { tool: 'search_past_contracts', result_excerpt: '{}', args: { piid_prefix: 'W91151' } }], digestFocus(HOOD_Q)).map((l) => l.office)).toEqual(['W9126G']);
    expect(officeLeads(calls, digestFocus(HOOD_Q)).map((l) => l.office)).not.toContain('W912DY');
    expect(officeLeads(calls.map((c) => ({ ...c, is_error: true })), digestFocus(HOOD_Q))).toEqual([]);
  });

  it('opening one award is not a search of its office; a failed office search does not count (Codex review of #3544)', () => {
    expect(officeLeads([...calls, { tool: 'get_award_detail', result_excerpt: '{}', args: { award_id: 'W9115123P0000' } }], digestFocus(HOOD_Q)).map((l) => l.office)).toContain('W91151');
    expect(officeLeads([...calls, { tool: 'search_federal_contacts', result_excerpt: '{}', args: { dodaac: 'W91151' } }], digestFocus(HOOD_Q)).map((l) => l.office)).not.toContain('W91151');
    expect(officeLeads([...calls, { tool: 'search_past_contracts', result_excerpt: '', is_error: true, args: { piid_prefix: 'W91151' } }], digestFocus(HOOD_Q)).map((l) => l.office)).toContain('W91151');
  });

  it('reads a get_buying_offices row: office_code, work places in top_places[], example awards', () => {
    // The real shape (src/mcp/tools/buying-offices.ts): the office name does not say where the work is.
    const office = (code: string, city: string, state: string, piid: string) => ({ office_name: 'MISSION AND INSTALLATION CONTRACTING CMD', office_code: code, office_code_type: 'dodaac', example_awards: [{ award_id: 'CONT_AWD_X', piid, obligated: 5 }], top_places: [{ city: 'Austin', state: 'TX', obligated: 9 }, { city, state, obligated: 3 }] });
    const offices = JSON.stringify({ offices: [office('W91151', 'Killeen', 'TX', 'W9115123D0005'), office('W9124J', 'Fort Sill', 'OK', 'W9124J24P0001')] });
    expect(officeLeads([{ tool: 'get_buying_offices', result_excerpt: offices, args: {} }], digestFocus('Plan to win construction work at Fort Hood in Killeen for my 8(a) firm.')).map((l) => l.office)).toEqual(['W91151']);
    const noExample = JSON.stringify({ offices: [{ office_name: 'MICC', office_code: 'W91151', example_awards: [], top_places: [{ city: 'Killeen', state: 'TX', obligated: 1 }] }] });
    expect(officeLeads([{ tool: 'get_buying_offices', result_excerpt: noExample, args: {} }], digestFocus('Plan to win construction work at Fort Hood in Killeen for my 8(a) firm.')).map((l) => l.office)).toEqual(['W91151']);
  });

  it('one office with nested lists is still the record list (Codex review of #3544)', () => {
    const one = JSON.stringify({ offices: [{ office_name: 'MICC', office_code: 'W91151', top_naics: [{ code: '236220' }, { code: '237310' }, { code: '238220' }], example_awards: [{ award_id: 'A', piid: 'W9115123D0005', obligated: 1 }, { award_id: 'B', piid: 'W9115124C0001', obligated: 1 }, { award_id: 'C', piid: 'W9115125C0002', obligated: 1 }], top_places: [{ city: 'Killeen', state: 'TX', obligated: 1 }, { city: 'Austin', state: 'TX', obligated: 1 }, { city: 'Waco', state: 'TX', obligated: 1 }] }] });
    expect(officeLeads([{ tool: 'get_buying_offices', result_excerpt: one, args: {} }], digestFocus('Plan to win construction work at Fort Hood in Killeen for my 8(a) firm.')).map((l) => l.office)).toEqual(['W91151']);
  });

  it('a company\'s address is not where the work is (Codex review of #3544)', () => {
    // search_past_contracts rows carry recipientState before popState.
    const r = (piid: string, recipientState: string, popState: string, popCity: string) => ({ piid, recipientName: 'Builder LLC', recipientState, popState, popCity, amount: 5 });
    const result = JSON.stringify({ awards: [r('W912DY25C0001', 'TX', 'AL', 'Huntsville'), r('W9115126CA011', 'GA', 'TX', 'Killeen')] });
    const leads = officeLeads([{ tool: 'search_past_contracts', result_excerpt: result, args: {} }], digestFocus('Plan to win construction in Waco, TX for my 8(a) firm.'));
    expect(leads.map((l) => l.office)).toEqual(['W91151']);
    expect(workPlaces({ recipientState: 'TX', popState: 'AL', popCity: 'Huntsville', place_of_performance: { city: 'Mobile' } })).toBe('AL | Huntsville | Mobile');
    expect(workPlaces({ popState: 'AL', place_of_performance_source: 'usaspending_award', period_of_performance_end: '2031-01-01' })).toBe('AL');
  });

  it('an agency or department word is not a place fit; only the buying office\'s own name counts (Neon review of #3544)', () => {
    const r = (piid: string, office: string, popCity: string, popState: string) => ({ piid, agency: 'Department of Veterans Affairs', awardingOffice: office, popCity, popState, amount: 5 });
    const result = JSON.stringify({ awards: [r('36C26224P0001', 'NCO 22', 'Long Beach', 'CA'), r('36C24824P0002', 'NCO 8 TAMPA', 'Orlando', 'FL')] });
    expect(officeLeads([{ tool: 'search_past_contracts', result_excerpt: result, args: {} }], digestFocus('Plan to win Veterans hospital janitorial work in Tampa')).map((l) => l.office)).toEqual(['36C248']);
  });

  it('the harness sends the leads step once, before the final step, only when switched on', () => {
    const ev = calls.map((c) => ({ ...c }));
    // Every message the harness sends until it accepts the answer (continuations come first, then the leads step).
    const run = (h: ReturnType<typeof createHarness>) => {
      const out: string[] = [];
      for (let i = 0; i < 8; i++) { const m = h.onAnswer('Plan: bid on Fort Hood barracks work.', ev); if (!m) break; out.push(m); }
      return out;
    };
    const on = createHarness(HOOD_Q, { features: new Set(['leads']) });
    const sent = run(on);
    const leads = sent.filter((m) => m.startsWith('Mindy lead check'));
    expect(leads).toHaveLength(1);
    expect(leads[0]).toContain('piid_prefix "W91151"');
    expect(leads[0]).toContain('dodaac "W91151"');
    expect(on.log).toContainEqual({ step: 'feature', feature: 'leads', detail: ['W91151', 'W9126G'] });
    const fin = on.log.findIndex((e) => e.step === 'final');
    expect(fin === -1 || on.log.findIndex((e) => e.step === 'feature' && e.feature === 'leads') < fin).toBe(true);
    expect(run(createHarness(HOOD_Q)).some((m) => m.startsWith('Mindy lead check'))).toBe(false);
  });
});

describe('step 13 defects (Dec 21 live check)', () => {
  const KSC_Q = 'Give me a 90-day plan to win fire protection work at Kennedy Space Center, FL for my small business.';
  const ksc = (piid: string, description: string, office: string) => ({ piid, description, awarding_office: office, pop_city: 'Kennedy Space Center', pop_state: 'FL', amount: 4000 });

  it('a date run together is never an office code (AP2 "202612")', () => {
    expect(officeOf('20261220T000000')).toBeNull();
    expect(officeOf('202612200000Z1')).toBeNull();
    expect(officeOf('36C24823P0010')).toBe('36C248');
  });

  it('when the results show the trade, an office is a lead only with a record of that trade (AP7)', () => {
    const result = JSON.stringify({ awards: [ksc('80KSC026FA073', 'FIRE PROTECTION SERVICES', 'NASA KENNEDY'), ksc('80NSSC24P0101', 'LAUNCH TRAFFIC CONTROL', 'NASA SHARED SERVICES'), ksc('80MSFC25P0007', 'GROUNDS MAINTENANCE', 'NASA MARSHALL')] });
    expect(officeLeads([{ tool: 'search_past_contracts', result_excerpt: result, args: {} }], digestFocus(KSC_Q)).map((l) => l.office)).toEqual(['80KSC0']);
    expect(tradeFitOf(ksc('X', 'LAUNCH TRAFFIC CONTROL', 'NASA KENNEDY'), digestFocus(KSC_Q))).toBe(false);
    expect(tradeFitOf(ksc('X', 'FIRE PROTECTION SERVICES', 'NASA KENNEDY'), digestFocus(KSC_Q))).toBe(true);
  });
});

describe('work states and trade codes are compared whole (Codex review of #3544)', () => {
  it('Kansas City, MO and Arkansas are not Kansas; a state after the comma counts', () => {
    expect([...workStates({ popCity: 'Kansas City', popState: 'MO' })]).toEqual(['MO']);
    expect([...workStates({ place_of_performance: { state: 'Arkansas' } })]).toEqual(['AR']);
    expect([...workStates({ place_of_performance: 'Tampa, FL 33612' })]).toEqual(['FL']);
    expect([...workStates({ recipientState: 'KS', popState: 'MO' })]).toEqual(['MO']);
    const q = digestFocus('Plan to win janitorial work in Kansas for my company.');
    const r = (piid: string, popCity: string, popState: string) => ({ piid, description: 'JANITORIAL SERVICES', popCity, popState, amount: 5 });
    const result = JSON.stringify({ awards: [r('W91XYZ25P0001', 'Kansas City', 'MO'), r('W91ABC25P0002', 'Little Rock', 'Arkansas'), r('W91KAN25P0003', 'Fort Riley', 'KS')] });
    expect(officeLeads([{ tool: 'search_past_contracts', result_excerpt: result, args: {} }], q).map((l) => l.office)).toEqual(['W91KAN']);
  });

  it('only a name the question writes as a place ties a record to it; work in another state is elsewhere', () => {
    const q = digestFocus('Build an engineering action plan for my firm in Tampa, Florida.');
    expect(q.places).toEqual(['tampa']);
    expect(placeFitOf({ piid: 'N40085X', awardingOffice: 'NAVFAC ENGINEERING SYSTEMS COMMAND MID-ATLANTIC', popCity: 'Norfolk', popState: 'VA' }, q)).toBe(false);
    expect(placeFitOf({ piid: 'N69450X', awardingOffice: 'NAVFAC SOUTHEAST TAMPA', popCity: 'Norfolk', popState: 'VA' }, q)).toBe(false);
    expect(placeFitOf({ piid: 'N69450X', awardingOffice: 'NAVFAC SOUTHEAST', popCity: 'Tampa', popState: 'FL' }, q)).toBe(true);
  });

  it('an agency abbreviation after a verb or before a noun is not a state', () => {
    expect(digestFocus('Build VA janitorial action plan in Tampa, Florida.').states).toEqual(['FL']);
    expect(digestFocus('Win work at the Tampa VA medical center, Florida').states).toEqual(['FL']);
    expect(digestFocus('Find HVAC buyers near Killeen TX.').states).toEqual(['TX']);
    expect(digestFocus('Find HVAC buyers near Killeen TX 76541').states).toEqual(['TX']);
  });

  it('an office\'s total dollars are never shown beside one of its example awards', () => {
    const offices = Array.from({ length: 8 }, (_, i) => ({
      office_name: `MICC FORT HOOD ${i}`, office_code: `W9115${i}`, obligated: 25_000_000 + i, top_places: [{ city: 'Fort Hood', state: 'TX' }],
      example_awards: [{ piid: `W91151${i}P000${i}`, amount: 1_000_000 }], filler: 'x'.repeat(1200),
    }));
    const head = digestResult('get_buying_offices', JSON.stringify({ offices }), digestFocus('HVAC plan at Fort Hood, Texas'));
    expect(head).toContain('W911510P0000');
    const line = head!.split('\n').find((l) => l.includes('W911510P0000'))!;
    expect(line).toContain('example award of this office');
    expect(line).not.toContain('25,000,000');
  });

  it('an obligated dollar amount in top_naics[] is not a NAICS code', () => {
    const q = digestFocus('Plan to win fire alarm work (NAICS 238210) at Kennedy Space Center, FL.');
    expect(tradeFitOf({ office_name: 'NASA KSC', office_code: '80KSC0', top_naics: [{ code: '561990', obligated: 238210 }] }, q)).toBe(false);
    expect(tradeFitOf({ office_name: 'NASA KSC', office_code: '80KSC0', top_naics: [{ code: '561990', obligated: '2382100' }] }, q)).toBe(false);
    expect(tradeFitOf({ piid: 'X', naics_code: '238210' }, q)).toBe(true);
  });

  it('an acronym or an office-kind word is not a place; a lower-case question\'s place counts only where the work is (Neon nits)', () => {
    const q = digestFocus('Build a fire protection plan for NASA Kennedy Space Center work, (HVAC too).');
    expect(q.places).toEqual(['kennedy']);
    expect(digestFocus("Plan for NASA's Kennedy Space Center fire work.").places).toEqual(['kennedy']);
    expect(digestFocus('Janitorial work near the post (Killeen) for my firm.').places).toEqual(['killeen']);
    expect(placeFitOf({ piid: '80NSSC24X', awardingOffice: 'NASA SHARED SERVICES CENTER', popCity: 'Huntsville', popState: 'AL' }, q)).toBe(false);
    expect(placeFitOf({ piid: '80MSFC24X', awardingOffice: 'NASA MARSHALL SPACE FLIGHT CENTER' }, q)).toBe(false);
    expect(placeFitOf({ piid: '80KSC024X', awardingOffice: 'NASA KENNEDY SPACE CENTER' }, q)).toBe(true);
    const low = digestFocus('hvac work in killeen');
    expect(low.places).toEqual([]);
    expect(placeFitOf({ piid: 'W91151X', popCity: 'Killeen' }, low)).toBe(true);
    expect(placeFitOf({ piid: 'W91151X', awardingOffice: 'KILLEEN HVAC OFFICE', popCity: 'Austin' }, low)).toBe(false);
    const nasa = digestFocus('give me an action plan for nasa kennedy space center fire protection services');
    expect(placeFitOf({ piid: '80MSFC24X', popCity: 'Marshall Space Flight Center', popState: 'AL' }, nasa)).toBe(false);
    expect(placeFitOf({ piid: '80KSC024X', popCity: 'Kennedy Space Center', popState: 'FL' }, nasa)).toBe(true);
  });

  it('a renamed Army post matches records under its old name, its town and its state (step 15, AP6)', () => {
    const q = digestFocus("I'm a service-disabled veteran-owned construction company near Fort Cavazos. What should I do this week?");
    expect(q.places).toEqual(expect.arrayContaining(['cavazos', 'hood', 'killeen']));
    expect(placeFitOf({ piid: 'W9115123D0003', awardingOffice: 'W6QM MICC FT HOOD', popCity: 'Killeen', popState: 'TX' }, q)).toBe(true);
    expect(placeFitOf({ piid: 'W9115123D0004', popCity: 'Fort Hood', popState: 'TX' }, q)).toBe(true);
    expect(placeFitOf({ piid: 'W912DY23D0001', awardingOffice: 'HUNTSVILLE CENTER', popCity: 'Huntsville', popState: 'AL' }, q)).toBe(false);
    expect(placeFitOf({ piid: 'W9124J23D0001', popCity: 'Austin', popState: 'TX' }, q)).toBe(false);
    expect(digestFocus('Johnson Controls HVAC work in Ohio').places).not.toContain('polk');
    const moore = digestFocus('Plan to win construction work near Fort Moore.');
    expect(moore.states).toEqual([]);
    expect(placeFitOf({ piid: 'X1', popCity: 'Columbus', popState: 'OH' }, moore)).toBe(false);
    expect(placeFitOf({ piid: 'X2', popCity: 'Columbus', popState: 'GA' }, moore)).toBe(true);
    expect(placeFitOf({ piid: 'X3', popCity: 'Fayetteville', popState: 'AR' }, digestFocus('Work at Fort Liberty'))).toBe(false);
  });

  it('a key record whose line is only its id has empty context, never a clipped id (Neon nit)', () => {
    const q = digestFocus('Janitorial plan for Killeen, Texas.');
    const rows = [{ piid: 'W9115123P0001', top_places: [{ city: 'Killeen', state: 'TX' }], top_naics: [{ code: '561720', description: 'Janitorial Services' }] }];
    const key = keyRecords('draft', [{ tool: 'search_past_contracts', result_excerpt: JSON.stringify({ contracts: rows }) }], q);
    expect(key.map((k) => k.id)).toEqual(['W9115123P0001']);
    expect(key[0].context.includes('9115123P0001')).toBe(false);
  });

  it('a buying office\'s codes in top_naics[] count for trade fit', () => {
    const q = digestFocus('Plan to win fire alarm work (NAICS 238210) at Kennedy Space Center, FL.');
    expect(tradeFitOf({ office_name: 'NASA KSC', office_code: '80KSC0', top_naics: [{ code: '238210', obligated: 5 }], top_places: [{ city: 'Kennedy Space Center', state: 'FL' }] }, q)).toBe(true);
    expect(tradeFitOf({ office_name: 'NASA KSC', office_code: '80KSC0', top_naics: [{ code: '561990', obligated: 5 }] }, q)).toBe(false);
  });

  it('a code the question names counts only in the row\'s own NAICS / PSC, never in the search\'s filters', () => {
    const q = digestFocus('Plan to win fire alarm work (NAICS 238210) at Kennedy Space Center, FL.');
    const row = { piid: '80KSC024P0001', description: 'LAUNCH TRAFFIC CONTROL', naicsCode: '561990', queriedNaics: '238210', popState: 'FL' };
    expect(tradeFitOf(row, q)).toBe(false);
    expect(tradeFitOf({ ...row, naicsCode: '238210' }, q)).toBe(true);
  });
});

describe('keyRecords (feature key_records)', () => {
  const Q = 'Give me an action plan to win barracks construction work at Fort Hood in Killeen, TX for my 8(a) firm.';
  const rows = [award('W9115123D0003', 'Killeen'), award('W9115123D0005', 'Fort Hood'), award('W912DY25C0001', 'Huntsville', 'AL'), { ...award('W9115126CA011', 'Killeen'), description: 'LAUNDRY SERVICE' }];
  const calls = [{ tool: 'search_past_contracts', result_excerpt: JSON.stringify({ awards: rows }) }];

  it('lists place-and-trade records the draft leaves out, never one it names, one elsewhere or another trade', () => {
    const key = keyRecords('Move 1: compete for W9115123D0003 at MICC Fort Hood.', calls, digestFocus(Q));
    expect(key.map((k) => k.id)).toEqual(['W9115123D0005']);
    expect(key[0].context).toContain('BARRACKS RENOVATION');
    expect(keyRecords('Move 1: W9115123D0003 and W9115123D0005.', calls, digestFocus(Q))).toEqual([]);
    expect(keyRecords('', calls.map((c) => ({ ...c, is_error: true })), digestFocus(Q))).toEqual([]);
  });

  it('the harness puts them in front of the writer once, before the final answer, only when switched on', () => {
    const run = (h: ReturnType<typeof createHarness>) => {
      const out: string[] = [];
      for (let i = 0; i < 8; i++) { const m = h.onAnswer('Plan: bid on Fort Hood barracks work.', calls); if (!m) break; out.push(m); }
      return out;
    };
    const on = createHarness(Q, { features: new Set(['key_records']) });
    const sent = run(on).filter((m) => m.includes('Evidence ledger'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('- W9115123D0003 (search_past_contracts)');
    expect(sent[0]).not.toContain('W912DY25C0001');
    expect(on.log).toContainEqual({ step: 'feature', feature: 'key_records', detail: ['W9115123D0003', 'W9115123D0005'] });
    expect(run(createHarness(Q)).some((m) => m.includes('Evidence ledger'))).toBe(false);
  });
});

describe('searchArgsMethod (feature search_args)', () => {
  it('states the argument rules, with the question\'s state', () => {
    const m = searchArgsMethod(digestFocus(HOOD_Q));
    expect(m).toContain('Where the work is: TX.');
    expect(m).toMatch(/state_scope "pop"/);
    expect(m).toMatch(/piid_prefix/);
    expect(m).toMatch(/4-digit NAICS group/);
    expect(m).toMatch(/at most 10 letters/);
    expect(m).toMatch(/months_ahead 9/);
  });

  it('is added to the research method only when switched on, and only for action plans', () => {
    expect(createHarness(HOOD_Q, { features: new Set(['search_args']) }).systemAddition).toContain('How to search for this plan');
    expect(createHarness(HOOD_Q).systemAddition).not.toContain('How to search for this plan');
    expect(createHarness('What is NAICS 236220?', { features: new Set(['search_args']) }).systemAddition).not.toContain('How to search for this plan');
  });
});
