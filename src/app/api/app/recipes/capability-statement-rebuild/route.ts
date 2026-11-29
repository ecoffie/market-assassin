/**
 * POST /api/app/recipes/capability-statement-rebuild: Capability Statement Rebuild v1 (design §6).
 *
 * Body: { email, uei, target_agency?, document_id? } (document_id = the customer's current statement in the Vault).
 * One run per request, owner-scoped and workspace-aware (a coach acting for a client reads and saves in the CLIENT's
 * Vault), rate-limited per verified caller, and behind the same flag as create_document (VAULT_GENERATED_FILES for
 * the verified caller). The statement is saved through create_document's own save path (validation, one-page render,
 * marking checks, versioning); the response carries the saved files and the Rebuild notes.
 *
 * Metering: none added. create_document is non-billable in the app and this run adds no price (Agent 4, 2026-11-29).
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { callLLM } from '@/lib/llm/call-llm';
import { checkVaultLimit } from '@/lib/vault/rate-limits';
import { vaultDocEnabledFor } from '@/lib/vault/flags';
import { resolveChatActingScope, vaultEmailFor, WORKSPACE_UNCONFIRMED_NOTE } from '@/lib/chat/chat-acting-scope';
import { makeGenerateDocumentTool } from '@/lib/chat/generate-document-tool';
import { lookupSamEntity } from '@/mcp/tools/sam-entity';
import { fetchFirmAwardHistory } from '@/lib/capstat-rebuild/firm-awards';
import { uploadedStatementFrom } from '@/lib/capstat-rebuild/upload-claims';
import { rebuildCapabilityStatement, type RebuildDeps } from '@/lib/capstat-rebuild/run';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function getSupabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
}

const STATUS: Record<string, number> = { invalid_uei: 400, entity_not_found: 404, upload_not_found: 404, sam_unavailable: 503, writer_failed: 502, save_failed: 502 };

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const email = str(body.email).toLowerCase();
  const uei = str(body.uei, 20).toUpperCase();
  const targetAgency = str(body.target_agency, 120) || null;
  const documentId = str(body.document_id, 60) || null;
  if (!email) return NextResponse.json({ success: false, error: 'email is required' }, { status: 400 });
  if (!/^[A-Z0-9]{12}$/.test(uei)) return NextResponse.json({ success: false, error: 'invalid_uei', note: 'Enter the 12-character SAM UEI.' }, { status: 400 });
  if (documentId && !UUID.test(documentId)) return NextResponse.json({ success: false, error: 'document_id is invalid' }, { status: 400 });

  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  // Same gate as create_document: not enabled for this verified caller reads exactly like the route not existing.
  if (!vaultDocEnabledFor('generate', auth.email)) return NextResponse.json({ success: false, error: 'not_available' }, { status: 404 });
  const lim = await checkVaultLimit('rebuild', auth.email!);
  if (!lim.allowed) {
    return NextResponse.json({ success: false, error: lim.message, code: 'rate_limited' }, { status: 429, headers: { 'Retry-After': String(lim.retryAfterSeconds) } });
  }
  const scope = await resolveChatActingScope(auth.email!, request);
  const owner = vaultEmailFor(scope);
  if (!owner) return NextResponse.json({ success: false, error: 'workspace_unavailable', note: WORKSPACE_UNCONFIRMED_NOTE }, { status: 409 });

  const db = getSupabase();
  const genDoc = makeGenerateDocumentTool({ db, storage: db.storage, scope, callerEmail: auth.email!, request, chatSessionId: null });
  const deps: RebuildDeps = {
    // Cache first (shared SAM key quota): the local mirror, then live SAM only on a mirror miss.
    sam: async (u) => {
      try {
        const cached = await lookupSamEntity({ uei: u }, { cacheOnly: true });
        if (cached.entity) return cached.entity;
        const live = await lookupSamEntity({ uei: u });
        if (live.entity) return live.entity;
        return live._meta?.lookup_status === 'lookup_failed' ? 'unavailable' : null;
      } catch {
        return 'unavailable';
      }
    },
    awards: (u) => fetchFirmAwardHistory(u),
    upload: async (id) => {
      const { data, error } = await db.from('user_boilerplate_docs')
        .select('id, original_filename, extracted_text')
        .eq('id', id).eq('user_email', owner).is('archived_at', null).maybeSingle();
      if (error || !data) return null;
      return uploadedStatementFrom(data as { id: string; original_filename: string | null; extracted_text: string | null });
    },
    writer: async ({ system, user }) => (await callLLM({
      system, user, json: true, temperature: 0.1, maxTokens: 2500, job: 'drafting',
      // The customer's own statement and registration: no-training providers only (Trust 3.1).
      dataClass: 'sensitive', tool: 'capstat_rebuild', userEmail: auth.email!,
    })).text,
    save: async (model) => {
      const r = await genDoc.execute({ doc_model: model });
      if (r.ok === true) return { ok: true, files: Array.isArray(r.files) ? r.files : [] };
      return { ok: false, error: String(r.error ?? 'save_failed'), ...(typeof r.note === 'string' ? { note: r.note } : {}) };
    },
    today: () => new Date().toISOString().slice(0, 10),
  };

  const result = await rebuildCapabilityStatement({ uei, targetAgency, uploadDocumentId: documentId }, deps);
  if (!result.ok) return NextResponse.json({ success: false, error: result.error, note: result.note }, { status: STATUS[result.error] ?? 500 });
  return NextResponse.json({ success: true, files: result.files, notes: result.notes, title: result.model.title });
}
