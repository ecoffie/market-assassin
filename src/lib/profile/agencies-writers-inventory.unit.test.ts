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
 */
import fs from 'node:fs';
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
  'src/app/api/cron/aggregate-profiles/route.ts': 'records_provenance',
  'src/lib/smart-profile/service.ts': 'records_provenance',
  'src/lib/profile/agencies-write-guard.ts': 'records_provenance', // writeAutomaticAgencies: the guarded write
  'src/lib/profile/workspace-member-seed.ts': 'records_provenance',
  'src/lib/profile/search-capture-agencies.ts': 'records_provenance',
  'src/app/api/search-capture/route.ts': 'no_agencies_write', // agencies column → captureSearchedAgency
  'scripts/set-agencies-source.ts': 'records_provenance',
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
};

/** Modules a writer imports that mention an agencies key: a payload spread into the write must decide provenance. */
const BUILDERS: Record<string, 'records_provenance' | 'unrelated'> = {
  'src/lib/alerts/save-profile-patch.ts': 'records_provenance',
  'src/lib/profile/agencies-provenance.ts': 'records_provenance',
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
const SQL_WRITE = /(UPDATE\s+(public\.)?user_notification_settings\b|INSERT\s+INTO\s+(public\.)?user_notification_settings\b)[\s\S]*?;/gi;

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

/** A code line that names an agencies key (not a type, a comment or a select list). */
function namesAgenciesKey(raw: string): boolean {
  return raw.split('\n').some((l) => AGENCIES_KEY.test(l) && !TYPE_DECL.test(l)
    && !/^\s*(\/\/|\*)/.test(l) && !/\.select\(/.test(l));
}

/** `.from('user_notification_settings').update|upsert|insert(`, also via a const bound to that name. */
export function writesSettingsTable(raw: string): boolean {
  const flat = raw.replace(/\s+/g, ' ');
  const re = /\.from\(\s*(['"`]user_notification_settings['"`]|([A-Za-z_$][\w$.]*))\s*\)\s*\.(update|upsert|insert)\(/g;
  for (const m of flat.matchAll(re)) {
    if (!m[2]) return true;
    const id = m[2].split('.').pop()!;
    if (new RegExp(`\\b${id}\\s*[:=]\\s*['"\`]user_notification_settings['"\`]`).test(raw)) return true;
  }
  return false;
}

function sqlWritesAgencies(raw: string): boolean {
  const noComments = raw.replace(/--.*$/gm, '');
  return [...noComments.matchAll(SQL_WRITE)].some((m) => /\bagencies\b/i.test(m[0]));
}

function scan(): { writers: string[]; builders: string[] } {
  const files: string[] = [];
  walk(ROOT, files);
  const writers = files.filter((f) => {
    const raw = fs.readFileSync(f, 'utf8');
    return f.endsWith('.sql') ? sqlWritesAgencies(raw) : writesSettingsTable(raw) && namesAgenciesKey(raw);
  });
  const resolve = (from: string, spec: string): string | null => {
    let base: string;
    if (spec.startsWith('@/')) base = path.join(ROOT, 'src', spec.slice(2));
    else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
    else return null;
    for (const ext of ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts']) {
      const p = base + ext;
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
    return null;
  };
  const builders = new Set<string>();
  for (const w of writers.filter((f) => !f.endsWith('.sql'))) {
    const raw = fs.readFileSync(w, 'utf8');
    for (const m of raw.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = resolve(w, m[1] || m[2]);
      if (!target || writers.includes(target)) continue;
      if (namesAgenciesKey(fs.readFileSync(target, 'utf8'))) builders.add(rel(target));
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

  it('no automatic writer retries without the confirmed-list guard on a broad error match', () => {
    // The guard may be dropped only via isMissingAgenciesSourceColumn after a READ proved the
    // column missing (agencies-write-guard.ts). A bare /agencies_source/ test followed by an
    // unfiltered agencies write is the #3588 Neon P1 pattern.
    const guarded = ['src/lib/profile/workspace-member-seed.ts', 'src/lib/profile/search-capture-agencies.ts',
      'src/app/api/cron/aggregate-profiles/route.ts', 'src/lib/profile/agencies-write-guard.ts'];
    const offenders = guarded.filter((f) => /\/agencies_source\/\.test\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});

/**
 * READERS of the search-derived agencies in aggregated_profile. Before #3588, several
 * briefing readers preferred `aggregated?.agencies || row.agencies`, so a customer who
 * confirmed HHS and once searched DoD got DoD as their briefing's target agencies.
 * Every reader is classified: 'confirmed_aware' resolves through profileTargetAgencies /
 * shouldEnforceAgencyFilter; 'exempt' does not use the list as targeting (reason given).
 */
const AGGREGATED_AGENCIES_READ = /(aggregated|Aggregated|aggregated_profile|aggregatedProfile)\??\.agencies\b|aggregated_profile\?*\.agencies/;
const READERS: Record<string, 'confirmed_aware' | 'exempt'> = {
  'src/lib/briefings/delivery/rollout.ts': 'confirmed_aware',
  'src/lib/briefings/delivery/generator.ts': 'confirmed_aware', // buildUserProfile; confirmed list overrides it
  'src/app/api/cron/web-intelligence/route.ts': 'confirmed_aware',
  'src/lib/profile/search-capture-agencies.ts': 'confirmed_aware', // writes signal only for confirmed rows
  'src/app/api/cron/aggregate-profiles/route.ts': 'confirmed_aware', // the writer of the signal
  'src/app/api/admin/send-naics-reminder/route.ts': 'exempt', // "has any profile data" check only
  'src/app/api/admin/test-market-intel-pipeline/route.ts': 'exempt', // "has any profile data" check only
  'src/components/app/panels/MarketResearchPanel.tsx': 'exempt', // editable research prefill, never a filter or a send
};

describe('aggregated_profile.agencies readers are all classified', () => {
  const files: string[] = [];
  walk(path.join(ROOT, 'src'), files);
  const readers = files
    .filter((f) => !f.endsWith('.sql') && fs.readFileSync(f, 'utf8').split('\n')
      .some((l) => AGGREGATED_AGENCIES_READ.test(l) && !/^\s*(\/\/|\*)/.test(l)))
    .map(rel)
    .sort();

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
