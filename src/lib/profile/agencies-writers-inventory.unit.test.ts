/**
 * Every code path that writes `user_notification_settings.agencies` is classified here.
 *
 * WHY (PR #3506, 2026-12-21): the hard agency filter is enforced only when
 * `agencies_source = 'user_confirmed'`. Review of #3506 checked the writers in the diff
 * and missed the ones outside it: the nightly aggregate-profiles job overwrote
 * confirmed lists, and workspace defaults were written into members' rows with no
 * provenance. A writer that changes `agencies` without deciding `agencies_source`
 * either enforces a list the customer never chose or discards one they did.
 *
 * Rule: a new file anywhere in the repo that writes this table and names `agencies` —
 * as a key, a shorthand `{ agencies }`, or a string used as a computed key
 * (`[column]` where column = 'agencies') — fails this test until it is classified below.
 * "Writes this table" covers `.from('user_notification_settings')`, `.from(TABLE)` where
 * TABLE is bound to that name in the file, and SQL INSERT/UPDATE statements. A module a
 * writer imports that builds an agencies payload (e.g. a patch spread into the write) is
 * classified too (BUILDERS). Automatic writes go through agencies-write-guard.ts.
 * A file that writes a non-empty list must decide provenance. The scan is checked in
 * both directions: every classified file must still be found by it (#3588 Neon P1).
 *
 * #3596 Reviewer B P2 closed these bypass shapes (each has a fixture test below):
 *   - a table name imported from another module (`.from(IMPORTED_TABLE)`);
 *   - a query held in a variable (`const q = sb.from(T); q.update(...)`);
 *   - a write and `.select(` on one line (`.update({ agencies }).select()`);
 *   - a payload built entirely by an imported helper (the writer names no agencies key);
 *   - a call to writeAutomaticAgencies (scripts/ included);
 *   - an unguarded `.upsert()` in a records_provenance file;
 *   - an aggregated_profile.agencies read by alias, destructuring, bracket access or cast,
 *     in scripts/ as well as src/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

type WriterClass =
  | 'records_provenance' // writes a non-empty list and sets/keeps agencies_source deliberately
  | 'clears_only' // only ever writes agencies: [] (empty = no filter)
  | 'new_row_null_source' // only inserts a missing row (never updates or upserts over one); NULL source = not enforced
  | 'no_agencies_write'; // matched by the scan, but its table write has no agencies key

const WRITERS: Record<string, WriterClass> = {
  'src/app/api/alerts/preferences/route.ts': 'records_provenance',
  'src/app/api/alerts/save-profile/route.ts': 'records_provenance',
  'src/app/api/app/profile/route.ts': 'records_provenance',
  'src/app/api/app/targeting-status/route.ts': 'records_provenance', // the customer's own "only show me these"
  'src/app/api/cron/aggregate-profiles/route.ts': 'records_provenance',
  'src/lib/smart-profile/service.ts': 'records_provenance',
  'src/lib/profile/agencies-write-guard.ts': 'records_provenance', // writeAutomaticAgencies: the guarded write
  'src/lib/profile/workspace-member-seed.ts': 'records_provenance',
  'src/lib/profile/search-capture-agencies.ts': 'records_provenance',
  'src/app/api/search-capture/route.ts': 'no_agencies_write', // agencies column → captureSearchedAgency
  'scripts/set-agencies-source.ts': 'records_provenance',
  'scripts/promote-legacy-agencies-source.ts': 'records_provenance', // sets 'user_confirmed' only on provable customer-typed lists, compare-and-set
  'scripts/backfill-agencies-from-naics.ts': 'records_provenance', // writes only through writeAutomaticAgencies('auto_seeded')
  'src/lib/supabase/unified-notifications-schema.sql': 'records_provenance', // fills an empty, unconfirmed list only
  'scripts/reset-mindy-user-activity.ts': 'clears_only',
  'src/app/api/admin/backfill-alerts/route.ts': 'clears_only',
  'src/app/api/admin/reset-to-new-user/route.ts': 'clears_only',
  'src/app/api/cron/bootcamp-rollout/route.ts': 'clears_only',
  'src/lib/access-codes.ts': 'clears_only',
  'src/app/api/admin/test-briefing/route.ts': 'new_row_null_source',
  'src/lib/mindy/coach-provision.ts': 'no_agencies_write', // `agencies` is a returned count
  'src/app/api/sample-opportunities/route.ts': 'no_agencies_write', // seeds naics/keywords only
  'scripts/audit-persist-expansion.mjs': 'no_agencies_write', // a detector; the write is a self-test string
  'scripts/briefings-activation-campaign.js': 'no_agencies_write', // reads agencies from another table
  // Found by the widened scan (writes the table with a built payload and imports a module naming `agencies`):
  'src/app/api/cron/pursuit-changes/route.ts': 'no_agencies_write', // sms_opted_out / sms_enabled only
  'src/app/api/stripe-webhook/route.ts': 'no_agencies_write', // alert_frequency / subscription_status / briefings flags only
  'src/lib/admin/member-grants.ts': 'no_agencies_write', // paid_status only
  'src/lib/supabase/briefings-entitlement.ts': 'no_agencies_write', // briefings_enabled only
};

/** Modules a writer imports that mention an agencies key: a payload spread into the write must decide provenance. */
const BUILDERS: Record<string, 'records_provenance' | 'unrelated'> = {
  'src/lib/alerts/save-profile-patch.ts': 'records_provenance',
  'src/lib/profile/agencies-provenance.ts': 'records_provenance',
  'src/lib/profile/agency-confirmation.ts': 'records_provenance', // the offer; the route writes the source with it
  'src/lib/profile/agencies-legacy-provenance.ts': 'records_provenance', // decides which legacy NULL rows may become user_confirmed
  'src/lib/briefings/delivery/rollout.ts': 'unrelated', // briefings audience reader (isBriefingEntitled); never writes
  'src/lib/briefings/pipelines/sam-gov.ts': 'unrelated', // reads the profile's agencies for matching
  'src/lib/market/profile-from-text.ts': 'unrelated', // measured top buyers, never written to this table
  'src/lib/send-email.ts': 'unrelated', // email copy
  'src/lib/signup-events.ts': 'unrelated', // event names
};

const ROOT = process.cwd();
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.worktrees', '.vercel', 'public', 'tmp', 'scratchpad', 'reports', 'data', 'mobile', 'presentations']);
// key `agencies:`, shorthand `{ agencies }`, property assignment, a quoted 'agencies'
// (computed keys such as `{ [column]: ... }` with column = 'agencies'), or provenance.
const AGENCIES_KEY = /(^|[\s{,(])agencies\s*[:,}]|['"]agencies['"]|\.agencies\s*=[^=]|agencies_source/;
const TYPE_DECL = /agencies\??\s*:\s*(string|unknown|Array|number|boolean|readonly|\{|Set|Record)/;
const SQL_WRITE = /(UPDATE\s+(public\.)?user_notification_settings\b|INSERT\s+INTO\s+(public\.)?user_notification_settings\b)[\s\S]*?(;|`)/gi;

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || (e.isDirectory() && e.name.startsWith('.'))) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!/^__(test|tests|fixtures|mocks)__$/.test(e.name)) walk(p, out);
    } else if (/\.(ts|tsx|mts|cts|mjs|js|cjs|sql)$/.test(e.name) && !/\.(test|spec)\./.test(e.name) && !e.name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
}

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/');

/** Drop block and line comments (a `//` inside a URL string, `://`, is kept). */
export function stripComments(raw: string): string {
  return raw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\w'"`])\/\/.*$/gm, '$1');
}

const WRITE_CALL = /\.(update|upsert|insert)\(/;
const SELECT_ARG = /\.select\(\s*(['"`])(?:(?!\1)[\s\S])*\1\s*(?:,[^)]*)?\)/g;
const TABLE_NAME = 'user_notification_settings';

/**
 * A code line that names an agencies key (not a type, a comment or a select list). A line
 * that both writes and selects (`.update({ agencies }).select()`) still counts: only the
 * select's own column string is removed (#3596 Reviewer B P2).
 */
export function namesAgenciesKey(raw: string): boolean {
  return raw.split('\n').some((l) => {
    if (/^\s*(\/\/|\*)/.test(l)) return false;
    if (/\.select\(/.test(l)) {
      if (!WRITE_CALL.test(l)) return false;
      l = l.replace(SELECT_ARG, '.select()');
    }
    return AGENCIES_KEY.test(l) && !TYPE_DECL.test(l);
  });
}

/** A write whose payload is not a plain object literal: a variable, a call, or a spread (`{ ...build() }`). */
export function hasBuiltPayload(raw: string): boolean {
  const t = stripComments(raw);
  return /\.(update|upsert|insert)\(\s*(?!\{)[A-Za-z_$(\[]/.test(t) || /\.(update|upsert|insert)\(\s*\{[^}]*\.\.\./.test(t);
}

/** Names EXPORTED bound to the table name (`export const T = '...'`): an importing file can use them. */
export function tableAliasNames(contents: string[]): Set<string> {
  const names = new Set<string>();
  const re = new RegExp(`export\\s+const\\s+([A-Za-z_$][\\w$]*)(?:\\s*:\\s*string)?\\s*=\\s*['"\`]${TABLE_NAME}['"\`]`, 'g');
  for (const raw of contents) for (const m of raw.matchAll(re)) names.add(m[1]);
  return names;
}

/** Names this file imports under another local name (`import { TABLE as T }`), when TABLE is an alias. */
function importedAliases(raw: string, aliases: Set<string>): Set<string> {
  const out = new Set(aliases);
  for (const m of raw.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
    for (const part of m[1].split(',')) {
      const [orig, local] = part.trim().split(/\s+as\s+/);
      if (local && aliases.has(orig)) out.add(local);
    }
  }
  return out;
}

/**
 * The file writes user_notification_settings: a chained `.from(T).update|upsert|insert(`, or a
 * query held in a variable (`const q = sb.from(T);`) in a file that calls update/upsert/insert.
 * T is the literal, a const bound to it in this file, or a name bound to it anywhere (`aliases`,
 * so an imported const is seen).
 */
export function writesSettingsTable(raw: string, aliases: Set<string> = new Set()): boolean {
  const flat = stripComments(raw).replace(/\s+/g, ' ');
  const local = importedAliases(raw, aliases);
  const re = /\.from\(\s*(['"`]user_notification_settings['"`]|([A-Za-z_$][\w$.]*))\s*\)\s*(\.(update|upsert|insert)\(|\.(select|delete|eq|neq|in|is|or|not|order|limit|range|match|filter|then)\b|[^.\s]|$)/g;
  const isTable = (m: RegExpMatchArray): boolean => {
    if (!m[2]) return true;
    const id = m[2].split('.').pop()!;
    return local.has(id) || new RegExp(`\\b${id}\\s*[:=]\\s*['"\`]${TABLE_NAME}['"\`]`).test(raw);
  };
  for (const m of flat.matchAll(re)) {
    if (!isTable(m)) continue;
    if (m[4]) return true; // chained write
    if (!m[5] && WRITE_CALL.test(raw)) return true; // the builder is held in a variable
  }
  return false;
}

function sqlWritesAgencies(raw: string): boolean {
  const noComments = raw.replace(/--.*$/gm, '');
  return [...noComments.matchAll(SQL_WRITE)].some((m) => /\bagencies\b/i.test(m[0]));
}

/**
 * records_provenance files that upsert user_notification_settings over an existing row ON PURPOSE:
 * the customer's own save, whose payload decides agencies_source (save-profile-patch.ts /
 * agenciesSourceForUserWrite). Anything else must use ignoreDuplicates: true.
 *
 * The allowance is an EXACT COUNT of replacing (not ignoreDuplicates: true) upserts per file, never a
 * whole-file skip: a new replacing upsert, or `ignoreDuplicates: true` removed from a get-or-create
 * such as getOrCreateProfile, changes the count and fails (#3596 Reviewer B P2).
 */
const CUSTOMER_UPSERTS: Record<string, { replacing: number; why: string }> = {
  'src/app/api/alerts/save-profile/route.ts': {
    replacing: 1,
    why: 'persistSave: the customer\'s signup/profile save; payload from save-profile-patch.ts',
  },
  'src/lib/smart-profile/service.ts': {
    replacing: 2,
    why: 'updateProfile: the customer\'s edit (and its column-guard retry); agencies_source from agenciesSourceForUserWrite',
  },
};

export const isReplacingUpsert = (call: string): boolean => !/ignoreDuplicates:\s*true/.test(call);

/** The argument text of every `.from(<settings table>).upsert(...)` call in a file. */
export function settingsUpserts(raw: string, aliases: Set<string> = new Set()): string[] {
  const text = stripComments(raw);
  const local = importedAliases(raw, aliases);
  const out: string[] = [];
  const re = /\.from\(\s*(['"`]user_notification_settings['"`]|([A-Za-z_$][\w$.]*))\s*\)\s*\.upsert\(/g;
  for (const m of text.matchAll(re)) {
    if (m[2]) {
      const id = m[2].split('.').pop()!;
      const bound = local.has(id) || new RegExp(`\\b${id}\\s*[:=]\\s*['"\`]${TABLE_NAME}['"\`]`).test(text);
      if (!bound) continue;
    }
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
    }
    out.push(text.slice(start, i - 1));
  }
  return out;
}

/** Lines that decide "the column is missing" from the error TEXT naming agencies_source. */
export function broadAgenciesSourceErrorMatches(raw: string): string[] {
  const NAME = 'agencies_source';
  const shapes = [
    new RegExp(`/[^/\\n]*${NAME}[^/\\n]*/[a-z]*\\s*\\.(test|exec)\\(`), // /agencies_source/.test(...)
    new RegExp(`\\.(match|search|matchAll)\\(\\s*/[^/\\n]*${NAME}`), // .match(/agencies_source/)
    new RegExp(`\\.(includes|indexOf|startsWith|endsWith|search|match)\\(\\s*['"\`][^'"\`]*${NAME}`), // .includes('agencies_source')
    new RegExp(`new\\s+RegExp\\(\\s*['"\`][^'"\`]*${NAME}`), // new RegExp('agencies_source')
  ];
  const code = stripComments(raw);
  // A file that names the column as a string can reach it through a variable:
  // `for (const col of ['psc_codes', 'agencies_source']) new RegExp(col).test(error.message)`.
  const namesColumnAsString = new RegExp(`['"\`]${NAME}['"\`]`).test(code);
  const indirected = (l: string): boolean => namesColumnAsString
    && /new\s+RegExp\(\s*(?!(['"`])[^'"`$]*\1\s*[,)])/.test(l);
  return code.split('\n')
    .filter((l) => !/\.select\(/.test(l) && (shapes.some((re) => re.test(l)) || indirected(l)))
    .map((l) => l.trim());
}

const allFiles = (): string[] => {
  const out: string[] = [];
  walk(ROOT, out);
  return out;
};

const readSrc = (f: string) => fs.readFileSync(f, 'utf8');

/** Resolve an import specifier from `from` to a repo file, or null (package / not found). */
function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const ext of ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts']) {
    const p = base + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

/** Repo modules this file imports (static or dynamic). */
function importsOf(f: string, raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const t = resolveImport(f, m[1] || m[2]);
    if (t) out.push(t);
  }
  return out;
}

const GUARD_FILE = 'src/lib/profile/agencies-write-guard.ts';
const AUTOMATIC_WRITER_CALL = /\bwriteAutomaticAgencies\s*\(/;

/** Writers and builders under `root` (the repo; a temp fixture tree in the detector tests). */
function scan(root: string = ROOT): { writers: string[]; builders: string[] } {
  const rel = (f: string) => path.relative(root, f).split(path.sep).join('/');
  const files: string[] = [];
  walk(root, files);
  const contents = new Map(files.map((f) => [f, readSrc(f)]));
  const aliases = tableAliasNames([...contents.values()]);
  const namesAgenciesViaImport = (f: string, raw: string) =>
    importsOf(f, raw).some((t) => contents.has(t) && namesAgenciesKey(contents.get(t)!));
  const writers = files.filter((f) => {
    const raw = contents.get(f)!;
    if (f.endsWith('.sql') || sqlWritesAgencies(raw)) return sqlWritesAgencies(raw); // SQL in a .sql file or a code string
    if (rel(f) !== GUARD_FILE && AUTOMATIC_WRITER_CALL.test(raw)) return true;
    return writesSettingsTable(raw, aliases) && (namesAgenciesKey(raw) || (hasBuiltPayload(raw) && namesAgenciesViaImport(f, raw)));
  });
  const builders = new Set<string>();
  for (const w of writers.filter((f) => !f.endsWith('.sql'))) {
    for (const target of importsOf(w, contents.get(w)!)) {
      if (writers.includes(target) || !contents.has(target)) continue;
      if (namesAgenciesKey(contents.get(target)!)) builders.add(rel(target));
    }
  }
  return { writers: writers.map(rel).sort(), builders: [...builders].sort() };
}

describe('user_notification_settings.agencies writers are all classified', () => {
  const { writers: found, builders } = scan();

  it('the scan sees a const table name, not only a literal (#3588 Neon P1)', () => {
    expect(writesSettingsTable("const TABLE = 'user_notification_settings';\nsb.from(TABLE).update({ agencies: x })")).toBe(true);
    expect(writesSettingsTable("sb.from('user_notification_settings')\n  .upsert({ agencies: x })")).toBe(true);
    expect(writesSettingsTable("const TABLE = 'other_table';\nsb.from(TABLE).update({ agencies: x })")).toBe(false);
    expect(found).toContain('src/lib/profile/workspace-member-seed.ts');
    expect(found).toContain('src/lib/profile/search-capture-agencies.ts');
    expect(found).toContain('src/lib/profile/agencies-write-guard.ts');
    expect(found).toContain('src/lib/supabase/unified-notifications-schema.sql');
  });

  it('every writer is classified — a new one must decide agencies_source', () => {
    expect(found.filter((f) => !(f in WRITERS))).toEqual([]);
  });

  it('every classified writer is still found by the scan (the scan cannot silently miss one)', () => {
    expect(Object.keys(WRITERS).filter((f) => !found.includes(f))).toEqual([]);
  });

  it('every payload builder a writer imports is classified, and still imported', () => {
    expect(builders.filter((f) => !(f in BUILDERS))).toEqual([]);
    expect(Object.keys(BUILDERS).filter((f) => !builders.includes(f))).toEqual([]);
  });

  it('every records_provenance writer or builder handles agencies_source', () => {
    const missing = [...Object.entries(WRITERS), ...Object.entries(BUILDERS)]
      .filter(([, c]) => c === 'records_provenance')
      .map(([f]) => f)
      .filter((f) => !fs.readFileSync(path.join(ROOT, f), 'utf8').includes('agencies_source'));
    expect(missing).toEqual([]);
  });

  it('new_row_null_source writers never update, and never upsert over an existing row', () => {
    const offenders = Object.entries(WRITERS)
      .filter(([, c]) => c === 'new_row_null_source')
      .map(([f]) => f)
      .filter((f) => {
        const flat = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\s+/g, ' ');
        const upserts = (flat.match(/\.from\(\s*['"]user_notification_settings['"]\s*\)\s*\.upsert\(/g) || []).length;
        const safeUpserts = (flat.match(/ignoreDuplicates:\s*true/g) || []).length;
        return /\.from\(\s*['"]user_notification_settings['"]\s*\)\s*\.update\(/.test(flat) || safeUpserts < upserts;
      });
    expect(offenders).toEqual([]);
  });

  it('clears_only writers never write a non-empty list', () => {
    const offenders = Object.entries(WRITERS)
      .filter(([, c]) => c === 'clears_only')
      .flatMap(([f]) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')
        .filter((l) => /(^|[\s{,(])agencies\s*:\s*[^;\s]/.test(l) && !TYPE_DECL.test(l)
          && !/agencies\s*:\s*\[\s*\]/.test(l) && !/agencies\s*:\s*defaultProfile\.agencies/.test(l)
          && !/^\s*(\/\/|\*)/.test(l))
        .map((l) => `${f}: ${l.trim()}`));
    expect(offenders).toEqual([]);
  });

  it('no file anywhere matches an error on the column NAME (the guard drops only via isMissingAgenciesSourceColumn)', () => {
    // #3596 Reviewer B P2: `/agencies_source/.test(error.message)` or `.includes('agencies_source')`
    // treats a permission error, a check constraint or a stale schema cache as "column missing"
    // and retries without provenance / without the guard. Every file in the repo is scanned
    // (src/, scripts/, ...); only agencies-write-guard.ts may inspect the message.
    const offenders = allFiles()
      .filter((f) => !f.endsWith('.sql') && rel(f) !== GUARD_FILE)
      .flatMap((f) => broadAgenciesSourceErrorMatches(readSrc(f)).map((l) => `${rel(f)}: ${l}`));
    expect(offenders).toEqual([]);
  });

  it('the broad-match detector catches every shape (and not the sanctioned helper)', () => {
    for (const bad of [
      "if (error && /agencies_source/.test(error.message || '')) {",
      "if (error.message.includes('agencies_source')) {",
      'if (err?.message?.includes("agencies_source")) retry();',
      "if (String(e.message).indexOf(`agencies_source`) >= 0) {",
      "const missing = /agencies_source|does not exist/i.test(msg);",
      "if (/does not exist|agencies_source/.test(error.message)) {",
      "const m = error.message.match(/agencies_source/);",
      "const hit = error.message.search(/agencies_source/) !== -1;",
      "if (new RegExp('agencies_source').test(error.message)) {",
      "if (error.message.toLowerCase().includes('agencies_source')) {",
      "if (/agencies_source/i.exec(error.message)) {",
    ]) {
      expect(broadAgenciesSourceErrorMatches(bad), bad).not.toEqual([]);
    }
    // Variable-indirected: the column name is a string elsewhere in the file (#3596 Reviewer B P2).
    for (const bad of [
      "for (const col of ['psc_codes', 'agencies_source'] as const) {\n  if (updateError && new RegExp(col).test(updateError.message || '')) {\n  }\n}",
      "const cols = ['agencies_source'];\nconst re = new RegExp(`${cols[0]}`);\nif (re.test(e.message)) {}",
      "const NAME = \"agencies_source\";\nif (new RegExp(NAME, 'i').test(error.message)) {}",
    ]) {
      expect(broadAgenciesSourceErrorMatches(bad), bad).not.toEqual([]);
    }
    expect(broadAgenciesSourceErrorMatches("const re = new RegExp(col);\nreturn re.test(x);"), 'no column string in the file').toEqual([]);
    for (const fine of [
      'if (isMissingAgenciesSourceColumn(error)) {',
      "const { agencies_source: _drop, ...rest } = payload;",
      "if ('agencies_source' in writePayload) {",
      "// /agencies_source/.test(error.message) is the old broad match",
      ".select('naics_codes,agencies,agencies_source,keywords')",
    ]) {
      expect(broadAgenciesSourceErrorMatches(fine), fine).toEqual([]);
    }
  });

  it('records_provenance files upsert the table only with ignoreDuplicates, or are listed as a customer write', () => {
    // An upsert over an existing row overwrites agencies/naics/keywords. In a records_provenance
    // file it must either never replace an existing row (ignoreDuplicates: true) or be a
    // deliberate customer write listed in CUSTOMER_UPSERTS (#3596 Reviewer B P2).
    const aliases = tableAliasNames(allFiles().map(readSrc));
    const replacingCount = (f: string) => settingsUpserts(readSrc(path.join(ROOT, f)), aliases).filter(isReplacingUpsert).length;
    const provenanceFiles = Object.entries(WRITERS)
      .filter(([, c]) => c === 'records_provenance')
      .map(([f]) => f)
      .filter((f) => !f.endsWith('.sql'));
    const unguarded = provenanceFiles
      .filter((f) => !(f in CUSTOMER_UPSERTS))
      .filter((f) => replacingCount(f) > 0);
    expect(unguarded).toEqual([]);
    // ...and the allowance is an exact count: more OR fewer replacing upserts than pinned fails.
    const drifted = Object.entries(CUSTOMER_UPSERTS)
      .map(([f, { replacing }]) => ({ f, replacing, measured: replacingCount(f) }))
      .filter((r) => r.measured !== r.replacing);
    expect(drifted).toEqual([]);
  });

  it('removing ignoreDuplicates from a get-or-create upsert is counted as a replacing upsert', () => {
    const getOrCreate = "await sb.from('user_notification_settings').upsert({ user_email: e }, { onConflict: 'user_email', ignoreDuplicates: true })";
    const regressed = getOrCreate.replace(', ignoreDuplicates: true', '');
    expect(settingsUpserts(getOrCreate).filter(isReplacingUpsert)).toHaveLength(0);
    expect(settingsUpserts(regressed).filter(isReplacingUpsert)).toHaveLength(1);
  });
});

/**
 * READERS of the search-derived agencies in aggregated_profile. Before #3588, several
 * briefing readers preferred `aggregated?.agencies || row.agencies`, so a customer who
 * confirmed HHS and once searched DoD got DoD as their briefing's target agencies.
 * Every reader is classified: 'confirmed_aware' resolves through profileTargetAgencies /
 * shouldEnforceAgencyFilter; 'exempt' does not use the list as targeting (reason given).
 */
const AGG = String.raw`(?:aggregated|Aggregated|aggregated_profile|aggregatedProfile)`;
const AGGREGATED_AGENCIES_READ = new RegExp(String.raw`${AGG}\??\.agencies\b`);

/**
 * The file reads agencies out of aggregated_profile: `x.aggregated_profile.agencies`, a
 * bracket read (`aggregated_profile['agencies']`), a cast (`(row.aggregated_profile as T).agencies`),
 * a destructure (`const { agencies } = row.aggregated_profile`, `{ aggregated_profile: { agencies } }`)
 * or any of those through an alias (`const ap = row.aggregated_profile; ap.agencies`).
 */
export function readsAggregatedAgencies(raw: string): boolean {
  const t = stripComments(raw);
  const direct = [
    AGGREGATED_AGENCIES_READ,
    new RegExp(String.raw`${AGG}\w*\)?\??\.?\[\s*['"\x60]agencies['"\x60]\s*\]`),
    new RegExp(String.raw`aggregated(?:_profile|Profile)\b[^;\n]*\)\s*\??\.agencies\b`),
    /\{[^}]*\bagencies\b[^}]*\}\s*=\s*[^;]*aggregated/,
    /aggregated(?:_profile|Profile)\s*:\s*\{[^}]*\bagencies\b/,
  ];
  if (direct.some((re) => re.test(t))) return true;
  for (const m of t.matchAll(/(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*[^;\n]*aggregated(?:_profile|Profile)\b/g)) {
    const alias = m[1];
    const viaAlias = [
      new RegExp(String.raw`\b${alias}\??\.agencies\b`),
      new RegExp(String.raw`\b${alias}\??\.?\[\s*['"\x60]agencies['"\x60]\s*\]`),
      new RegExp(String.raw`\{[^}]*\bagencies\b[^}]*\}\s*=\s*${alias}\b`),
    ];
    if (viaAlias.some((re) => re.test(t))) return true;
  }
  return false;
}

const READERS: Record<string, 'confirmed_aware' | 'exempt'> = {
  'src/lib/briefings/delivery/rollout.ts': 'confirmed_aware',
  'src/lib/briefings/delivery/generator.ts': 'confirmed_aware', // buildUserProfile; confirmed list overrides it
  'src/app/api/cron/web-intelligence/route.ts': 'confirmed_aware',
  'src/lib/profile/search-capture-agencies.ts': 'confirmed_aware', // writes signal only for confirmed rows
  'src/app/api/cron/aggregate-profiles/route.ts': 'confirmed_aware', // the writer of the signal
  'src/lib/profile/agencies-provenance.ts': 'confirmed_aware', // profileTargetAgencies: the resolver every reader goes through
  'src/app/api/admin/send-naics-reminder/route.ts': 'exempt', // "has any profile data" check only
  'src/app/api/admin/test-market-intel-pipeline/route.ts': 'exempt', // "has any profile data" check only
  'src/components/app/panels/MarketResearchPanel.tsx': 'exempt', // editable research prefill, never a filter or a send
};

/**
 * Files that name aggregated_profile and mention agencies but are not precise readers above.
 * A helper that takes the profile as a parameter (`pick(row.aggregated_profile)` then
 * `profile.agencies`) hides the read from any pattern, so every such file is listed here with
 * what it does with aggregated_profile (#3596 Reviewer B P2, helper-parameter shape).
 */
const OTHER_AGGREGATED_USERS: Record<string, string> = {
  'scripts/promote-legacy-agencies-source.ts': 'reads only agency_list_decision.keep_others (never promotes over an answer)',
  'scripts/repro-paid-surfaces.ts': 'alert mode only',
  'src/app/api/admin/debug-profile/route.ts': 'admin diagnostic view',
  'src/app/api/alerts/preferences/route.ts': 'priorities + alert mode',
  'src/app/api/alerts/save-profile/route.ts': 'priorities + alert mode',
  'src/app/api/app/profile/route.ts': 'priorities + alert mode',
  'src/app/api/app/targeting-status/route.ts': 'remembered answers; asks about the stored list',
  'src/lib/profile/agency-confirmation.ts': 'remembered answer; asks about the stored list',
  'src/app/api/app/workspace/route.ts': 'returns the row to the settings UI / research prefill',
  'src/app/api/cron/daily-alerts/route.ts': 'priorities + alert mode',
  'src/app/api/search-capture/route.ts': 'agencies go through captureSearchedAgency',
  'src/components/app/panels/UnifiedSettingsPanel.tsx': 'priorities + alert mode',
  'src/lib/access-codes.ts': 'writes a default aggregated_profile',
  'src/lib/profile/agencies-legacy-provenance.ts': 'reads only agency_list_decision.keep_others (never promotes over an answer)',
  'src/lib/briefings/chat/engine.ts': 'context.agencies = the stored list',
  'src/lib/briefings/delivery/ai-briefing-generator.ts': 'resolves agencies through profileTargetAgencies',
  'src/lib/briefings/delivery/weekly-briefing-generator.ts': 'resolves agencies through profileTargetAgencies',
};

describe('aggregated_profile.agencies readers are all classified', () => {
  // The whole repo, not just src/: a script that reads the signal is a reader too (#3596 Reviewer B P2).
  const readers = allFiles()
    .filter((f) => !f.endsWith('.sql') && readsAggregatedAgencies(readSrc(f)))
    .map(rel)
    .sort();

  it('every other file naming aggregated_profile and agencies is listed, so a helper-parameter read cannot hide', () => {
    const broad = allFiles()
      .filter((f) => !f.endsWith('.sql'))
      .filter((f) => { const t = stripComments(readSrc(f)); return /aggregated_profile|aggregatedProfile/.test(t) && /\bagencies\b/.test(t); })
      .map(rel)
      .filter((f) => !(f in READERS))
      .sort();
    expect(broad.filter((f) => !(f in OTHER_AGGREGATED_USERS))).toEqual([]);
    expect(Object.keys(OTHER_AGGREGATED_USERS).filter((f) => !broad.includes(f))).toEqual([]);
  });

  it('every reader is classified, and every classified reader still reads it', () => {
    expect(readers.filter((f) => !(f in READERS))).toEqual([]);
    expect(Object.keys(READERS).filter((f) => !readers.includes(f))).toEqual([]);
  });

  it('confirmed_aware readers decide by provenance', () => {
    const bad = Object.entries(READERS)
      .filter(([, c]) => c === 'confirmed_aware')
      .map(([f]) => f)
      .filter((f) => !/profileTargetAgencies|shouldEnforceAgencyFilter|user_confirmed/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(bad).toEqual([]);
  });

  it('the briefing generators resolve agencies through profileTargetAgencies', () => {
    for (const f of [
      'src/lib/briefings/delivery/ai-briefing-generator.ts',
      'src/lib/briefings/delivery/weekly-briefing-generator.ts',
      'src/lib/briefings/delivery/generator.ts',
    ]) {
      const raw = fs.readFileSync(path.join(ROOT, f), 'utf8');
      expect(raw, f).toContain('profileTargetAgencies(');
      expect(raw, f).toContain('readSettingsWithAgenciesSource(');
    }
  });
});

/**
 * The detectors themselves: each bypass shape named in #3596 Reviewer B P2 is a fixture that
 * must be SEEN. A scan that misses one of these is how #3506 / #3588 shipped writers nobody
 * had classified.
 */
describe('inventory detectors see every bypass shape', () => {
  const importedConst = new Set(['SETTINGS_TABLE']);

  it('writers: imported table const, aliased import, variable-held query, write + select on one line', () => {
    const cases: Array<[string, string, boolean]> = [
      ['imported const', "import { SETTINGS_TABLE } from './tables';\nawait sb.from(SETTINGS_TABLE).update({ agencies: x }).eq('user_email', e);", true],
      ['aliased import', "import { SETTINGS_TABLE as T } from './tables';\nawait sb.from(T).upsert({ agencies: x });", true],
      ['namespace member', "await sb.from(tables.SETTINGS_TABLE).insert({ agencies: x });", true],
      ['variable-held query', "const q = sb.from('user_notification_settings');\nawait q.update({ agencies: x }).eq('user_email', e);", true],
      ['variable-held imported const', "const q = sb.from(SETTINGS_TABLE);\nawait q.upsert({ agencies: x });", true],
      ['comment between from and write', "sb.from('user_notification_settings')\n  // truncation-ok\n  .update({ agencies: x })", true],
      ['unrelated imported name', "await sb.from(OTHER_TABLE).update({ agencies: x });", false],
      ['a read held in a variable but nothing writes', "const q = sb.from('user_notification_settings');\nconst { data } = await q.select('agencies');", false],
      ['a read chain', "sb.from('user_notification_settings')\n  // c\n  .select('agencies')", false],
    ];
    for (const [name, src, expected] of cases) {
      expect(writesSettingsTable(src, importedConst), name).toBe(expected);
    }
  });

  it('agencies key: a write and a select on one line is still a write', () => {
    expect(namesAgenciesKey("await sb.from(T).update({ agencies: x }).select('agencies')")).toBe(true);
    expect(namesAgenciesKey("await sb.from(T).upsert({ agencies }).select()")).toBe(true);
    expect(namesAgenciesKey("await sb.from(T).update({ [col]: 'agencies' }).select('*')")).toBe(true);
    expect(namesAgenciesKey("const { data } = await sb.from(T).select('agencies, agencies_source')")).toBe(false);
    expect(namesAgenciesKey("  .select('naics_codes,agencies,agencies_source,keywords')")).toBe(false);
  });

  it('helper-built payload: a writer that names no agencies key but spreads an imported builder', () => {
    expect(hasBuiltPayload("await sb.from(T).update(buildPatch(input)).eq('user_email', e)")).toBe(true);
    expect(hasBuiltPayload("await sb.from(T).update(patch).eq('user_email', e)")).toBe(true);
    expect(hasBuiltPayload("await sb.from(T).insert({ user_email: e, ...seed })")).toBe(true);
    expect(hasBuiltPayload("await sb.from(T).update({ keywords: next }).eq('user_email', e)")).toBe(false);
  });

  it('raw SQL in a code string is a writer, not only in a .sql file (#3596 Neon P2)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agencies-inventory-'));
    try {
      fs.writeFileSync(path.join(dir, 'raw-sql.ts'), 'export const q = (x: string) => `UPDATE user_notification_settings SET agencies = ${x}`;\n');
      fs.writeFileSync(path.join(dir, 'other-sql.ts'), 'export const q = `UPDATE user_notification_settings SET keywords = $1`;\n');
      expect(scan(dir).writers).toEqual(['raw-sql.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(sqlWritesAgencies('const q = (x: string) => `UPDATE user_notification_settings SET agencies = \'${x}\'`;')).toBe(true);
    expect(sqlWritesAgencies("await pg.query('INSERT INTO public.user_notification_settings (user_email, agencies) VALUES ($1, $2);', v)")).toBe(true);
    expect(sqlWritesAgencies('const q = `UPDATE user_notification_settings SET keywords = $1`;')).toBe(false);
  });

  it('writeAutomaticAgencies callers are writers (scripts included)', () => {
    expect(AUTOMATIC_WRITER_CALL.test("const out = await writeAutomaticAgencies(sb, row.user_email, { agencies });")).toBe(true);
    expect(AUTOMATIC_WRITER_CALL.test("import { writeAutomaticAgencies } from '../src/lib/profile/agencies-write-guard';")).toBe(false);
  });

  it('upserts: found by literal or imported const, with ignoreDuplicates visible in the call', () => {
    const ups = settingsUpserts("await sb.from(SETTINGS_TABLE).upsert({ agencies: x }, { onConflict: 'user_email' });", importedConst);
    expect(ups).toHaveLength(1);
    expect(/ignoreDuplicates:\s*true/.test(ups[0])).toBe(false);
    const safe = settingsUpserts("await sb.from('user_notification_settings').upsert({ user_email: e }, { onConflict: 'user_email', ignoreDuplicates: true }).select()");
    expect(safe).toHaveLength(1);
    expect(/ignoreDuplicates:\s*true/.test(safe[0])).toBe(true);
    expect(settingsUpserts("await sb.from('user_business_profiles').upsert({ agencies: x })")).toEqual([]);
  });

  it('readers: alias, destructure, bracket and cast reads of aggregated_profile.agencies, not only a dotted read', () => {
    const reads = [
      "const a = row.aggregated_profile?.agencies;",
      "const a = row.aggregated_profile['agencies'];",
      'const a = row.aggregated_profile["agencies"];',
      "const { agencies } = row.aggregated_profile;",
      "const { agencies: inferred } = row.aggregated_profile as Record<string, string[]>;",
      "const { aggregated_profile: { agencies } } = row;",
      "const ap = row.aggregated_profile;\nconst a = ap.agencies;",
      "const ap = (row.aggregated_profile ?? {}) as Agg;\nconst a = ap?.agencies;",
      "const agg = row.aggregated_profile;\nconst a = agg['agencies'];",
      "const agg = row.aggregated_profile;\nconst { agencies } = agg;",
      "const a = (row.aggregated_profile as Agg).agencies;",
    ];
    for (const src of reads) expect(readsAggregatedAgencies(src), src).toBe(true);
    const notReads = [
      "const n = row.aggregated_profile?.naics_codes;",
      "// row.aggregated_profile.agencies is the old read",
      "const ap = row.aggregated_profile;\nconst n = ap.keywords;",
      "const { naics_codes } = row.aggregated_profile;",
      "const a = row.agencies;",
    ];
    for (const src of notReads) expect(readsAggregatedAgencies(src), src).toBe(false);
  });
});
