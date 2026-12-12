/**
 * The Release Bay writer token for Orbital (Eric chose option 1, 2026-11-29).
 *
 * ORBITAL_WRITER_TOKEN (server env only) lets a non-admin writer post rows to POST /api/admin/orbital/status, and
 * nothing else: no other admin route, no reads. Sent as the `x-orbital-token` header, compared in constant time.
 * Unset, or shorter than 32 characters, means no token is accepted (the kill switch is unsetting it).
 *
 * The credential is saved on an ENVIRONMENT, and the network proxy injects it for every session in that environment,
 * so "only one writer holds it" is not guaranteed. That is acceptable only because orbital_status is display-only and
 * never approval evidence: rows written with the token are labelled "reported via Max (Grok Bot), not verified".
 * Owner approval is a GitHub check created by the approve route, not a row here. The stored actor stays release-bay-writer.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export const WRITER_ACTOR = 'release-bay-writer';
export const WRITER_HEADER = 'x-orbital-token';
export const MIN_TOKEN_LENGTH = 32;

/** Constant-time check of a presented token against ORBITAL_WRITER_TOKEN. Hashing first makes the lengths equal. */
export function verifyWriterToken(presented: string | null | undefined, expected: string | undefined = process.env.ORBITAL_WRITER_TOKEN): boolean {
  if (!expected || expected.length < MIN_TOKEN_LENGTH || !presented) return false;
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
