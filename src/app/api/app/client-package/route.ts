/**
 * POST /api/app/client-package: build a Client Package v1 for the client the coach is acting for
 * (tasks/client-package-v1-design.md). Body: { email, uei, target_agency?, document_id? }.
 *
 * Strong auth; the create_document flag; a per-caller 'package' limit; and an AUTHORIZED Coach Mode client scope
 * (x-active-workspace → resolveChatActingScope kind 'client'). Without one it refuses (409): a package is filed only in
 * the client's own workspace, never the coach's. Every section and the index are saved through create_document's own
 * path as new versions. No contact, no alerts (a later, separately confirmed step), no new price.
 */
import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { checkVaultLimit } from '@/lib/vault/rate-limits';
import { vaultDocEnabledFor } from '@/lib/vault/flags';
import { captureVaultEpoch } from '@/lib/vault/write-fence';
import { resolveChatActingScope } from '@/lib/chat/chat-acting-scope';
import { makeGenerateDocumentTool } from '@/lib/chat/generate-document-tool';
import { productionRebuildDeps } from '@/lib/capstat-rebuild/deps';
import { runClientPackage } from '@/lib/client-package/runner';
import { clientBusinessName, findLatestRecipeDocument, savedWordFile } from '@/lib/client-package/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function getSupabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const email = str(body.email).toLowerCase();
  const uei = str(body.uei, 20).toUpperCase();
  const targetAgency = str(body.target_agency, 120) || null;
  const documentId = str(body.document_id, 60) || null;
  if (!email) return NextResponse.json({ success: false, error: 'email is required' }, { status: 400 });
  if (!/^[A-Z0-9]{12}$/.test(uei)) return NextResponse.json({ success: false, error: 'invalid_uei', note: 'Enter the client’s 12-character SAM UEI.' }, { status: 400 });
  if (documentId && !UUID.test(documentId)) return NextResponse.json({ success: false, error: 'document_id is invalid' }, { status: 400 });

  const vaultEpoch = await captureVaultEpoch(email);
  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  if (!vaultDocEnabledFor('generate', auth.email)) return NextResponse.json({ success: false, error: 'not_available' }, { status: 404 });

  const scope = await resolveChatActingScope(auth.email!, request);
  if (scope.kind !== 'client') {
    return NextResponse.json({ success: false, error: 'client_scope_required', note: 'Open the client in Coach Mode first. A client package is filed in that client’s workspace only.' }, { status: 409 });
  }

  // The limit is counted only for a run that will actually start: a 409 (not acting for a client) never uses one.
  const lim = await checkVaultLimit('package', auth.email!);
  if (!lim.allowed) return NextResponse.json({ success: false, error: lim.message, code: 'rate_limited' }, { status: 429, headers: { 'Retry-After': String(lim.retryAfterSeconds) } });

  const db = getSupabase();
  const genDoc = makeGenerateDocumentTool({ db, storage: db.storage, scope, callerEmail: auth.email!, request, chatSessionId: null, epoch: vaultEpoch });
  const { save: _unused, ...capstatDeps } = productionRebuildDeps({ db, vaultOwner: scope.vaultEmail, callerEmail: auth.email!, save: async () => ({ ok: true, files: [] }) });
  void _unused;

  const result = await runClientPackage({ uei, targetAgency, uploadDocumentId: documentId }, {
    clientWorkspaceId: scope.workspaceId,
    clientName: (await clientBusinessName(db, scope.workspaceId)) ?? 'Client',
    recipeDeps: { capability_statement: capstatDeps },
    findLatest: (recipeId) => findLatestRecipeDocument(db, scope.vaultEmail, recipeId),
    save: async (model, revisesId) => {
      const r = await genDoc.execute({ doc_model: model, ...(revisesId ? { revises_document_id: revisesId } : {}) });
      if (r.ok !== true) return { ok: false, reason: String(r.error ?? 'save_failed') };
      return { ok: true, ...savedWordFile(r) };
    },
    newPackageId: () => randomUUID(),
    today: () => new Date().toISOString().slice(0, 10),
  });
  if (!result.ok) return NextResponse.json({ success: false, error: result.error, note: result.note }, { status: result.error === 'invalid_uei' ? 400 : 409 });
  return NextResponse.json({ success: true, ...result });
}
