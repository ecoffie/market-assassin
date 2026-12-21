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
 * Rule: a new file that writes this table with an `agencies` key fails this test until
 * it is classified below. A file that writes a non-empty list must decide provenance.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

type WriterClass =
  | 'records_provenance' // writes a non-empty list and sets/keeps agencies_source deliberately
  | 'clears_only' // only ever writes agencies: [] (empty = no filter)
  | 'new_row_null_source' // inserts a missing row; NULL source = not enforced
  | 'no_agencies_write'; // matched by the scan, but its table write has no agencies key

const WRITERS: Record<string, WriterClass> = {
  'src/app/api/alerts/preferences/route.ts': 'records_provenance',
  'src/app/api/alerts/save-profile/route.ts': 'records_provenance',
  'src/app/api/app/profile/route.ts': 'records_provenance',
  'src/app/api/app/workspace/route.ts': 'records_provenance',
  'src/app/api/cron/aggregate-profiles/route.ts': 'records_provenance',
  'src/lib/smart-profile/service.ts': 'records_provenance',
  'src/app/api/admin/backfill-alerts/route.ts': 'clears_only',
  'src/app/api/admin/reset-to-new-user/route.ts': 'clears_only',
  'src/app/api/cron/bootcamp-rollout/route.ts': 'clears_only',
  'src/lib/access-codes.ts': 'clears_only',
  'src/app/api/admin/test-briefing/route.ts': 'new_row_null_source',
  'src/lib/mindy/coach-provision.ts': 'no_agencies_write',
};

const ROOT = process.cwd();
const WRITE = /\.from\(\s*['"]user_notification_settings['"]\s*\)\s*\.(update|upsert|insert)\(/;
const AGENCIES_KEY = /(^|[\s{,(])agencies\s*:\s*[^;\s]|\.agencies\s*=[^=]|agencies_source/;
const TYPE_DECL = /agencies\??\s*:\s*(string|unknown|Array|number|boolean|readonly|\{|Set|Record)/;

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) out.push(p);
  }
}

function agencyWriters(): string[] {
  const files: string[] = [];
  walk(path.join(ROOT, 'src'), files);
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
