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
const PHONE10 = new RegExp(NAME + SEP + String.raw`\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b`, 'g');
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
});
