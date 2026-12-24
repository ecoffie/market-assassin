import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AWARD_TERMS_COLUMNS, AWARDS_LEGACY_COLUMNS, COMPETITION_COLUMNS, IDV_IDENTITY_COLUMNS } from './awards-schema';
import { AwardsSchemaUnreadableError, resolveOptionalColumnGroups } from './schema-read';

const cols = (list: ReadonlyArray<{ target: string; type: string }>) => list.map((c) => ({ name: c.target, dataType: c.type }));
const legacy = cols(AWARDS_LEGACY_COLUMNS);
const idv = cols(IDV_IDENTITY_COLUMNS);
const comp = cols(COMPETITION_COLUMNS);
const terms = cols(AWARD_TERMS_COLUMNS);

// The error a read-only key with table-level dataViewer on `awards` gets (measured 2026-12-13).
const DENIED = Object.assign(
  new Error('Access Denied: Table market-assasin:usaspending.INFORMATION_SCHEMA.COLUMNS: User does not have permission to query table'),
  { code: 403 },
);

describe('awards schema read fails closed (1c: no silent legacy MERGE)', () => {
  it('a failed schema read refuses instead of falling back to the 41-column MERGE', () => {
    expect(() => resolveOptionalColumnGroups({ ok: false, error: DENIED })).toThrow(AwardsSchemaUnreadableError);
    expect(() => resolveOptionalColumnGroups({ ok: false, error: DENIED })).toThrow(/UNREADABLE .*Access Denied.*Nothing was downloaded or written/);
  });

  it('an empty schema read refuses too', () => {
    expect(() => resolveOptionalColumnGroups({ ok: true, columns: [] })).toThrow(/no columns/);
  });

  it('keeps the cause for the log', () => {
    try { resolveOptionalColumnGroups({ ok: false, error: DENIED }); } catch (e) {
      expect((e as Error).cause).toBe(DENIED);
    }
  });

  it('a readable schema decides as before: both groups present, IDV only, or genuinely legacy', () => {
    expect(resolveOptionalColumnGroups({ ok: true, columns: [...legacy, ...idv, ...comp] })).toEqual({ idv: true, competition: true, awardTerms: false });
    expect(resolveOptionalColumnGroups({ ok: true, columns: [...legacy, ...idv] })).toEqual({ idv: true, competition: false, awardTerms: false });
    expect(resolveOptionalColumnGroups({ ok: true, columns: legacy })).toEqual({ idv: false, competition: false, awardTerms: false });
    expect(resolveOptionalColumnGroups({ ok: true, columns: [...legacy, ...idv, ...comp, ...terms] })).toEqual({ idv: true, competition: true, awardTerms: true });
  });

  it('a partial IDV DDL still refuses', () => {
    expect(() => resolveOptionalColumnGroups({ ok: true, columns: [...legacy, ...idv.slice(0, 3)] })).toThrow(/PARTIAL/);
  });
});

describe('wiring: the ingest uses the fail-closed decision', () => {
  const ingest = readFileSync(resolve(process.cwd(), 'scripts/ingest-usaspending-awards.ts'), 'utf8');
  const fn = ingest.slice(ingest.indexOf('async function optionalColumnGroupsPresent'), ingest.indexOf('async function main()'));

  it('routes every schema-read outcome through resolveOptionalColumnGroups', () => {
    expect(fn).toMatch(/return resolveOptionalColumnGroups\(read\)/);
    expect(fn).toMatch(/read = \{ ok: false, error \}/);
  });

  it('has no fallback that returns "no optional columns" on a failed read', () => {
    expect(fn).not.toMatch(/using the legacy MERGE/);
    expect(fn).not.toMatch(/return \{ idv: false, competition: false \}/);
  });

  it('decides the schema before any download is requested', () => {
    const main = ingest.slice(ingest.indexOf('async function main()'));
    expect(main.indexOf('await optionalColumnGroupsPresent()')).toBeGreaterThan(-1);
    expect(main.indexOf('await optionalColumnGroupsPresent()')).toBeLessThan(main.indexOf('await fetch(USASPENDING_BULK'));
  });
});
