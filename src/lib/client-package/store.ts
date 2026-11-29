/**
 * Client Package: reads/writes in the CLIENT's Vault (Coach Mode synthetic owner email), all owner-scoped.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** The client's latest generated Word file for a recipe (the version to build on), or null. */
export async function findLatestRecipeDocument(db: SupabaseClient, vaultEmail: string, recipeId: string): Promise<string | null> {
  const { data, error } = await db.from('user_boilerplate_docs')
    .select('id')
    .eq('user_email', vaultEmail)
    .eq('doc_class', 'generated')
    .eq('mime_type', DOCX_MIME)
    .is('archived_at', null)
    .eq('doc_model->meta->recipe->>id', recipeId)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ id: string }>)[0]?.id ?? null;
}

/** The client's business name as the coach's org recorded it (org_clients), or null. */
export async function clientBusinessName(db: SupabaseClient, workspaceId: string): Promise<string | null> {
  const { data, error } = await db.from('org_clients').select('business_name').eq('workspace_id', workspaceId).eq('status', 'active').maybeSingle();
  if (error) return null;
  const n = String((data as { business_name?: string | null } | null)?.business_name ?? '').trim();
  return n || null;
}

/** create_document's result → the Word file's id and version (the primary file of a save). */
export function savedWordFile(r: Record<string, unknown>): { documentId: string | null; version: number | null } {
  const files = Array.isArray(r.files) ? (r.files as Array<Record<string, unknown>>) : [];
  const word = files.find((f) => f.format === 'docx') ?? files[0];
  return { documentId: typeof word?.document_id === 'string' ? word.document_id : null, version: typeof r.version === 'number' ? r.version : null };
}
