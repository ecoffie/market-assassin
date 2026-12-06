/**
 * Forward + rollback proof for 20261206_dod_contract_announcements.sql, in a disposable in-process Postgres
 * (PGlite). Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const raw = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const read = (p: string) => raw(p).replace(/NOTIFY pgrst[^;]*;/g, '');
const FWD_PATH = 'supabase/migrations/20261206_dod_contract_announcements.sql';
const RB_PATH = 'supabase/rollbacks/20261206_dod_contract_announcements.down.sql';
const LEDGER_ROW = '20261206_dod_contract_announcements.sql';
const ID = (c: string) => c.repeat(32);

const db = new PGlite();
const exists = async (t: string) => (await db.query<{ t: string | null }>(`SELECT to_regclass('public.${t}')::text AS t`)).rows[0].t !== null;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const announcement = (id: string, status = 'accepted', reason: string | null = null, messageId = `<${id}>`) => db.query(
  `INSERT INTO public.dod_contract_announcements (id, message_id, provider_email_id, from_address, subject, received_at, status, quarantine_reason, body_text, parser_version, paragraphs_total, paragraphs_parsed, paragraphs_partial, paragraphs_unparsed)
   VALUES ($1, $2, 'em', 'a@govdelivery.com', 'Contracts for March 4, 2025', now(), $3, $4, 'body', 'v1', $5, $5, $6, $6)`, [id, messageId, status, reason, status === 'accepted' ? 1 : null, status === 'accepted' ? 0 : null]);

beforeAll(async () => {
  for (const r of ['anon', 'authenticated', 'service_role']) await db.exec(`CREATE ROLE ${r}`);
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  await db.query(`INSERT INTO public.schema_migrations (version) VALUES ('20261201_other.sql')`);
});

describe('PostgREST sees the change', () => {
  it('both files end by reloading the schema cache', () => {
    expect(raw(FWD_PATH).trim().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
    expect(raw(RB_PATH)).toMatch(/NOTIFY pgrst, 'reload schema';/);
  });
});

describe('20261206 dod_contract_announcements', () => {
  it('forward creates both tables, is re-runnable, and enforces the honesty checks', async () => {
    await db.exec(read(FWD_PATH));
    await db.exec(read(FWD_PATH));
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    expect(await exists('dod_contract_announcements')).toBe(true);
    await announcement(ID('a'));
    await announcement(ID('f'), 'quarantined', 'unverified delivery', `<${ID('a')}>`);
    await expect(announcement(ID('0'), 'accepted', null, `<${ID('a')}>`)).rejects.toThrow();
    await announcement(ID('1'), 'accepted', null, '');
    await announcement(ID('2'), 'accepted', null, '');
    await db.query(`INSERT INTO public.dod_contract_awards (id, announcement_id, ordinal, raw_text, parse_status, parser_version, contract_numbers)
      VALUES ($1, $2, 0, 'para', 'parsed', 'v1', '{N00024-26-C-4312}')`, [ID('b'), ID('a')]);
    // quarantined needs a reason, and a reason needs quarantined
    await expect(announcement(ID('c'), 'quarantined', null)).rejects.toThrow();
    await expect(announcement(ID('d'), 'accepted', 'why')).rejects.toThrow();
    // a quarantined email was never parsed: counts of 0 would claim it was
    await expect(db.query(`INSERT INTO public.dod_contract_announcements (id, message_id, provider_email_id, from_address, subject, received_at, status, quarantine_reason, body_text, parser_version, paragraphs_total, paragraphs_parsed, paragraphs_partial, paragraphs_unparsed)
      VALUES ($1, $2, 'em', 'x@evil.example', 's', now(), 'quarantined', 'forged', 'b', 'v1', 0, 0, 0, 0)`, [ID('q'), `<${ID('q')}>`])).rejects.toThrow();
    // an unstated count stays NULL; a negative one is refused
    await expect(db.query(`INSERT INTO public.dod_contract_awards (id, announcement_id, ordinal, raw_text, parse_status, parser_version, offers_received)
      VALUES ($1, $2, 1, 'p', 'parsed', 'v1', -1)`, [ID('e'), ID('a')])).rejects.toThrow();
  });

  it('rollback drops both tables, deletes only its own ledger row, and reruns', async () => {
    await db.exec(read(RB_PATH));
    expect(await exists('dod_contract_awards')).toBe(false);
    expect(await exists('dod_contract_announcements')).toBe(false);
    expect(await ledger()).toEqual(['20261201_other.sql']);
    await db.exec(read(RB_PATH));
  });

  it('no CASCADE: a dependent view makes the rollback fail and change nothing', async () => {
    await db.exec(read(FWD_PATH));
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    await db.exec('CREATE VIEW public.dod_dep AS SELECT id FROM public.dod_contract_awards');
    await expect(db.exec(read(RB_PATH))).rejects.toThrow();
    await db.exec('ROLLBACK').catch(() => undefined);
    expect(await exists('dod_contract_awards')).toBe(true);
    expect(await ledger()).toContain(LEDGER_ROW);
  });
});
