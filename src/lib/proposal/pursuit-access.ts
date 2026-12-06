/**
 * Pursuit access — the one decision for "may this signed-in caller read this pursuit?"
 *
 * A pursuit (user_pipeline row) is readable by its owner, or by a member of the
 * workspace it belongs to (including an authorized coach working inside a client
 * workspace — `resolveActiveWorkspace` already enforces that relationship).
 *
 * Same rule the pursuit-docs and compliance-state routes apply; any route that
 * loads pursuit-scoped data with the service-role key MUST pass through this
 * first, because the service-role key bypasses RLS.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isUsableMemberOf, memberUsabilityOf, resolveActiveWorkspace, WorkspaceAccessUnknownError } from '@/lib/app/workspace';

type HeaderSource = { headers: { get(name: string): string | null } };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPipelineId(value: string): boolean {
  return UUID_RE.test(value);
}

export async function canAccessPursuit(
  row: { user_email?: string | null; workspace_id?: string | null },
  email: string,
  request: HeaderSource,
  resolveWorkspace: typeof resolveActiveWorkspace = resolveActiveWorkspace,
  ownerIsMember: (ownerEmail: string, workspaceId: string) => Promise<boolean> = (o, w) => isUsableMemberOf(o, w),
): Promise<boolean> {
  const caller = email.trim().toLowerCase();
  if (!caller) return false;
  if (row.user_email && row.user_email.trim().toLowerCase() === caller) return true;
  if (row.workspace_id) {
    try {
      const { workspaceId, asClient } = await resolveWorkspace(caller, request) as { workspaceId: string; asClient?: boolean };
      if (workspaceId && row.workspace_id === workspaceId) {
        // A coach's authorized client context reads the client's workspace (unchanged). Otherwise the pursuit's OWN
        // author must also be a real member of that workspace, never someone the old email-domain auto-join put there.
        if (asClient) return true;
        if (row.user_email && (await ownerIsMember(row.user_email.trim().toLowerCase(), workspaceId))) return true;
      }
    } catch {
      /* deny */
    }
  }
  return false;
}

/**
 * Load the pursuit and decide access. A pursuit that does not exist and one the
 * caller may not read return the SAME result, so the answer cannot be used to
 * probe which pursuit ids exist.
 */
export async function authorizePursuitRead(
  sb: SupabaseClient,
  request: HeaderSource,
  email: string,
  pipelineId: string,
  resolveWorkspace: typeof resolveActiveWorkspace = resolveActiveWorkspace,
): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error' }> {
  if (!isPipelineId(pipelineId)) return { ok: false, reason: 'not_found' };
  const { data, error } = await sb
    .from('user_pipeline')
    .select('id, user_email, workspace_id')
    .eq('id', pipelineId)
    .maybeSingle();
  if (error) {
    console.error('[pursuit-access] pursuit query error:', error.message);
    return { ok: false, reason: 'error' };
  }
  if (!data) return { ok: false, reason: 'not_found' };
  // Document reads (proposal routes, doc download, Ask Mindy) share ONE rule: owner, authorized coach, or an explicit
  // member whose pursuit author is a real member; an unknown membership is 'error' (503), never fewer documents.
  return authorizePursuitDocumentRead(sb, request, email, pipelineId, { resolveWorkspace }, data as { user_email?: string | null; workspace_id?: string | null });
}

/**
 * Pursuit DOCUMENTS (Ask Mindy's search_my_pursuit_documents): the pursuit's owner, an authorized coach in the client's
 * context, or an explicit member of the pursuit's workspace whose author is also a real member. Never workspace_id
 * alone. Unlike canAccessPursuit, an UNKNOWN membership is reported as 'error' (the tool says the documents are
 * unavailable), never as not found / no documents.
 */
export async function authorizePursuitDocumentRead(
  sb: SupabaseClient,
  request: HeaderSource,
  email: string,
  pipelineId: string,
  deps: {
    resolveWorkspace?: typeof resolveActiveWorkspace;
    authorUsability?: typeof memberUsabilityOf;
  } = {},
  preloaded?: { user_email?: string | null; workspace_id?: string | null },
): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error' }> {
  if (!isPipelineId(pipelineId)) return { ok: false, reason: 'not_found' };
  const caller = email.trim().toLowerCase();
  if (!caller) return { ok: false, reason: 'not_found' };
  let data = preloaded;
  if (!data) {
    const res = await sb.from('user_pipeline').select('id, user_email, workspace_id').eq('id', pipelineId).maybeSingle();
    if (res.error) return { ok: false, reason: 'error' };
    if (!res.data) return { ok: false, reason: 'not_found' };
    data = res.data as { user_email?: string | null; workspace_id?: string | null };
  }
  const row = data as { user_email?: string | null; workspace_id?: string | null };
  const author = String(row.user_email || '').trim().toLowerCase();
  if (author && author === caller) return { ok: true };
  if (!row.workspace_id) return { ok: false, reason: 'not_found' };
  let ws: { workspaceId: string; asClient?: boolean };
  try {
    ws = await (deps.resolveWorkspace ?? resolveActiveWorkspace)(caller, request) as { workspaceId: string; asClient?: boolean };
  } catch (e) {
    if (e instanceof WorkspaceAccessUnknownError) return { ok: false, reason: 'error' };
    return { ok: false, reason: 'error' };
  }
  if (!ws.workspaceId || ws.workspaceId !== row.workspace_id) return { ok: false, reason: 'not_found' };
  if (ws.asClient) return { ok: true }; // an authorized coach reads the client's pursuit
  if (!author) return { ok: false, reason: 'not_found' };
  const v = await (deps.authorUsability ?? memberUsabilityOf)(author, row.workspace_id);
  if (v === 'unknown') return { ok: false, reason: 'error' };
  return v === 'usable' ? { ok: true } : { ok: false, reason: 'not_found' };
}

