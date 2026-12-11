/**
 * POST /api/admin/orbital/approve
 * Body: { pr, head_sha, decision: 'approve' | 'decline', note? }
 *
 * Eric's Supabase session only. The email must be in ORBITAL_OWNER_EMAILS, and the access token must be aal2.
 * The shared admin password (x-admin-password) and the writer token (x-orbital-token) are rejected even when a
 * session is also present. This route does not read or write orbital_status. The evidence is the GitHub check
 * run `orbital/owner-approval` on head_sha, created by the GitHub App.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserSession } from '@/lib/api-auth';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { aalFromAccessToken, orbitalOwnerEmails, ownerMfaOk } from '@/lib/orbital/owner-auth';
import { loadPullForApproval, recordOwnerDecision } from '@/lib/orbital/github-app';

export const dynamic = 'force-dynamic';

const SHA = /^[0-9a-f]{40}$/i;

function reject(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status, headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  const ip = getClientIP(request);
  const rl = await checkRateLimit(`orbital-approve:${ip}`, 20, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  if (request.headers.get('x-admin-password') || request.headers.get('x-orbital-token')) {
    return reject(401, 'The shared admin password and x-orbital-token cannot record owner approval.');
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
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(400, 'Body must be a JSON object.');
  const b = body as { pr?: unknown; head_sha?: unknown; decision?: unknown; note?: unknown };
  const pr = typeof b.pr === 'number' ? b.pr : typeof b.pr === 'string' && /^#?\d{1,6}$/.test(b.pr) ? Number(b.pr.replace('#', '')) : NaN;
  const head = typeof b.head_sha === 'string' ? b.head_sha.toLowerCase() : '';
  const decision = b.decision === 'approve' || b.decision === 'decline' ? b.decision : null;
  const note = typeof b.note === 'string' ? b.note.slice(0, 500) : null;
  if (!Number.isInteger(pr) || pr <= 0 || !SHA.test(head) || !decision) return reject(400, 'Body must be { pr, head_sha, decision: approve|decline, note? }.');

  let live: { headSha: string; verify: 'success' | 'failure' | 'pending' | 'missing' };
  try { live = await loadPullForApproval(pr); } catch (e) { return reject(502, `Could not re-read the PR: ${(e as Error).message}`); }
  if (live.headSha.toLowerCase() !== head) return reject(409, `Head moved: this request is for ${head.slice(0, 9)}, the PR is at ${live.headSha.slice(0, 9)}.`);
  if (decision === 'approve' && live.verify !== 'success') return reject(409, `verify is ${live.verify} on ${head.slice(0, 9)}.`);

  const recorded = await recordOwnerDecision({ pr, headSha: head, decision, note });
  if (!recorded.ok) return reject(502, recorded.error);
  const message = decision === 'approve' ? `Owner approval by Eric via Orbital for ${head}` : (note?.trim() || `Owner declined ${head} via Orbital`);
  return NextResponse.json({ success: true, message, data: { pr, head_sha: head, decision, check_id: recorded.checkId } }, { headers: { 'cache-control': 'no-store' } });
}
