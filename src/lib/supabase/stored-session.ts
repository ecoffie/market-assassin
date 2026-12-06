/**
 * The account(s) whose Supabase session is STORED in this browser, read straight from storage, with no token refresh.
 *
 * Why: during a refresh outage getSession() returns no session (and an error) while keeping the stored one, so the
 * live peek cannot say WHICH account is signed in. /app must not then fast-path into a cached Mindy credential for a
 * DIFFERENT account (Codex on #3059). Scans the `sb-<ref>-auth-token` key(s) supabase-js writes by default, so it does
 * not depend on how the client was configured; the `-code-verifier` and `-user` companions are not sessions.
 */
const SESSION_KEY = /^sb-[^/]+-auth-token$/;

export function storedSupabaseSessionEmails(storage: Pick<Storage, 'length' | 'key' | 'getItem'> | null =
  typeof window !== 'undefined' ? window.localStorage : null): string[] {
  if (!storage) return [];
  const out = new Set<string>();
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k || !SESSION_KEY.test(k)) continue;
    try {
      const v = JSON.parse(storage.getItem(k) || 'null') as { user?: { email?: unknown }; currentSession?: { user?: { email?: unknown } } } | null;
      const email = v?.user?.email ?? v?.currentSession?.user?.email;
      if (typeof email === 'string' && email.trim()) out.add(email.toLowerCase().trim());
    } catch { /* not a session value */ }
  }
  return [...out];
}
