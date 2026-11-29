/**
 * Per-account trace on production (Agent 4 / Eric, 2026-11-29, for the scheduled Ask Mindy regression).
 *
 * The chat route streams `trace` / `trace_usage` events (each tool's result excerpt, token usage) only when
 * ASK_MINDY_TRACE_EVENTS is on AND the deploy is not production. The scheduled regression grades production answers
 * against their own tool evidence, so it needs those events for ONE dedicated test account. ASK_MINDY_TRACE_ACCOUNTS
 * lists exact emails that get them on any deploy.
 *
 * Rules (approved design):
 * - exact match on the VERIFIED session email (the caller passes auth.email, never a body email);
 * - no wildcard: '*' (or any entry that is not a plain email) is dropped, never treated as "everyone";
 * - default empty = off.
 * The events carry only that user's own turn (their tools' results back to themselves), never anyone else's data.
 */
type Env = Record<string, string | undefined>;

const EMAIL = /^[^\s@*,]+@[^\s@*,]+\.[^\s@*,]+$/;

/** Exact, lower-cased emails. A wildcard or anything that is not a plain email is rejected. */
export function parseTraceAccounts(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(',')) {
    const e = part.trim().toLowerCase();
    if (e && EMAIL.test(e)) out.add(e);
  }
  return out;
}

/** True only when the verified session email is listed exactly. */
export function traceAccountEnabled(verifiedEmail: string | null | undefined, env: Env = process.env): boolean {
  if (!verifiedEmail) return false;
  return parseTraceAccounts(env.ASK_MINDY_TRACE_ACCOUNTS).has(verifiedEmail.trim().toLowerCase());
}
