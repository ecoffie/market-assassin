import { privateAccountRegistries } from './private-account-registries';

export function advocateAccounts() {
  return privateAccountRegistries().advocates;
}

export function isAdvocateAccount(email: string | null | undefined): boolean {
  const normalized = (email || '').toLowerCase().trim();
  return !!normalized && advocateAccounts().some((account) => account.email === normalized);
}

export function getAdvocateName(email: string | null | undefined): string | undefined {
  const normalized = (email || '').toLowerCase().trim();
  return normalized ? advocateAccounts().find((account) => account.email === normalized)?.name : undefined;
}
