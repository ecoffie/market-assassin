/** Expiry tracking: the file holds dates only, warnings fire at 14 and 3 days and daily after the date passes. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { daysUntil, expiryAlertHtml, expiryEntries, expiryWarnings, type ExpiryEntry } from './credential-expiry';
import { SAM_SPECIALTY_KEY_VARS } from './credential-health';

const NOW = new Date(Date.UTC(2026, 10, 29, 15, 30));
const entry = (expires_on: string | null): ExpiryEntry => ({ credential: 'resend', env: ['RESEND_API_KEY'], last_rotated: null, expires_on, policy: 'x' });

describe('credential-expiry.json', () => {
  const raw = readFileSync(join(process.cwd(), 'src/lib/ops/credential-expiry.json'), 'utf8');

  it('holds only names, env var names, dates and policy text: no value-shaped strings', () => {
    for (const e of expiryEntries()) {
      expect(Object.keys(e).sort()).toEqual(['credential', 'env', 'expires_on', 'last_rotated', 'policy']);
      for (const d of [e.last_rotated, e.expires_on]) expect(d === null || /^\d{4}-\d{2}-\d{2}$/.test(d)).toBe(true);
      for (const v of e.env) expect(v).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
    // Common key shapes must never appear in the file.
    expect(raw).not.toMatch(/sk-ant-|sk_live_|sk_test_|re_[A-Za-z0-9]{8,}|gsk_[A-Za-z0-9]|whsec_|AIza[0-9A-Za-z_-]{20}|-----BEGIN/);
  });

  it('covers every credential the daily check knows about', () => {
    const names = new Set(expiryEntries().map((e) => e.credential));
    // SAM: the base, backup and the numbered slots the sync rotation uses today (_1.._3), plus every specialty key.
    const sam = ['SAM_API_KEY', 'SAM_API_KEY_BACKUP', 'SAM_API_KEY_1', 'SAM_API_KEY_2', 'SAM_API_KEY_3', ...SAM_SPECIALTY_KEY_VARS];
    for (const n of ['anthropic', 'resend', 'oauth:google', 'oauth:microsoft', ...sam.map((v) => `sam:${v}`)]) expect(names.has(n)).toBe(true);
  });

  it('unknown dates are null, not guessed (all null on first commit)', () => {
    expect(expiryEntries().every((e) => e.expires_on === null)).toBe(true);
  });
});

describe('expiryWarnings', () => {
  it('counts whole UTC days', () => {
    expect(daysUntil('2026-12-13', NOW)).toBe(14);
    expect(daysUntil('2026-11-29', NOW)).toBe(0);
  });

  it('warns exactly at 14 and 3 days, not between', () => {
    expect(expiryWarnings([entry('2026-12-13')], NOW)).toEqual([{ credential: 'resend', expires_on: '2026-12-13', days_left: 14, level: 'warn' }]);
    expect(expiryWarnings([entry('2026-12-02')], NOW)[0]).toMatchObject({ days_left: 3, level: 'warn' });
    expect(expiryWarnings([entry('2026-12-10')], NOW)).toEqual([]);
    expect(expiryWarnings([entry('2026-12-30')], NOW)).toEqual([]);
  });

  it('warns every day once the date is reached or passed', () => {
    expect(expiryWarnings([entry('2026-11-29')], NOW)[0]).toMatchObject({ days_left: 0, level: 'passed' });
    expect(expiryWarnings([entry('2026-11-01')], NOW)[0]).toMatchObject({ days_left: -28, level: 'passed' });
  });

  it('null or malformed dates never warn', () => {
    expect(expiryWarnings([entry(null), entry('soon')], NOW)).toEqual([]);
  });

  it('the alert names the credential and date only', () => {
    const html = expiryAlertHtml(expiryWarnings([entry('2026-12-02')], NOW));
    expect(html).toContain('resend');
    expect(html).toContain('2026-12-02');
  });
});
