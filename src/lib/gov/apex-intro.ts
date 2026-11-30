/**
 * Helpers for POST /api/gov/apex-intro (an APEX counselor introduces a public buying organization). /gov audit,
 * 2026-11-30.
 */

/** Hidden form field real people never fill. A filled one is a bot: answer success, save nothing. */
export const APEX_HONEYPOT_FIELD = 'website';

export function isHoneypotHit(body: Record<string, unknown>): boolean {
  const v = body[APEX_HONEYPOT_FIELD];
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Per-IP limit. Generous on purpose: at a conference booth many counselors share one venue IP, and a rejected
 * introduction is a lost lead. This only stops a scripted flood.
 */
export const APEX_RATE_LIMIT = { perIp: 30, windowSeconds: 3600 } as const;

/** Postgres unique violation (e.g. a unique index on leads.email). */
export function isUniqueViolation(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  return !!error && (error.code === '23505' || /duplicate key value/i.test(error.message ?? ''));
}

/**
 * A counselor's SECOND introduction when `leads` already holds a row for their email. The first introduction is kept
 * exactly as it was; each later one is appended to `additional_introductions`. Never overwrites, never drops.
 */
export function mergeIntroduction(existing: unknown, next: Record<string, unknown>): Record<string, unknown> {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...(existing as Record<string, unknown>) } : {};
  const prior = Array.isArray(base.additional_introductions) ? (base.additional_introductions as unknown[]) : [];
  return { ...base, additional_introductions: [...prior, next] };
}
