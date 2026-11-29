/**
 * Reserved, never-deliverable test domains (RFC 2606 / RFC 6761): example.com|net|org, and the .test, .example,
 * .invalid and .localhost TLDs. sendEmail never sends to them (emailGuardBlock), so a health check or test can use a
 * unique synthetic address without sending real mail or bouncing against Mindy's sender reputation.
 */
const RESERVED = /@([a-z0-9-]+\.)*(example\.(com|net|org)|[a-z0-9-]+\.(test|example|invalid|localhost))$|@(example\.(com|net|org))$/i;

export function isReservedTestDomain(email: string): boolean {
  return RESERVED.test(String(email || '').trim().toLowerCase());
}

/** A unique synthetic address on a reserved domain for one health-check run (never delivered, safe to delete). */
export function syntheticHealthCheckEmail(tag: string, nowMs = Date.now(), rand = Math.random()): string {
  const safeTag = tag.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20) || 'check';
  return `health-${safeTag}-${nowMs}-${Math.floor(rand * 1e8).toString(36)}@example.com`;
}

/** The exact shape syntheticHealthCheckEmail produces: only these rows may be cleaned up by the health check. */
export const SYNTHETIC_HEALTH_EMAIL_RE = /^health-[a-z0-9-]{1,20}-\d{10,}-[a-z0-9]{1,8}@example\.com$/;

/**
 * Block reason for a send, or null. Applies on Vercel deployments (production and preview), where a reserved domain can
 * never deliver; unit tests (no VERCEL_ENV) keep using example.com recipients against a mocked Resend.
 */
export function reservedDomainBlock(email: string, vercelEnv: string | undefined = process.env.VERCEL_ENV): string | null {
  if (vercelEnv !== 'production' && vercelEnv !== 'preview') return null;
  return isReservedTestDomain(email) ? 'reserved_test_domain' : null;
}
