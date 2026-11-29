/**
 * Key ring for zero-downtime key separation (Agent 4 / Eric, 2026-11-29; design: docs/engineering/key-separation-2026-11-29.md).
 *
 * Production today has ADMIN_PASSWORD only, so the admin password both encrypts stored CRM tokens (secretbox) and
 * signs MCP OAuth access tokens and doc-continuation tokens. Rotating it would break all of those at once.
 *
 * A ring separates WRITING from READING:
 *   - `current`: the one secret new writes use (signatures, ciphertexts). The dedicated secret when it is set,
 *     otherwise the legacy chain exactly as before, so deploying this changes nothing until the env changes.
 *   - `accepted`: every secret a read may try, current first. Legacy secrets stay accepted during the overlap, so
 *     existing tokens and ciphertexts keep working; a later change drops them.
 *
 * Secrets are never logged, returned to a caller outside the crypto modules, or used as map keys.
 */

export interface KeyRing {
  /** The secret new writes use. */
  current: string;
  /** Secrets a read may try, current first, de-duplicated. */
  accepted: string[];
  /** Name of the env var `current` came from (safe to log; never the value). */
  currentSource: string;
}

type Env = Record<string, string | undefined>;

/**
 * @param dedicated  the env var that should own this purpose (e.g. CRM_TOKEN_ENC_KEY)
 * @param legacy     env vars used before separation, in their old priority order
 */
export function keyRing(dedicated: string, legacy: readonly string[], env: Env = process.env): KeyRing | null {
  const names = [dedicated, ...legacy];
  const present = names.filter((n) => typeof env[n] === 'string' && env[n]!.length > 0);
  if (present.length === 0) return null;
  const currentSource = present[0]!;
  const accepted: string[] = [];
  for (const n of present) {
    const v = env[n]!;
    if (!accepted.includes(v)) accepted.push(v);
  }
  return { current: env[currentSource]!, accepted, currentSource };
}

/** Legacy secrets the shared fallback used before separation (kept accepted until the rollout removes them). */
export const LEGACY_SHARED_SECRETS = ['MCP_OAUTH_SIGNING_SECRET', 'ADMIN_PASSWORD'] as const;
