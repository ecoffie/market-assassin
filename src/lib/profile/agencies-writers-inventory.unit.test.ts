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
 * Rule: a new file (in src/ or scripts/) that writes this table and names `agencies` —
 * as a key, a shorthand `{ agencies }`, or a string used as a computed key
 * (`[column]` where column = 'agencies') — fails this test until it is classified below.
 * A file that writes a non-empty list must decide provenance.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

type WriterClass =
  | 'records_provenance' // writes a non-empty list and sets/keeps agencies_source deliberately
  | 'clears_only' // only ever writes agencies: [] (empty = no filter)
  | 'new_row_null_source' // inserts a missing row; NULL source = not enforced
  | 'no_agencies_write' // matched by the scan, but its table write has no agencies key
  | 'delegates'; // writes agencies only through a records_provenance helper (see DELEGATES)

/** File → the provenance helper module it must import for its agencies write. */
const DELEGATES: Record<string, string> = {
  'src/app/api/app/workspace/route.ts': '@/lib/profile/workspace-member-seed',
  'src/app/api/search-capture/route.ts': '@/lib/profile/search-capture-agencies',
};

const WRITERS: Record<string, WriterClass> = {
  'src/app/api/alerts/preferences/route.ts': 'records_provenance',
  'src/app/api/alerts/save-profile/route.ts': 'records_provenance',
  'src/app/api/app/profile/route.ts': 'records_provenance',
  'src/app/api/app/workspace/route.ts': 'delegates',
  'src/app/api/cron/aggregate-profiles/route.ts': 'records_provenance',
  'src/lib/smart-profile/service.ts': 'records_provenance',
  'src/lib/profile/workspace-member-seed.ts': 'records_provenance',
  'src/lib/profile/search-capture-agencies.ts': 'records_provenance',
  'src/app/api/search-capture/route.ts': 'delegates', // agencies column → captureSearchedAgency
  'scripts/backfill-agencies-from-naics.mjs': 'records_provenance',
  'scripts/set-agencies-source.ts': 'records_provenance',
  'scripts/reset-mindy-user-activity.ts': 'clears_only',
  'src/app/api/admin/backfill-alerts/route.ts': 'clears_only',
  'src/app/api/admin/reset-to-new-user/route.ts': 'clears_only',
  'src/app/api/cron/bootcamp-rollout/route.ts': 'clears_only',
  'src/lib/access-codes.ts': 'clears_only',
  'src/app/api/admin/test-briefing/route.ts': 'new_row_null_source',
  'src/lib/mindy/coach-provision.ts': 'no_agencies_write',
  'src/app/api/sample-opportunities/route.ts': 'no_agencies_write', // seeds naics/keywords only
  'src/lib/onboarding/ensure-notification-settings.ts': 'no_agencies_write', // reads agencies only
  'scripts/audit-persist-expansion.mjs': 'no_agencies_write', // a detector; the write is a self-test string
  'scripts/briefings-activation-campaign.js': 'no_agencies_write', // reads agencies from another table
};

const ROOT = process.cwd();
const WRITE = /\.from\(\s*['"]user_notification_settings['"]\s*\)\s*\.(update|upsert|insert)\(/;
// key `agencies:`, shorthand `{ agencies }`, property assignment, a quoted 'agencies'
// (computed keys such as `{ [column]: ... }` with column = 'agencies'), or provenance.
const AGENCIES_KEY = /(^|[\s{,(])agencies\s*[:,}]|['"]agencies['"]|\.agencies\s*=[^=]|agencies_source/;
const TYPE_DECL = /agencies\??\s*:\s*(string|unknown|Array|number|boolean|readonly|\{|Set|Record)/;

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|mjs|js|cjs)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) out.push(p);
  }
}

function agencyWriters(): string[] {
  const files: string[] = [];
  walk(path.join(ROOT, 'src'), files);
  walk(path.join(ROOT, 'scripts'), files);
  return files
    .filter((f) => {
      const raw = fs.readFileSync(f, 'utf8');
      if (!WRITE.test(raw.replace(/\s+/g, ' '))) return false;
      return raw.split('\n').some((l) => AGENCIES_KEY.test(l) && !TYPE_DECL.test(l) && !/^\s*(\/\/|\*)/.test(l));
    })
    .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
    .sort();
}

describe('user_notification_settings.agencies writers are all classified', () => {
  const found = agencyWriters();

  it('finds the known writers (the scan itself works)', () => {
    expect(found).toContain('src/app/api/app/profile/route.ts');
    expect(found).toContain('src/app/api/cron/aggregate-profiles/route.ts');
    // computed key ({ [column]: ... }) and an operational script — both missed by the first scan
    expect(found).toContain('src/app/api/search-capture/route.ts');
    expect(found).toContain('scripts/backfill-agencies-from-naics.mjs');
  });

  it('every writer is classified — a new one must decide agencies_source', () => {
    const unclassified = found.filter((f) => !(f in WRITERS));
    expect(unclassified).toEqual([]);
  });

  it('every records_provenance writer handles agencies_source', () => {
    const missing = Object.entries(WRITERS)
      .filter(([, c]) => c === 'records_provenance')
      .map(([f]) => f)
      .filter((f) => !fs.readFileSync(path.join(ROOT, f), 'utf8').includes('agencies_source'));
    expect(missing).toEqual([]);
  });

  it('every delegating writer imports its provenance helper, which is itself classified', () => {
    const bad = Object.entries(WRITERS)
      .filter(([, c]) => c === 'delegates')
      .map(([f]) => f)
      .filter((f) => {
        const mod = DELEGATES[f];
        if (!mod) return true;
        const target = `src/${mod.replace('@/', '')}.ts`;
        return !fs.readFileSync(path.join(ROOT, f), 'utf8').includes(`'${mod}'`) || WRITERS[target] !== 'records_provenance';
      });
    expect(bad).toEqual([]);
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

  it('no stale entries: every classified file still exists', () => {
    const gone = Object.keys(WRITERS).filter((f) => !fs.existsSync(path.join(ROOT, f)));
    expect(gone).toEqual([]);
  });
});
