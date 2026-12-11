/**
 * This repository is PUBLIC. No person's name may sit next to a phone or DSN number anywhere in src/, docs/ or
 * scripts/ (comments, fixtures, docs included). Examples use placeholders: a fake name with the reserved 555 exchange,
 * an all-zero number, or DSN 000.
 *
 * Excluded, deliberately: src/data/ (the product's published federal-official contact directory, a separate decision)
 * and supabase/migrations/ (applied files are checksum-tracked by scripts/migrate.ts; editing one reads as drift).
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const NAME = String.raw`\b[A-Z][a-z]+(?: [A-Z]\.)? [A-Z][a-z][A-Za-z'-]*`;
const SEP = String.raw`(?:\s*|\\r\\n|\s*\+1\s*)`;
// A DFARS clause number (part 252, subpart 2NN, clause 7NNN, e.g. "Regulation Supplement 252.232-7007") has the digit shape of a
// phone number. Only that exact dot-then-dash shape is exempt; every other 10-digit shape, including a number in a
// different format that happens to start with 252, is still scanned. FAR clauses (52.212-4) never reach 10 digits.
const DFARS_CLAUSE = String.raw`252\.2\d{2}-7\d{3}\b`;
const PHONE10 = new RegExp(NAME + SEP + String.raw`(?!${DFARS_CLAUSE})\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b`, 'g');
const NAME_DSN = new RegExp(NAME + String.raw`\s*DSN[\s:().-]*\d{3}[\s.-]?\d{4}(?:[\s.-]?\d{4})?\b`, 'g');
const PLACEHOLDER = /555[\s.-]?\d{4}\b|0000000000|000[\s.-]?0000\b/;

const files = execFileSync('git', ['ls-files', '--', 'src', 'docs', 'scripts'], { encoding: 'utf8' })
  .split('\n')
  // This file's own self-test strings are synthetic (non-placeholder on purpose), so it is not scanned.
  .filter((f) => f && !f.startsWith('src/data/') && f !== 'src/lib/privacy/no-person-phone-in-repo.unit.test.ts'
    && /\.(ts|tsx|md|mjs|js|json|py|txt|sql)$/.test(f));

describe('no person name next to a phone or DSN number in the public repo', () => {
  it('src/, docs/ and scripts/ are clean (placeholders only)', () => {
    const hits: string[] = [];
    for (const f of files) {
      let txt: string;
      try { txt = readFileSync(f, 'utf8'); } catch { continue; }
      for (const re of [PHONE10, NAME_DSN]) {
        for (const m of txt.matchAll(re)) {
          if (PLACEHOLDER.test(m[0])) continue;
          hits.push(`${f}:${txt.slice(0, m.index).split('\n').length}`); // location only, never the value
        }
      }
    }
    expect(hits).toEqual([]);
  });
  it('catches the shapes it must (self-test on synthetic, non-placeholder strings)', () => {
    const t = (s: string) => [PHONE10, NAME_DSN].some((re) => [...s.matchAll(re)].some((m) => !PLACEHOLDER.test(m[0])));
    expect(t('Alex Sample 202-123-4567')).toBe(true);
    expect(t('Alex Sample2021234567')).toBe(true);
    expect(t('Alex SampleDSN312-123-4567')).toBe(true);
    expect(t('Alex SampleDSN 123-4567')).toBe(true);
    expect(t('Alex Sample 555-555-0100')).toBe(false);
    expect(t('Computer Programming 541511')).toBe(false);
  });
  it('does not read a DFARS/FAR clause number as a phone number', () => {
    const t = (s: string) => [PHONE10, NAME_DSN].some((re) => [...s.matchAll(re)].some((m) => !PLACEHOLDER.test(m[0])));
    expect(t('Federal Acquisition Regulation Supplement 252.232-7007, Limitation')).toBe(false);
    expect(t('Defense Federal Acquisition Regulation Supplement 252.232-7007')).toBe(false);
    expect(t('clause in the Regulation Supplement 252.204-7012 applies')).toBe(false);
    expect(t('Regulation Supplement 252.232-7007')).toBe(false);
    expect(t('Federal Acquisition Regulation 52.212-4')).toBe(false);
  });
  it('still catches every phone shape, including ones that resemble a clause number', () => {
    const t = (s: string) => [PHONE10, NAME_DSN].some((re) => [...s.matchAll(re)].some((m) => !PLACEHOLDER.test(m[0])));
    expect(t('Alex Sample 202.123.4567')).toBe(true);
    expect(t('Alex Sample 202-123-4567')).toBe(true);
    expect(t('Alex Sample 202.123-4567')).toBe(true);
    expect(t('Alex Sample 202.555.0143')).toBe(false); // reserved 555 placeholder: exempt by design, unchanged
    expect(t('Alex Sample 202-555-0143')).toBe(false); // reserved 555 placeholder: exempt by design, unchanged
    expect(t('Alex Sample 202.123.0143')).toBe(true);
    expect(t('Alex Sample 202-123-0143')).toBe(true);
    expect(t('Alex Sample (202) 123-4567')).toBe(true);
    expect(t('Alex Sample 202 123 4567')).toBe(true);
    expect(t('Alex Sample +1 202-123-4567')).toBe(true);
    expect(t('Alex Sample\\r\\n202-123-4567')).toBe(true);
    expect(t('Alex Sample 252-232-7007')).toBe(true);
    expect(t('Alex Sample 252.232.7007')).toBe(true);
    expect(t('Alex Sample 252 232 7007')).toBe(true);
    expect(t('Alex Sample 252.532-1234')).toBe(true);
    expect(t('Alex Sample 252.232-1234')).toBe(true);
    expect(t('Regulation Supplement 252.232-7007 Alex Sample 202-123-4567')).toBe(true);
  });
});
