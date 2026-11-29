import { describe, expect, it } from 'vitest';
import { assertIdent, formatReport, migrationsTouching, verifyMigration, type QueryFn } from './verify-migration';

/** A fake catalog: answers each read-only statement the verifier sends, by shape. Records every statement. */
function fakeDb(state: {
  exists: boolean;
  columns?: Array<[string, string]>;
  rls?: boolean;
  policies?: number;
  granted?: string[]; // 'anon:SELECT'
  rows?: number;
  ledger?: Array<{ version: string; checksum: string; applied_at: string }>;
}) {
  const seen: string[] = [];
  const q: QueryFn = async <T,>(sql: string, params?: unknown[]) => {
    seen.push(sql);
    const out = (rows: unknown[]) => rows as T[];
    if (sql.startsWith('SELECT to_regclass')) return out([{ exists: state.exists }]);
    if (sql.includes('information_schema.columns')) return out((state.columns ?? []).map(([column_name, data_type]) => ({ column_name, data_type })));
    if (sql.includes('relrowsecurity')) return out([{ relrowsecurity: !!state.rls }]);
    if (sql.includes('pg_policies')) return out([{ n: String(state.policies ?? 0) }]);
    if (sql.includes('has_table_privilege')) {
      const [, roles, privs] = params as [string, string[], string[]];
      return out(roles.flatMap((role) => privs.map((priv) => ({ role, priv, granted: (state.granted ?? []).includes(`${role}:${priv}`) }))));
    }
    if (sql.startsWith('SELECT count(*) AS n FROM public.')) return out([{ n: String(state.rows ?? 0) }]);
    if (sql.includes('schema_migrations')) return out(state.ledger ?? []);
    throw new Error(`unexpected statement: ${sql}`);
  };
  return { q, seen };
}

describe('verifyMigration — tonight\'s three tables (mocked catalog)', () => {
  it('kb_rule_claims applied cleanly: exists, columns, RLS on, 0 policies, no client grants, expected rows, ledger matches → PASS', async () => {
    const { q } = fakeDb({
      exists: true, rls: true, policies: 0, rows: 124,
      columns: [['claim_id', 'text'], ['part', 'text'], ['claim', 'text'], ['status', 'text']],
      ledger: [{ version: '20261127_kb_rule_claims.sql', checksum: 'aaaaaaaaaaaaaaaa', applied_at: '2026-11-29T03:10:00Z' }],
    });
    const r = await verifyMigration(q, {
      table: 'kb_rule_claims', expectColumns: ['claim_id', 'part', 'claim'], expectRows: 124, expectPolicies: 0,
      migrations: [{ version: '20261127_kb_rule_claims.sql', checksum: 'aaaaaaaaaaaaaaaa' }],
    });
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.name)).toEqual(['exists', 'columns', 'rls', 'policies', 'privileges', 'rows', 'ledger']);
  });

  it('mcp_paywall_attempts: DDL matches but the ledger checksum is the PR-branch version → FAIL on ledger only', async () => {
    const { q } = fakeDb({
      exists: true, rls: true, policies: 0, rows: 40,
      columns: [['offer_page_opened_at', 'timestamp with time zone'], ['checkout_clicked_at', 'timestamp with time zone'], ['stripe_session_id', 'text']],
      ledger: [{ version: '20260915_paywall_funnel_stages.sql', checksum: 'd5a4dfae1cda160f', applied_at: '2026-09-15T09:49:00Z' }],
    });
    const r = await verifyMigration(q, {
      table: 'mcp_paywall_attempts', expectColumns: ['offer_page_opened_at', 'checkout_clicked_at', 'stripe_session_id'],
      migrations: [{ version: '20260915_paywall_funnel_stages.sql', checksum: '96bdd06b95cf9d55' }],
    });
    expect(r.ok).toBe(false);
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['ledger']);
    expect(r.checks.find((c) => c.name === 'ledger')!.detail).toMatch(/ledger checksum d5a4dfae1cda160f ≠ on-disk 96bdd06b95cf9d55/);
  });

  it('regional_event_sources: RLS on but Supabase default grants left in place → FAIL on privileges (unless --public)', async () => {
    const state = { exists: true, rls: true, policies: 0, rows: 6, columns: [['id', 'text'], ['state', 'text']] as Array<[string, string]>,
      granted: ['anon:SELECT', 'authenticated:SELECT', 'authenticated:INSERT'],
      ledger: [{ version: '20261129_regional_events.sql', checksum: 'bbbbbbbbbbbbbbbb', applied_at: '2026-11-29T04:00:00Z' }] };
    const mig = [{ version: '20261129_regional_events.sql', checksum: 'bbbbbbbbbbbbbbbb' }];
    const strict = await verifyMigration(fakeDb(state).q, { table: 'regional_event_sources', migrations: mig });
    expect(strict.ok).toBe(false);
    expect(strict.checks.find((c) => c.name === 'privileges')!.detail).toMatch(/GRANTED to client roles: anon:SELECT, authenticated:SELECT, authenticated:INSERT/);
    const pub = await verifyMigration(fakeDb(state).q, { table: 'regional_event_sources', migrations: mig, public: true });
    expect(pub.ok).toBe(true);
  });
});

describe('verifyMigration — failure modes', () => {
  it('a missing table stops at exists (no further reads)', async () => {
    const db = fakeDb({ exists: false });
    const r = await verifyMigration(db.q, { table: 'nope_table' });
    expect(r).toMatchObject({ ok: false, checks: [{ name: 'exists', ok: false }] });
    expect(db.seen).toHaveLength(1);
  });
  it('missing columns, RLS off, wrong row/policy counts, and an unrecorded file each FAIL their own check', async () => {
    const { q } = fakeDb({ exists: true, rls: false, policies: 2, rows: 3, columns: [['a', 'text']], ledger: [] });
    const r = await verifyMigration(q, { table: 't_x', expectColumns: ['a', 'b'], expectRows: 5, expectPolicies: 0, migrations: [{ version: 'f.sql', checksum: 'c' }] });
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['columns', 'rls', 'policies', 'rows', 'ledger']);
    expect(formatReport(r)).toMatch(/^verify-migration public\.t_x: FAIL/);
  });
  it('no migration file located → ledger FAIL with a hint, never a silent pass', async () => {
    const { q } = fakeDb({ exists: true, rls: true, columns: [['a', 'text']] });
    const r = await verifyMigration(q, { table: 't_y' });
    expect(r.checks.find((c) => c.name === 'ledger')).toMatchObject({ ok: false });
  });
});

describe('safety', () => {
  it('only plain identifiers reach the one interpolated statement (the row count)', () => {
    expect(() => assertIdent('kb_rule_claims; DROP TABLE x', 'table')).toThrow(/refused/);
    expect(() => assertIdent('Public', 'schema')).toThrow(/refused/);
    expect(assertIdent('regional_events', 'table')).toBe('regional_events');
  });
  it('every statement is a read', async () => {
    const db = fakeDb({ exists: true, rls: true, columns: [['a', 'text']], ledger: [] });
    await verifyMigration(db.q, { table: 't_z', migrations: [{ version: 'f.sql', checksum: 'c' }] });
    for (const s of db.seen) expect(s.trim()).toMatch(/^SELECT\b/);
  });
  it('migrationsTouching finds CREATE/ALTER of the table, ignoring comments and other tables', () => {
    const files = [
      { version: 'a.sql', sql: 'CREATE TABLE IF NOT EXISTS regional_events (x int);' },
      { version: 'b.sql', sql: '-- ALTER TABLE regional_events ADD x\nSELECT 1;' },
      { version: 'c.sql', sql: 'ALTER TABLE public.regional_events ADD COLUMN y int;' },
      { version: 'd.sql', sql: 'CREATE TABLE regional_events_archive (x int);' },
    ];
    expect(migrationsTouching('regional_events', files)).toEqual(['a.sql', 'c.sql']);
  });
});
