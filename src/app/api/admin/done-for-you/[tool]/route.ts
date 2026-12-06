/**
 * Admin: done-for-you test tools (internal testing only; no payment, no public link). Page: /admin/done-for-you.
 *
 *   POST /api/admin/done-for-you/bid-list             { sells, state?, setAside? }
 *   POST /api/admin/done-for-you/bid-package          { solicitation }
 *   POST /api/admin/done-for-you/capability-statement { company, targetAgency? }
 *   POST /api/admin/done-for-you/buyers               { sells }
 *   POST /api/admin/done-for-you/docx                 { model }  → the .docx of a DocModel built above
 *
 * Tools run in-process via runMcpTool (no billing) with samCacheOnly, so nothing here calls live SAM.gov.
 * Auth: x-admin-password header or an admin session (verifyAdminAuth); a ?password= is refused with 400.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-identity';
import { checkAdminRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { renderDocument } from '@/lib/documents';
import { renderHtml } from '@/lib/documents/render-html';
import type { DocModel } from '@/lib/documents/model';
import { docToText, type DfyResult } from '@/lib/done-for-you/common';
import { makeToolCaller } from '@/lib/done-for-you/call';
import { assembleBidList } from '@/lib/done-for-you/bid-list';
import { assembleBidPackage } from '@/lib/done-for-you/bid-package';
import { assembleCapabilityStatement } from '@/lib/done-for-you/capability';
import { assembleBuyerList } from '@/lib/done-for-you/buyers';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

const TOOLS = new Set(['bid-list', 'bid-package', 'capability-statement', 'buyers', 'docx']);
const field = (b: Record<string, unknown>, k: string, max = 300): string => (typeof b[k] === 'string' ? (b[k] as string).trim().slice(0, max) : '');

/** The production capability-statement rebuild with a NO-OP save and a SAM-cache-only entity read. */
async function rebuildNoSave(callerEmail: string) {
  const [{ getReadClient }, { productionRebuildDeps }, { rebuildCapabilityStatement }, { lookupSamEntity }] = await Promise.all([
    import('@/lib/supabase/server-clients'),
    import('@/lib/capstat-rebuild/deps'),
    import('@/lib/capstat-rebuild/run'),
    import('@/mcp/tools/sam-entity'),
  ]);
  return (uei: string, targetAgency: string | null) => {
    const deps = productionRebuildDeps({
      db: getReadClient(), vaultOwner: 'done-for-you-no-upload@invalid', callerEmail,
      save: async () => ({ ok: true, files: [] }), // never written
    });
    deps.sam = async (u) => {
      try {
        const r = await lookupSamEntity({ uei: u }, { cacheOnly: true });
        return r.entity ?? (r._meta?.lookup_status === 'lookup_failed' ? 'unavailable' : null);
      } catch { return 'unavailable'; }
    };
    return rebuildCapabilityStatement({ uei, targetAgency }, deps);
  };
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ tool: string }> }) {
  const rl = await checkAdminRateLimit(getClientIP(request));
  if (!rl.allowed) return rateLimitResponse(rl);

  if (new URL(request.url).searchParams.has('password')) {
    return NextResponse.json({ error: 'Send the admin password in the x-admin-password header, not the URL.' }, { status: 400 });
  }
  const auth = await verifyAdminAuth(request, request.headers.get('x-admin-password'));
  if (!auth.ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { tool } = await params;
  if (!TOOLS.has(tool)) return NextResponse.json({ error: `Unknown tool "${tool}"` }, { status: 404 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (tool === 'docx') {
    const out = await renderDocument(body.model as DocModel, 'docx');
    if (!out.ok) return NextResponse.json({ ok: false, error: 'invalid_model', issues: out.issues.slice(0, 10) }, { status: 400 });
    return new NextResponse(new Uint8Array(out.bytes), { headers: { 'Content-Type': out.mime, 'Content-Disposition': `attachment; filename="${out.filename}"` } });
  }

  const call = makeToolCaller(auth.actorEmail);
  const started = Date.now();
  let res: DfyResult;
  if (tool === 'bid-list') {
    const sells = field(body, 'sells');
    if (!sells) return NextResponse.json({ error: 'Tell us what you sell.' }, { status: 400 });
    res = await assembleBidList({ sells, state: field(body, 'state', 40), setAside: field(body, 'setAside', 40) }, call);
  } else if (tool === 'bid-package') {
    const solicitation = field(body, 'solicitation', 120);
    if (!solicitation) return NextResponse.json({ error: 'Enter a solicitation number or notice id.' }, { status: 400 });
    res = await assembleBidPackage({ solicitation }, call);
  } else if (tool === 'capability-statement') {
    const company = field(body, 'company', 160);
    if (!company) return NextResponse.json({ error: 'Enter a UEI or company name.' }, { status: 400 });
    res = await assembleCapabilityStatement({ company, targetAgency: field(body, 'targetAgency', 160) }, call, await rebuildNoSave(auth.actorEmail));
  } else {
    const sells = field(body, 'sells');
    if (!sells) return NextResponse.json({ error: 'Tell us what you sell.' }, { status: 400 });
    res = await assembleBuyerList({ sells }, call);
  }

  return NextResponse.json({
    ok: true,
    tool,
    ms: Date.now() - started,
    model: res.model,
    html: renderHtml(res.model, { screen: true }),
    text: docToText(res.model),
    warnings: res.warnings,
  });
}
