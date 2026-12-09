/**
 * POST   /api/app/push-token  { email, token, platform }  — register this device for push
 * DELETE /api/app/push-token  { email, token }            — unregister (sign-out / opt-out)
 *
 * Called by src/components/NativeBridge.tsx inside the Mindy iOS/Android app.
 * Identity = the verified MI session (requireMIAuthSession), never the body alone.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { signPushRevokeToken, verifyPushRevokeToken } from '@/lib/push/revoke-token';
import { acquirePushTokenLease } from '@/lib/push/token-lease';

export const dynamic = 'force-dynamic';

const TOKEN_RE = /^[A-Za-z0-9:_\-.]{20,4096}$/;

function parse(body: Record<string, unknown>) {
  const email = typeof body.email === 'string' ? body.email.toLowerCase().trim() : '';
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const platform = body.platform === 'ios' || body.platform === 'android' ? body.platform : null;
  const revokeToken = typeof body.revokeToken === 'string' ? body.revokeToken.trim() : '';
  return { email, token, platform, revokeToken };
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const { email, token, platform } = parse(body);
  if (!email || !TOKEN_RE.test(token) || !platform) {
    return NextResponse.json({ success: false, error: 'email, token and platform are required' }, { status: 400 });
  }
  const auth = requireMIAuthSession(request, email);
  if (!auth.ok) return auth.response;

  const release = await acquirePushTokenLease(token);
  if (!release) return NextResponse.json({ success: false, error: 'Device update temporarily unavailable. Retry shortly.' }, { status: 503 });
  try {
    const now = new Date().toISOString();
    const { error } = await getWriteClient()
      .from('mobile_push_tokens')
      .upsert(
        { user_email: email, token, platform, last_seen_at: now, disabled_at: null, disabled_reason: null },
        { onConflict: 'token' },
      );
    if (error) {
      console.error('[push-token] upsert failed', error.message);
      return NextResponse.json({ success: false, error: 'Could not register device' }, { status: 500 });
    }
    const revokeToken = signPushRevokeToken(email, token);
    return NextResponse.json({ success: true, ...(revokeToken ? { revokeToken } : {}) });
  } finally {
    await release();
  }
}

export async function DELETE(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const { email, token, revokeToken } = parse(body);
  if (!email || !TOKEN_RE.test(token)) {
    return NextResponse.json({ success: false, error: 'email and token are required' }, { status: 400 });
  }
  // Authorize via EITHER a live verified MI session OR the device-scoped HMAC revocation token
  // minted on POST (which can only disable this exact email+token after local sign-out/restart).
  const hasRevokeProof = verifyPushRevokeToken(revokeToken, email, token);
  if (!hasRevokeProof) {
    const auth = requireMIAuthSession(request, email);
    if (!auth.ok) return auth.response;
  }

  const release = await acquirePushTokenLease(token);
  if (!release) return NextResponse.json({ success: false, error: 'Device update temporarily unavailable. Retry shortly.' }, { status: 503 });
  try {
    const { error } = await getWriteClient()
      .from('mobile_push_tokens')
      .update({ disabled_at: new Date().toISOString(), disabled_reason: 'user_unregistered' })
      .eq('token', token)
      .eq('user_email', email);
    if (error) {
      console.error('[push-token] disable failed', error.message);
      return NextResponse.json({ success: false, error: 'Could not unregister device' }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  } finally {
    await release();
  }
}
