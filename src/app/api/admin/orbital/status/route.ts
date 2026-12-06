/**
 * POST /api/admin/orbital/status: agents and Release Bay update the Orbital board (admin only).
 * Body (JSON): { kind: 'agent', agent, state, job } · { kind: 'item', id, phase, pr?, title?, agent?, why?, say?,
 * next?, approve? } · { kind: 'batch', items: [{ pr, note? }], approved?, say?, title? } · { kind: 'delete_item', id }.
 * Auth: admin (session, 2FA, or the shared password in `x-admin-password`), OR the Release Bay writer token in
 * `x-orbital-token` (ORBITAL_WRITER_TOKEN; this route only; see src/lib/orbital/writer-token.ts). A request that
 * presents the token is judged on the token alone. Anything email-shaped is stripped before it is stored.
 * Writes only to orbital_status (service role). It cannot approve, merge or deploy anything.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-identity';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { validateStatusWrite } from '@/lib/orbital/state';
import { WRITER_ACTOR, WRITER_HEADER, verifyWriterToken } from '@/lib/orbital/writer-token';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const ip = getClientIP(request);
  const rl = await checkRateLimit(`orbital-write:${ip}`, 60, 60);
  if (!rl.allowed) return rateLimitResponse(rl);
  const token = request.headers.get(WRITER_HEADER);
  let actor: string;
  if (token !== null) {
    if (!verifyWriterToken(token)) return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    actor = WRITER_ACTOR;
  } else {
    const auth = await verifyAdminAuth(request, request.headers.get('x-admin-password'));
    if (!auth.ok) return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    actor = auth.actorEmail;
  }

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ success: false, message: 'Body must be JSON' }, { status: 400 }); }
  const v = validateStatusWrite(body, new Date().toISOString(), actor);
  if (!v.ok) return NextResponse.json({ success: false, message: v.error }, { status: 400 });

  const db = getWriteClient().from('orbital_status');
  const { error, count } = (v.row.data as { delete?: boolean }).delete
    ? await db.delete({ count: 'exact' }).eq('key', v.row.key)
    : await db.upsert(v.row, { onConflict: 'key', count: 'exact' });
  if (error) return NextResponse.json({ success: false, message: `write failed: ${error.message}` }, { status: 500 });
  return NextResponse.json({ success: true, message: `${v.row.key} ${(v.row.data as { delete?: boolean }).delete ? 'deleted' : 'saved'}`, data: { key: v.row.key, rows: count } });
}
