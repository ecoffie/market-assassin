import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { deleteAllVaultData } from '@/lib/vault/vault-data';
import { vaultCompleteDeletionEnabled } from '@/lib/vault/flags';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';

export const dynamic = 'force-dynamic';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

// GET — return all vault data for the user in one shot (panel uses
// this on mount; cheap because every section is at most a few hundred
// rows per user).
export async function GET(request: NextRequest) {
  const email = String(request.nextUrl.searchParams.get('email') || '').trim();
  if (!email) {
    return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
  }

  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  // Coach Mode: return the ACTIVE CLIENT's vault, not the coach's own.
  const { workspaceId, asClient } = await resolveActiveWorkspace(auth.email!, request);
  const userEmail = asClient ? clientNotificationEmail(workspaceId) : auth.email!;
  const supabase = getSupabase();

  const [identityRes, ppRes, capsRes, teamRes, docsRes] = await Promise.all([
    supabase.from('user_identity_profile').select('*').eq('user_email', userEmail).maybeSingle(),
    supabase.from('user_past_performance').select('*').eq('user_email', userEmail).is('archived_at', null).order('updated_at', { ascending: false }),
    supabase.from('user_capabilities_library').select('*').eq('user_email', userEmail).is('archived_at', null).order('updated_at', { ascending: false }),
    supabase.from('user_team_members').select('*').eq('user_email', userEmail).is('archived_at', null).order('is_key_personnel', { ascending: false }),
    // doc_class/version/parent_id come from migration 20261117_vault_doc_class.sql (applied to production).
    supabase.from('user_boilerplate_docs').select('id,doc_type,original_filename,mime_type,size_bytes,page_count,parse_status,created_at,doc_class,version,parent_id').eq('user_email', userEmail).is('archived_at', null).order('created_at', { ascending: false }),
  ]);

  return NextResponse.json({
    success: true,
    identity: identityRes.data || {},
    past_performance: ppRes.data || [],
    capabilities: capsRes.data || [],
    team: teamRes.data || [],
    documents: docsRes.data || [],
  });
}

// DELETE — Phase 1.1: self-serve vault deletion ("delete your data anytime").
// Hard-deletes every vault row + Storage file the CALLER owns (owner-scoped by
// the authenticated email). This deletes the VAULT only, not the whole account
// (full-account deletion stays the admin route). Requires an explicit
// ?confirm=DELETE guard so a stray DELETE can't wipe a vault by accident.
export async function DELETE(request: NextRequest) {
  const email = String(request.nextUrl.searchParams.get('email') || '').trim();
  if (!email) {
    return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
  }

  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }

  // Explicit confirmation gate — a destructive, no-undo action.
  if (request.nextUrl.searchParams.get('confirm') !== 'DELETE') {
    return NextResponse.json(
      { success: false, error: 'Add ?confirm=DELETE to permanently delete your vault. This cannot be undone.' },
      { status: 400 },
    );
  }

  // Coach Mode: wipe the ACTIVE CLIENT's vault, not the coach's own — a
  // destructive no-undo action that must target the workspace being viewed.
  const { workspaceId, asClient } = await resolveActiveWorkspace(auth.email!, request);
  // Complete deletion reaches every file of the target Vault, so deleting a CLIENT's Vault waits for
  // the documented workspace ownership policy (proposal in the PR that added this). Own Vault only.
  if (asClient && vaultCompleteDeletionEnabled()) {
    return NextResponse.json(
      { success: false, code: 'client_workspace_policy_pending', error: "Deleting a client's whole Vault isn't available yet." },
      { status: 403 },
    );
  }
  // resolveActiveWorkspace IGNORES an unauthorized/stale x-active-workspace header (and swallows its own DB
  // errors) and falls back to the caller's OWN workspace. For a no-undo whole-Vault delete that turns "delete
  // this client's Vault" into "delete MY Vault". So, flag ON or OFF, a header naming anything other than the
  // resolved workspace is refused. It only refuses: the client sends the header only while a client workspace
  // is active, so a normal own-Vault delete (no header) is unaffected.
  const requestedWs = request.headers.get('x-active-workspace');
  if (requestedWs && requestedWs !== workspaceId) {
    return NextResponse.json(
      { success: false, code: 'workspace_not_authorized', error: "That workspace couldn't be confirmed, so nothing was deleted. Reload and try again." },
      { status: 403 },
    );
  }
  const userEmail = asClient ? clientNotificationEmail(workspaceId) : auth.email!;
  const supabase = getSupabase();
  const result = await deleteAllVaultData(supabase, userEmail);
  if (result.blocked) {
    return NextResponse.json({ success: false, error: result.storage.error }, { status: result.blocked === 'busy' ? 409 : 503 });
  }
  const errors = [
    ...result.tables.filter((t) => t.error).map((t) => ({ table: t.table, error: t.error })),
    ...(result.storage.error ? [{ storage: result.storage.error }] : []),
  ];

  return NextResponse.json({
    success: errors.length === 0,
    deleted: {
      rows: result.totalRowsDeleted,
      files: result.storage.files,
      byTable: result.tables,
      ...(result.storage.backupPurge ? { backupPurge: result.storage.backupPurge } : {}),
    },
    errors: errors.length > 0 ? errors : undefined,
  });
}
