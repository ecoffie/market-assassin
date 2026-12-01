/**
 * GET /api/admin/orbital/state: the Mindy Orbital board (admin only). Admin auth via verifyAdminAuth (session, 2FA, or
 * the shared password in the `x-admin-password` header, never the URL). 401 with no data when unauthenticated.
 * Rate-limited per IP; the gathered state is cached for 45 s per server instance (GitHub reads stay well under the
 * unauthenticated limit at a 30 s poll). Missing tables are "unavailable", never 0.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-identity';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { gatherOrbital } from '@/lib/orbital/sources';
import { buildState, type OrbitalState } from '@/lib/orbital/state';

export const dynamic = 'force-dynamic';
const TTL_MS = 45_000;
let cached: { at: number; state: OrbitalState } | null = null;

export async function GET(request: NextRequest) {
  const ip = getClientIP(request);
  const rl = await checkRateLimit(`orbital:${ip}`, 12, 60);
  if (!rl.allowed) return rateLimitResponse(rl);
  const auth = await verifyAdminAuth(request, request.headers.get('x-admin-password'));
  if (!auth.ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'cache-control': 'no-store' } });

  if (!cached || Date.now() - cached.at > TTL_MS) cached = { at: Date.now(), state: buildState(await gatherOrbital()) };
  // build: the deployment serving this response, so an Orbital tab left open across a release can offer a reload
  return NextResponse.json({ ...cached.state, build: process.env.VERCEL_GIT_COMMIT_SHA || null }, { headers: { 'cache-control': 'private, no-store' } });
}
