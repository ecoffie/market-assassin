import { advocateStatus, isAdvocateAccount } from '@/lib/mindy/advocate-accounts';
import { isPartnerContactEmail } from '@/lib/mindy/partner-referrals';
import { privateAccountRegistries, readPrivateAccountRegistries } from './private-account-registries';

/** Operator scripts: throws when the registry is unavailable. Request/billing paths use compStatus. */
export function compTestimonialEmails(): ReadonlySet<string> {
  return privateAccountRegistries().compTestimonial;
}

/** Comp/testimonial: true / false, or null when the private registry is unavailable. Never throws. */
export function compStatus(email: string | null | undefined): boolean | null {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized) return false;
  const r = readPrivateAccountRegistries();
  return r.ok ? r.registries.compTestimonial.has(normalized) : null;
}

/** True when the private registries can be read (missing/malformed config = false). Never throws. */
export function privateRegistriesAvailable(): boolean {
  return readPrivateAccountRegistries().ok;
}

/**
 * Special (non-customer) account: true / false, or null when the private registry is unavailable and the account
 * is not already known special from a public source. Never throws.
 */
export function specialAccountStatus(email: string | null | undefined): boolean | null {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized) return false;
  if (isInternalTestAccount(normalized) || isPartnerContactEmail(normalized)) return true;
  const r = readPrivateAccountRegistries();
  if (!r.ok) return null;
  return r.registries.compTestimonial.has(normalized)
    || r.registries.internalCanaries.has(normalized)
    || advocateStatus(normalized) === true;
}

/**
 * Permanent INTERNAL TEST accounts: real logins the team uses to exercise production.
 * They must never be counted as customers, sold to, or sent automated customer email
 * (alerts, briefings, nudges, credit welcome). Deliberately an explicit list, not a
 * staff-domain rule, so it does not depend on how staff identity is decided elsewhere.
 *
 * The list lives in the INTERNAL_TEST_EMAILS environment variable (comma-separated,
 * server-side only), never in source: the repository is public. Unset = no test accounts.
 * Read on every call so a test or a fresh deploy picks up the current value.
 * Never add a card to these accounts: completing card setup enables auto-recharge.
 */
export function internalTestEmails(): Set<string> {
  return new Set(
    (process.env.INTERNAL_TEST_EMAILS || '')
      .split(',')
      .map((e) => e.toLowerCase().trim())
      .filter(Boolean),
  );
}

/** True for a permanent internal test account (see internalTestEmails). */
export function isInternalTestAccount(email: string | null | undefined): boolean {
  const normalized = (email || '').toLowerCase().trim();
  return !!normalized && internalTestEmails().has(normalized);
}

/**
 * The full set of NON-CUSTOMER special accounts that must not be sold to OR
 * counted as customers: comp/testimonial demo accounts + advocates + partner
 * contacts + internal billing-canary accounts. Per Eric's model, advocates ARE partners and vice-versa, so the two
 * are one class. Adding any of them anywhere flows through here.
 */
export function isSpecialAccount(email: string | null | undefined): boolean {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized) return false;
  return (
    compTestimonialEmails().has(normalized) ||
    privateAccountRegistries().internalCanaries.has(normalized) ||
    isInternalTestAccount(normalized) ||
    isAdvocateAccount(normalized) ||
    isPartnerContactEmail(normalized)
  );
}

/**
 * Skip upgrade invites, trial nudges, and conversion campaigns. Registry UNKNOWN = excluded (never send a campaign to
 * someone who might be an advocate/comp account). Never throws.
 */
export function isCampaignExcludedEmail(email: string | null | undefined): boolean {
  return specialAccountStatus(email) !== false;
}

/**
 * Exclude from ACTIVE-USER / REVENUE / CONVERSION METRICS so comp + advocate +
 * partner accounts don't inflate the numbers (DAU/WAU, MRR, purchaser counts,
 * conversion rate, customer segments). Same set as campaign exclusion — these
 * accounts are not customers and shouldn't be measured as such.
 */
// THROWS when the private registry is unavailable, deliberately: a metric can neither exclude everyone (reporting 0)
// nor include advocates/comp accounts as customers. The metric's route or cron fails loudly instead.
export function isExcludedFromMetrics(email: string | null | undefined): boolean {
  return isSpecialAccount(email);
}
