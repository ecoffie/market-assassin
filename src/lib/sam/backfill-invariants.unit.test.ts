/**
 * BACKFILL INVARIANTS — the enrichment job must never manufacture a SAM entity.
 *
 * THE FAILURE THIS PINS (measured 2026-08-24): the first full run used
 * `upsert(..., { onConflict: 'uei' })` and wrote **ZERO** rows — all 895,429 failed with
 *     null value in column "legal_business_name" violates not-null constraint
 *
 * PostgREST's upsert sends a full INSERT and only resolves the conflict afterwards, so the
 * NOT NULL check fires on columns this backfill deliberately does not supply. Proven on a
 * single row that certainly exists: upsert FAILED, update succeeded.
 *
 * `UPDATE` is also the correct SEMANTIC, not merely the working one (Eric): this job ENRICHES
 * rows that already exist. A UEI absent from the mirror must write nothing and be counted as
 * `unmatched` — which is NOT an error. Conflating "not there" with "broken" is the same
 * evidence-vs-fact confusion as `count ?? 0`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = () => {
  const s = readFileSync(join(process.cwd(), 'scripts/backfill-sam-cert-dates.ts'), 'utf8');
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
          .replace(/^([^\n]*?)\/\/.*$/gm, '$1');
};

describe('the job never creates an entity', () => {
  it('uses UPDATE, not upsert/insert', () => {
    const c = src();
    expect(c).toContain(".update({");
    expect(c).not.toContain('.upsert(');
    expect(c).not.toMatch(/\.insert\(/);
  });

  it('scopes every write to an existing uei', () => {
    expect(src()).toContain(".eq('uei', row.uei)");
  });

  it('counts an unmatched uei separately from a failure', () => {
    // "not in the mirror" is a fact about coverage, not an error.
    const c = src();
    expect(c).toContain('unmatched');
    expect(c).toMatch(/matched === 0/);
  });
});

describe('it writes only the two new columns', () => {
  it('never touches certifications[] — the has/had compatibility field', () => {
    const c = src();
    expect(c).toContain('certification_records');
    expect(c).toContain('purpose_of_registration');
    // A write to `certifications:` would silently rewrite history.
    expect(c).not.toMatch(/\bcertifications:\s/);
  });
});

describe('honesty of the stored status', () => {
  it('evaluates currency against the SNAPSHOT date, not today', () => {
    // Evaluating a 2026-08-02 extract against today would silently age certifications that
    // were current when the snapshot was taken.
    const c = src();
    expect(c).toContain('snapshotDateFrom');
    expect(c).toContain('AS_OF');
  });

  it('surfaces failures rather than swallowing them', () => {
    const c = src();
    expect(c).toContain('failed');
    expect(c).toMatch(/console\.error/);
  });
});

describe('behavioral guards (Codex P1/P2 coverage)', () => {
  it('snapshotDateFrom parses YYYYMMDD from basename, honors --as-of, and fails closed on undated filenames', async () => {
    const { snapshotDateFrom } = await import('../../../scripts/backfill-sam-cert-dates');
    expect(snapshotDateFrom('/tmp/SAM_PUBLIC_MONTHLY_V2_20260802.ZIP')).toBe('2026-08-02');
    expect(snapshotDateFrom('/tmp/sam.zip', '2026-08-02')).toBe('2026-08-02');
    expect(() => snapshotDateFrom('/tmp/sam.zip')).toThrow(/Cannot determine snapshot date/);
    expect(() => snapshotDateFrom('/tmp/sam.zip', 'bad-date')).toThrow(/Invalid --as-of/);
  });

  it('snapshotDateFrom rejects impossible calendar dates from both --as-of and archive filenames, and accepts valid leap days (#1333)', async () => {
    const { isValidCalendarDate, snapshotDateFrom } = await import('../../../scripts/backfill-sam-cert-dates');

    // Valid leap days (divisible by 4, and century divisible by 400)
    expect(isValidCalendarDate('2024-02-29')).toBe(true);
    expect(isValidCalendarDate('2000-02-29')).toBe(true);
    expect(snapshotDateFrom('/tmp/SAM_PUBLIC_MONTHLY_V2_20240229.ZIP')).toBe('2024-02-29');
    expect(snapshotDateFrom('/tmp/sam.zip', '2024-02-29')).toBe('2024-02-29');

    // Impossible calendar dates via --as-of
    for (const bad of ['2024-13-01', '2024-00-10', '2024-04-31', '2023-02-29', '1900-02-29', '2024-01-00', '']) {
      expect(isValidCalendarDate(bad)).toBe(false);
      expect(() => snapshotDateFrom('/tmp/SAM_PUBLIC_MONTHLY_V2_20240802.ZIP', bad)).toThrow(/Invalid --as-of/);
    }

    // Impossible calendar dates encoded in archive filenames
    for (const badZip of [
      '/tmp/SAM_PUBLIC_MONTHLY_V2_20241301.ZIP',
      '/tmp/SAM_PUBLIC_MONTHLY_V2_20240431.ZIP',
      '/tmp/SAM_PUBLIC_MONTHLY_V2_20230229.ZIP',
      '/tmp/SAM_PUBLIC_MONTHLY_V2_19000229.ZIP',
    ]) {
      expect(() => snapshotDateFrom(badZip)).toThrow(/Invalid snapshot date/);
    }
  });

  it('parseExtractLine rejects truncated lines (<= 117 fields) so missing cert columns never overwrite with []', async () => {
    const { parseExtractLine } = await import('../../../scripts/backfill-sam-cert-dates');
    const shortFields = new Array(50).fill('');
    shortFields[0] = 'ABCDEF123456';
    shortFields[6] = 'Z2';
    const truncated = parseExtractLine(shortFields.join('|'), '2026-08-02');
    expect(truncated.row).toBeNull();
    expect(truncated.truncated).toBe(true);

    const fullFields = new Array(120).fill('');
    fullFields[0] = 'ABCDEF123456';
    fullFields[6] = 'Z2';
    fullFields[117] = 'A620291223';
    const ok = parseExtractLine(fullFields.join('|'), '2026-08-02');
    expect(ok.truncated).toBeUndefined();
    expect(ok.row?.uei).toBe('ABCDEF123456');
    expect(ok.row?.purpose_of_registration).toBe('Z2');
    expect(ok.row?.certification_records[0]?.certification_status).toBe('current');
  });

  it('classifyUpdateOutcome distinguishes written, explicit 0-row unmatched, error, and null-payload unknown', async () => {
    const { classifyUpdateOutcome } = await import('../../../scripts/backfill-sam-cert-dates');
    expect(classifyUpdateOutcome({ error: null, data: [{ uei: 'ABCDEF123456' }] })).toEqual({ kind: 'written' });
    expect(classifyUpdateOutcome({ error: null, data: [] })).toEqual({ kind: 'unmatched' });
    expect(classifyUpdateOutcome({ error: null, data: null })).toEqual({
      kind: 'failed',
      message: 'update returning payload unknown (data is null)',
    });
    expect(classifyUpdateOutcome({ error: { message: 'boom' }, data: null })).toEqual({
      kind: 'failed',
      message: 'boom',
    });
  });
});
