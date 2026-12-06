/**
 * Key rotation step 2: expiry tracking (Agent 4, 2026-11-29). credential-expiry.json holds DATES ONLY per credential.
 * The daily credential check warns 14 and 3 days before `expires_on`, and every day once it has passed (the key may
 * still work if the date is stale, so it is a warning, not a failure; the live check decides pass/fail).
 *
 * Exact-day thresholds keep the alert to two messages per rotation cycle. If the job misses the 14th or the 3rd day,
 * the next threshold (or the daily "passed" warning) still fires.
 */
import data from './credential-expiry.json';

export interface ExpiryEntry {
  credential: string;
  env: string[];
  last_rotated: string | null;
  expires_on: string | null;
  policy: string;
}

export interface ExpiryWarning {
  credential: string;
  expires_on: string;
  days_left: number;
  level: 'warn' | 'passed';
}

export const WARN_DAYS = [14, 3] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function expiryEntries(): ExpiryEntry[] {
  return (data as { credentials: ExpiryEntry[] }).credentials;
}

/** Whole days from `now` (UTC midnight) to the expiry date (UTC midnight). */
export function daysUntil(expiresOn: string, now: Date): number {
  const end = Date.UTC(Number(expiresOn.slice(0, 4)), Number(expiresOn.slice(5, 7)) - 1, Number(expiresOn.slice(8, 10)));
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((end - today) / 86_400_000);
}

export function expiryWarnings(entries: ExpiryEntry[], now: Date): ExpiryWarning[] {
  const out: ExpiryWarning[] = [];
  for (const e of entries) {
    if (!e.expires_on || !DATE.test(e.expires_on)) continue;
    const d = daysUntil(e.expires_on, now);
    if (d <= 0) out.push({ credential: e.credential, expires_on: e.expires_on, days_left: d, level: 'passed' });
    else if ((WARN_DAYS as readonly number[]).includes(d)) out.push({ credential: e.credential, expires_on: e.expires_on, days_left: d, level: 'warn' });
  }
  return out;
}

export function expiryAlertHtml(w: ExpiryWarning[]): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const rows = w.map((x) => `<li><strong>${esc(x.credential)}</strong>: ${x.level === 'passed'
    ? `recorded expiry ${esc(x.expires_on)} has passed. Rotate it, or update src/lib/ops/credential-expiry.json if it was already rotated.`
    : `expires ${esc(x.expires_on)} (in ${x.days_left} days). Plan the rotation.`}</li>`).join('');
  return `<p>Credential expiry reminder.</p><ul>${rows}</ul><p>Rotation process: docs/ops/credentials-inventory.md (the per-credential inventory is in the private ops repo).</p>`;
}
