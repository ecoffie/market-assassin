/**
 * The ambassador monthly fair-use cap (owner, 2026-11-16: "max at 5,000"). ONE source of truth:
 * the MCP metering (store.ts) enforces it and the public /ambassadors page and the admin page
 * render it, so the published number can never drift from the enforced one (Codex on #2084).
 * No KV or server-only imports here, so any page can read it.
 */
export function resolveAmbassadorCap(raw: string | undefined): number {
  return Math.max(0, Number(raw ?? '5000') || 0);
}

export const AMBASSADOR_MONTHLY_CREDIT_CAP = resolveAmbassadorCap(process.env.AMBASSADOR_MONTHLY_CREDIT_CAP);
