/**
 * One structured log line per connect step, so a failed Google / Microsoft connect leaves a trail that can be
 * diagnosed later (Eric, 2026-11-28: a customer's connect was blocked and nothing was logged).
 *
 * What a line carries: the step, the outcome, a sanitized reason, the provider, the requested capabilities, the
 * return surface, a non-reversible owner reference, and a `flow` reference shared by /start and /callback.
 *
 * What a line never carries: the authorization code, tokens, client secrets, the state, the PKCE verifier, the
 * binding cookie, or a plain email address.
 *
 * Joining the two ends:
 * - /start and /callback both log `flow` = sha256(state)[0..12]; the state string is the same at both ends.
 * - A `start` with no `callback` for the same flow means the customer never came back. Google's own "app is being
 *   tested" or "access blocked" page does not redirect, so this is the only trace it leaves.
 *
 * Finding one customer's lines: `owner_ref` = sha256(lowercased email)[0..12]. Compute it locally to search; it is
 * not reversible from the log.
 */
import crypto from 'node:crypto';

export const OAUTH_LOG_EVENT = 'connected_apps.oauth';

export type OAuthLogStep = 'start' | 'callback';
export type OAuthLogStage =
  | 'consent_url'
  | 'config'
  | 'state'
  | 'enablement'
  | 'provider_redirect'
  | 'missing_code'
  | 'token_exchange'
  | 'identity'
  | 'save'
  | 'connected';

export interface OAuthLogEvent {
  step: OAuthLogStep;
  outcome: 'ok' | 'error';
  stage: OAuthLogStage;
  reason?: string;
  provider?: string;
  caps?: string[];
  /** Path of the return page only (e.g. /app or /opportunity-map), never its query. */
  return_path?: string;
  owner_ref?: string;
  owner_domain?: string;
  flow?: string;
  /** The provider's own error_description, sanitized (see sanitizeProviderText). */
  provider_detail?: string;
  /** Scopes the provider granted, on success (scope names are public, not secrets). */
  granted_scopes?: string[];
}

const ref = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

/** Correlates /start and /callback without logging the state itself. */
export const flowRef = (state: string | null | undefined): string | undefined => (state ? ref(String(state)) : undefined);

export function ownerFields(email: string | null | undefined): { owner_ref?: string; owner_domain?: string } {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return {};
  const at = e.lastIndexOf('@');
  return { owner_ref: ref(e), ...(at > 0 ? { owner_domain: e.slice(at + 1).slice(0, 80) } : {}) };
}

export function returnPath(returnTo: string | null | undefined): string | undefined {
  if (!returnTo) return undefined;
  try {
    return new URL(returnTo, 'https://x.invalid').pathname.slice(0, 80);
  } catch {
    return undefined;
  }
}

/** A sanitized reason code: short, and only characters an error code uses. */
export function reasonCode(raw: unknown): string {
  return String(raw ?? '').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 60) || 'unknown';
}

/**
 * Provider-written text (error_description), made safe to log:
 * - control characters become spaces and whitespace is collapsed;
 * - email addresses are masked;
 * - anything shaped like a token or key (24+ characters of [A-Za-z0-9._~+/=-]) is masked;
 * - the result is capped at 300 characters.
 *
 * Microsoft's AADSTS codes (e.g. "AADSTS65001") and Google's plain sentences survive this.
 */
export function sanitizeProviderText(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const s = String(raw)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/[A-Za-z0-9._~+/=-]{24,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  return s || undefined;
}

export type OAuthLogger = (line: string, level: 'info' | 'warn' | 'error') => void;

const defaultLogger: OAuthLogger = (line, level) => {
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
};

let logger: OAuthLogger = defaultLogger;
/** Tests only. */
export function setOAuthLoggerForTest(l: OAuthLogger | null): void {
  logger = l ?? defaultLogger;
}

/**
 * Emit one JSON line. A customer who cancels (access_denied) is logged at warn, not error: it's a normal outcome.
 * Logging never throws into the flow.
 */
export function logOAuth(e: OAuthLogEvent): void {
  try {
    const level = e.outcome === 'ok' ? 'info' : e.reason === 'access_denied' ? 'warn' : 'error';
    const clean: Record<string, unknown> = { event: OAUTH_LOG_EVENT };
    for (const [k, v] of Object.entries(e)) if (v !== undefined && !(Array.isArray(v) && !v.length)) clean[k] = v;
    logger(JSON.stringify(clean), level);
  } catch {
    /* never break a connect over a log line */
  }
}
