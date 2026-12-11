import { privateAccountRegistries, readPrivateAccountRegistries } from './private-account-registries';

/** The `detail` a subscription-end decision carries when it kept access ONLY because the registry was unavailable. */
export const ADVOCATE_REGISTRY_UNAVAILABLE = 'advocate registry unavailable';

/** Operator scripts: throws when the registry is unavailable. Request/billing paths use advocateAccountsOrNull. */
export function advocateAccounts() {
  return privateAccountRegistries().advocates;
}

/** The advocates, or null when the private registry is missing/malformed (UNKNOWN, never "no advocates"). */
export function advocateAccountsOrNull() {
  const r = readPrivateAccountRegistries();
  return r.ok ? r.registries.advocates : null;
}

/** true / false, or null when the registry is unavailable. Never throws. */
export function advocateStatus(email: string | null | undefined): boolean | null {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized) return false;
  const list = advocateAccountsOrNull();
  return list === null ? null : list.some((account) => account.email === normalized);
}

/** Operator scripts: throws when the registry is unavailable. */
export function isAdvocateAccount(email: string | null | undefined): boolean {
  const normalized = (email || '').toLowerCase().trim();
  return !!normalized && advocateAccounts().some((account) => account.email === normalized);
}

/** The advocate's display name; undefined when not an advocate OR the registry is unavailable. Never throws. */
export function getAdvocateName(email: string | null | undefined): string | undefined {
  const normalized = (email || '').toLowerCase().trim();
  return normalized ? (advocateAccountsOrNull() ?? []).find((account) => account.email === normalized)?.name : undefined;
}
