/**
 * MINDY_PRIVATE_ACCOUNT_REGISTRIES (server env, Production + Preview): a JSON object with three lists. Values never
 * live in this public repo. Rules, enforced by the parser (any violation = malformed = UNKNOWN, see callers):
 *   - advocates:        [{ email, name? }]  NON-EMPTY. Entitling: complimentary Pro, monthly MCP credits, and kept on
 *                       subscription end. Partner contacts are advocates (one class), so there is no separate list.
 *   - compTestimonial:  [email]             NON-EMPTY. Complimentary/testimonial accounts: not paid, not customers.
 *   - internalCanaries: [email]             NON-EMPTY. Internal billing canaries: never counted in MRR or metrics.
 * Every email is validated and lower-cased. An empty list is rejected because a half-set value would silently stop
 * excluding the canary from MRR or the advocates from campaigns.
 */
type AdvocateAccount = { email: string; name?: string };

type AccountRegistries = {
  advocates: readonly AdvocateAccount[];
  compTestimonial: ReadonlySet<string>;
  internalCanaries: ReadonlySet<string>;
};

const EMPTY: AccountRegistries = {
  advocates: [],
  compTestimonial: new Set(),
  internalCanaries: new Set(),
};

let cached: { raw: string; registries: AccountRegistries } | undefined;

function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    throw new Error('Invalid email in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  return value.trim().toLowerCase();
}

function parseRegistries(raw: string): AccountRegistries {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  if (!value || typeof value !== 'object') {
    throw new Error('Expected an object in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
  }
  const { advocates, compTestimonial, internalCanaries, counts } = value as Partial<Record<keyof AccountRegistries | 'counts', unknown>>;
  if (!Array.isArray(advocates) || !Array.isArray(compTestimonial) || !Array.isArray(internalCanaries)) {
    throw new Error('MINDY_PRIVATE_ACCOUNT_REGISTRIES requires advocates, compTestimonial and internalCanaries arrays');
  }
  // A half-set value (an empty list) would silently stop excluding the billing canary from MRR or the advocates from
  // campaigns: every list must be non-empty, or the registry is malformed (unknown).
  if (advocates.length === 0 || compTestimonial.length === 0 || internalCanaries.length === 0) {
    throw new Error('MINDY_PRIVATE_ACCOUNT_REGISTRIES has an empty list (advocates, compTestimonial and internalCanaries must all be non-empty)');
  }
  // Optional checksum: `counts: { advocates, compTestimonial, internalCanaries }`. When present, every list must have
  // exactly that many entries, so a truncated paste reads as unavailable instead of as a shorter list.
  if (counts !== undefined) {
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
      throw new Error('MINDY_PRIVATE_ACCOUNT_REGISTRIES counts must be an object');
    }
    const expected = counts as Record<string, unknown>;
    const lists = { advocates, compTestimonial, internalCanaries };
    const allowedKeys = new Set(Object.keys(lists));
    for (const key of Object.keys(expected)) {
      if (!allowedKeys.has(key)) {
        throw new Error('MINDY_PRIVATE_ACCOUNT_REGISTRIES counts has an unexpected key');
      }
    }
    for (const key of Object.keys(lists) as Array<keyof typeof lists>) {
      if (expected[key] !== lists[key].length) {
        throw new Error(`MINDY_PRIVATE_ACCOUNT_REGISTRIES counts.${key} does not match the list`);
      }
    }
  }
  const parsed = {
    advocates: advocates.map((account: unknown) => {
      if (!account || typeof account !== 'object' || !('email' in account)) {
        throw new Error('Invalid advocate in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
      }
      const name = 'name' in account ? account.name : undefined;
      if (name !== undefined && typeof name !== 'string') {
        throw new Error('Invalid advocate name in MINDY_PRIVATE_ACCOUNT_REGISTRIES');
      }
      return { email: normalizeEmail(account.email), name };
    }),
    compTestimonial: compTestimonial.map(normalizeEmail),
    internalCanaries: internalCanaries.map(normalizeEmail),
  };
  // A case/whitespace variant of an address in the same list is a typo that silently drops a protected account
  // (it would still satisfy the counts checksum). Reject it.
  for (const [key, emails] of [['advocates', parsed.advocates.map((a) => a.email)], ['compTestimonial', parsed.compTestimonial], ['internalCanaries', parsed.internalCanaries]] as const) {
    if (new Set(emails).size !== emails.length) throw new Error(`MINDY_PRIVATE_ACCOUNT_REGISTRIES ${key} has a duplicate address`);
  }
  return {
    advocates: parsed.advocates,
    compTestimonial: new Set(parsed.compTestimonial),
    internalCanaries: new Set(parsed.internalCanaries),
  };
}

export type RegistryRead =
  | { ok: true; registries: AccountRegistries }
  | { ok: false; reason: 'missing' | 'malformed' };

let warned: string | undefined;

/**
 * NEVER throws. Request, billing and cron paths use this and decide for themselves what "unknown" means (each fails
 * closed in its own way). Missing or malformed config is logged once per raw value, without its contents.
 * Under NODE_ENV=test an unset variable reads as empty registries.
 */
export function readPrivateAccountRegistries(): RegistryRead {
  const raw = process.env.MINDY_PRIVATE_ACCOUNT_REGISTRIES;
  if (!raw) {
    if (process.env.NODE_ENV === 'test') return { ok: true, registries: EMPTY };
    if (warned !== '(missing)') { warned = '(missing)'; console.error('[private-account-registries] MINDY_PRIVATE_ACCOUNT_REGISTRIES is not set: registry lookups are UNKNOWN'); }
    return { ok: false, reason: 'missing' };
  }
  if (cached?.raw !== raw) {
    try {
      cached = { raw, registries: parseRegistries(raw) };
    } catch (e) {
      if (warned !== raw) { warned = raw; console.error(`[private-account-registries] MINDY_PRIVATE_ACCOUNT_REGISTRIES is malformed (${(e as Error).message}): registry lookups are UNKNOWN`); }
      return { ok: false, reason: 'malformed' };
    }
  }
  return { ok: true, registries: cached.registries };
}

/** Operator scripts only: throws when the registry is missing or malformed (a person sees the error). */
export function privateAccountRegistries(): AccountRegistries {
  const r = readPrivateAccountRegistries();
  if (!r.ok) throw new Error(`MINDY_PRIVATE_ACCOUNT_REGISTRIES is ${r.reason}`);
  return r.registries;
}
