/**
 * Case-insensitive EXACT match on an email column (Reviewer B on #2849). LIKE wildcards (`%`, `_`) and the escape
 * character are escaped so they match only themselves. PostgREST's `*` wildcard cannot be escaped, so an address
 * containing `*` returns null: the caller must fall back to an exact `.eq`.
 */
export function ciEmailPattern(email: string): string | null {
  return email.includes('*') ? null : email.replace(/[\\%_]/g, (c) => `\\${c}`);
}
