/**
 * Done-for-you assemblers: each turns canned tool output into a valid DocModel, and a failed tool reads
 * "Not available", never 0 or an empty list presented as fact.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { validateDocModel } from '@/lib/documents/validate';
import { renderDocument } from '@/lib/documents';
import type { DocModel } from '@/lib/documents/model';
import { setAsideFilterCodes } from '@/lib/opportunities/map-data';
import { CURRENT_END_LABEL, CURRENT_END_NOTE } from '@/lib/recompete/current-end-label';
import { DFY_SET_ASIDE_OPTIONS, docToText, type ToolCaller, type ToolOutcome } from './common';
import { assembleBidList, whyThisFits } from './bid-list';
import { assembleBidPackage } from './bid-package';
import { assembleCapabilityStatement } from './capability';
import { assembleBuyerList, tallyBuyers } from './buyers';

const fail: ToolOutcome = { ok: false, error: 'boom' };
function caller(map: Record<string, ToolOutcome | ((args: Record<string, unknown>) => ToolOutcome)>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const fn: ToolCaller = async (name, args) => {
    calls.push({ name, args });
    const v = map[name];
    if (!v) return fail;
    return typeof v === 'function' ? v(args) : v;
  };
  return { fn, calls };
}
const ok = (result: Record<string, unknown>): ToolOutcome => ({ ok: true, result });

function expectValid(model: DocModel) {
  const v = validateDocModel(model);
  expect(v.ok ? [] : v.issues).toEqual([]);
}
/** No statement may turn a failure into a zero. */
function expectNoFabricatedZero(model: DocModel) {
  const text = docToText(model);
  expect(text).not.toMatch(/\$0\b|: 0\b|\b0 (?:open|contracts|notices|contacts)\b/);
}

const openItem = (i: number, extra: Record<string, unknown> = {}) => ({
  title: `Janitorial services ${i}`, buyer: 'VETERANS AFFAIRS, DEPARTMENT OF', sub_agency: 'VETERANS AFFAIRS, DEPARTMENT OF',
  response_deadline: '2029-06-15T17:00:00Z', set_aside: 'Total Small Business Set-Aside', notice_id: `n${i}`,
  solicitation_number: `36C2482${i}`, sam_url: `https://sam.gov/opp/n${i}/view`, why_this_matched: 'Matched “janitorial” in the title',
  evidence_class: i === 3 ? 'DIRECT_MATCH' : 'RELATED_MARKET_CANDIDATE', ...extra,
});
const findResult = (open: Record<string, unknown>[], back: Record<string, unknown>[] = [], soon: Record<string, unknown>[] = []) => ok({
  horizons: {
    open_now: { status: open.length ? 'grounded' : 'empty', matched_count: open.length ? 42 : 0, items: open },
    coming_back: { status: back.length ? 'grounded' : 'empty', matched_count: back.length, items: back },
    coming_soon: { status: soon.length ? 'grounded' : 'empty', matched_count: soon.length, items: soon },
  },
});

describe('weekly bid list', () => {
  it('builds the top 5 with SAM links, direct matches first, and a coming-back table', async () => {
    const back = [{ title: 'Custodial', buyer: 'VHA', incumbent_name: 'Acme Clean LLC', current_end: '2029-09-30', value_label: '$1.2M', piid: 'P1', source_url: 'https://www.usaspending.gov/award/X' }];
    const { fn, calls } = caller({ find_opportunities: findResult([1, 2, 3, 4, 5, 6, 7].map((i) => openItem(i)), back) });
    const { model } = await assembleBidList({ sells: 'janitorial', state: 'FL', setAside: 'SDVOSB' }, fn);
    expectValid(model);
    expect(calls[0].args).toMatchObject({ query: 'janitorial', location: 'FL', set_aside: 'SDVOSB' });
    const text = docToText(model);
    expect(text.indexOf('Janitorial services 3')).toBeLessThan(text.indexOf('Janitorial services 1'));
    expect(text).not.toContain('Janitorial services 6');
    expect(text).toContain('https://sam.gov/opp/n1/view');
    expect(text).toContain('Acme Clean LLC');
    expect(model.sources.filter((s) => s.kind === 'sam_notice')).toHaveLength(5);
  });
  it('why-this-fits uses only returned fields', () => {
    expect(whyThisFits(openItem(1))).toBe('Matched “janitorial” in the title. Responses are due Jun 15, 2029, and the notice lists the set-aside as Total Small Business Set-Aside.');
  });
  it('a failed search reads Not available, never an empty market', async () => {
    const { fn } = caller({});
    const { model, warnings } = await assembleBidList({ sells: 'janitorial' }, fn);
    expectValid(model);
    expectNoFabricatedZero(model);
    expect(docToText(model)).toMatch(/Not available/);
    expect(warnings.join(' ')).toMatch(/boom/);
  });
  it('an empty search says no match, not "0 opportunities"', async () => {
    const { fn } = caller({ find_opportunities: findResult([]) });
    const { model } = await assembleBidList({ sells: 'zzz' }, fn);
    expectValid(model);
    expectNoFabricatedZero(model);
    expect(docToText(model)).toMatch(/not proof the market is empty/);
  });
  it('every non-empty set-aside dropdown value resolves through setAsideFilterCodes', () => {
    const nonEmpty = DFY_SET_ASIDE_OPTIONS.filter((o) => o.value !== '');
    expect(nonEmpty.map((o) => o.value)).toEqual(['SB', '8A', 'SDVOSB', 'WOSB', 'HZ']);
    for (const opt of nonEmpty) {
      const codes = setAsideFilterCodes(opt.value);
      expect(codes, `option ${opt.label} (${opt.value}) must resolve to SAM codes`).not.toBeNull();
      expect(codes!.length).toBeGreaterThan(0);
    }
  });
  it('labels coming-back dates with CURRENT_END_LABEL/CURRENT_END_NOTE and appends options run to when potential_end is later', async () => {
    const back = [
      {
        title: 'Base Facilities Support',
        buyer: 'VHA',
        incumbent_name: 'Acme Clean LLC',
        current_end: '2029-09-30',
        competition: { potential_end: '2031-09-30' },
        value_label: '$1.2M',
        piid: 'P1',
        source_url: 'https://www.usaspending.gov/award/X',
      },
      {
        title: 'Grounds Maintenance',
        buyer: 'USACE',
        incumbent_name: 'Beta Yard Co',
        current_end: '2029-10-15',
        value_label: '$450K',
        piid: 'P2',
        source_url: 'https://www.usaspending.gov/award/Y',
      },
    ];
    const { fn } = caller({ find_opportunities: findResult([openItem(1)], back) });
    const { model } = await assembleBidList({ sells: 'facilities' }, fn);
    expectValid(model);
    const text = docToText(model);
    expect(text).toContain(CURRENT_END_LABEL);
    expect(text).toContain(CURRENT_END_NOTE);
    expect(text).toContain('Sep 30, 2029 (options run to Sep 30, 2031)');
    expect(text).toContain('Oct 15, 2029');
    expect(text).not.toContain('Oct 15, 2029 (options run to');
    const backSection = model.sections.find((s) => s.id === 'back');
    const backTable = backSection?.blocks.find((b) => b.type === 'table');
    expect(backTable && backTable.type === 'table' ? backTable.columns.find((c) => c.key === 'ends')?.label : undefined).toBe(CURRENT_END_LABEL);
  });
});

describe('bid / no-bid package', () => {
  const lookup = ok({ items: [{ kind: 'RESOLVED_SOLICITATION', notice_id: 'abc123', title: 'HVAC maintenance', identifiers: ['W912-26-R-0001'], buyer: 'Army', response_deadline: '2029-07-10', status: 'OPEN', naics: '238220' }] });
  const framework = ok({ framework: { gates: [{ id: 'g1', question: 'Can you meet the set-aside?', help: 'Check SAM.' }], factors: [{ id: 'f1', label: 'Price', positive: 'Know the price', neutral: 'Some idea', negative: 'Guessing' }], thresholds: { pursue: 'score ≥ 70', watch: 'score 40–69', skip: 'score < 40', no_bid: 'any gate failed' } }, decision: null });
  it('chains lookup → incumbent + matrix + framework and never scores', async () => {
    const { fn, calls } = caller({
      lookup_solicitation: lookup,
      get_solicitation_incumbent: ok({ notice: { set_aside: 'SDVOSB', ui_link: 'https://sam.gov/opp/abc123/view' }, incumbent: { recipientName: 'Delta Corp', awardId: 'W1', obligated: 2_500_000, ceiling: 0, ceilingSource: 'not_reported', matchConfidence: 'high' }, _meta: { incumbent_finding: 'identified' } }),
      extract_compliance_matrix: ok({ requirements: [{ requirement: 'Submit a 10-page technical volume', section: 'L.3' }], interpretations: [], _meta: { extraction_completeness: 'partial' } }),
      evaluate_bid_decision: framework,
    });
    const { model } = await assembleBidPackage({ solicitation: 'W912-26-R-0001' }, fn);
    expectValid(model);
    expect(calls.map((c) => c.name).sort()).toEqual(['evaluate_bid_decision', 'extract_compliance_matrix', 'get_solicitation_incumbent', 'lookup_solicitation']);
    expect(calls.find((c) => c.name === 'evaluate_bid_decision')!.args).toEqual({});
    const text = docToText(model);
    expect(text).toContain('Likely incumbent: Delta Corp');
    expect(text).toContain('Ceiling (all options): Not available'); // not_reported ≠ $0
    expect(text).toContain('[ ] Submit a 10-page technical volume');
    expect(text).toContain('Can you meet the set-aside?');
    expect(text).not.toMatch(/score: \d|Recommendation: (pursue|skip)/i);
    const docx = await renderDocument(model, 'docx');
    expect(docx.ok && docx.bytes.length > 1000).toBe(true);
  });
  it('failures render Not available and never claim there is no incumbent', async () => {
    const { fn } = caller({ lookup_solicitation: lookup });
    const { model } = await assembleBidPackage({ solicitation: 'W912-26-R-0001' }, fn);
    expectValid(model);
    expectNoFabricatedZero(model);
    const text = docToText(model);
    expect(text).toMatch(/Not available: the incumbent lookup did not finish/);
    expect(text).toMatch(/Not available: the requirements could not be read/);
  });
  it('an unfound solicitation stops with Not available', async () => {
    const { fn, calls } = caller({ lookup_solicitation: ok({ items: [] }) });
    const { model } = await assembleBidPackage({ solicitation: 'nope' }, fn);
    expectValid(model);
    expect(calls).toHaveLength(1);
    expect(docToText(model)).toMatch(/Not available/);
  });
  it('surfaces deadline_conflict, conflict reasons, and lot_deadlines as a warning callout and operator warning', async () => {
    const fixture = JSON.parse(readFileSync('src/lib/mcp/__fixtures__/chatgpt-profile/lookup_solicitation.json', 'utf8')) as {
      items: Array<Record<string, unknown>>;
    };
    const conflictItem = fixture.items.find((x) => x.deadline_conflict === true);
    expect(conflictItem).toBeDefined();
    const withLots = {
      ...conflictItem,
      response_deadline: '2029-08-27T19:00:00+00:00',
      deadline_conflict_reasons: ['sibling_notices', 'lot_due_dates'],
      lot_deadlines: [
        { lot: 'Lot 1', date: '2029-08-13', excerpt: 'Lot 1 due 13 August 2029' },
        { lot: 'Lot 2', date: '2029-08-27', excerpt: 'Lot 2 due 27 August 2029' },
      ],
    };
    const { fn } = caller({ lookup_solicitation: ok({ items: [withLots] }) });
    const { model, warnings } = await assembleBidPackage({ solicitation: String(conflictItem!.notice_id) }, fn);
    expectValid(model);
    const summarySection = model.sections.find((s) => s.id === 'summary');
    const conflictCallout = summarySection?.blocks.find((b) => b.type === 'callout' && b.id === 'summary-deadline-conflict');
    expect(conflictCallout).toBeDefined();
    expect(conflictCallout && conflictCallout.type === 'callout' ? conflictCallout.tone : undefined).toBe('warning');
    const text = docToText(model);
    expect(text).toContain('Deadline conflict:');
    expect(text).toContain('sibling notices');
    expect(text).toContain('lot due dates');
    expect(text).toContain('Lot 1: Aug 13, 2029');
    expect(text).toContain('Lot 2: Aug 27, 2029');
    expect(text).toContain('conflicting deadlines reported');
    expect(warnings.some((w) => w.includes('Deadline conflict'))).toBe(true);
  });
  it('preserves early-hours cutoff time and time zone for response deadlines and timestamp-bearing lot deadlines', async () => {
    const earlyLookup = ok({
      items: [{
        kind: 'RESOLVED_SOLICITATION',
        notice_id: 'early123',
        title: 'Early-morning facility maintenance',
        identifiers: ['W912-29-R-0099'],
        buyer: 'USACE',
        response_deadline: '2029-07-10T08:30:00-04:00',
        status: 'OPEN',
        naics: '561210',
        deadline_conflict: false,
      }],
    });
    const { fn } = caller({ lookup_solicitation: earlyLookup });
    const { model } = await assembleBidPackage({ solicitation: 'W912-29-R-0099' }, fn);
    expectValid(model);
    const text = docToText(model);
    expect(text).toContain('Responses due: Jul 10, 2029 at 8:30 AM UTC-04:00');

    // Timestamp-bearing lot deadlines also preserve time and zone.
    const lotLookup = ok({
      items: [{
        kind: 'RESOLVED_SOLICITATION',
        notice_id: 'lot123',
        title: 'Multi-lot janitorial',
        identifiers: ['W912-29-R-0100'],
        buyer: 'USACE',
        response_deadline: '2029-08-13T08:00:00Z',
        status: 'OPEN',
        naics: '561720',
        deadline_conflict: true,
        deadline_conflict_reasons: ['lot_due_dates'],
        lot_deadlines: [
          { lot: 'Lot 1', date: '2029-08-13T08:00:00Z' },
          { lot: 'Lot 2', date: '2029-08-14T14:15:00-04:00' },
        ],
      }],
    });
    const { fn: lotFn } = caller({ lookup_solicitation: lotLookup });
    const { model: lotModel } = await assembleBidPackage({ solicitation: 'W912-29-R-0100' }, lotFn);
    expectValid(lotModel);
    const lotText = docToText(lotModel);
    expect(lotText).toContain('Responses due: Aug 13, 2029 at 8:00 AM UTC (conflicting deadlines reported');
    expect(lotText).toContain('Lot 1: Aug 13, 2029 at 8:00 AM UTC');
    expect(lotText).toContain('Lot 2: Aug 14, 2029 at 2:15 PM UTC-04:00');
  });

  it('normalizes midnight-UTC date-only response deadlines without fabricating a 12:00 AM UTC cutoff', async () => {
    const midnightLookup = ok({
      items: [{
        kind: 'RESOLVED_SOLICITATION',
        notice_id: 'dateonly123',
        title: 'Date-only SAM deadline solicitation',
        identifiers: ['W912-29-R-0101'],
        buyer: 'USACE',
        response_deadline: '2029-07-10T00:00:00.000Z',
        status: 'OPEN',
        naics: '561210',
        deadline_conflict: false,
      }],
    });
    const { fn } = caller({ lookup_solicitation: midnightLookup });
    const { model } = await assembleBidPackage({ solicitation: 'W912-29-R-0101' }, fn);
    expectValid(model);
    const text = docToText(model);
    expect(text).toContain('Responses due: Jul 10, 2029');
    expect(text).not.toContain('12:00 AM UTC');

    // Explicit non-UTC midnight offset is preserved as a real cutoff.
    const explicitOffsetLookup = ok({
      items: [{
        kind: 'RESOLVED_SOLICITATION',
        notice_id: 'midnightest123',
        title: 'Explicit local-midnight cutoff solicitation',
        identifiers: ['W912-29-R-0102'],
        buyer: 'USACE',
        response_deadline: '2029-07-10T00:00:00-04:00',
        status: 'OPEN',
        naics: '561210',
        deadline_conflict: false,
      }],
    });
    const { fn: offsetFn } = caller({ lookup_solicitation: explicitOffsetLookup });
    const { model: offsetModel } = await assembleBidPackage({ solicitation: 'W912-29-R-0102' }, offsetFn);
    expectValid(offsetModel);
    expect(docToText(offsetModel)).toContain('Responses due: Jul 10, 2029 at 12:00 AM UTC-04:00');
  });
});

describe('bid / no-bid package: status wording for a not-biddable notice (Reviewer B on #3607)', () => {
  const base = { kind: 'RESOLVED_SOLICITATION', notice_id: 'abc123', title: 'HVAC maintenance', identifiers: ['W912-26-R-0001'], buyer: 'Army', response_deadline: '2029-07-10', naics: '238220' };
  const statusLine = async (extra: Record<string, unknown>) => {
    const { fn } = caller({
      lookup_solicitation: ok({ items: [{ ...base, ...extra }] }),
      get_solicitation_incumbent: ok({ notice: {}, incumbent: null, _meta: { incumbent_finding: 'not_found' } }),
      extract_compliance_matrix: ok({ requirements: [], interpretations: [], _meta: { extraction_completeness: 'partial' } }),
      evaluate_bid_decision: ok({ framework: { gates: [], factors: [], thresholds: {} }, decision: null }),
    });
    const { model } = await assembleBidPackage({ solicitation: 'W912-26-R-0001' }, fn);
    return docToText(model).split('\n').find((l) => l.includes('Status:')) ?? '';
  };
  it('an unconfirmed (unknown) active notice is not called closed or "not open for bids"', async () => {
    const line = await statusLine({ status: 'unknown', not_biddable: true, notice_text_unavailable: true });
    expect(line).toMatch(/not confirmed/i);
    expect(line).toMatch(/verify on SAM\.gov/i);
    expect(line).not.toMatch(/not open for bids|closed|award/i);
  });
  it('a notice that has ended still says not open for bids', async () => {
    expect(await statusLine({ status: 'closed', not_biddable: true })).toMatch(/not open for bids/);
    expect(await statusLine({ status: 'archived', not_biddable: true })).toMatch(/not open for bids/);
  });
  it('a withdrawn notice says its own text withdrew it; a vehicle-restricted one says who can respond', async () => {
    const withdrawn = await statusLine({ status: 'closed', not_biddable: true, notice_text: { withdrawn: true, restricted: false, findings: [], note: 'n' } });
    expect(withdrawn).toMatch(/no longer stands/);
    const restricted = await statusLine({ status: 'open', not_biddable: true, notice_text: { withdrawn: false, restricted: true, findings: [], note: 'n' } });
    expect(restricted).toMatch(/existing vehicle holders or one source only/);
    expect(restricted).not.toMatch(/not open for bids/);
  });
  it('a biddable notice carries no caveat', async () => {
    expect(await statusLine({ status: 'open', not_biddable: false })).not.toMatch(/\(/);
  });
});

describe('capability statement', () => {
  const rebuilt = { schema: 'mindy.doc/1', kind: 'capability_statement', title: 'Acme Capability Statement', date: '2029-06-01', sources: [], sections: [] } as unknown as DocModel;
  it('resolves a name through the SAM cache and passes the UEI and agency to the rebuild', async () => {
    const { fn, calls } = caller({ lookup_sam_entity: ok({ entity: null, matches: [{ ueiSAM: 'ABCDEFGHJK12', legalBusinessName: 'Acme' }] }) });
    const seen: unknown[] = [];
    const { model } = await assembleCapabilityStatement({ company: 'Acme', targetAgency: 'VA' }, fn, async (u, a) => { seen.push(u, a); return { ok: true, files: [], notes: { history: null, tailored: true, kept: [], dropped: [], pastPerformance: [], facts: [], before: null, wontDo: [], certificationRecords: [] }, model: rebuilt }; });
    expect(calls[0]).toEqual({ name: 'lookup_sam_entity', args: { name: 'Acme', limit: 5 } });
    expect(seen).toEqual(['ABCDEFGHJK12', 'VA']);
    expect(model).toBe(rebuilt);
  });
  it('a UEI skips the name lookup; a failed rebuild reads Not available', async () => {
    const { fn, calls } = caller({});
    const { model } = await assembleCapabilityStatement({ company: 'abcdefghjk12' }, fn, async () => ({ ok: false, error: 'entity_not_found', note: 'No SAM registration was found for that UEI.' }));
    expect(calls).toHaveLength(0);
    expectValid(model);
    expect(docToText(model)).toContain('Not available: No SAM registration was found for that UEI.');
  });
  it('a failed name lookup reads Not available', async () => {
    const { fn } = caller({});
    const { model } = await assembleCapabilityStatement({ company: 'Acme' }, fn, async () => { throw new Error('should not run'); });
    expectValid(model);
    expect(docToText(model)).toMatch(/Not available: the company lookup did not finish/);
  });
  it('an ambiguous name match refuses to guess and asks for the exact UEI', async () => {
    const { fn } = caller({
      lookup_sam_entity: ok({
        entity: null,
        matches: [
          { ueiSAM: 'AAAABBBB1111', legalBusinessName: 'Acme One LLC' },
          { ueiSAM: 'CCCCDDDD2222', legalBusinessName: 'Acme Two Inc' },
        ],
      }),
    });
    const { model } = await assembleCapabilityStatement({ company: 'Acme' }, fn, async () => { throw new Error('must not rebuild ambiguous entity'); });
    expectValid(model);
    const text = docToText(model);
    expect(text).toMatch(/Not available: that name matched 2 SAM registrations/);
    expect(text).toContain('AAAABBBB1111');
    expect(text).toContain('CCCCDDDD2222');
  });
});

describe('buyer target list', () => {
  const find = findResult(
    [openItem(1), openItem(2), openItem(3, { buyer: 'DEPT OF DEFENSE' })],
    [{ buyer: 'Veterans Health Administration', total_obligation: 1_000_000 }],
    [{ buyer: 'Department of Veterans Affairs' }],
  );
  it('ranks buyers by returned rows and merges name variants', () => {
    const t = tallyBuyers((find as { result: { horizons: Record<string, unknown> } }).result.horizons);
    expect(t[0]).toMatchObject({ open: 2, soon: 1 });
    expect(t.find((x) => x.name === 'Veterans Health Administration')).toMatchObject({ back: 1, backValue: 1_000_000 });
  });
  it('builds spend + contacts for the top 3; failures read Not available, never 0', async () => {
    const { fn, calls } = caller({
      find_opportunities: find,
      get_agency_spending_detail: (a) => (String(a.agency).includes('DEFENSE') ? fail : ok({ fiscal_year: 2025, total_obligated: 5e9, set_aside_share: 21.4, recipient_small_business_share: null, sub_agencies: [] })),
      search_federal_contacts: (a) => (String(a.agency).includes('DEFENSE') ? fail : ok({ contacts: [{ contact_fullname: 'Pat Lee', role_category_label: 'Contracting Officer', contact_email: 'pat@va.gov' }] })),
    });
    const { model } = await assembleBuyerList({ sells: 'janitorial' }, fn);
    expectValid(model);
    expectNoFabricatedZero(model);
    expect(calls.filter((c) => c.name === 'get_agency_spending_detail')).toHaveLength(3);
    const text = docToText(model);
    expect(text).toContain('Dollars set aside for small businesses: 21.4%');
    expect(text).toContain('Dollars won by small businesses: Not available');
    expect(text).toContain('Pat Lee');
    expect(text).toMatch(/Spending: Not available/);
    expect(text).toMatch(/Contacts: Not available/);
  });
  it('a failed search reads Not available', async () => {
    const { fn } = caller({});
    const { model } = await assembleBuyerList({ sells: 'x' }, fn);
    expectValid(model);
    expect(docToText(model)).toMatch(/Not available/);
  });
  it('an unavailable or partial horizon reads "not measured" and is excluded from ranking, never "0 forecasts"', async () => {
    const partialFind = ok({
      horizons: {
        open_now: { status: 'grounded', matched_count: 2, items: [openItem(1), openItem(2)] },
        coming_back: { status: 'empty', matched_count: 0, items: [] },
        coming_soon: { status: 'unavailable', items: [] },
      },
    });
    const { fn } = caller({ find_opportunities: partialFind });
    const { model, warnings } = await assembleBuyerList({ sells: 'janitorial' }, fn);
    expectValid(model);
    const text = docToText(model);
    expect(text).not.toMatch(/\b0 forecasts\b/i);
    expect(text).toContain('forecasts: not measured');
    expect(text).toContain('ranking excludes forecasts');
    expect(warnings.join(' ')).toMatch(/coming_soon/);
    const rankTable = model.sections[0].blocks.find((b) => b.type === 'table');
    expect(rankTable && rankTable.type === 'table' ? rankTable.rows[0].soon : undefined).toBeNull();
  });
  it('labels parent-service spending scope explicitly and marks degraded contacts as Not available', async () => {
    const findNavsea = findResult(
      [openItem(1, { buyer: 'NAVSEA' })],
      [{ buyer: 'NAVSEA', total_obligation: 1_000_000 }, { buyer: 'NAVSEA', total_obligation: null }],
    );
    const { fn } = caller({
      find_opportunities: findNavsea,
      get_agency_spending_detail: ok({
        fiscal_year: 2025,
        total_obligated: null,
        spending: { total: 80_000_000_000, scope: 'PARENT_SERVICE', agency: 'Department of the Navy' },
        set_aside_share: null,
        recipient_small_business_share: null,
        sub_agencies: [],
      }),
      search_federal_contacts: ok({ contacts: [], _meta: { degraded: true } }),
    });
    const { model } = await assembleBuyerList({ sells: 'ship repair' }, fn);
    expectValid(model);
    const text = docToText(model);
    expect(text).toContain('Parent-level contract spending (Department of the Navy');
    expect(text).toContain('command-specific total not available');
    expect(text).toContain('Contacts: Not available (the contact roster lookup was degraded)');
    expect(text).not.toContain('Mindy has no contacts on record');
    expect(text).toContain('$1.0M (1 of 2 reported)');
  });
});
