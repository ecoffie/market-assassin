/**
 * Single-purpose, device-scoped push revocation token (Reviewer B on #1916).
 *
 * Minted when POST /api/app/push-token registers a device for an authenticated user.
 * Authorizes ONLY disabling that exact (user_email, token) row via DELETE /api/app/push-token —
 * never grants session, read, or registration access to any account or other device.
 * Survives local credential clearing (sign-out) and app restart so offline/failed DELETE
 * calls can be retried reliably without retaining user session credentials on disk.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { twoFactorSecret } from '@/lib/auth/two-factor-secret';

const PURPOSE_PREFIX = 'mindy_push_revoke_v1';

function computeDigest(secret: string, email: string, token: string): string {
  const input = `${PURPOSE_PREFIX}\0${email.toLowerCase().trim()}\0${token.trim()}`;
  return createHmac('sha256', secret).update(input).digest('base64url');
}

export function signPushRevokeToken(email: string, token: string): string | null {
  const secret = twoFactorSecret();
  if (!secret) return null;
  const e = email.toLowerCase().trim();
  const t = token.trim();
  if (!e || !t) return null;
  return computeDigest(secret, e, t);
}

export function verifyPushRevokeToken(candidate: unknown, email: string, token: string): boolean {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  const secret = twoFactorSecret();
  if (!secret) return false; // fail closed when signing secret is absent
  const e = email.toLowerCase().trim();
  const t = token.trim();
  if (!e || !t) return false;
  const expected = computeDigest(secret, e, t);
  const a = Buffer.from(candidate.trim());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
