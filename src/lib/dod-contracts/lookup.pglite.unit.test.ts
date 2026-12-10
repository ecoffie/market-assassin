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
  type DodAwardsSource,
} from './lookup';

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
    });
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
  });

  it('a state matches as a whole name', () => {
    expect(mentionsState('Work will be performed in Charleston, West Virginia.', 'Virginia')).toBe(false);
    expect(mentionsState('Work will be performed in Charleston, West Virginia.', 'West Virginia')).toBe(true);
    expect(mentionsState('Little Rock, Arkansas', 'Kansas')).toBe(false);
    expect(mentionsState('Wichita, Kansas (60%), and Norfolk, Virginia (40%)', 'Virginia')).toBe(true);
    expect(mentionsState(null, 'Ohio')).toBe(false);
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
    expect(calls.find(([m]) => m === 'overlaps')?.[1]).toEqual(['contract_numbers', expect.arrayContaining(['SP4701-26-D-0035'])]);
  });
});
