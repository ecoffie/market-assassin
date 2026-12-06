/**
 * The two old government market-research surfaces redirect to the current workspace, /app/market-research
 * (/gov site audit, 2026-11-30).
 *
 *   /agency                 Sign-in was broken: it sent only an email to /api/auth/mi-login, which requires a password,
 *                           so every attempt returned 400 "Password is required".
 *   /gov/market-research    The old workspace: no sign-in link, no CUI warning, the requirement text in a GET query
 *                           string, a "Data as of" freshness date, and a count that defaulted a missing value to 0.
 *
 * Redirecting replaces them with the maintained workspace instead of repairing two copies. 307 (temporary), so the
 * targets can change; not host-scoped, so previews behave the same. The page files stay for now (unreachable behind
 * the redirect); removing them is a separate clean-up.
 */
export const GOV_WORKSPACE_REDIRECTS = {
  '/agency': '/app/market-research',
  '/gov/market-research': '/app/market-research',
} as const;

export function govWorkspaceRedirects(): Array<{ source: string; destination: string; permanent: false }> {
  return Object.entries(GOV_WORKSPACE_REDIRECTS).map(([source, destination]) => ({ source, destination, permanent: false }));
}
