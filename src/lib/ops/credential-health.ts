/**
 * Daily key and OAuth-client health (Agent 4, 2026-11-29; Eric spent ~3 hours one week re-entering and debugging keys).
 *
 * For each external credential: the cheapest AUTHENTICATED no-op call, classified as
 *   pass            the provider accepted the credential
 *   fail            the provider rejected it (401/403, invalid_client, domain not verified, required key missing)
 *   unknown         we could not tell: network error, timeout, 429 throttling, 5xx. NEVER reported as fail.
 *   not_configured  an optional credential that is not set (e.g. connected apps not enabled yet)
 *
 * Secrecy rules (tested): a key, its prefix or any response body is never returned, logged or emailed. From a response
 * we keep only the HTTP status and, for OAuth and Resend errors, ONE allow-listed error code.
 *
 * Network calls are injected (`fetchImpl`) so every classification is unit-tested without touching providers.
 */
import { createSign } from 'node:crypto';
import { clientCreds, endpoints, redirectUri } from '@/lib/connected-apps/config';
import { samKeySlots } from '@/lib/sam/key-health';

export type CredentialStatus = 'pass' | 'fail' | 'unknown' | 'not_configured';

export interface CredentialResult {
  /** Stable name, e.g. "anthropic", "sam:SAM_API_KEY", "oauth:google". Never contains a secret. */
  credential: string;
  status: CredentialStatus;
  /** HTTP status of the decisive call, or null when no response arrived. */
  http_status: number | null;
  /** A fixed reason code from REASONS, never provider text. */
  reason: Reason;
  /** For reason duplicate_key: the credential whose result this one shares (a name, never a value). */
  same_as?: string;
}

export const REASONS = [
  'ok', 'missing', 'rejected', 'throttled', 'provider_error', 'network_error', 'timeout', 'unexpected_status',
  'invalid_client', 'unauthorized_client', 'domain_not_verified', 'domain_missing', 'restricted_key',
  'duplicate_key', 'discovery_failed', 'malformed',
] as const;
export type Reason = (typeof REASONS)[number];

type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;
const UA = 'mindy-credential-health/1';

/** One call with a timeout. Returns the Response, or a classified "no response". Never throws. */
async function call(fetchImpl: FetchLike, url: string, init: RequestInit = {}): Promise<Response | 'timeout' | 'network_error'> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: ctl.signal, headers: { 'user-agent': UA, ...(init.headers as Record<string, string> | undefined) } });
  } catch (e) {
    return (e as Error)?.name === 'AbortError' ? 'timeout' : 'network_error';
  } finally {
    clearTimeout(t);
  }
}

/** Read one string field from a JSON body; anything else in the body is discarded unread. */
async function field(res: Response, name: string): Promise<string | null> {
  try {
    const j = (await res.json()) as Record<string, unknown>;
    const v = j?.[name];
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

function noResponse(credential: string, r: 'timeout' | 'network_error'): CredentialResult {
  return { credential, status: 'unknown', http_status: null, reason: r };
}

/** Generic API-key classification by status: 2xx pass, 401/403 fail, 429/5xx unknown. */
function byStatus(credential: string, status: number): CredentialResult {
  if (status >= 200 && status < 300) return { credential, status: 'pass', http_status: status, reason: 'ok' };
  if (status === 401 || status === 403) return { credential, status: 'fail', http_status: status, reason: 'rejected' };
  if (status === 429) return { credential, status: 'unknown', http_status: status, reason: 'throttled' };
  if (status >= 500) return { credential, status: 'unknown', http_status: status, reason: 'provider_error' };
  return { credential, status: 'unknown', http_status: status, reason: 'unexpected_status' };
}

export async function checkAnthropic(env: Env, fetchImpl: FetchLike): Promise<CredentialResult> {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return { credential: 'anthropic', status: 'fail', http_status: null, reason: 'missing' };
  const res = await call(fetchImpl, 'https://api.anthropic.com/v1/models?limit=1', {
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
  });
  if (typeof res === 'string') return noResponse('anthropic', res);
  return byStatus('anthropic', res.status);
}

/**
 * SAM keys. The ROTATION keys come from the same source the SAM sync jobs rotate through (samKeySlots in
 * src/lib/sam/key-health.ts: SAM_API_KEY_1..10, SAM_API_KEY, SAM_API_KEY_BACKUP, de-duplicated by value), so every
 * rotated key is probed. 2026-11-29 first live run: the sync rotated _2/_3 while this check never looked at them.
 * Specialty keys are read by single features and are not in the rotation. One call per DISTINCT key value (the SAM
 * quota is shared and metered); a duplicate reports the first slot's result with reason duplicate_key.
 */
export const SAM_SPECIALTY_KEY_VARS = [
  'SAM_GOV_API_KEY', 'SAM_ENTITY_API_KEY', 'SAM_CONTRACT_AWARDS_API_KEY', 'SAM_SUBAWARD_API_KEY', 'SAM_HIERARCHY_API_KEY',
] as const;
/** Every SAM env var name that can hold a key (rotation slots + specialty), for coverage checks such as expiry. */
export const SAM_KEY_VARS = [
  ...Array.from({ length: 10 }, (_, i) => `SAM_API_KEY_${i + 1}`), 'SAM_API_KEY', 'SAM_API_KEY_BACKUP', ...SAM_SPECIALTY_KEY_VARS,
] as const;

/** Today in SAM's MM/DD/YYYY. One opportunities search with limit=1: the smallest authenticated SAM request. */
function samDate(d: Date): string {
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;
}

export async function checkSamKeys(env: Env, fetchImpl: FetchLike, now = new Date()): Promise<CredentialResult[]> {
  const out: CredentialResult[] = [];
  const byValue = new Map<string, CredentialResult>();
  const rotation = samKeySlots(env as NodeJS.ProcessEnv);
  if (rotation.length === 0) out.push({ credential: 'sam:rotation', status: 'fail', http_status: null, reason: 'missing' });

  const probe = async (credential: string, key: string) => {
    const seen = byValue.get(key);
    if (seen) {
      out.push({ credential, status: seen.status, http_status: seen.http_status, reason: 'duplicate_key', same_as: seen.credential });
      return;
    }
    const day = samDate(now);
    const url = `https://api.sam.gov/opportunities/v2/search?limit=1&postedFrom=${encodeURIComponent(day)}&postedTo=${encodeURIComponent(day)}&api_key=${encodeURIComponent(key)}`;
    const res = await call(fetchImpl, url);
    // 429 = throttled → unknown (byStatus), never fail: a rate-limited key still authenticates.
    const r = typeof res === 'string' ? noResponse(credential, res) : byStatus(credential, res.status);
    byValue.set(key, r);
    out.push(r);
  };

  for (const { slot, key } of rotation) await probe(`sam:${slot}`, key);
  for (const name of SAM_SPECIALTY_KEY_VARS) {
    const key = (env[name] || '').trim();
    if (!key) { out.push({ credential: `sam:${name}`, status: 'not_configured', http_status: null, reason: 'missing' }); continue; }
    await probe(`sam:${name}`, key);
  }
  return out;
}

export const RESEND_SENDING_DOMAIN = 'mail.getmindy.ai';

export async function checkResend(env: Env, fetchImpl: FetchLike): Promise<CredentialResult> {
  const credential = 'resend';
  const key = env.RESEND_API_KEY;
  if (!key) return { credential, status: 'fail', http_status: null, reason: 'missing' };
  const res = await call(fetchImpl, 'https://api.resend.com/domains', { headers: { authorization: `Bearer ${key}` } });
  if (typeof res === 'string') return noResponse(credential, res);
  if (res.status === 401 || res.status === 403) {
    // A sending-only (restricted) key authenticates but may not list domains: the key works, the domain is unchecked.
    const name = await field(res, 'name');
    if (name === 'restricted_api_key') return { credential, status: 'pass', http_status: res.status, reason: 'restricted_key' };
    return { credential, status: 'fail', http_status: res.status, reason: 'rejected' };
  }
  if (!res.ok) return byStatus(credential, res.status);
  try {
    const j = (await res.json()) as { data?: Array<{ name?: unknown; status?: unknown }> };
    const d = (j.data || []).find((x) => x?.name === RESEND_SENDING_DOMAIN);
    if (!d) return { credential, status: 'fail', http_status: res.status, reason: 'domain_missing' };
    if (d.status !== 'verified') return { credential, status: 'fail', http_status: res.status, reason: 'domain_not_verified' };
    return { credential, status: 'pass', http_status: res.status, reason: 'ok' };
  } catch {
    return { credential, status: 'unknown', http_status: res.status, reason: 'unexpected_status' };
  }
}

/**
 * OAuth client check without user consent: discovery, then the token endpoint with the real client credentials and a
 * deliberately invalid authorization code. A valid client gets `invalid_grant` (the code is bad); a bad secret or
 * unknown client gets `invalid_client` / `unauthorized_client`. No token is ever issued.
 */
export async function checkOAuthClient(provider: 'google' | 'microsoft', env: Env, fetchImpl: FetchLike): Promise<CredentialResult> {
  const credential = `oauth:${provider}`;
  const creds = clientCreds(provider, env);
  if (!creds) return { credential, status: 'not_configured', http_status: null, reason: 'missing' };
  const tenant = env.CONNECTED_APPS_MICROSOFT_TENANT || 'common';
  const discoveryUrl = provider === 'google'
    ? 'https://accounts.google.com/.well-known/openid-configuration'
    : `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/v2.0/.well-known/openid-configuration`;
  const disc = await call(fetchImpl, discoveryUrl);
  if (typeof disc === 'string') return noResponse(credential, disc);
  if (!disc.ok) return { credential, status: 'unknown', http_status: disc.status, reason: 'discovery_failed' };

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: 'mindy-credential-health-check-invalid-code',
    redirect_uri: redirectUri(env),
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
  });
  const res = await call(fetchImpl, endpoints(provider, env).token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (typeof res === 'string') return noResponse(credential, res);
  const code = await field(res, 'error');
  if (code === 'invalid_grant') return { credential, status: 'pass', http_status: res.status, reason: 'ok' };
  if (code === 'invalid_client') return { credential, status: 'fail', http_status: res.status, reason: 'invalid_client' };
  if (code === 'unauthorized_client') return { credential, status: 'fail', http_status: res.status, reason: 'unauthorized_client' };
  if (res.status === 429) return { credential, status: 'unknown', http_status: res.status, reason: 'throttled' };
  if (res.status >= 500) return { credential, status: 'unknown', http_status: res.status, reason: 'provider_error' };
  return { credential, status: 'unknown', http_status: res.status, reason: 'unexpected_status' };
}

/**
 * GCP service account (GCP_SA_JSON, the BigQuery key). 1c, 2026-12-13: a rotated key stopped the weekly awards ingest
 * for days and nothing probed it. The cheapest AUTHENTICATED call is the service-account token exchange: sign a JWT
 * with the private key and POST it to the token endpoint. A live key gets 200 (the access token in the body is never
 * read); a rotated, revoked or deleted key gets 400 `invalid_grant`. Proves the key authenticates, NOT that the account
 * still holds BigQuery roles (a permission loss shows as a 403 on the first query, which this does not run).
 */
export const GCP_CREDENTIAL = 'gcp:service-account';
const GCP_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Same three env shapes the BigQuery client accepts: raw JSON, JSON with escaped \n, or base64 JSON. */
function parseServiceAccount(raw: string): { client_email?: unknown; private_key?: unknown; private_key_id?: unknown; token_uri?: unknown } | null {
  const t = raw.trim();
  const tryParse = (x: string) => { try { const v = JSON.parse(x); return v && typeof v === 'object' ? v : null; } catch { return null; } };
  if (t.startsWith('{')) return tryParse(t) ?? tryParse(t.replace(/\\n/g, '\n'));
  return tryParse(Buffer.from(t, 'base64').toString('utf8'));
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export async function checkGcpServiceAccount(env: Env, fetchImpl: FetchLike, now = new Date()): Promise<CredentialResult> {
  const credential = GCP_CREDENTIAL;
  const raw = (env.GCP_SA_JSON || '').trim();
  if (!raw) return { credential, status: 'fail', http_status: null, reason: 'missing' };
  const sa = parseServiceAccount(raw);
  if (!sa || typeof sa.client_email !== 'string' || typeof sa.private_key !== 'string') {
    return { credential, status: 'fail', http_status: null, reason: 'malformed' };
  }
  // Only Google's own token endpoint: a token_uri from the env is never followed anywhere else.
  const aud = GCP_TOKEN_URL;
  const iat = Math.floor(now.getTime() / 1000);
  let assertion: string;
  try {
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(typeof sa.private_key_id === 'string' ? { kid: sa.private_key_id } : {}) }));
    const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/bigquery.readonly', aud, iat, exp: iat + 300 }));
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    // A double-escaped env value leaves literal \\n in the PEM; restore real newlines before signing.
    assertion = `${header}.${claims}.${b64url(signer.sign(sa.private_key.replace(/\\n/g, '\n')))}`;
  } catch {
    return { credential, status: 'fail', http_status: null, reason: 'malformed' };
  }
  const res = await call(fetchImpl, aud, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  if (typeof res === 'string') return noResponse(credential, res);
  if (res.ok) return { credential, status: 'pass', http_status: res.status, reason: 'ok' }; // body (the token) never read
  const code = await field(res, 'error');
  if (code === 'invalid_grant') return { credential, status: 'fail', http_status: res.status, reason: 'rejected' };
  if (code === 'invalid_client') return { credential, status: 'fail', http_status: res.status, reason: 'invalid_client' };
  if (code === 'unauthorized_client') return { credential, status: 'fail', http_status: res.status, reason: 'unauthorized_client' };
  return byStatus(credential, res.status);
}

export async function runCredentialHealth(env: Env = process.env, fetchImpl: FetchLike = fetch, now = new Date()): Promise<CredentialResult[]> {
  const [anthropic, sam, resend, google, microsoft, gcp] = await Promise.all([
    checkAnthropic(env, fetchImpl),
    checkSamKeys(env, fetchImpl, now),
    checkResend(env, fetchImpl),
    checkOAuthClient('google', env, fetchImpl),
    checkOAuthClient('microsoft', env, fetchImpl),
    checkGcpServiceAccount(env, fetchImpl, now),
  ]);
  return [anthropic, ...sam, resend, google, microsoft, gcp];
}

export function summarize(results: CredentialResult[]): { outcome: 'pass' | 'fail' | 'unknown'; failed: CredentialResult[]; unknown: CredentialResult[]; line: string } {
  const failed = results.filter((r) => r.status === 'fail');
  const unknown = results.filter((r) => r.status === 'unknown');
  const outcome = failed.length ? 'fail' : unknown.length ? 'unknown' : 'pass';
  const line = results.map((r) => `${r.credential}=${r.status}${r.http_status ? `(${r.http_status})` : ''}${r.reason !== 'ok' ? `:${r.reason}` : ''}`).join(' ');
  return { outcome, failed, unknown, line };
}

/** HTML for the ops alert (sendOpsAlert turns it into Slack text): names, statuses, HTTP and reason codes only. */
export function alertHtml(results: CredentialResult[], checkedAt: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const rows = results
    .filter((r) => r.status === 'fail' || r.status === 'unknown')
    .map((r) => `<li><strong>${esc(r.credential)}</strong>: ${r.status}${r.http_status ? ` (HTTP ${r.http_status})` : ''}, ${esc(r.reason)}</li>`)
    .join('');
  return `<p>The daily credential check found a problem (${esc(checkedAt)}).</p><ul>${rows}</ul>`
    + '<p>"fail" means the provider rejected the credential. "unknown" means the check could not reach the provider; it is not a failure.</p>'
    + '<p>Details: run <code>/api/cron/credential-health?test=true</code> as an admin.</p>';
}
