import { describe, expect, it } from 'vitest';
import { assertIdent, classifyGrantInventory, formatReport, migrationsTouching, tablesInMigration, verifyMigration, type QueryFn } from './verify-migration';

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

describe('verifyMigration — tonight\'s three tables (Agent 4, 2026-11-29; mocked catalog)', () => {
  const PO_COLS: Array<[string, string]> = Array.from({ length: 13 }, (_, i) => [`col_${i}`, 'text']);
  it('pursuit_outcomes: 13 columns, REVOKEd (anon/authenticated false), 0 rows, ledger matches → PASS', async () => {
    const { q } = fakeDb({ exists: true, rls: true, policies: 0, rows: 0, columns: PO_COLS,
      ledger: [{ version: '20261129_pursuit_outcomes.sql', checksum: 'cccccccccccccccc', applied_at: '2026-11-29T05:00:00Z' }] });
    const r = await verifyMigration(q, { table: 'pursuit_outcomes', expectRows: 0, migrations: [{ version: '20261129_pursuit_outcomes.sql', checksum: 'cccccccccccccccc' }] });
    expect(r.ok).toBe(true);
    expect(r.checks.find((c) => c.name === 'columns')!.detail).toMatch(/^13 columns/);
  });

  it('kb_rule_claims after the revoke migration: 40 rows, no client grants, both ledger files → PASS', async () => {
    const { q } = fakeDb({ exists: true, rls: true, policies: 0, rows: 40,
      columns: [['claim_id', 'text'], ['part', 'text'], ['claim', 'text'], ['status', 'text']],
      ledger: [
        { version: '20261127_kb_rule_claims.sql', checksum: 'aaaaaaaaaaaaaaaa', applied_at: '2026-11-29T03:10:00Z' },
        { version: '20261129_kb_rule_claims_revoke.sql', checksum: 'dddddddddddddddd', applied_at: '2026-11-29T03:20:00Z' },
      ] });
    const r = await verifyMigration(q, { table: 'kb_rule_claims', expectColumns: ['claim_id', 'part', 'claim'], expectRows: 40, expectPolicies: 0,
      migrations: [{ version: '20261127_kb_rule_claims.sql', checksum: 'aaaaaaaaaaaaaaaa' }, { version: '20261129_kb_rule_claims_revoke.sql', checksum: 'dddddddddddddddd' }] });
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.name)).toEqual(['exists', 'columns', 'rls', 'policies', 'privileges', 'rows', 'ledger']);
  });

  const PAYWALL = ['offer_page_opened_at', 'checkout_clicked_at', 'stripe_session_at', 'payment_confirmed_at', 'credits_applied_at', 'stripe_session_id'];
  it('mcp_paywall_attempts: the six columns present, checkout_started_at absent; ledger holds the PR-branch checksum → FAIL on ledger only', async () => {
    const { q } = fakeDb({ exists: true, rls: true, policies: 0, rows: 40,
      columns: PAYWALL.map((c) => [c, c.endsWith('_id') ? 'text' : 'timestamp with time zone'] as [string, string]),
      ledger: [{ version: '20260915_paywall_funnel_stages.sql', checksum: 'd5a4dfae1cda160f', applied_at: '2026-09-15T09:49:00Z' }] });
    const r = await verifyMigration(q, { table: 'mcp_paywall_attempts', expectColumns: PAYWALL, expectAbsentColumns: ['checkout_started_at'],
      migrations: [{ version: '20260915_paywall_funnel_stages.sql', checksum: '96bdd06b95cf9d55' }] });
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['ledger']);
    expect(r.checks.find((c) => c.name === 'ledger')!.detail).toMatch(/ledger checksum d5a4dfae1cda160f ≠ on-disk 96bdd06b95cf9d55/);
  });

  it('a renamed-away column still present FAILS columns', async () => {
    const { q } = fakeDb({ exists: true, rls: true, columns: [['checkout_started_at', 'timestamp with time zone']], ledger: [] });
    const r = await verifyMigration(q, { table: 'mcp_paywall_attempts', expectAbsentColumns: ['checkout_started_at'], migrations: [{ version: 'f.sql', checksum: 'c' }] });
    expect(r.checks.find((c) => c.name === 'columns')).toMatchObject({ ok: false });
  });

  it('default client grants: strict FAIL; --allow-rls-only WARN (RLS on, 0 policies); --allow-rls-only still FAILs with RLS off', async () => {
    const base = { exists: true, policies: 0, rows: 6, columns: [['id', 'text']] as Array<[string, string]>, granted: ['anon:SELECT', 'authenticated:INSERT'],
      ledger: [{ version: 'x.sql', checksum: 'b', applied_at: '2026-11-29T04:00:00Z' }] };
    const mig = [{ version: 'x.sql', checksum: 'b' }];
    expect((await verifyMigration(fakeDb({ ...base, rls: true }).q, { table: 'some_table', migrations: mig })).ok).toBe(false);
    const warn = await verifyMigration(fakeDb({ ...base, rls: true }).q, { table: 'some_table', migrations: mig, allowRlsOnly: true });
    expect(warn.ok).toBe(true);
    expect(warn.checks.find((c) => c.name === 'privileges')).toMatchObject({ ok: true, warn: true });
    expect(formatReport(warn)).toMatch(/PASS \(with warnings\)[\s\S]*WARN privileges/);
    const off = await verifyMigration(fakeDb({ ...base, rls: false }).q, { table: 'some_table', migrations: mig, allowRlsOnly: true });
    expect(off.checks.find((c) => c.name === 'privileges')).toMatchObject({ ok: false });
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

describe('tablesInMigration and the grant inventory', () => {
  it('created vs altered tables, comments ignored', () => {
    expect(tablesInMigration('-- CREATE TABLE ghost (x int)\nCREATE TABLE IF NOT EXISTS public.regional_events (x int);\nALTER TABLE regional_events ADD COLUMN y int;\nALTER TABLE IF EXISTS recompete_opportunities ADD COLUMN z int;'))
      .toEqual({ created: ['regional_events'], altered: ['recompete_opportunities'] });
  });
  it('classifies rls_off / rls_only / policies', () => {
    expect(classifyGrantInventory([
      { table_name: 'a', rls: false, policies: 0, client_grants: ['anon:SELECT'] },
      { table_name: 'b', rls: true, policies: 0, client_grants: ['anon:SELECT'] },
      { table_name: 'c', rls: true, policies: 2, client_grants: ['authenticated:SELECT'] },
    ]).map((r) => r.state)).toEqual(['rls_off', 'rls_only', 'policies']);
  });
});
