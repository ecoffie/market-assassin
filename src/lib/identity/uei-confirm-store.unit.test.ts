import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CandidateEvidence, UeiResolution } from './uei-name-resolve';
import { computeSuggestion, readOwnerIdentity, recordAnswer, type OwnerIdentity } from './uei-confirm-store';

const PERSONAL_MAIL_FIXTURE = 'uei-fixture-do-not-contact@gmail.com'; // secret-scan: allow — synthetic provider fixture.

const cand = (uei: string): CandidateEvidence => ({
  uei, legal_name: `Co ${uei}`, dba_name: null, city: 'Tampa', state: 'FL', exact_name: null, found_by: ['name'],
  corroboration: ['state'], registration_active: true, registration_status: 'Active', mirror_as_of: null,
});
const resolution = (cls: UeiResolution['class'], uei: string | null, c: CandidateEvidence[]): UeiResolution =>
  ({ class: cls, uei, reason: 'r', candidates: c, lookups: { name_queries: 1, website_queries: 0, truncated: false } });
const identity = (o: Partial<OwnerIdentity> = {}): OwnerIdentity => ({
  exists: true, rowKey: 'jo@acme.com', uei: '', rejected: [], signals: { legal_name: 'Acme LLC', dba: null, website: null, hq_state: 'FL' }, confirmColumns: true, ...o,
});

function fakeSb(o: { selectError?: { code?: string; message: string } | null; row?: Record<string, unknown> | null; rows?: Array<Record<string, unknown>>; updateCount?: number } = {}) {
  const calls: Array<{ op: string; arg: unknown; ors: string[] }> = [];
  let firstSelect = true;
  const sb = {
    from: () => ({
      select: () => {
        const run = async () => {
          const err = firstSelect ? o.selectError ?? null : null; firstSelect = false;
          return err ? { data: null, error: err } : { data: o.rows ?? (o.row ? [o.row] : []), error: null };
        };
        const chain = { eq: () => chain, ilike: () => chain, limit: () => run() };
        return chain;
      },
      insert: async (arg: unknown) => { calls.push({ op: 'insert', arg, ors: [] }); return { error: null }; },
      update: (arg: unknown) => {
        const entry = { op: 'update', arg, ors: [] as string[], eqs: [] as unknown[] };
        calls.push(entry);
        const q = { eq: (_c: string, v: unknown) => { entry.eqs.push(v); return q; }, or: (f: string) => { entry.ors.push(f); return q; }, then: (r: (v: unknown) => unknown) => Promise.resolve({ count: o.updateCount ?? 1, error: null }).then(r) };
        return q;
      },
    }),
  };
  return { sb: sb as never, calls };
}

describe('readOwnerIdentity', () => {
  it('works before the migration (uei_rejected missing) and says confirm is not possible yet', async () => {
    const { sb } = fakeSb({ selectError: { code: '42703', message: 'column user_identity_profile.uei_rejected does not exist' }, row: { user_email: 'jo@acme.com', uei: null, legal_name: 'Acme' } });
    const r = await readOwnerIdentity(sb, 'jo@acme.com');
    expect(r.ok && r.value.confirmColumns).toBe(false);
    expect(r.ok && r.value.signals.legal_name).toBe('Acme');
  });
  it('finds a mixed-case Vault row and keeps its stored key (no duplicate insert); several case variants are unknown', async () => {
    const one = await readOwnerIdentity(fakeSb({ rows: [{ user_email: 'Jo@Acme.com', uei: null, legal_name: 'Acme' }, { user_email: 'jo@acme.co', uei: null }] }).sb, 'jo@acme.com');
    expect(one.ok && one.value.exists).toBe(true);
    expect(one.ok && one.value.rowKey).toBe('Jo@Acme.com');
    const two = await readOwnerIdentity(fakeSb({ rows: [{ user_email: 'Jo@Acme.com' }, { user_email: 'jo@acme.com' }] }).sb, 'jo@acme.com');
    expect(two.ok).toBe(false);
  });

  it('a real read error is an error (unknown), not an empty profile', async () => {
    const { sb } = fakeSb({ selectError: { message: 'timeout' } });
    expect((await readOwnerIdentity(sb, 'x')).ok).toBe(false);
  });
});

describe('computeSuggestion', () => {
  it('an owner who already has a UEI is never prompted; no signals → no_signals', async () => {
    const resolve = async () => resolution('EXACT', 'AAAAAAAAAAA1', [cand('AAAAAAAAAAA1')]);
    expect((await computeSuggestion(identity({ uei: 'ZZZZZZZZZZZ9' }), 'jo@acme.com', resolve)).kind).toBe('has_uei');
    expect((await computeSuggestion(identity({ signals: { legal_name: null, dba: null, website: null, hq_state: null } }), PERSONAL_MAIL_FIXTURE, resolve)).kind).toBe('no_signals');
  });
});

describe('errors to the client are fixed codes (Reviewer A on #2849)', () => {
  it('a database error message is never returned to the client', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/identity/uei-confirm-store.ts'), 'utf8');
    expect(src).not.toMatch(/status: 503, error: (error|upd|ins)[^']/);
  });
});

describe('typed name flows through computeSuggestion to the resolver', () => {
  it('passes the user_typed name, and the same name lets confirm accept the UEI it offered', async () => {
    let seen: unknown = null;
    const resolve = async (input: unknown) => { seen = input; return resolution('EXACT', 'AAAAAAAAAAA1', [cand('AAAAAAAAAAA1')]); };
    const id = identity({ signals: { legal_name: null, dba: null, website: null, hq_state: null } });
    const s = await computeSuggestion(id, PERSONAL_MAIL_FIXTURE, resolve, 'Acme Federal');
    expect((seen as { names: Array<{ source: string }> }).names[0].source).toBe('user_typed');
    expect(s.kind).toBe('suggest');
    expect((await computeSuggestion(id, PERSONAL_MAIL_FIXTURE, resolve)).kind).toBe('no_signals');
  });
});

describe('recordAnswer: never silent, never an un-offered UEI, never an overwrite', () => {
  const resolve = async () => resolution('EXACT', 'AAAAAAAAAAA1', [cand('AAAAAAAAAAA1')]);
  const NOW = '2026-11-30T12:00:00Z';

  it('"Yes" saves the offered UEI with source user_entered and the candidate evidence, only onto a row without a UEI', async () => {
    const { sb, calls } = fakeSb();
    const id = identity();
    const s = await computeSuggestion(id, 'jo@acme.com', resolve);
    expect(await recordAnswer(sb, { owner: 'jo@acme.com', email: 'jo@acme.com', action: 'yes', uei: 'aaaaaaaaaaa1', identity: id, suggestion: s, nowIso: NOW })).toEqual({ ok: true, status: 'confirmed' });
    expect(calls[0].arg).toMatchObject({ uei: 'AAAAAAAAAAA1', uei_source: 'user_entered', uei_confirmed_at: NOW });
    expect((calls[0].arg as { uei_evidence: { candidate: { uei: string } } }).uei_evidence.candidate.uei).toBe('AAAAAAAAAAA1');
    expect(calls[0].ors).toEqual(['uei.is.null,uei.eq.']);
    expect((calls[0] as unknown as { eqs: unknown[] }).eqs).toEqual(['jo@acme.com']);
  });

  it('a UEI that was not offered is refused (400), and nothing is written', async () => {
    const { sb, calls } = fakeSb();
    const id = identity();
    const s = await computeSuggestion(id, 'jo@acme.com', resolve);
    expect(await recordAnswer(sb, { owner: 'o', email: 'o', action: 'yes', uei: 'BBBBBBBBBBB2', identity: id, suggestion: s, nowIso: NOW })).toMatchObject({ ok: false, status: 400 });
    expect(calls).toEqual([]);
  });

  it('"Yes" when a UEI exists, or a concurrent save won (0 rows), is 409: never an overwrite', async () => {
    const id = identity();
    const s = await computeSuggestion(id, 'jo@acme.com', resolve);
    const { sb } = fakeSb({ updateCount: 0 });
    expect(await recordAnswer(sb, { owner: 'o', email: 'o', action: 'yes', uei: 'AAAAAAAAAAA1', identity: id, suggestion: s, nowIso: NOW })).toMatchObject({ ok: false, status: 409 });
    expect(await recordAnswer(fakeSb().sb, { owner: 'o', email: 'o', action: 'yes', uei: 'AAAAAAAAAAA1', identity: identity({ uei: 'ZZZZZZZZZZZ9' }), suggestion: s, nowIso: NOW })).toMatchObject({ ok: false, status: 409 });
  });

  it('"Not us" is remembered (uei_rejected), and a row is created when none exists', async () => {
    const id = identity({ exists: false, rejected: ['CCCCCCCCCCC3'] });
    const s = await computeSuggestion(id, 'jo@acme.com', resolve);
    const { sb, calls } = fakeSb();
    expect(await recordAnswer(sb, { owner: 'jo@acme.com', email: 'jo@acme.com', action: 'not_us', uei: 'AAAAAAAAAAA1', identity: id, suggestion: s, nowIso: NOW })).toEqual({ ok: true, status: 'rejected' });
    expect(calls[0]).toMatchObject({ op: 'insert', arg: { user_email: 'jo@acme.com', uei_rejected: ['CCCCCCCCCCC3', 'AAAAAAAAAAA1'] } });
  });

  it('before the migration, confirm returns 503 migration_pending and writes nothing', async () => {
    const id = identity({ confirmColumns: false });
    const s = await computeSuggestion(id, 'jo@acme.com', resolve);
    const { sb, calls } = fakeSb();
    expect(await recordAnswer(sb, { owner: 'o', email: 'o', action: 'yes', uei: 'AAAAAAAAAAA1', identity: id, suggestion: s, nowIso: NOW })).toMatchObject({ ok: false, status: 503, error: 'migration_pending' });
    expect(calls).toEqual([]);
  });
});
