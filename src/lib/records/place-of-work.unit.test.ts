import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mapAwardRow } from '@/lib/usaspending/awards-search';
import { forecastCustomerRow } from '@/lib/forecasts/query';
import { placeOfWork, workIsIn, PLACE_OF_WORK_TOOLS } from './place-of-work';

const ROOT = join(__dirname, '..', '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('placeOfWork reads where the work is done, never the company address', () => {
  it('search_past_contracts: a Florida company working in Alabama is an Alabama row (Codex on #3544)', () => {
    // Real producer: the USAspending spending_by_award row through mapAwardRow.
    const row = mapAwardRow({
      'Award ID': 'W91278-24-C-0001',
      'Recipient Name': 'GULF CO',
      'Recipient Location': { state_code: 'FL', city_name: 'TAMPA' },
      'Primary Place of Performance': { state_code: 'AL', city_name: 'MOBILE' },
    });
    expect(row.recipientState).toBe('FL');
    expect(placeOfWork('search_past_contracts', row)).toEqual([{ city: 'MOBILE', state: 'AL' }]);
    expect(workIsIn('search_past_contracts', row, { states: ['FL'] })).toBe(false);
    expect(workIsIn('search_past_contracts', row, { states: ['AL'] })).toBe(true);
    expect(workIsIn('search_past_contracts', row, { cities: ['Mobile'] })).toBe(true);
  });

  it('search_past_contracts: no place reported is unknown, not "elsewhere"', () => {
    const row = mapAwardRow({ 'Award ID': 'X', 'Recipient Location': { state_code: 'FL' } });
    expect(placeOfWork('search_past_contracts', row)).toEqual([]);
    expect(workIsIn('search_past_contracts', row, { states: ['FL'] })).toBeNull();
  });

  it('get_buying_offices: every top_places[] entry counts; the office has no scalar city/state (Codex on #3544)', () => {
    const office = {
      office_code: 'W91151', office_name: 'W6QM MICC-FT HOOD', example_awards: [{ award_id: 'CONT_AWD_W91151X_9700', piid: 'W91151X' }],
      top_places: [{ city: 'FORT HOOD', state: 'TX', obligated: 9 }, { city: 'KILLEEN', state: 'TX', obligated: 3 }],
    };
    expect(placeOfWork('get_buying_offices', office)).toEqual([{ city: 'FORT HOOD', state: 'TX' }, { city: 'KILLEEN', state: 'TX' }]);
    expect(workIsIn('get_buying_offices', office, { cities: ['killeen'] })).toBe(true);
    expect(workIsIn('get_buying_offices', { ...office, top_places: [] }, { states: ['TX'] })).toBeNull();
  });
  it('work abroad is a non-match for US filters, even with a city of the same name (Neon on #3547)', () => {
    const london = { piid: 'X', popCity: 'LONDON', popState: null, popCountry: 'UNITED KINGDOM' };
    expect(workIsIn('get_award_detail', { award: london }, { cities: ['London'] })).toBe(false);
    expect(workIsIn('get_award_detail', { award: london }, { states: ['KY'] })).toBe(false);
    expect(workIsIn('get_award_detail', { award: { ...london, popCountry: 'USA', popState: 'KY' } }, { cities: ['London'] })).toBe(true);
    // A US territory named as the country is not abroad (Neon on #3547 at d9e01fa).
    expect(workIsIn('get_award_detail', { award: { piid: 'X', popCity: 'SAN JUAN', popState: 'PR', popCountry: 'PUERTO RICO' } }, { states: ['PR'] })).toBe(true);
    expect(workIsIn('get_award_detail', { award: { piid: 'X', popCity: 'HAGATNA', popState: 'GU', popCountry: 'GUAM' } }, { states: ['FL'] })).toBe(false);
  });
  it('one place we cannot read makes a non-match unknown, not false (Codex on #3547)', () => {
    const office = { office_code: 'X', top_places: [{ city: 'MIAMI', state: 'FL' }, { city: null, state: 'FL' }] };
    expect(workIsIn('get_buying_offices', office, { cities: ['Tampa'] })).toBeNull();
    // Every place readable and none matches: a confirmed non-match.
    expect(workIsIn('get_buying_offices', { top_places: [{ city: 'MIAMI', state: 'FL' }] }, { cities: ['Tampa'] })).toBe(false);
    // An entry with neither city nor state is unknown too (Codex on #3547 at b3f4e50).
    expect(workIsIn('get_buying_offices', { top_places: [{ city: 'MIAMI', state: 'FL' }, { city: null, state: null }] }, { cities: ['Tampa'] })).toBeNull();
    expect(workIsIn('get_buying_offices', { top_places: [{ city: 'MIAMI', state: 'FL' }, { city: null, state: null }] }, { states: ['FL'] })).toBe(true);
    // A match anywhere still wins over an unreadable place.
    expect(workIsIn('get_buying_offices', { top_places: [{ city: null, state: 'FL' }, { city: 'TAMPA', state: 'FL' }] }, { cities: ['Tampa'] })).toBe(true);
  });

  it('search_sam_opportunities: the buying office state is not the work place', () => {
    const item = { notice_id: 'n1', location: { pop_state: null, pop_city: null, office_state: 'FL' } };
    expect(placeOfWork('search_sam_opportunities', item)).toEqual([]);
    expect(workIsIn('search_sam_opportunities', item, { states: ['FL'] })).toBeNull();
    const done = { notice_id: 'n2', location: { pop_state: 'GA', pop_city: 'Atlanta', office_state: 'FL' } };
    expect(workIsIn('search_sam_opportunities', done, { states: ['FL'] })).toBe(false);
  });

  it('get_expiring_contracts and search_idv_contracts: place of performance only', () => {
    expect(placeOfWork('get_expiring_contracts', { incumbent_name: 'A', place_of_performance_city: 'TAMPA', place_of_performance_state: 'FL' }))
      .toEqual([{ city: 'TAMPA', state: 'FL' }]);
    expect(workIsIn('search_idv_contracts', { recipientState: 'FL', popState: 'TX' }, { states: ['FL'] })).toBe(false);
  });

  it('get_agency_forecasts: full state names from the real customer row', () => {
    const row = forecastCustomerRow({ id: 1, title: 'x', pop_state: 'Florida' });
    expect(workIsIn('get_agency_forecasts', row, { states: ['FL'], stateNames: { FL: 'Florida' } })).toBe(true);
  });

  it('get_award_detail: recipient city/state are the company', () => {
    const p = { award: { recipientCity: 'TAMPA', recipientState: 'FL', popCity: 'DOTHAN', popState: 'AL', popCountry: 'UNITED STATES' } };
    expect(workIsIn('get_award_detail', p, { states: ['FL'] })).toBe(false);
  });

  it('find_opportunities: Open now location_label can be the office, so only place_of_performance_state counts', () => {
    expect(placeOfWork('find_opportunities', { horizon: 'open_now', location_label: 'Tampa, FL', place_of_performance_state: null })).toEqual([]);
    expect(placeOfWork('find_opportunities', { horizon: 'coming_back', location_label: 'Tampa, FL', place_of_performance_state: 'FL' }))
      .toEqual([{ city: 'Tampa', state: 'FL' }]);
    // Coming soon (forecasts) builds the label from pop_city / pop_state (Codex on #3547).
    expect(workIsIn('find_opportunities', { horizon: 'coming_soon', location_label: 'Tampa, FL', place_of_performance_state: 'FL' }, { cities: ['Tampa'] })).toBe(true);
  });

  it('states and cities together: a city counts only inside the asked states (Neon on #3547)', () => {
    const pc = (popCity: string, popState: string) => ({ popCity, popState });
    expect(workIsIn('search_past_contracts', pc('JACKSONVILLE', 'NC'), { states: ['FL'], cities: ['Jacksonville'] })).toBe(false);
    expect(workIsIn('search_past_contracts', pc('ARLINGTON', 'VA'), { states: ['TX'], cities: ['Arlington'] })).toBe(false);
    expect(workIsIn('search_past_contracts', pc('', 'AL'), { states: ['FL'], cities: ['Tampa'] })).toBe(false);
    expect(workIsIn('search_past_contracts', pc('JACKSONVILLE', 'FL'), { states: ['FL'], cities: ['Jacksonville'] })).toBe(true);
    // No readable state: the city decides, and a missing city is unknown.
    expect(workIsIn('search_past_contracts', pc('JACKSONVILLE', ''), { states: ['FL'], cities: ['Jacksonville'] })).toBe(true);
    expect(workIsIn('search_past_contracts', pc('', 'Nationwide'), { states: ['FL'], cities: ['Tampa'] })).toBeNull();
  });
  it('a multi-state label equal to the row state is never split into a city (Neon on #3547)', () => {
    const row = { horizon: 'coming_soon', location_label: 'Florida, Georgia', place_of_performance_state: 'Florida, Georgia' };
    expect(placeOfWork('find_opportunities', row)).toEqual([{ city: null, state: 'Florida, Georgia' }]);
    expect(workIsIn('find_opportunities', row, { states: ['FL'] })).not.toBe(false);
    expect(placeOfWork('find_opportunities', { ...row, location_label: 'Tampa, Florida, Georgia' })).toEqual([{ city: 'Tampa', state: 'Florida, Georgia' }]);
    // No label at all: the row state alone.
    expect(placeOfWork('find_opportunities', { horizon: 'coming_soon', location_label: null, place_of_performance_state: 'FL' })).toEqual([{ city: null, state: 'FL' }]);
  });

  it('a tool with no work-place field is unknown (null), never a fallback to address fields', () => {
    expect(placeOfWork('search_federal_contacts', { city: 'Tampa', state: 'FL' })).toBeNull();
    expect(workIsIn('lookup_sam_entity', { state: 'FL' }, { states: ['FL'] })).toBeNull();
  });
});

describe('workIsIn R2 unknown matrix: missing, partial and unknown come back null, never false (Neon on #3547)', () => {
  const cases: Array<[string, string, unknown, Parameters<typeof workIsIn>[2], boolean | null]> = [
    ['US award, no state or city', 'get_award_detail', { award: { popCity: null, popState: null, popCountry: 'UNITED STATES', recipientState: 'FL' } }, { states: ['FL'] }, null],
    ['US award (USA), no state or city, asked a city', 'get_award_detail', { award: { popCountry: 'USA' } }, { cities: ['Tampa'] }, null],
    ['foreign award, asked a US state', 'get_award_detail', { award: { popCountry: 'GERMANY' } }, { states: ['FL'] }, false],
    ['state-only row, asked a city', 'find_opportunities', { horizon: 'open_now', place_of_performance_state: 'FL' }, { cities: ['Tampa'] }, null],
    ['state-only forecast, asked a city', 'get_agency_forecasts', { pop_state: 'Florida' }, { cities: ['Tampa'] }, null],
    ['city-only row, asked a state', 'search_past_contracts', { popCity: 'TAMPA', popState: '' }, { states: ['FL'] }, null],
    ['city-only label on Coming back is a city, not a state', 'find_opportunities', { horizon: 'coming_back', location_label: 'TAMPA', place_of_performance_state: null }, { cities: ['Tampa'] }, true],
    ['bare state label on Coming back stays a state', 'find_opportunities', { horizon: 'coming_back', location_label: 'FL', place_of_performance_state: 'FL' }, { states: ['FL'] }, true],
    ['no place fields at all', 'search_past_contracts', { awardId: 'X' }, { states: ['FL'] }, null],
    ['unmapped tool', 'search_agency_opps_by_office', { pop_state: 'FL' }, { states: ['FL'] }, null],
    ['row is not an object', 'search_past_contracts', null, { states: ['FL'] }, null],
    ['nothing asked', 'search_past_contracts', { popState: 'FL' }, {}, null],
    ['full state name with default names (no stateNames passed)', 'get_agency_forecasts', { pop_state: 'Florida' }, { states: ['FL'] }, true],
    ['known state elsewhere is false', 'get_agency_forecasts', { pop_state: 'Georgia' }, { states: ['FL'] }, false],
    // Unreadable states are unknown, never "elsewhere" (break-it pass on #3547).
    ['forecast state "Nationwide"', 'get_agency_forecasts', { pop_state: 'Nationwide' }, { states: ['FL'] }, null],
    ['forecast state "Various"', 'get_agency_forecasts', { pop_state: 'Various' }, { states: ['FL'] }, null],
    ['forecast state "TBD"', 'get_agency_forecasts', { pop_state: 'TBD' }, { states: ['FL'] }, null],
    ['abbreviation "Fla."', 'get_agency_forecasts', { pop_state: 'Fla.' }, { states: ['FL'] }, null],
    ['two-letter code that is not a state', 'search_past_contracts', { popState: 'ZZ' }, { states: ['FL'] }, null],
  ];
  for (const [name, tool, row, want, expected] of cases) it(name, () => expect(workIsIn(tool, row, want)).toBe(expected));
});

describe('the field names still exist in each producer (a rename fails here, not silently in production)', () => {
  const PRODUCERS: Record<string, [string, string[]][]> = {
    search_past_contracts: [['src/lib/usaspending/awards-search.ts', ['popState:', 'popCity:']]],
    search_idv_contracts: [['src/mcp/tools/idv-contracts.ts', ['popState:']], ['src/lib/idv-search.ts', ['popState:']]],
    get_expiring_contracts: [['src/lib/recompete/query.ts', ['place_of_performance_state', 'place_of_performance_city']]],
    search_sam_opportunities: [['src/lib/chat/tier1-tools.ts', ['location: {', 'pop_state:', 'pop_city:']]],
    get_agency_forecasts: [['src/lib/forecasts/query.ts', ['pop_state:']]],
    get_buying_offices: [['src/mcp/tools/buying-offices.ts', ['top_places:', 'city: p.city, state: p.state']]],
    get_award_detail: [['src/lib/usaspending/award-detail.ts', ['popCity:', 'popState:', 'popCountry']]],
    find_opportunities: [['src/lib/opportunities/find-opportunities.ts', ["horizon: 'coming_back'", "horizon: 'coming_soon'", 'location_label: locLabel(r.place_of_performance_city', 'location_label: locLabel(r.pop_city as string, r.pop_state as string)', 'place_of_performance_state:']]],
  };
  it('covers every mapped tool', () => expect(Object.keys(PRODUCERS).sort()).toEqual([...PLACE_OF_WORK_TOOLS].sort()));
  for (const [tool, files] of Object.entries(PRODUCERS)) {
    it(tool, () => {
      for (const [file, needles] of files) for (const n of needles) expect(src(file), `${file} lost "${n}"`).toContain(n);
    });
  }
});
