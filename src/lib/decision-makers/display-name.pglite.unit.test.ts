/**
 * Decision Makers display_name — executes the REAL migrations (20260920 identity layer, then
 * 20261129 display name) in an in-process Postgres (PGlite) over fixture observations. Name values
 * mirror the stored failure modes recorded in the 20260920 migration (phone-as-name, a name fused to a
 * DSN number, filing-instruction paragraphs). Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const mig = (f: string) => readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8');
let db: PGlite;

const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE sam_opportunities (notice_id text, points_of_contact jsonb);
  CREATE TABLE federal_contacts (
    id bigserial PRIMARY KEY, source_row_key text, contact_kind text, contact_email text,
    contact_fullname text, contact_title text, department_ind_agency text, sub_tier text, office text,
    role_category text, solicitation_number text, posted_date date, imported_at timestamptz
  );`;

type Obs = [email: string, name: string | null, importedAt: string];
const OBS: Obs[] = [
  // most frequent clean name wins, even though the NEWEST observation is a phone number
  ['jane.doe@agency.mil', 'Jane Doe', '2026-11-01'],
  ['jane.doe@agency.mil', 'Jane Doe', '2026-11-02'],
  ['jane.doe@agency.mil', 'Telephone: 7175550123', '2026-11-03'],
  // the only stored name is a name fused to a DSN number → no presentable name
  ['pat.roe@agency.mil', 'Pat RoeDSN312-555-0100', '2026-11-01'],
  // a filing-instruction paragraph and an email-as-name → no presentable name
  ['bids.box@agency.mil', 'All quotes must be submitted through the portal; see the solicitation for instructions', '2026-11-01'],
  ['bids.box@agency.mil', 'bids.box@agency.mil', '2026-11-02'],
  // a clean minority name loses to a more frequent clean variant; whitespace is normalised
  ['sam.lee@agency.mil', 'Sam  Lee', '2026-11-01'],
  ['sam.lee@agency.mil', 'Sam Lee', '2026-11-02'],
  ['sam.lee@agency.mil', 'Samuel Lee', '2026-11-03'],
  // no name at all
  ['no.name@agency.mil', null, '2026-11-01'],
];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(mig('20260920_decision_maker_identity.sql'));
  for (const [email, name, at] of OBS) {
    await db.query(
      `INSERT INTO federal_contacts (contact_kind, contact_email, contact_fullname, imported_at, posted_date)
       VALUES ('government_buyer', $1, $2, $3::timestamptz, $3::date)`, [email, name, at]);
  }
  await db.exec(mig('20261129_decision_maker_display_name.sql'));
}, 60_000);

const displayName = async (email: string) =>
  (await db.query<{ display_name: string | null; latest_observed_name: string | null }>(
    'SELECT display_name, latest_observed_name FROM decision_maker_identities WHERE identity_email = $1', [email])).rows[0];

describe('decision_maker_identities.display_name (real migration SQL)', () => {
  it('shows the most frequent clean name, not the newest (a phone number)', async () => {
    const r = await displayName('jane.doe@agency.mil');
    expect(r.display_name).toBe('Jane Doe');
    expect(r.latest_observed_name).toBe('Telephone: 7175550123'); // unchanged column, still there
  });

  it('is NULL when the only name is fused to a phone/DSN number', async () => {
    expect((await displayName('pat.roe@agency.mil')).display_name).toBeNull();
  });

  it('is NULL for paragraphs and email-as-name values', async () => {
    expect((await displayName('bids.box@agency.mil')).display_name).toBeNull();
  });

  it('normalises whitespace and picks the most frequent clean variant', async () => {
    expect((await displayName('sam.lee@agency.mil')).display_name).toBe('Sam Lee');
  });

  it('is NULL when no name was ever stored', async () => {
    expect((await displayName('no.name@agency.mil')).display_name).toBeNull();
  });

  it('keeps every existing column and adds display_name last (CREATE OR REPLACE VIEW contract)', async () => {
    const cols = (await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'decision_maker_identities' ORDER BY ordinal_position`)).rows.map((r) => r.column_name);
    expect(cols).toEqual([
      'identity_email', 'identity_kind', 'observation_count', 'agency_count', 'solicitation_count',
      'first_seen_posted', 'last_seen_posted', 'last_observed_at', 'latest_observed_name',
      'latest_observed_title', 'display_name',
    ]);
  });

  it('never returns a display name containing a digit, "@" or ":"', async () => {
    const bad = await db.query(`SELECT 1 FROM decision_maker_identities WHERE display_name ~ '[0-9@:]'`);
    expect(bad.rows).toHaveLength(0);
  });

  it('is re-runnable (idempotent) and stays service-only', async () => {
    await db.exec(mig('20261129_decision_maker_display_name.sql'));
    const grants = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.role_table_grants WHERE table_name = 'decision_maker_identities'`);
    const grantees = new Set(grants.rows.map((g) => g.grantee));
    expect(grantees.has('anon')).toBe(false);
    expect(grantees.has('authenticated')).toBe(false);
    expect(grantees.has('service_role')).toBe(true);
  });
});

describe('decision_maker_clean_name', () => {
  it.each([
    ['Jane Doe', 'Jane Doe'],
    ["Mary-Kate O'Neil", "Mary-Kate O'Neil"],
    ['Smith, John A.', 'Smith, John A.'],
    ['  Jane   Doe  ', 'Jane Doe'],
    ['Telephone: 7175550123', null],
    ['Pat RoeDSN312-555-0100', null],
    ['jane.doe@agency.mil', null],
    ['Contracting Officer', null],
    ['N/A', null],
    ['A', null],
    ['', null],
  ])('%j -> %j', async (input, out) => {
    const r = await db.query<{ v: string | null }>('SELECT public.decision_maker_clean_name($1) AS v', [input]);
    expect(r.rows[0].v).toBe(out);
  });
});

describe('decision_maker_clean_name is service-only (20261130 revoke migration)', () => {
  it('sorts AFTER the migration that creates the function (filename-order apply never no-ops it)', () => {
    const files = readdirSync(join(process.cwd(), 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
    const creates = files.indexOf('20261129_decision_maker_display_name.sql');
    const revokes = files.findIndex((f) => /_decision_maker_clean_name_revoke\.sql$/.test(f));
    expect(creates).toBeGreaterThan(-1);
    expect(revokes).toBeGreaterThan(creates);
  });

  it('RAISES on a database where the function does not exist (never a silent no-op)', async () => {
    const fresh = new PGlite();
    await expect(fresh.exec(mig('20261130_decision_maker_clean_name_revoke.sql'))).rejects.toThrow(/does not exist/);
  });

  it('anon and authenticated cannot EXECUTE it; service_role can; re-runnable', async () => {
    const priv = async () => (await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `SELECT has_function_privilege('anon', 'public.decision_maker_clean_name(text)', 'EXECUTE') AS anon,
              has_function_privilege('authenticated', 'public.decision_maker_clean_name(text)', 'EXECUTE') AS auth,
              has_function_privilege('service_role', 'public.decision_maker_clean_name(text)', 'EXECUTE') AS svc`)).rows[0];
    expect((await priv()).anon).toBe(true); // Postgres default before the revoke: PUBLIC can execute
    await db.exec(mig('20261130_decision_maker_clean_name_revoke.sql'));
    expect(await priv()).toEqual({ anon: false, auth: false, svc: true });
    await db.exec(mig('20261130_decision_maker_clean_name_revoke.sql'));
    expect(await priv()).toEqual({ anon: false, auth: false, svc: true });
  });
});

