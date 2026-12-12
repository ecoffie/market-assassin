/**
 * Accounts an eval may use, from a LOCAL, UNTRACKED file (Eric, 2026-12-12): any eval that needs real accounts uses
 * internal team accounts on the govcongiants.com domain or the support test accounts, never customers. Addresses never
 * go in PRs, logs, commits or chat, so scripts read them from ~/.config/mindy-evals/<name>-accounts.txt and print
 * only `account_<n>`.
 *
 * File format: one address per line; blank lines and lines starting with '#' are ignored. An address outside
 * govcongiants.com is accepted only when its line is marked as a support test account (`# support-test`). Any other
 * address makes the whole list invalid: the script stops before touching an account. Pure parsing + one file read.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const INTERNAL_DOMAIN = 'govcongiants.com';

export function evalAccountsPath(name: string): string {
  return join(homedir(), '.config', 'mindy-evals', `${name}-accounts.txt`);
}

/** Parse the file's text. Throws (without echoing any address) when a line is not an allowed account. */
export function parseEvalAccounts(text: string): string[] {
  const out: string[] = [];
  let refused = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [addr, ...rest] = line.split('#');
    const email = addr.trim().toLowerCase();
    const supportTest = rest.join('#').trim().toLowerCase() === 'support-test';
    const internal = email.endsWith(`@${INTERNAL_DOMAIN}`);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !(internal || supportTest)) { refused += 1; continue; }
    out.push(email);
  }
  if (refused) {
    throw new Error(`${refused} line(s) in the eval account list are not internal (@${INTERNAL_DOMAIN}) or marked "# support-test"; refusing to run`);
  }
  return out;
}

/** Read and validate the list for an eval. Throws when the file is missing, empty or holds a disallowed address. */
export function loadEvalAccounts(name: string, path = evalAccountsPath(name)): string[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`no eval account list at ${path} (one internal or "# support-test" address per line; keep it out of the repo)`);
  }
  const accounts = parseEvalAccounts(text);
  if (!accounts.length) throw new Error(`the eval account list at ${path} is empty`);
  return accounts;
}
