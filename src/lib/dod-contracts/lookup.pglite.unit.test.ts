/**
 * lookup.ts against the real schema (20261206_dod_contract_announcements.sql) in a disposable in-process Postgres
 * (PGlite). Never touches a real database.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  bestAnnouncedMatch,
  componentPatternsForAgency,
  contractNumberCandidates,
  lookupAnnouncedByContractNumber,
  mentionsState,
  searchAnnouncedAwards,
  sqlDodAwardsSource,
  supabaseDodAwardsSource,
  toAnnouncedAward,
  unstatedAwardFields,
  type AnnouncedAward,
  type DodAwardDbRow,
  type DodAwardsSource,
} from './lookup';
import { completionDatePrecision, parseParagraph } from './parse';

const MIGRATION = readFileSync(join(process.cwd(), 'supabase/migrations/20261206_dod_contract_announcements.sql'), 'utf8').replace(/NOTIFY pgrst[^;]*;/g, '');
const ID = (c: string) => c.repeat(32);

const db = new PGlite();
const source = sqlDodAwardsSource(db);

async function announcement(id: string, date: string, status: 'accepted' | 'quarantined' = 'accepted') {
  await db.query(
    `INSERT INTO public.dod_contract_announcements (id, message_id, provider_email_id, from_address, subject, received_at, status, quarantine_reason, announcement_date, body_text, parser_version, paragraphs_total, paragraphs_parsed, paragraphs_partial, paragraphs_unparsed)
     VALUES ($1, $2, 'em', 'a@example.gov', 'Contracts for x', '2026-10-01T00:00:00Z', $3, $4, $5, 'body', 'v1', $6, $6, $7, $7)`,
    [id, `<${id}>`, status, status === 'quarantined' ? 'unverified' : null, date, status === 'accepted' ? 1 : null, status === 'accepted' ? 0 : null],
  );
}

async function award(o: {
  id: string; ann: string; ordinal: number; date: string | null; component: string; text: string;
  contractors: Array<{ name: string; small_business: boolean; location: string | null }>; multiple?: boolean;
  amount: number | null; numbers: string[]; primary: string | null; action?: string; status?: string;
  completion?: string | null; activity?: string | null; work?: string | null;
}) {
  await db.query(
    `INSERT INTO public.dod_contract_awards (id, announcement_id, announcement_date, component, ordinal, raw_text, parse_status, contractors, multiple_award, amount_usd, action, contract_numbers, primary_contract_number, completion_date, contracting_activity, work_locations, parser_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12::text[], $13, $14, $15, $16, 'v1')`,
    [o.id, o.ann, o.date, o.component, o.ordinal, o.text, o.status ?? 'parsed', JSON.stringify(o.contractors), o.multiple ?? false, o.amount,
      o.action ?? 'award', o.numbers, o.primary, o.completion ?? null, o.activity ?? null, o.work ?? null],
  );
}

const SAP_TEXT = 'SAP National Security Services, Newtown Square, Pennsylvania, has been awarded a maximum $903,000,000 indefinite-delivery/indefinite-quantity contract for cloud services. (SP4701-26-D-0035)';

// Fixed clock: nothing here reads today's date, but every date below is fixed against this one.
afterAll(() => vi.useRealTimers());

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
  for (const r of ['anon', 'authenticated', 'service_role']) await db.exec(`CREATE ROLE ${r}`);
  await db.exec(MIGRATION);
  await announcement(ID('a'), '2026-09-30');
  await announcement(ID('b'), '2026-10-15');
  await announcement(ID('c'), '2026-10-20', 'quarantined');
  await award({
    id: ID('1'), ann: ID('a'), ordinal: 52, date: '2026-09-30', component: 'DEFENSE LOGISTICS AGENCY', text: SAP_TEXT,
    contractors: [{ name: 'SAP National Security Services', small_business: false, location: 'Newtown Square, Pennsylvania' }],
    amount: 903000000, numbers: ['SP4701-26-D-0035'], primary: 'SP4701-26-D-0035', completion: '2027-09-29',
    activity: 'Defense Logistics Agency Information Operations, J6, Fort Belvoir, Virginia',
  });
  await award({
    id: ID('2'), ann: ID('b'), ordinal: 3, date: '2026-10-15', component: 'NAVY', text: 'Alpha Corp., Norfolk, Virginia; Beta LLC,* San Diego, California; and Gamma Inc., Huntsville, Alabama, have each been awarded a $250,000,000 multiple-award contract. Work will be performed in Norfolk, Virginia. (N00024-26-D-4312, N00024-26-D-4313, N00024-26-D-4314)',
    contractors: [
      { name: 'Alpha Corp.', small_business: false, location: 'Norfolk, Virginia' },
      { name: 'Beta LLC', small_business: true, location: 'San Diego, California' },
      { name: 'Gamma Inc.', small_business: false, location: 'Huntsville, Alabama' },
    ],
    multiple: true, amount: 250000000, numbers: ['N00024-26-D-4312', 'N00024-26-D-4313', 'N00024-26-D-4314'], primary: 'N00024-26-D-4314', work: 'Norfolk, Virginia',
  });
  await award({
    id: ID('3'), ann: ID('b'), ordinal: 4, date: '2026-10-15', component: 'ARMY', text: 'Delta Builders Inc., Mobile, Alabama, was awarded a $12,500,000 modification (P00004) to contract W912EQ-25-C-0001 for levee repair. (W912EQ-25-C-0001)',
    contractors: [{ name: 'Delta Builders Inc.', small_business: false, location: 'Mobile, Alabama' }],
    amount: 12500000, numbers: ['W912EQ-25-C-0001'], primary: 'W912EQ-25-C-0001', action: 'modification',
  });
  await award({ id: ID('4'), ann: ID('b'), ordinal: 5, date: '2026-10-15', component: 'ARMY', text: 'CORRECTION: an earlier notice misstated a figure.', contractors: [], amount: null, numbers: [], primary: null, status: 'unparsed', action: 'award' });
  await award({
    id: ID('5'), ann: ID('b'), ordinal: 6, date: '2026-10-15', component: 'AIR FORCE',
    text: 'CORRECTION: the notice referencing FA8615-26-C-8888 was withdrawn.',
    contractors: [], amount: null, numbers: ['FA8615-26-C-8888'], primary: 'FA8615-26-C-8888', status: 'unparsed', action: 'award',
  });
});

describe('contract number candidates', () => {
  it('compact, hyphenated, lower case and spaced input all reach the stored form', () => {
    for (const s of ['SP470126D0035', 'sp4701-26-d-0035', ' SP4701 26 D 0035 ']) {
      expect(contractNumberCandidates(s)).toEqual(expect.arrayContaining(['SP4701-26-D-0035', 'SP470126D0035']));
    }
    expect(contractNumberCandidates('   ')).toEqual([]);
  });
});

describe('lookupAnnouncedByContractNumber', () => {
  it('found: the $903M SAP award by its compact number, with the date and buying command', async () => {
    const r = await lookupAnnouncedByContractNumber(source, 'sp470126d0035');
    expect(r.state).toBe('found');
    if (r.state !== 'found') return;
    expect(r.awards).toHaveLength(1);
    expect(r.awards[0]).toMatchObject({
      contract_number: 'SP4701-26-D-0035',
      contractors: [{ name: 'SAP National Security Services', location: 'Newtown Square, Pennsylvania', small_business: false }],
      multiple_award: false,
      announced_amount_usd: 903000000,
      shared_ceiling_usd: null,
      announcement_date: '2026-09-30',
      component: 'DEFENSE LOGISTICS AGENCY',
      completion_date: '2027-09-29',
      description: SAP_TEXT,
      parse_status: 'parsed',
    });
    expect(unstatedAwardFields(r.awards[0])).toEqual([]);
  });

  it('excludes unparsed rows even when contract_numbers contains the requested PIID', async () => {
    expect(await lookupAnnouncedByContractNumber(source, 'FA8615-26-C-8888')).toEqual({ state: 'none_found' });
    const leaky: DodAwardsSource = {
      byContractNumbers: async () => [{
        id: ID('9'), announcement_id: ID('b'), announcement_date: '2026-10-15', component: 'AIR FORCE', ordinal: 9,
        raw_text: 'CORRECTION: FA8615-26-C-8888', parse_status: 'unparsed', contractors: [], multiple_award: false,
        amount_usd: null, action: null, contract_numbers: ['FA8615-26-C-8888'], primary_contract_number: 'FA8615-26-C-8888',
        modification_number: null, work_locations: null, completion_date: null, contracting_activity: null,
        competed: null, offers_received: null, obligated_at_award_usd: null,
      }],
      search: async () => [],
    };
    expect(await lookupAnnouncedByContractNumber(leaky, 'FA8615-26-C-8888')).toEqual({ state: 'none_found' });
  });

  it('matches any element of contract_numbers, not only the primary', async () => {
    const r = await lookupAnnouncedByContractNumber(source, 'N0002426D4312');
    expect(r.state).toBe('found');
  });

  it('not found is none_found (the table answered)', async () => {
    expect(await lookupAnnouncedByContractNumber(source, 'FA8615-26-C-9999')).toEqual({ state: 'none_found' });
  });

  it('multiple award: every contractor listed, the amount is the shared ceiling, never one firm\'s amount', async () => {
    const r = await lookupAnnouncedByContractNumber(source, 'N00024-26-D-4313');
    if (r.state !== 'found') throw new Error(r.state);
    const a = r.awards[0];
    expect(a.multiple_award).toBe(true);
    expect(a.contractors.map((c) => c.name)).toEqual(['Alpha Corp.', 'Beta LLC', 'Gamma Inc.']);
    expect(a.announced_amount_usd).toBeNull();
    expect(a.shared_ceiling_usd).toBe(250000000);
  });

  it('table missing: unavailable, never an empty list', async () => {
    const bare = new PGlite();
    const r = await lookupAnnouncedByContractNumber(sqlDodAwardsSource(bare), 'SP470126D0035');
    expect(r).toEqual({ state: 'unavailable', reason: 'table_unavailable' });
    await bare.close();
  });

  it('a failing source and a missing source are unavailable', async () => {
    const broken: DodAwardsSource = { byContractNumbers: async () => { throw new Error('connection reset'); }, search: async () => [] };
    expect(await lookupAnnouncedByContractNumber(broken, 'SP470126D0035')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('connection reset') });
    expect(await lookupAnnouncedByContractNumber(null, 'SP470126D0035')).toEqual({ state: 'unavailable', reason: 'not_configured' });
  });
});

describe('searchAnnouncedAwards', () => {
  it('window, newest first; unparsed rows and quarantined announcements are not awards', async () => {
    const r = await searchAnnouncedAwards(source, { date_from: '2026-09-01', date_to: '2026-12-10' });
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards.map((a) => a.contract_number)).toEqual(['N00024-26-D-4314', 'W912EQ-25-C-0001', 'SP4701-26-D-0035']);
  });

  it('contractor keyword over every listed firm, component, min amount, state, piid prefix', async () => {
    const beta = await searchAnnouncedAwards(source, { contractor: 'beta' });
    expect(beta.state === 'found' && beta.awards.map((a) => a.contract_number)).toEqual(['N00024-26-D-4314']);
    const army = await searchAnnouncedAwards(source, { component_patterns: ['%ARMY%'] });
    expect(army.state === 'found' && army.awards.map((a) => a.contract_number)).toEqual(['W912EQ-25-C-0001']);
    const big = await searchAnnouncedAwards(source, { min_amount: 300_000_000 });
    expect(big.state === 'found' && big.awards.map((a) => a.contract_number)).toEqual(['SP4701-26-D-0035']);
    const alabama = await searchAnnouncedAwards(source, { state_name: 'Alabama', state_scope: 'recipient' });
    expect(alabama.state === 'found' && alabama.awards.map((a) => a.contract_number)).toEqual(['N00024-26-D-4314', 'W912EQ-25-C-0001']);
    const prefix = await searchAnnouncedAwards(source, { piid_prefix: 'W912EQ' });
    expect(prefix.state === 'found' && prefix.awards.length).toBe(1);
  });

  it('state scope: place of performance reads the work location only; unstated locations are counted, never "elsewhere"', async () => {
    // Navy row: firms in Virginia, California, Alabama; work in Norfolk, Virginia. Army and SAP rows: no work location.
    const popAlabama = await searchAnnouncedAwards(source, { state_name: 'Alabama' });
    expect(popAlabama).toEqual({ state: 'none_found', location_unknown: 2 });
    const popVirginia = await searchAnnouncedAwards(source, { state_name: 'Virginia', state_scope: 'pop' });
    expect(popVirginia.state === 'found' && popVirginia.awards.map((a) => a.contract_number)).toEqual(['N00024-26-D-4314']);
    const bothAlabama = await searchAnnouncedAwards(source, { state_name: 'Alabama', state_scope: 'both' });
    expect(bothAlabama.state === 'found' && bothAlabama.awards.map((a) => a.contract_number)).toEqual(['N00024-26-D-4314', 'W912EQ-25-C-0001']);
    // Under state_scope: 'both', a row whose firm is in Pennsylvania and whose work_locations is null cannot be ruled out of Virginia.
    const bothVirginia = await searchAnnouncedAwards(source, { state_name: 'Virginia', state_scope: 'both' });
    expect(bothVirginia).toMatchObject({ state: 'found', location_unknown: 2 });
    const sapBothVirginia = await searchAnnouncedAwards(source, { contractor: 'SAP', state_name: 'Virginia', state_scope: 'both' });
    expect(sapBothVirginia).toEqual({ state: 'none_found', location_unknown: 1 });
  });

  it('a state matches as a whole name', () => {
    expect(mentionsState('Work will be performed in Charleston, West Virginia.', 'Virginia')).toBe(false);
    expect(mentionsState('Work will be performed in Charleston, West  Virginia.', 'Virginia')).toBe(false);
    expect(mentionsState('Work will be performed in Charleston, West Virginia.', 'West Virginia')).toBe(true);
    expect(mentionsState('Charleston, West Virginia, and Norfolk, Virginia', 'Virginia')).toBe(true);
    expect(mentionsState('Little Rock, Arkansas', 'Kansas')).toBe(false);
    expect(mentionsState('Wichita, Kansas (60%), and Norfolk, Virginia (40%)', 'Virginia')).toBe(true);
    expect(mentionsState('Washington, D.C.', 'Washington')).toBe(false);
    expect(mentionsState('Washington, DC', 'Washington')).toBe(false);
    expect(mentionsState('Washington DC', 'Washington')).toBe(false);
    expect(mentionsState('Washington, District of Columbia', 'Washington')).toBe(false);
    expect(mentionsState('Washington, D.C.', 'District of Columbia')).toBe(true);
    expect(mentionsState('Washington, DC', 'District of Columbia')).toBe(true);
    expect(mentionsState('Washington DC', 'District of Columbia')).toBe(true);
    expect(mentionsState('Washington, District of Columbia', 'District of Columbia')).toBe(true);
    expect(mentionsState('Washington, D.C., and Seattle, Washington', 'Washington')).toBe(true);
    expect(mentionsState('Seattle, Washington', 'Washington')).toBe(true);
    expect(mentionsState(null, 'Ohio')).toBe(false);
  });

  it('sets complete: false when a post-filtered search hits fetchLimit', async () => {
    const mkRow = (n: number, work: string): DodAwardDbRow => ({
      id: `row-${n}`, announcement_id: ID('b'), announcement_date: '2026-10-15', component: 'NAVY', ordinal: n,
      raw_text: `Firm ${n} awarded $10,000,000 (N00024-26-C-${String(n).padStart(4, '0')})`, parse_status: 'parsed',
      contractors: [{ name: `Firm ${n}`, small_business: false, location: 'San Diego, California' }],
      multiple_award: false, amount_usd: 10000000, action: 'award',
      contract_numbers: [`N00024-26-C-${String(n).padStart(4, '0')}`], primary_contract_number: `N00024-26-C-${String(n).padStart(4, '0')}`,
      modification_number: null, work_locations: work, completion_date: null, contracting_activity: null,
      competed: null, offers_received: null, obligated_at_award_usd: null,
    });
    const fullFound: DodAwardsSource = {
      byContractNumbers: async () => [],
      search: async (_f, fetchLimit) => Array.from({ length: fetchLimit }, (_, i) => mkRow(i, i === 0 ? 'Norfolk, Virginia' : 'San Diego, California')),
    };
    const found = await searchAnnouncedAwards(fullFound, { state_name: 'Virginia', limit: 2 });
    expect(found.state).toBe('found');
    expect(found.state === 'found' && found.complete).toBe(false);

    const fullNone: DodAwardsSource = {
      byContractNumbers: async () => [],
      search: async (_f, fetchLimit) => Array.from({ length: fetchLimit }, (_, i) => mkRow(i, 'San Diego, California')),
    };
    const none = await searchAnnouncedAwards(fullNone, { state_name: 'Virginia', limit: 2 });
    expect(none).toEqual({ state: 'none_found', complete: false });
  });

  it('no match in a window that answered is none_found; the limit is bounded', async () => {
    expect(await searchAnnouncedAwards(source, { date_from: '2026-11-01', date_to: '2026-11-30' })).toEqual({ state: 'none_found' });
    const one = await searchAnnouncedAwards(source, { limit: 1 });
    expect(one.state === 'found' && one.awards.length).toBe(1);
  });
});

describe('helpers', () => {
  it('best match: with only a modification on file, the modification is returned (never nothing)', async () => {
    const r = await lookupAnnouncedByContractNumber(source, 'W912EQ25C0001');
    if (r.state !== 'found') throw new Error(r.state);
    expect(bestAnnouncedMatch(r.awards, 'W912EQ25C0001')?.action).toBe('modification');
  });

  it('best match: never promotes an order referencing a parent IDIQ, but matches every PIID on a multiple-award IDIQ', async () => {
    const order: AnnouncedAward = {
      contract_number: 'N00024-26-F-6263',
      contract_numbers: ['N00024-25-D-6211', 'N00024-26-F-6263'],
      contractors: [{ name: 'Acme Defense', location: 'Norfolk, Virginia', small_business: false }],
      multiple_award: false,
      announced_amount_usd: 25000000,
      shared_ceiling_usd: null,
      announcement_date: '2026-10-15',
      component: 'NAVY',
      contracting_activity: null,
      action: 'order',
      modification_number: null,
      description: 'Acme Defense was awarded a $25,000,000 task order against previously awarded contract N00024-25-D-6211 (N00024-26-F-6263).',
      work_locations: null,
      completion_date: null,
      competed: null,
      offers_received: null,
      obligated_at_award_usd: null,
      parse_status: 'parsed',
    };
    expect(bestAnnouncedMatch([order], 'N0002425D6211')).toBeNull();
    expect(bestAnnouncedMatch([order], 'N0002426F6263')).toBe(order);

    const multi = await lookupAnnouncedByContractNumber(source, 'N0002426D4312');
    if (multi.state !== 'found') throw new Error(multi.state);
    expect(bestAnnouncedMatch(multi.awards, 'N0002426D4312')?.contract_number).toBe('N00024-26-D-4314');

    // A later modification on one PIID of a multiple-award IDIQ must not shadow the IDIQ award itself.
    const modOnMulti: AnnouncedAward = {
      ...order,
      contract_number: 'N00024-26-D-4312',
      contract_numbers: ['N00024-26-D-4312'],
      action: 'modification',
      modification_number: 'P00001',
    };
    expect(bestAnnouncedMatch([modOnMulti, ...multi.awards], 'N0002426D4312')?.contract_number).toBe('N00024-26-D-4314');
  });

  it('partial row carries parse_status: partial and unstatedAwardFields reports missing core fields', () => {
    const partialRow: DodAwardDbRow = {
      id: ID('7'), announcement_id: ID('b'), announcement_date: '2026-10-15', component: 'ARMY', ordinal: 7,
      raw_text: 'An award was issued for support services.', parse_status: 'partial', contractors: [], multiple_award: false,
      amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null, modification_number: null,
      work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null,
      obligated_at_award_usd: null,
    };
    const award = toAnnouncedAward(partialRow);
    expect(award.parse_status).toBe('partial');
    expect(unstatedAwardFields(award)).toEqual(['contractor', 'amount', 'contract_number', 'action']);
    // Multiple-award row with shared_ceiling_usd does not flag amount as unstated.
    const multiWithCeiling = toAnnouncedAward({
      ...partialRow,
      parse_status: 'parsed',
      multiple_award: true,
      amount_usd: 250000000,
      action: 'award',
      contract_numbers: ['N00024-26-D-4314'],
      primary_contract_number: 'N00024-26-D-4314',
      contractors: [{ name: 'Alpha', small_business: false, location: null }, { name: 'Beta', small_business: false, location: null }],
    });
    expect(unstatedAwardFields(multiWithCeiling)).toEqual([]);
  });

  it('month-only completion dates render as "Month YYYY" while full dates stay ISO', () => {
    const base: DodAwardDbRow = {
      id: ID('8'), announcement_id: ID('b'), announcement_date: '2026-10-15', component: 'NAVY', ordinal: 8,
      raw_text: '', parse_status: 'parsed',
      contractors: [{ name: 'Test Corp', small_business: false, location: 'Reston, Virginia' }],
      multiple_award: false, amount_usd: 15000000, action: 'award',
      contract_numbers: ['N00024-26-C-1111'], primary_contract_number: 'N00024-26-C-1111',
      modification_number: null, work_locations: null, completion_date: null, contracting_activity: null,
      competed: null, offers_received: null, obligated_at_award_usd: null,
    };
    const monthOnly = toAnnouncedAward({
      ...base,
      raw_text: 'Work is expected to be completed by September 2027.',
      completion_date: '2027-09-30',
    });
    expect(completionDatePrecision(monthOnly.description)).toBe('month');
    expect(monthOnly.completion_date).toBe('September 2027');

    const trailingMonth = toAnnouncedAward({
      ...base,
      raw_text: 'Contract awarded with an Oct. 2018 performance completion date.',
      completion_date: '2018-10-31',
    });
    expect(completionDatePrecision(trailingMonth.description)).toBe('month');
    expect(trailingMonth.completion_date).toBe('October 2018');

    const fullDate = toAnnouncedAward({
      ...base,
      raw_text: 'Work will be performed in Reston, Virginia, with an estimated completion date of Sept. 29, 2027.',
      completion_date: '2027-09-29',
    });
    expect(completionDatePrecision(fullDate.description)).toBe('day');
    expect(fullDate.completion_date).toBe('2027-09-29');
    expect(completionDatePrecision('No completion date stated.')).toBeNull();
  });

  it('an order parsed from text is never the award for the contract it is placed under (parser path)', () => {
    const text = 'Lockheed Martin Corp., Moorestown, New Jersey, is awarded a $14,600,000 delivery order (N00024-26-F-6263) under previously awarded contract (N00024-25-D-6211).';
    const p = parseParagraph(text, 'NAVY', 1);
    expect(p.action).toBe('order');
    expect(p.primary_contract_number).toBe('N00024-25-D-6211'); // the parser's last parenthesised number: the parent
    const row: DodAwardDbRow = { ...p, id: ID('9'), announcement_id: ID('b'), announcement_date: '2026-12-07' } as DodAwardDbRow;
    const order = toAnnouncedAward(row);
    expect(order.contract_number).toBe('N00024-26-F-6263');
    expect(bestAnnouncedMatch([order], 'N00024-25-D-6211')).toBeNull();
    expect(bestAnnouncedMatch([order], 'N0002425D6211')).toBeNull();
    expect(bestAnnouncedMatch([order], 'N00024-26-F-6263')).toBe(order);
  });

  it('Reviewer B repros: parent named first, a 4-digit order on the vehicle, and a newer order never shadow the award', () => {
    const mk = (text: string, date: string): AnnouncedAward =>
      toAnnouncedAward({ ...parseParagraph(text, 'NAVY', 1), id: ID('d'), announcement_id: ID('b'), announcement_date: date } as DodAwardDbRow);
    // 1B: no closing parenthesis on the parent; the parent is listed first.
    const order1b = mk('Lockheed Martin Corp., Moorestown, New Jersey, is awarded a $14,600,000 delivery order under previously awarded contract N00024-25-D-6211 (N00024-26-F-6263) for radar support. Naval Sea Systems Command, Washington, D.C., is the contracting activity.', '2026-10-15');
    expect(order1b.action).toBe('order');
    expect(order1b.contract_number).toBe('N00024-26-F-6263');
    expect(bestAnnouncedMatch([order1b], 'N0002425D6211')).toBeNull();
    expect(bestAnnouncedMatch([order1b], 'N0002426F6263')).toBe(order1b);
    // 1C: a legacy 4-digit order whose only listed number is the vehicle.
    const legacy: AnnouncedAward = { ...order1b, contract_number: 'N00024-25-D-6211', contract_numbers: ['N00024-25-D-6211'], description: 'Acme was awarded a $14,600,000 order (0005) on N00024-25-D-6211.' };
    expect(bestAnnouncedMatch([legacy], 'N00024-25-D-6211')).toBeNull();
    // 1C: newest-first [order on the IDIQ, base IDIQ award]: the base award wins.
    const base: AnnouncedAward = { ...order1b, action: 'award', contract_number: 'N00024-25-D-6211', contract_numbers: ['N00024-25-D-6211'], announced_amount_usd: 900000000, announcement_date: '2026-09-15', description: 'Acme was awarded a $900,000,000 contract (N00024-25-D-6211).' };
    expect(bestAnnouncedMatch([legacy, base], 'N00024-25-D-6211')).toBe(base);
    // 1C: newest-first [order on one PIID of a multiple-award IDIQ, the multiple-award IDIQ]: the IDIQ wins.
    const multi: AnnouncedAward = { ...base, multiple_award: true, announced_amount_usd: null, shared_ceiling_usd: 250000000, contract_number: 'N00024-26-D-4313', contract_numbers: ['N00024-26-D-4312', 'N00024-26-D-4313'] };
    const orderOn4312: AnnouncedAward = { ...legacy, contract_number: 'N00024-26-D-4312', contract_numbers: ['N00024-26-D-4312'], description: 'Beta was awarded a $10,000,000 order (N00024-26-D-4312).' };
    expect(bestAnnouncedMatch([orderOn4312, multi], 'N0002426D4312')).toBe(multi);
    expect(mentionsState('Washington Navy Yard, Washington, D.C.', 'Washington')).toBe(false);
  });

  it('a row with no recognised action that lists several numbers is never promoted; with one number it is', () => {
    const base = toAnnouncedAward({
      id: ID('a'), announcement_id: ID('b'), announcement_date: '2026-10-15', component: 'NAVY', ordinal: 9,
      raw_text: 'Acme Inc., Norfolk, Virginia, $9,000,000 (N00024-26-C-0001, N00024-26-C-0002).', parse_status: 'partial',
      contractors: [{ name: 'Acme Inc.', small_business: false, location: 'Norfolk, Virginia' }], multiple_award: false,
      amount_usd: 9000000, action: null, contract_numbers: ['N00024-26-C-0001', 'N00024-26-C-0002'], primary_contract_number: 'N00024-26-C-0002',
      modification_number: null, work_locations: null, completion_date: null, contracting_activity: null, competed: null,
      offers_received: null, obligated_at_award_usd: null,
    });
    expect(bestAnnouncedMatch([base], 'N00024-26-C-0002')).toBeNull();
    const single = { ...base, contract_numbers: ['N00024-26-C-0002'] };
    expect(bestAnnouncedMatch([single], 'N00024-26-C-0002')).toBe(single);
  });

  it('a month-only or day completion date stored as null is read from the text', () => {
    const row = (raw_text: string): DodAwardDbRow => ({
      id: ID('c'), announcement_id: ID('b'), announcement_date: '2026-12-07', component: 'NAVY', ordinal: 10, raw_text, parse_status: 'parsed',
      contractors: [{ name: 'Test Corp', small_business: false, location: null }], multiple_award: false, amount_usd: 10000000,
      action: 'award', contract_numbers: ['N40080-27-D-1008'], primary_contract_number: 'N40080-27-D-1008', modification_number: null,
      work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null, obligated_at_award_usd: null,
    });
    expect(toAnnouncedAward(row('Work will be performed in Washington, D.C., with an expected completion date of December 2034.')).completion_date).toBe('December 2034');
    expect(toAnnouncedAward(row('Work is expected to be completed in December 2031.')).completion_date).toBe('December 2031');
    expect(toAnnouncedAward(row('Work is expected to be completed in May 2027.')).completion_date).toBe('May 2027');
    expect(toAnnouncedAward(row('Work is expected to be completed by Sept. 29, 2027.')).completion_date).toBe('2027-09-29');
    expect(toAnnouncedAward(row('No completion date stated.')).completion_date).toBeNull();
  });

  it('Washington Navy Yard and a spaced "D. C." are the District, not Washington state', () => {
    expect(mentionsState('Work will be performed at the Washington Navy Yard.', 'Washington')).toBe(false);
    expect(mentionsState('Work will be performed in Washington Navy Yard, D.C.', 'District of Columbia')).toBe(true);
    expect(mentionsState('Work will be performed in Washington, D. C.', 'Washington')).toBe(false);
    expect(mentionsState('Work will be performed in Washington, D. C.', 'District of Columbia')).toBe(true);
    expect(mentionsState('Work will be performed in Seattle, Washington.', 'Washington')).toBe(true);
  });

  it('complete: false when more rows passed than the limit returns, even below the fetch cap', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: String(i).repeat(32).slice(0, 32), announcement_id: ID('b'), announcement_date: '2026-10-15', component: 'NAVY', ordinal: i,
      raw_text: 'x', parse_status: 'parsed' as const, contractors: [{ name: i % 2 ? 'Acme Inc.' : 'Other LLC', small_business: false, location: null }],
      multiple_award: false, amount_usd: 1, action: 'award' as const, contract_numbers: [`N00024-26-C-000${i}`], primary_contract_number: `N00024-26-C-000${i}`,
      modification_number: null, work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null, obligated_at_award_usd: null,
    }));
    const src: DodAwardsSource = { byContractNumbers: async () => [], search: async () => rows };
    const r = await searchAnnouncedAwards(src, { contractor: 'acme', limit: 2 });
    expect(r.state === 'found' && r.awards.length).toBe(2);
    expect(r).toMatchObject({ complete: false });
  });

  it('agency phrases map to components; the whole Department is all; an unplaced office is unmapped', () => {
    expect(componentPatternsForAgency('Department of Defense')).toEqual({ kind: 'all' });
    expect(componentPatternsForAgency(undefined)).toEqual({ kind: 'all' });
    expect(componentPatternsForAgency('Navy')).toMatchObject({ kind: 'patterns', patterns: expect.arrayContaining(['%NAVY%']) });
    expect(componentPatternsForAgency('Defense Logistics Agency')).toEqual({ kind: 'patterns', patterns: ['%LOGIS%'] });
    expect(componentPatternsForAgency('National Guard Bureau')).toEqual({ kind: 'unmapped' });
  });

  it('the Supabase source asks PostgREST for accepted announcements and overlapping numbers, and throws on error', async () => {
    const calls: Array<[string, unknown[]]> = [];
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'overlaps', 'order', 'neq', 'gte', 'lte', 'or', 'ilike']) {
      builder[m] = vi.fn((...a: unknown[]) => { calls.push([m, a]); return builder; });
    }
    builder.limit = vi.fn(async () => ({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.dod_contract_awards' in the schema cache" } }));
    const client = { from: vi.fn(() => builder) } as unknown as Parameters<typeof supabaseDodAwardsSource>[0];
    const r = await lookupAnnouncedByContractNumber(supabaseDodAwardsSource(client), 'SP470126D0035');
    expect(r).toEqual({ state: 'unavailable', reason: 'table_unavailable' });
    expect(calls).toContainEqual(['eq', ['dod_contract_announcements.status', 'accepted']]);
    expect(calls).toContainEqual(['neq', ['parse_status', 'unparsed']]);
    expect(calls.find(([m]) => m === 'overlaps')?.[1]).toEqual(['contract_numbers', expect.arrayContaining(['SP4701-26-D-0035'])]);
  });
});
