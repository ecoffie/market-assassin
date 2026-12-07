import { describe, expect, it } from 'vitest';
import {
  buildWritePlan, businessDomain, canonicalJson, hostOf, nameQueryVariants, normalizeCompanyName, resolveUei,
  type CompanyIdentityInput, type MirrorEntity, type MirrorLookup, type MirrorReader,
} from './uei-name-resolve';

const PERSONAL_MAIL_FIXTURE = 'uei-fixture-do-not-contact@gmail.com'; // secret-scan: allow — synthetic provider fixture.

// Synthetic registrations only: no real company, customer or UEI.
const FUTURE = '2099-01-01';
const ent = (o: Partial<MirrorEntity> & { uei: string; legalBusinessName: string }): MirrorEntity => ({
  state: 'VA', registrationStatus: 'Active', registrationExpiry: FUTURE, pocEmails: [], asOf: '2026-11-01T00:00:00Z', ...o,
});
const A = ent({ uei: 'TESTAAAAAAA1', legalBusinessName: 'ZYPHRA ANALYTICS, LLC', entityUrl: 'https://www.zyphra-test.example' });
const A_OTHER_STATE = ent({ uei: 'TESTAAAAAAA2', legalBusinessName: 'Zyphra Analytics Inc', state: 'TX' });
const B = ent({ uei: 'TESTBBBBBBB1', legalBusinessName: 'QUILLMARK FEDERAL SERVICES LLC', state: 'MD' });
const EXPIRED = ent({ uei: 'TESTCCCCCCC1', legalBusinessName: 'OLDCO SYSTEMS LLC', registrationExpiry: '2020-01-01' });

/** A fake mirror: name lookups match any registration whose normalized legal/DBA name contains the query's. */
function mirror(rows: MirrorEntity[], opts: { fail?: 'name' | 'website'; truncate?: boolean } = {}): MirrorReader & { calls: string[] } {
  const calls: string[] = [];
  const found = (hits: MirrorEntity[]): MirrorLookup => (hits.length ? { status: 'found', hits, truncated: !!opts.truncate } : { status: 'absent' });
  return {
    calls,
    async byName(q) {
      calls.push(`name:${q}`);
      if (opts.fail === 'name') return { status: 'unavailable', detail: 'timeout' };
      const n = normalizeCompanyName(q);
      return found(rows.filter((r) => normalizeCompanyName(r.legalBusinessName).includes(n) || normalizeCompanyName(r.dbaName).includes(n)));
    },
    async byWebsite(d) {
      calls.push(`site:${d}`);
      if (opts.fail === 'website') return { status: 'unavailable', detail: 'timeout' };
      return found(rows.filter((r) => String(r.entityUrl ?? '').includes(d)));
    },
  };
}
const input = (o: Partial<CompanyIdentityInput>): CompanyIdentityInput => ({ names: [], domains: [], state: null, ...o });

describe('normalization', () => {
  it('reads suffix, punctuation, "&" and a leading "the" as the same name', () => {
    expect(normalizeCompanyName('Zyphra Analytics, L.L.C.')).toBe(normalizeCompanyName('ZYPHRA ANALYTICS LLC'));
    expect(normalizeCompanyName('Smith & Jones Inc')).toBe(normalizeCompanyName('SMITH AND JONES'));
    expect(normalizeCompanyName('The Quillmark Group')).toBe('quillmark group');
  });
  it('drops personal-mail and government domains; keeps a business domain', () => {
    expect(businessDomain(PERSONAL_MAIL_FIXTURE)).toBeNull();
    expect(businessDomain('a@agency.gov')).toBeNull();
    expect(businessDomain('a@Zyphra-Test.Example')).toBe('zyphra-test.example');
    expect(businessDomain('not-an-email')).toBeNull();
    expect(hostOf('https://www.zyphra-test.example/about?x=1')).toBe('zyphra-test.example');
  });
  it('queries both the "&" and the "and" spelling', () => {
    expect(nameQueryVariants('Smith & Jones')).toEqual(['Smith & Jones', 'Smith and Jones']);
    expect(nameQueryVariants('Smith and Jones')).toEqual(['Smith and Jones', 'Smith & Jones']);
  });
});

describe('resolveUei: a match is a claim', () => {
  it('EXACT: one active exact legal-name registration corroborated by state (Vault name)', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'vault_legal_name' }], state: 'md' }), mirror([B]));
    expect(r.class).toBe('EXACT');
    expect(r.uei).toBe('TESTBBBBBBB1');
    expect(r.candidates[0].exact_name).toEqual({ source: 'vault_legal_name', field: 'legal', normalized: 'quillmark federal services' });
    expect(r.candidates[0].corroboration).toEqual(['state']);
  });
  it('EXACT: corroborated by the email domain matching the registration website', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Zyphra Analytics LLC', source: 'vault_legal_name' }], domains: ['zyphra-test.example'] }), mirror([A]));
    expect(r.class).toBe('EXACT');
    expect(r.candidates[0].corroboration).toContain('domain_website');
    expect(r.candidates[0].found_by).toEqual(['name', 'website']);
  });
  it('EXACT via a POC email on the customer domain', async () => {
    const withPoc = ent({ uei: 'TESTDDDDDDD1', legalBusinessName: 'Brindle Works LLC', state: 'OR', pocEmails: ['owner@brindle-test.example'] });
    const r = await resolveUei(input({ names: [{ value: 'Brindle Works', source: 'vault_legal_name' }], domains: ['brindle-test.example'] }), mirror([withPoc]));
    expect(r.class).toBe('EXACT');
    expect(r.candidates[0].corroboration).toEqual(['domain_poc_email']);
  });
  it('a name the user typed in the app counts like a Vault name (state corroborates); city/state are in the evidence', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'user_typed' }], state: 'MD' }), mirror([{ ...B, city: 'Testville' }]));
    expect(r.class).toBe('EXACT');
    expect(r.candidates[0]).toMatchObject({ city: 'Testville', state: 'MD' });
  });
  it('LIKELY, not EXACT: an exact name with no corroboration (name-only is never fact)', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'vault_legal_name' }] }), mirror([B]));
    expect(r.class).toBe('LIKELY');
    expect(r.reason).toBe('no_corroboration');
  });
  it('a Stripe customer name (often a person) needs DOMAIN corroboration; state alone is not enough', async () => {
    const person = ent({ uei: 'TESTEEEEEEE1', legalBusinessName: 'JORDAN AVERY', state: 'GA' });
    const r = await resolveUei(input({ names: [{ value: 'Jordan Avery', source: 'stripe_customer_name' }], state: 'GA' }), mirror([person]));
    expect(r.class).toBe('LIKELY');
    expect(r.reason).toBe('stripe_name_needs_domain');
  });
  it('LIKELY: an exact name whose registration is not active', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Oldco Systems', source: 'vault_legal_name' }], state: 'VA' }), mirror([EXPIRED]));
    expect(r.class).toBe('LIKELY');
    expect(r.reason).toContain('registration_not_active');
  });
  it('AMBIGUOUS: two registrations with the same normalized name, even if state picks one', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Zyphra Analytics', source: 'vault_legal_name' }], state: 'VA' }), mirror([A, A_OTHER_STATE]));
    expect(r.class).toBe('AMBIGUOUS');
    expect(r.uei).toBeNull();
    expect(r.candidates.map((c) => c.uei)).toEqual(['TESTAAAAAAA1', 'TESTAAAAAAA2']);
  });
  it('a truncated lookup cannot prove uniqueness: LIKELY, never EXACT', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'vault_legal_name' }], state: 'MD' }), mirror([B], { truncate: true }));
    expect(r.class).toBe('LIKELY');
    expect(r.reason).toContain('lookup_truncated');
  });
  it('the customer domain pointing at a DIFFERENT registration blocks EXACT', async () => {
    const other = ent({ uei: 'TESTFFFFFFF1', legalBusinessName: 'Another Holder LLC', entityUrl: 'quillmark-test.example' });
    const r = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'vault_legal_name' }], domains: ['quillmark-test.example'], state: 'MD' }), mirror([B, other]));
    expect(r.class).toBe('LIKELY');
    expect(r.reason).toContain('domain_points_elsewhere');
  });
  it('LIKELY: found only by website, no exact name', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Totally Different Name', source: 'vault_legal_name' }], domains: ['zyphra-test.example'] }), mirror([A]));
    expect(r.class).toBe('LIKELY');
    expect(r.reason).toBe('website_domain_match_without_exact_name');
  });
  it('a website prefilter hit on a different host is discarded', async () => {
    const lookalike = ent({ uei: 'TESTGGGGGGG1', legalBusinessName: 'Lookalike LLC', entityUrl: 'https://notzyphra-test.example.org' });
    const r = await resolveUei(input({ domains: ['zyphra-test.example'] }), mirror([lookalike]));
    expect(r.class).toBe('NONE');
  });
  it('NONE: one uncorroborated partial-name hit is too weak to show the customer', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Quillmark', source: 'vault_legal_name' }] }), mirror([B]));
    expect(r.class).toBe('NONE');
    expect(r.reason).toBe('single_partial_name_uncorroborated');
  });
  it('AMBIGUOUS: several partial-name candidates', async () => {
    const r = await resolveUei(input({ names: [{ value: 'Zyphra', source: 'vault_legal_name' }] }), mirror([A, A_OTHER_STATE]));
    expect(r.class).toBe('AMBIGUOUS');
  });
  it('NONE with no input, and a 2-character name is never searched', async () => {
    const m = mirror([B]);
    expect((await resolveUei(input({}), m)).reason).toBe('no_name_or_domain_on_file');
    expect((await resolveUei(input({ names: [{ value: 'QB', source: 'vault_legal_name' }] }), m)).reason).toBe('no_name_or_domain_on_file');
    expect(m.calls).toEqual([]);
  });
  it('UNAVAILABLE, never NONE, when a lookup fails (unknown is never zero)', async () => {
    expect((await resolveUei(input({ names: [{ value: 'Quillmark Federal', source: 'vault_legal_name' }] }), mirror([B], { fail: 'name' }))).class).toBe('UNAVAILABLE');
    expect((await resolveUei(input({ domains: ['zyphra-test.example'] }), mirror([A], { fail: 'website' }))).class).toBe('UNAVAILABLE');
  });
  it('the same name from Vault and Stripe is searched once, attributed to the Vault', async () => {
    const m = mirror([B]);
    const r = await resolveUei(input({ names: [
      { value: 'QUILLMARK FEDERAL SERVICES', source: 'stripe_customer_name' },
      { value: 'Quillmark Federal Services LLC', source: 'vault_legal_name' },
    ], state: 'MD' }), m);
    expect(m.calls.filter((c) => c.startsWith('name:'))).toHaveLength(1);
    expect(r.candidates[0].exact_name?.source).toBe('vault_legal_name');
  });
});

describe('write plan', () => {
  it('holds EXACT rows only, never a customer with a UEI, and hashes stably', async () => {
    const m = mirror([A, B, A_OTHER_STATE]);
    const exact = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'vault_legal_name' }], state: 'MD' }), m);
    const likely = await resolveUei(input({ names: [{ value: 'Quillmark Federal Services', source: 'vault_legal_name' }] }), m);
    const ambiguous = await resolveUei(input({ names: [{ value: 'Zyphra Analytics', source: 'vault_legal_name' }] }), m);
    const rows = [
      { user_email: 'Z@example.test', existing_uei: null, resolution: exact },
      { user_email: 'a@example.test', existing_uei: 'TESTHHHHHHH1', resolution: exact }, // entered UEI: never overwritten
      { user_email: 'b@example.test', existing_uei: null, resolution: likely },
      { user_email: 'c@example.test', existing_uei: null, resolution: ambiguous },
    ];
    const plan = buildWritePlan(rows);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ user_email: 'z@example.test', uei: 'TESTBBBBBBB1', uei_source: 'inferred_name_match' });
    expect(plan[0].evidence.exact_name?.source).toBe('vault_legal_name');
    expect(canonicalJson(buildWritePlan([...rows].reverse()))).toBe(canonicalJson(plan));
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] })).toBe('{"a":[2,{"c":"x","d":null}],"b":1}');
  });
});
