/**
 * POST /api/admin/orbital/run-operation
 * Body: { operationId } — must equal the server constant. No URL, method, or params.
 *
 * Same owner session as POST /api/admin/orbital/approve: Supabase session, email in
 * ORBITAL_OWNER_EMAILS, aal2. The shared admin password and x-orbital-token are rejected.
 * This route does not branch the approve handler.
 *
 * TODO(#2890): call the shared owner-session helper once Max extracts it from approve/route.ts.
 * Until then these checks call the same orbitalOwnerEmails / ownerMfaOk / verifyUserSession pieces.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserSession } from '@/lib/api-auth';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { aalFromAccessToken, orbitalOwnerEmails, ownerMfaOk } from '@/lib/orbital/owner-auth';
import { postOperationEvidence, runApprovedOperation, SYNC_GOV_BUYER_ENTITIES_ID } from '@/lib/orbital/approved-operation';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function reject(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status, headers: { 'cache-control': 'no-store' } });
}

function userIdFromAccessToken(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof json.sub === 'string' && json.sub && !json.sub.includes('@') ? json.sub : null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  const ip = getClientIP(request);
  const rl = await checkRateLimit(`orbital-run-operation:${ip}`, 10, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  if (request.headers.get('x-admin-password') || request.headers.get('x-orbital-token')) {
    return reject(401, 'The shared admin password and x-orbital-token cannot run an operation.');
  }

  const session = await verifyUserSession(request);
  if (!session.authenticated || !session.email) return reject(401, 'Sign in with the owner account. The admin password is not accepted here.');
  if (!orbitalOwnerEmails().has(session.email.toLowerCase())) return reject(403, 'This account is not in ORBITAL_OWNER_EMAILS.');

  const bearer = request.headers.get('authorization')?.slice('Bearer '.length) ?? '';
  const aal = session.aal ?? aalFromAccessToken(bearer);
  const mfa = ownerMfaOk(aal);
  if (!mfa.ok) return reject(403, mfa.reason);

  let body: unknown;
  try { body = await request.json(); } catch { return reject(400, 'Body must be JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(400, 'Body must be { operationId }.');
  const keys = Object.keys(body as Record<string, unknown>);
  if (keys.length !== 1 || keys[0] !== 'operationId') return reject(400, 'Body must be { operationId }. URL, method, and params are fixed on the server.');
  const operationId = (body as { operationId?: unknown }).operationId;
  if (operationId !== SYNC_GOV_BUYER_ENTITIES_ID) return reject(400, 'That operation id is not on the allowlist.');

  const result = await runApprovedOperation(SYNC_GOV_BUYER_ENTITIES_ID, {
    email: session.email,
    aal,
    id: userIdFromAccessToken(bearer),
  }, { operationId: SYNC_GOV_BUYER_ENTITIES_ID });

  if (!result.ok && result.code === 'evidence-not-saved') {
    return NextResponse.json({ success: false, message: result.message, data: result.evidence }, { status: 500, headers: { 'cache-control': 'no-store' } });
  }
  if (!result.ok) {
    const status = result.code === 'not-owner' ? 403 : result.code === 'in-flight' || result.code === 'replay' ? 409 : 400;
    return NextResponse.json({ success: false, message: result.message, outcome: result.outcome }, { status, headers: { 'cache-control': 'no-store' } });
  }

  const posted = await postOperationEvidence(result.evidence);
  return NextResponse.json({ success: true, data: result.evidence, github_posted: posted.posted }, { headers: { 'cache-control': 'no-store' } });
}
