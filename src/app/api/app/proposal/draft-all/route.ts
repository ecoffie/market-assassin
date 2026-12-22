/**
 * Draft Entire Proposal endpoint — Content Reaper pattern #2 applied.
 *
 * POST /api/app/proposal/draft-all?email=...
 *   Body: { text, fileName?, rfpAgency?, sectionTypes? }
 *
 * Auth-gated like /api/app/proposal/draft. Returns the same DraftResult
 * shape per section, plus the outline meta + any per-section errors.
 *
 * Each successful section is also archived via the auto-library
 * pattern (#4) — silent persistence so the user can recall the full
 * draft later.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { isProEmail, proRequiredResponse } from '@/lib/access/require-pro';
import { logToolError, ToolNames, AIProviders, classifyError } from '@/lib/tool-errors';
import { generateAllSections } from '@/lib/proposal/draft-all';
import { archiveContent } from '@/lib/archive/persist';
import type { SectionType } from '@/lib/proposal/types';
import type { ComplianceReq } from '@/lib/proposal/section-alignment';
import { sanitizeUserSections, sanitizeUserSectionIds } from '@/lib/proposal/user-sections';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { shadowEntitlement } from '@/lib/entitlements/shadow';
import { GROQ_LARGE_MODEL, groqModelFromEnv } from '@/lib/llm/groq-models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;  // Tier 1: situation-aware sections run longer (up to ~5K words each)

const GROQ_MODEL = groqModelFromEnv(process.env.PROPOSAL_GROQ_MODEL, GROQ_LARGE_MODEL);

interface RequestBody {
  text?: string;
  fileName?: string;
  rfpAgency?: string | null;
  sectionTypes?: SectionType[];
  requirements?: Array<{ id?: string; requirement?: string; category?: string; section?: string }>;
  /** The user's edited sections — kept as written and used as context for the rest. */
  userSections?: unknown;
}

export async function POST(request: NextRequest) {
  const email = request.nextUrl.searchParams.get('email');
  if (!email) {
    return NextResponse.json({ success: false, error: 'email query param is required' }, { status: 400 });
  }
  const authSession = requireMIAuthSession(request, email);
  if (!authSession.ok) return authSession.response;
  // The proposal workspace is a Pro feature (owner decision 2026-11-13).
  if (!(await isProEmail(authSession.session.email))) return proRequiredResponse();
  shadowEntitlement({ route: 'app/proposal/draft-all POST', capability: 'proposal.build', email: email, identityVerified: true, currentAllow: true });

  // Coach Mode: draft as the CLIENT — vault weave + archived output belong to the
  // client, not the coach (see draft/route.ts for the leak this prevents).
  const { workspaceId, asClient } = await resolveActiveWorkspace(email, request);
  const scopedEmail = asClient ? clientNotificationEmail(workspaceId) : email;

  let body: RequestBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const sourceText = (body.text || '').trim();
  if (!sourceText) {
    return NextResponse.json(
      { success: false, error: 'No source text provided. Upload an RFP first.' },
      { status: 400 }
    );
  }

  try {
    const result = await generateAllSections({
      email: scopedEmail,
      sourceText,
      fileName: body.fileName,
      rfpAgency: body.rfpAgency,
      sectionTypes: body.sectionTypes,
      // #5: the compliance matrix → each section is told which requirements it
      // must cover. Sent by the panel when a matrix exists.
      requirements: Array.isArray(body.requirements)
        ? body.requirements.filter(r => r?.requirement).map(r => ({ id: r.id, requirement: r.requirement!, category: (r.category as ComplianceReq['category']) || 'other', section: r.section }))
        : undefined,
      userSections: sanitizeUserSections(body.userSections),
      userEditedIds: sanitizeUserSectionIds(body.userSections),
    });

    // Auto-library archive of each section (fire-and-forget batch)
    for (const section of result.sections) {
      const isCapStmt = ['company_overview', 'cap_past_performance', 'capabilities', 'differentiators', 'poc'].includes(section.section);
      archiveContent({
        userEmail: scopedEmail,
        contentType: isCapStmt ? 'cap_statement' : 'proposal_section',
        contentSubtype: section.section,
        title: `${section.label} — ${body.fileName || 'untitled RFP'}`,
        content: { draft: section.draft, meta: section.meta, sectionType: section.section, label: section.label, wordCount: section.wordCount, batchOrigin: 'draft-all' },
        contentText: section.draft,
        agency: section.meta.agencyDetected || undefined,
        aiProvider: 'groq',
        aiModel: section.meta.model,
        tags: ['draft-all'],
      }).catch(() => { /* non-fatal */ });
    }

    return NextResponse.json({
      success: true,
      sectionCount: result.sections.length,
      totalProcessingMs: result.totalProcessingMs,
      outline: result.outline,
      sections: result.sections,
      errors: result.errors,
    });
  } catch (err) {
    console.error('[proposal/draft-all] exception:', err);
    const errAsError = err instanceof Error ? err : new Error(String(err));
    await logToolError({
      tool: ToolNames.PROPOSAL_ASSIST,
      errorType: classifyError(errAsError),
      errorMessage: errAsError.message,
      requestPath: '/api/app/proposal/draft-all',
      aiProvider: AIProviders.GROQ,
      aiModel: GROQ_MODEL,
    });
    return NextResponse.json({ success: false, error: 'Draft generation failed. Try again.' }, { status: 500 });
  }
}
