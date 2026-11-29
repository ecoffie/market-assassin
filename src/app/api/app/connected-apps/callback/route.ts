/**
 * GET /api/app/connected-apps/callback — the provider redirect. No Mindy header arrives here, so identity and
 * workspace come ONLY from the signed state bound at /start. Exchanges the code server-side, records the
 * provider's own identity for the grant, and returns to the conversation. Errors are sanitized codes, and
 * every outcome leaves one structured server log line (oauth-log.ts).
 */
import { NextRequest, NextResponse } from 'next/server';
import { connectedAppsEnabledFor, connectedAppsSecrets } from '@/lib/connected-apps/config';
import { BINDING_COOKIE, BINDING_COOKIE_PATH, exchangeCode, fetchIdentity, OAuthError, verifyState } from '@/lib/connected-apps/oauth';
import { saveConnection } from '@/lib/connected-apps/store';
import { RESULT_COOKIE, resultCookieValue } from '@/lib/connected-apps/result-cookie';
import { flowRef, logOAuth, ownerFields, reasonCode, returnPath, sanitizeProviderText, type OAuthLogEvent, type OAuthLogStage } from '@/lib/connected-apps/oauth-log';

function back(request: NextRequest, path: string, params: Record<string, string>): NextResponse {
  const u = new URL(path, request.nextUrl.origin);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = NextResponse.redirect(u, 303);
  // One use: the binding cookie is cleared on every outcome.
  res.cookies.set(BINDING_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: BINDING_COOKIE_PATH, maxAge: 0 });
  // The outcome also rides in a short-lived cookie the file control reads once (see result-cookie.ts).
  res.cookies.set(RESULT_COOKIE, resultCookieValue(params), { httpOnly: false, secure: true, sameSite: 'lax', path: '/', maxAge: 300 });
  return res;
}

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const flow = flowRef(q.get('state'));
  // Every outcome below leaves one structured line (oauth-log.ts): never the code, tokens, state or a plain email.
  const fail = (stage: OAuthLogStage, reason: string, extra: Partial<OAuthLogEvent> = {}) =>
    logOAuth({ step: 'callback', outcome: 'error', stage, reason: reasonCode(reason), flow, ...extra });

  if (!connectedAppsSecrets()) {
    fail('config', 'not_configured');
    return back(request, '/app', { connect: 'error', reason: 'not_configured' });
  }
  // Signature, expiry AND browser binding: a consent link opened in a different browser changes nothing.
  const verified = verifyState(q.get('state') || '', request.cookies.get(BINDING_COOKIE)?.value);
  if (!verified.ok) {
    // The provider's own error still tells us what happened, even when the state is unusable.
    fail('state', verified.reason, { provider_detail: q.get('error') ? sanitizeProviderText(`${q.get('error')}: ${q.get('error_description') || ''}`) : undefined });
    return back(request, '/app', { connect: 'error', reason: verified.reason });
  }
  const { payload, verifier } = verified;
  const who: Partial<OAuthLogEvent> = { provider: payload.provider, caps: payload.caps, return_path: returnPath(payload.returnTo), ...ownerFields(payload.ownerEmail) };
  if (!connectedAppsEnabledFor(payload.ownerEmail)) {
    fail('enablement', 'not_enabled', who);
    return back(request, payload.returnTo, { connect: 'error', reason: 'not_enabled' });
  }
  // The customer cancelled or the tenant refused (e.g. admin consent required): say so, change nothing.
  if (q.get('error')) {
    fail('provider_redirect', String(q.get('error')), { ...who, provider_detail: sanitizeProviderText(q.get('error_description')) });
    return back(request, payload.returnTo, { connect: 'error', reason: String(q.get('error')).slice(0, 40), provider: payload.provider });
  }
  const code = q.get('code');
  if (!code) {
    fail('missing_code', 'missing_code', who);
    return back(request, payload.returnTo, { connect: 'error', reason: 'missing_code', provider: payload.provider });
  }
  let stage: OAuthLogStage = 'token_exchange';
  try {
    const tokens = await exchangeCode(payload.provider, code, verifier);
    stage = 'identity';
    const account = await fetchIdentity(payload.provider, tokens.accessToken);
    stage = 'save';
    const saved = await saveConnection({ scopeKey: payload.scopeKey, ownerEmail: payload.ownerEmail, provider: payload.provider, accountId: account.accountId, email: account.email, name: account.name, tokens });
    logOAuth({ step: 'callback', outcome: 'ok', stage: 'connected', flow, ...who, granted_scopes: tokens.grantedScopes.slice(0, 20) });
    return back(request, payload.returnTo, { connect: 'ok', provider: payload.provider, connection: saved.id });
  } catch (err) {
    const reason = err instanceof OAuthError ? err.code : 'connect_failed';
    fail(stage, reason, { ...who, provider_detail: err instanceof OAuthError ? sanitizeProviderText(err.detail) : sanitizeProviderText((err as Error)?.name) });
    return back(request, payload.returnTo, { connect: 'error', reason: reason.slice(0, 40), provider: payload.provider });
  }
}
