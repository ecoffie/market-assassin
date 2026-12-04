/**
 * Old and short trust URLs. The data-trust pages are public at /trust and /trust/enterprise
 * (src/app/trust). They used to live at /app/trust, which robots.txt blocks under /app/, so the old
 * paths and the /security shorthand redirect to the public pages.
 *
 * 307 (temporary) so the targets can move later without permanent browser caching. Not host-scoped:
 * the old /app/trust pages are gone on every host, so the redirect must work on every host too
 * (preview builds included).
 */
export const TRUST_URL_ALIASES = {
  '/app/trust': '/trust',
  '/app/trust/enterprise': '/trust/enterprise',
  '/security': '/trust',
} as const;

export type TrustUrlAlias = keyof typeof TRUST_URL_ALIASES;

/** Temporary redirects for next.config. */
export function trustAliasRedirects(): Array<{
  source: string;
  destination: string;
  permanent: false;
}> {
  return (Object.entries(TRUST_URL_ALIASES) as Array<[TrustUrlAlias, string]>).map(
    ([source, destination]) => ({ source, destination, permanent: false }),
  );
}
