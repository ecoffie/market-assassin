/**
 * Owner approval from the Orbital page. Uses the Supabase session already in this browser.
 * The admin password is not sent. The approve route rejects that password and the writer token.
 */
import { getSupabase } from '@/lib/supabase/client';

export async function ownerApprove(body: { pr: number; head_sha: string; decision: 'approve' | 'decline' }): Promise<{ ok: boolean; message: string }> {
  const supabase = getSupabase();
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  const access = session?.access_token;
  if (!access) return { ok: false, message: 'Sign in with your owner account. The admin password cannot record approval.' };
  const r = await fetch('/api/admin/orbital/approve', {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({})) as { message?: string };
  return { ok: r.ok, message: j.message || `HTTP ${r.status}` };
}
