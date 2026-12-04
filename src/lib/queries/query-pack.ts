/**
 * Named query packs (2026-11-29) — the read-only queries Eric and Claude Local kept relaying by hand, as files.
 *
 *   scripts/queries/<name>.sql      Postgres (Supabase), run in a READ ONLY transaction with a statement_timeout
 *   scripts/queries/<name>.bq.sql   BigQuery, run through the `bq` CLI with a bytes-billed cap
 *
 * A pack declares itself in leading comments:
 *   -- @title   Customers by state
 *   -- @about   one line on what it answers and what it does NOT
 *   -- @param   state text = FL          (name, type text|int|date, optional default)
 * Parameters appear in the SQL as :name. Postgres packs bind them as $1..$n (never interpolated); BigQuery packs bind
 * them as @name query parameters. A pack must be a single read statement (SELECT / WITH … SELECT); anything else is
 * refused before it reaches a database.
 */

export type ParamType = 'text' | 'int' | 'date';
export interface PackParam { name: string; type: ParamType; default?: string }
export interface QueryPack { name: string; engine: 'postgres' | 'bigquery'; title: string; about: string; params: PackParam[]; sql: string }

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PARAM_LINE = /^--\s*@param\s+([a-z_][a-z0-9_]*)\s+(text|int|date)(?:\s*=\s*(.+))?$/i;

export function parsePack(fileName: string, text: string): QueryPack {
  const engine = fileName.endsWith('.bq.sql') ? 'bigquery' : 'postgres';
  const name = fileName.replace(/\.bq\.sql$|\.sql$/, '');
  if (!NAME.test(name)) throw new Error(`pack name ${JSON.stringify(name)} must be lower-case letters, digits and dashes`);
  const lines = text.split('\n');
  const meta = (k: string) => lines.map((l) => new RegExp(`^--\\s*@${k}\\s+(.+)$`, 'i').exec(l.trim())?.[1]?.trim()).find(Boolean) ?? '';
  const params: PackParam[] = [];
  for (const l of lines) {
    const m = PARAM_LINE.exec(l.trim());
    if (m) params.push({ name: m[1].toLowerCase(), type: m[2].toLowerCase() as ParamType, ...(m[3] != null ? { default: m[3].trim() } : {}) });
  }
  const sql = lines.filter((l) => !/^--\s*@/.test(l.trim())).join('\n').trim();
  assertReadOnly(sql, name);
  const used = new Set([...stripStrings(sql).matchAll(/(?<!:):([a-z_][a-z0-9_]*)/gi)].map((m) => m[1].toLowerCase()));
  const declared = new Set(params.map((p) => p.name));
  const undeclared = [...used].filter((u) => !declared.has(u));
  if (undeclared.length) throw new Error(`pack ${name}: parameter(s) used but not declared with -- @param: ${undeclared.join(', ')}`);
  return { name, engine, title: meta('title') || name, about: meta('about'), params, sql };
}

function stripStrings(sql: string): string {
  return sql.replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""').replace(/`[^`]*`/g, '``');
}

const WRITE = /\b(INSERT|UPDATE|DELETE|MERGE|UPSERT|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|COPY|CALL|DO|EXECUTE|VACUUM|REINDEX|CLUSTER|COMMENT|SECURITY|SET\s+ROLE|BEGIN|COMMIT|ROLLBACK)\b/i;

/**
 * Functions a SELECT can call that act on the server, the session or the filesystem, or that hold resources.
 * A READ ONLY transaction does not stop most of them (pg_terminate_backend, pg_sleep, advisory locks, set_config,
 * pg_notify, dblink), so they are refused by name. Matched as a call: the name, optional whitespace or comments,
 * then "(" — schema-qualified (pg_catalog.pg_sleep) and quoted ("pg_sleep") forms included, never a column whose
 * name merely starts with one (set_config_note).
 */
const SIDE_EFFECT_FN = new RegExp(
  '(?<![\\w$])(' + [
    'pg_terminate_backend', 'pg_cancel_backend', 'pg_signal_backend', 'set_config', 'pg_reload_conf', 'pg_rotate_logfile',
    'pg_sleep(?:_for|_until)?',
    'pg_(?:try_)?advisory_(?:xact_)?lock(?:_shared)?', 'pg_advisory_unlock(?:_shared|_all)?',
    'lo_(?:import|export|unlink|create|creat|put|from_bytea|truncate|truncate64|open|write)', 'lowrite',
    'pg_read_file', 'pg_read_binary_file', 'pg_ls_\\w+', 'pg_stat_file', 'pg_file_\\w+',
    'nextval', 'setval', 'pg_notify',
    'txid_current(?:_if_assigned)?', 'pg_current_xact_id(?:_if_assigned)?', 'pg_create_restore_point', 'pg_switch_wal',
    'pg_promote', 'pg_wal_replay_(?:pause|resume)', 'pg_backup_(?:start|stop)', 'pg_(?:start|stop)_backup',
    'pg_logical_emit_message', 'pg_create_(?:logical|physical)_replication_slot', 'pg_drop_replication_slot',
    'pg_copy_(?:logical|physical)_replication_slot', 'pg_replication_origin_\\w+', 'pg_log_backend_memory_contexts',
    'pg_replication_slot_advance', 'pg_import_system_collations',
    // Statistics resets (Reviewer B, #2958): wipe shared monitoring state.
    'pg_stat_reset\\w*', 'pg_stat_statements_reset',
  ].join('|') + ')\\s*\\(',
  'i',
);

/**
 * Functions that EXECUTE SQL handed to them as a string (Reviewer B, #2958):
 * query_to_xml('SELECT pg_terminate_backend(1)', ...) or ts_stat('SELECT pg_sleep(600)...') would run a denied call that
 * the name check above cannot see, because callableText blanks string contents. They are refused by name whatever the
 * argument: a read-only pack never needs to run SQL text.
 */
const SQL_TEXT_FN = new RegExp(
  '(?<![\\w$])(' + [
    'query_to_xml(?:_and_xmlschema)?', 'query_to_xmlschema', 'cursor_to_xml(?:schema)?',
    'ts_stat', 'ts_rewrite', 'dblink\\w*',
  ].join('|') + ')\\s*\\(',
  'i',
);

/** Like stripStrings, but keeps the CONTENT of quoted identifiers ("pg_sleep" → pg_sleep) and drops block comments. */
function callableText(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"((?:[^"]|"")*)"/g, (_m, id: string) => id.replace(/""/g, '"'))
    .replace(/`([^`]*)`/g, '$1');
}

export function assertReadOnly(sql: string, name = 'pack'): void {
  const code = stripStrings(sql).trim().replace(/;\s*$/, '');
  if (!/^(SELECT|WITH)\b/i.test(code)) throw new Error(`pack ${name}: must start with SELECT or WITH`);
  if (code.includes(';')) throw new Error(`pack ${name}: exactly one statement (found a ';' before the end)`);
  const w = WRITE.exec(code);
  if (w) throw new Error(`pack ${name}: refused — contains ${w[1].toUpperCase()} (packs are read-only)`);
  const callable = callableText(sql);
  const t = SQL_TEXT_FN.exec(callable);
  if (t) throw new Error(`pack ${name}: refused — calls ${t[1].toLowerCase()}() (executes SQL text; packs are read-only)`);
  const f = SIDE_EFFECT_FN.exec(callable);
  if (f) throw new Error(`pack ${name}: refused — calls ${f[1].toLowerCase()}() (side-effect function; packs are read-only)`);
}

export function coerceParam(p: PackParam, raw: string | undefined): string | number {
  const v = raw ?? p.default;
  if (v == null) throw new Error(`missing --param ${p.name}=<${p.type}>`);
  if (p.type === 'int') {
    const n = Number(v);
    if (!Number.isInteger(n)) throw new Error(`--param ${p.name} must be an integer (got ${JSON.stringify(v)})`);
    return n;
  }
  if (p.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`--param ${p.name} must be YYYY-MM-DD (got ${JSON.stringify(v)})`);
  return v;
}

/** Postgres: :name → $n in declaration order of first use. Returns the bound SQL and the values. */
export function bindPostgres(pack: QueryPack, given: Record<string, string>): { sql: string; values: Array<string | number> } {
  const order: string[] = [];
  const sql = pack.sql.replace(/(?<!:):([a-z_][a-z0-9_]*)/gi, (m, n: string) => {
    const k = n.toLowerCase();
    if (!pack.params.some((p) => p.name === k)) return m;
    if (!order.includes(k)) order.push(k);
    return `$${order.indexOf(k) + 1}`;
  });
  const values = order.map((k) => coerceParam(pack.params.find((p) => p.name === k)!, given[k]));
  return { sql, values };
}

/** BigQuery: :name → @name, plus `bq --parameter name:TYPE:value` flags. */
export function bindBigQuery(pack: QueryPack, given: Record<string, string>): { sql: string; flags: string[] } {
  const bqType: Record<ParamType, string> = { text: 'STRING', int: 'INT64', date: 'DATE' };
  const sql = pack.sql.replace(/(?<!:):([a-z_][a-z0-9_]*)/gi, (m, n: string) => (pack.params.some((p) => p.name === n.toLowerCase()) ? `@${n.toLowerCase()}` : m));
  const flags = pack.params.map((p) => `--parameter=${p.name}:${bqType[p.type]}:${coerceParam(p, given[p.name])}`);
  return { sql, flags };
}

export function parseParamArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  argv.forEach((a, i) => {
    if (a === '--param' && argv[i + 1]) {
      const [k, ...v] = argv[i + 1].split('=');
      if (!k || !v.length) throw new Error(`--param expects k=v (got ${JSON.stringify(argv[i + 1])})`);
      out[k.toLowerCase()] = v.join('=');
    }
  });
  return out;
}
