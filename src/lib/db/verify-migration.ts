/**
 * Post-apply migration verifier (2026-11-29) — the checks Claude Local ran by hand after tonight's applies, as code.
 * Runner: scripts/verify-migration.ts. Runbook: `npm run migrate -- --go --only X && npx tsx scripts/verify-migration.ts --table T …`.
 *
 * READ-ONLY: every statement is a catalog read or a count; the runner wraps them in a READ ONLY transaction.
 * A runner "ok" is not proof (CLAUDE.md safety rule 2) — this reads the live catalog instead.
 *
 * Checks (each is one row of the report; any FAIL → exit 1):
 *   exists            the table exists
 *   columns           every --expect-columns name is present (types are reported)
 *   rls               row level security is enabled
 *   policies          the policy count (reported; FAIL only with --expect-policies N and a different count)
 *   privileges        has_table_privilege for anon / authenticated (SELECT/INSERT/UPDATE/DELETE) — expected FALSE
 *                     unless --public (Supabase's default privileges grant both roles on new public tables, so a
 *                     migration that only enables RLS without REVOKE fails here — by design)
 *                     --allow-rls-only (existing tables): privileges granted but RLS on with 0 policies → WARN, not FAIL
 *   rows              the row count (FAIL only with --expect-rows N and a different count)
 *   ledger            schema_migrations records the migration file(s), with the on-disk checksum
 */

export type QueryFn = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface VerifyOptions {
  table: string;
  schema?: string;
  expectColumns?: string[];
  /** Columns that must NOT exist (e.g. a renamed-away column). */
  expectAbsentColumns?: string[];
  expectRows?: number;
  expectPolicies?: number;
  public?: boolean;
  /** Existing tables: client-role privileges with RLS on and 0 policies are a WARN (later lock-down pass), not a FAIL. */
  allowRlsOnly?: boolean;
  /** Migration files expected in the ledger, with their on-disk checksum (sha256[:16], as scripts/migrate.ts computes). */
  migrations?: Array<{ version: string; checksum: string }>;
}

export interface Check { name: string; ok: boolean; detail: string; warn?: boolean }
export interface VerifyReport { table: string; ok: boolean; checks: Check[] }

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const ROLES = ['anon', 'authenticated'] as const;
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;

export function assertIdent(name: string, what: string): string {
  if (!IDENT.test(name)) throw new Error(`refused: ${what} ${JSON.stringify(name)} is not a plain lower-case identifier`);
  return name;
}

export async function verifyMigration(q: QueryFn, o: VerifyOptions): Promise<VerifyReport> {
  const schema = assertIdent(o.schema ?? 'public', 'schema');
  const table = assertIdent(o.table, 'table');
  const fq = `${schema}.${table}`;
  const checks: Check[] = [];
  const push = (name: string, ok: boolean, detail: string, warn = false) => checks.push({ name, ok, detail, ...(warn ? { warn: true } : {}) });

  const [ex] = await q<{ exists: boolean }>('SELECT to_regclass($1) IS NOT NULL AS exists', [fq]);
  if (!ex?.exists) {
    push('exists', false, `${fq} does not exist`);
    return { table: fq, ok: false, checks };
  }
  push('exists', true, fq);

  const cols = await q<{ column_name: string; data_type: string }>(
    'SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position',
    [schema, table],
  );
  const have = new Map(cols.map((c) => [c.column_name, c.data_type]));
  const missing = (o.expectColumns ?? []).filter((c) => !have.has(c));
  const unwanted = (o.expectAbsentColumns ?? []).filter((c) => have.has(c));
  const typed = (o.expectColumns?.length ? o.expectColumns.filter((c) => have.has(c)) : cols.map((c) => c.column_name))
    .map((c) => `${c} ${have.get(c)}`).join(', ');
  push('columns', missing.length === 0 && unwanted.length === 0,
    [missing.length ? `missing: ${missing.join(', ')}` : '', unwanted.length ? `should be absent: ${unwanted.join(', ')}` : '',
      `${cols.length} columns · ${typed}`].filter(Boolean).join(' · '));

  const [rls] = await q<{ relrowsecurity: boolean }>(
    'SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2',
    [schema, table],
  );
  push('rls', !!rls?.relrowsecurity, rls?.relrowsecurity ? 'enabled' : 'DISABLED');

  const [pol] = await q<{ n: string | number }>('SELECT count(*) AS n FROM pg_policies WHERE schemaname = $1 AND tablename = $2', [schema, table]);
  const policies = Number(pol?.n ?? NaN);
  const polOk = o.expectPolicies == null ? Number.isFinite(policies) : policies === o.expectPolicies;
  push('policies', polOk, `${Number.isFinite(policies) ? policies : 'unknown'} polic${policies === 1 ? 'y' : 'ies'}${o.expectPolicies != null ? ` (expected ${o.expectPolicies})` : ''}`);

  const privRows = await q<{ role: string; priv: string; granted: boolean }>(
    `SELECT r.role, p.priv, has_table_privilege(r.role, $1, p.priv) AS granted
     FROM unnest($2::text[]) AS r(role) CROSS JOIN unnest($3::text[]) AS p(priv)`,
    [fq, [...ROLES], [...PRIVS]],
  );
  const granted = privRows.filter((r) => r.granted).map((r) => `${r.role}:${r.priv}`);
  const rlsOnlyCase = granted.length > 0 && !!rls?.relrowsecurity && policies === 0;
  if (o.public) push('privileges', true, granted.length ? `--public: ${granted.join(', ')}` : '--public: none granted');
  else if (o.allowRlsOnly && rlsOnlyCase) push('privileges', true, `WARN: granted to client roles (${granted.join(', ')}) but RLS is on with 0 policies — candidate for the lock-down pass`, true);
  else push('privileges', granted.length === 0 && privRows.length === ROLES.length * PRIVS.length,
    granted.length ? `GRANTED to client roles: ${granted.join(', ')} (expected none — add REVOKE ALL … FROM anon, authenticated, or pass --public)` : 'anon/authenticated: none');

  const [cnt] = await q<{ n: string | number }>(`SELECT count(*) AS n FROM ${schema}.${table}`);
  const rows = Number(cnt?.n ?? NaN);
  push('rows', Number.isFinite(rows) && (o.expectRows == null || rows === o.expectRows),
    `${Number.isFinite(rows) ? rows : 'unknown'} row(s)${o.expectRows != null ? ` (expected ${o.expectRows})` : ''}`);

  if (o.migrations?.length) {
    const led = await q<{ version: string; checksum: string; applied_at: string }>(
      'SELECT version, checksum, applied_at FROM schema_migrations WHERE version = ANY($1::text[])',
      [o.migrations.map((m) => m.version)],
    );
    const by = new Map(led.map((r) => [r.version, r]));
    const problems: string[] = [];
    const seen: string[] = [];
    for (const m of o.migrations) {
      const r = by.get(m.version);
      if (!r) problems.push(`${m.version} not in schema_migrations`);
      else if (r.checksum !== m.checksum) problems.push(`${m.version} ledger checksum ${r.checksum} ≠ on-disk ${m.checksum} (edited after apply)`);
      else seen.push(`${m.version} (applied ${String(r.applied_at).slice(0, 19)})`);
    }
    push('ledger', problems.length === 0, problems.length ? problems.join('; ') : seen.join(', '));
  } else {
    push('ledger', false, 'no migration file found that creates or alters this table — pass --migration <file>');
  }

  return { table: fq, ok: checks.every((c) => c.ok), checks };
}

/** Migration files whose SQL creates or alters `table` (comments stripped), for the ledger check. */
export function migrationsTouching(table: string, files: Array<{ version: string; sql: string }>): string[] {
  const t = assertIdent(table, 'table');
  const re = new RegExp(`\\b(CREATE\\s+TABLE(\\s+IF\\s+NOT\\s+EXISTS)?|ALTER\\s+TABLE(\\s+IF\\s+EXISTS)?)\\s+(public\\.)?${t}\\b`, 'i');
  return files.filter((f) => re.test(f.sql.replace(/--[^\n]*/g, ' '))).map((f) => f.version);
}

export function formatReport(r: VerifyReport): string {
  const warned = r.checks.some((c) => c.warn);
  return [`verify-migration ${r.table}: ${r.ok ? (warned ? 'PASS (with warnings)' : 'PASS') : 'FAIL'}`,
    ...r.checks.map((c) => `  ${c.warn ? 'WARN' : c.ok ? 'ok  ' : 'FAIL'} ${c.name.padEnd(10)} ${c.detail}`)].join('\n');
}

/** Tables a migration file creates (strict check) and alters (existing → --allow-rls-only). Comments stripped. */
export function tablesInMigration(sql: string): { created: string[]; altered: string[] } {
  const code = sql.replace(/--[^\n]*/g, ' ');
  const grab = (re: RegExp) => [...new Set([...code.matchAll(re)].map((m) => m[1].toLowerCase()))].filter((t) => IDENT.test(t));
  const created = grab(/\bCREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi);
  const altered = grab(/\bALTER\s+TABLE(?:\s+IF\s+EXISTS)?(?:\s+ONLY)?\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi).filter((t) => !created.includes(t));
  return { created, altered };
}

/**
 * READ-ONLY inventory for the later lock-down pass: public tables where anon/authenticated hold any privilege.
 * state 'rls_only' = RLS on, 0 policies (blocked today by RLS alone); 'rls_off' = RLS OFF (exposed); 'policies' = RLS on with policies.
 */
export const CLIENT_GRANT_INVENTORY_SQL = `
  SELECT c.relname AS table_name,
         c.relrowsecurity AS rls,
         (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)::int AS policies,
         array_remove(ARRAY[
           CASE WHEN has_table_privilege('anon', c.oid, 'SELECT') THEN 'anon:SELECT' END,
           CASE WHEN has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE') THEN 'anon:WRITE' END,
           CASE WHEN has_table_privilege('authenticated', c.oid, 'SELECT') THEN 'authenticated:SELECT' END,
           CASE WHEN has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE') THEN 'authenticated:WRITE' END
         ], NULL) AS client_grants
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND (has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE'))
  ORDER BY c.relrowsecurity, c.relname`;

export interface GrantInventoryRow { table_name: string; rls: boolean; policies: number; client_grants: string[] }
export function classifyGrantInventory(rows: GrantInventoryRow[]) {
  const state = (r: GrantInventoryRow) => (!r.rls ? 'rls_off' : Number(r.policies) === 0 ? 'rls_only' : 'policies');
  return rows.map((r) => ({ ...r, state: state(r) as 'rls_off' | 'rls_only' | 'policies' }));
}
