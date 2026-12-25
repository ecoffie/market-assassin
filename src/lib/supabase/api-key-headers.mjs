/**
 * Header helpers for Supabase's opaque API keys (`sb_publishable_...`, `sb_secret_...`).
 *
 * Opaque API keys are not JWTs: Supabase expects them in the `apikey` header rather than
 * `Authorization: Bearer <key>`. Legacy JWT keys still require `Authorization: Bearer <key>`
 * on direct PostgREST calls so existing deployments keep working during the transition.
 *
 * Plain `.mjs` so bundled TypeScript routes, Node ESM scripts, and Node 24 CommonJS scripts
 * share one implementation.
 */

const OPAQUE_KEY_RE = /^sb_(?:publishable|secret)_[A-Za-z0-9_-]+$/;

/** True for Supabase's non-JWT publishable/secret keys (`sb_publishable_<id>`, `sb_secret_<id>`). */
export function isOpaqueSupabaseKey(key) {
  if (typeof key !== 'string') return false;
  return OPAQUE_KEY_RE.test(key.trim());
}

/**
 * Headers for direct Supabase REST calls (`/rest/v1/*`).
 * - Opaque keys (`sb_secret_...`, `sb_publishable_...`): `apikey` only (no Bearer key).
 * - Legacy JWT keys: `apikey` + `Authorization: Bearer <key>` for backwards compatibility.
 * - Any caller-supplied headers in `extra` (such as a signed-in user's Bearer JWT) win,
 *   matched case-insensitively so lowercase `authorization` never collides with `Authorization`.
 */
export function supabaseRestHeaders(key, extra = {}) {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  const extraLower = new Set(Object.keys(extra).map((k) => k.toLowerCase()));
  const headers = {};
  if (!extraLower.has('apikey')) {
    headers.apikey = trimmed;
  }
  if (trimmed && !isOpaqueSupabaseKey(trimmed) && !extraLower.has('authorization')) {
    headers.Authorization = `Bearer ${trimmed}`;
  }
  return { ...headers, ...extra };
}

/**
 * Fetch wrapper for `@supabase/supabase-js` clients.
 *
 * `supabase-js` sets both `apikey` and `Authorization: Bearer <key>` when no user session
 * token is active (including `auth.admin.*`, unauthenticated REST/RPC, and server Storage calls).
 * For opaque keys, this strips `Authorization` ONLY when it repeats the project API key verbatim,
 * preserving any signed-in user's own session JWT.
 *
 * When `baseFetch` is omitted, `globalThis.fetch` is resolved at call time so runtime polyfills
 * and test stubs apply even after module-load client initialization.
 */
export function withOpaqueKeyFetch(supabaseKey, baseFetch) {
  const trimmed = typeof supabaseKey === 'string' ? supabaseKey.trim() : '';
  const invoke = (input, init) => (baseFetch ?? globalThis.fetch)(input, init);
  if (!isOpaqueSupabaseKey(trimmed)) return baseFetch ?? invoke;

  return (input, init) => {
    const hasInitHeaders = init?.headers != null;
    const reqHeaders = hasInitHeaders
      ? new Headers(init.headers)
      : input instanceof Request
        ? new Headers(input.headers)
        : null;
    if (!reqHeaders) return invoke(input, init);

    const auth = reqHeaders.get('authorization');
    const bearerMatch = auth?.trim().match(/^bearer\s+(.+)$/i);
    if (bearerMatch && bearerMatch[1] === trimmed) {
      reqHeaders.delete('authorization');
      if (input instanceof Request && !hasInitHeaders) {
        return invoke(new Request(input, { headers: reqHeaders }), init);
      }
      return invoke(input, { ...init, headers: reqHeaders });
    }
    return invoke(input, init);
  };
}
