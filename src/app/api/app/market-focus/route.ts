import { NextRequest, NextResponse } from 'next/server';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import {
  ensureAppWorkspaceSchema,
  getAppSupabase,
  normalizeEmail,
  recordAppActivity,
  resolveActiveWorkspace,
  rowsVisibleToCaller,
  isClientWorkspace,
} from '@/lib/app/workspace';
import { withAccessCheck } from '@/lib/app/workspace-access-response';
import { WorkspaceAccessUnknownError } from '@/lib/app/workspace';

export const dynamic = 'force-dynamic';

function cleanString(value: unknown) {
  return String(value || '').trim();
}

function cleanStringArray(value: unknown) {
  if (Array.isArray(value)) {
    return value.map((item) => cleanString(item)).filter(Boolean);
  }

  return cleanString(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function cleanFilters(input: Record<string, unknown> = {}) {
  return {
    businessType: cleanString(input.businessType || input.business_type),
    naicsCodes: cleanStringArray(input.naicsCodes || input.naics_codes),
    pscCodes: cleanStringArray(input.pscCodes || input.psc_codes),
    agencies: cleanStringArray(input.agencies || input.targetAgencies || input.target_agencies),
    zipCode: cleanString(input.zipCode || input.zip_code),
    companyName: cleanString(input.companyName || input.company_name),
    excludeDOD: Boolean(input.excludeDOD || input.exclude_dod),
  };
}

async function requireFocusContext(request: NextRequest, email: string) {
  const authSession = requireMIAuthSession(request, email);
  if (!authSession.ok) return { error: authSession.response };

  const schema = await ensureAppWorkspaceSchema();
  if (!schema.ready) {
    return {
      error: NextResponse.json({ success: false, error: schema.error }, { status: 500 }),
    };
  }

  const { workspaceId, asClient } = await resolveActiveWorkspace(email, request);
  return { workspaceId, asClient, email: normalizeEmail(email) };
}

async function getHandler(request: NextRequest) {
  const email = normalizeEmail(request.nextUrl.searchParams.get('email') || '');
  if (!email) return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });

  const context = await requireFocusContext(request, email);
  if ('error' in context) return context.error;

  // The caller's own focuses are read on their own (never crowded out of the limit by rows the access filter drops);
  // the workspace's focuses are read separately and filtered to members who may share it (Coach Mode: the client's).
  const supa = getAppSupabase();
  // The caller's own focuses, minus those saved inside ANOTHER client's workspace (a coach's), filtered BEFORE the
  // limit (paged), so excluded rows never crowd out the caller's own.
  const ownRows: Array<Record<string, unknown>> = [];
  let partial = false; // the bounded scan stopped before the end: say so, never silently
  if (!context.asClient) {
    for (let page = 0; page < 10 && ownRows.length < 25; page++) {
      const ownRes: { data: Array<Record<string, unknown>> | null; error: { message: string } | null } = await supa.from('mi_beta_market_focuses').select('*').eq('user_email', context.email)
        .order('updated_at', { ascending: false }).range(page * 100, page * 100 + 99);
      const ownPage = ownRes.data; const ownErr = ownRes.error;
      if (ownErr) return NextResponse.json({ success: false, error: ownErr.message }, { status: 500 });
      const clientCache = new Map<string, boolean>(); // one lookup per distinct workspace
      for (const r of (ownPage || [])) {
        if (ownRows.length >= 25) break; // stop once 25 visible rows are collected
        const ws: string = String(r.workspace_id || '');
        if (ws === context.workspaceId) { ownRows.push(r); continue; }
        if (!clientCache.has(ws)) clientCache.set(ws, await isClientWorkspace(ws));
        if (!clientCache.get(ws)) ownRows.push(r);
      }
      if (!ownPage || ownPage.length < 100) break;
      if (page === 9 && ownRows.length < 25) partial = true;
    }
  }
  // The workspace's shared focuses, filtered BEFORE the limit: page through until 25 visible rows (or the end), so rows
  // the access filter drops never crowd out visible ones. Bounded at 10 pages of 100.
  const sharedVisible: Array<Record<string, unknown>> = [];
  for (let page = 0; page < 10 && sharedVisible.length < 25; page++) {
    const { data: wsRows, error: wsErr } = await supa.from('mi_beta_market_focuses').select('*').eq('workspace_id', context.workspaceId)
      .order('updated_at', { ascending: false }).range(page * 100, page * 100 + 99);
    if (wsErr) return NextResponse.json({ success: false, error: wsErr.message }, { status: 500 });
    sharedVisible.push(...(await rowsVisibleToCaller((wsRows || []) as Array<Record<string, unknown> & { user_email?: string | null }>, context.email, context.workspaceId, { asClient: context.asClient })));
    if (!wsRows || wsRows.length < 100) break;
    if (page === 9 && sharedVisible.length < 25) partial = true;
  }
  const byId = new Map<unknown, Record<string, unknown>>();
  for (const r of [...ownRows, ...(sharedVisible as Array<Record<string, unknown>>)]) byId.set(r.id, r);
  const focuses = [...byId.values()].sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))).slice(0, 25);
  return NextResponse.json({ success: true, focuses, ...(partial ? { partial: true, partial_reason: 'More saved focuses exist than were scanned; some older ones may not be listed.' } : {}) });
}

async function postHandler(request: NextRequest) {
  const body = await request.json();
  const email = normalizeEmail(body.email || '');
  const name = cleanString(body.name);

  if (!email || !name) {
    return NextResponse.json({ success: false, error: 'Email and focus name are required' }, { status: 400 });
  }

  const context = await requireFocusContext(request, email);
  if ('error' in context) return context.error;

  const filters = cleanFilters(body.filters || {});
  const { data, error } = await getAppSupabase()
    .from('mi_beta_market_focuses')
    .insert({
      workspace_id: context.workspaceId,
      user_email: email,
      name: name.slice(0, 80),
      description: cleanString(body.description).slice(0, 180) || null,
      filters,
      is_default: false,
      updated_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });

  await recordAppActivity({
    workspaceId: context.workspaceId,
    userEmail: email,
    actorEmail: email,
    entityType: 'market_focus',
    entityId: data.id,
    action: 'created',
    summary: `Saved market focus: ${data.name}`,
    metadata: { filters },
  });

  return NextResponse.json({ success: true, focus: data });
}

async function deleteHandler(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const email = normalizeEmail(body.email || request.nextUrl.searchParams.get('email') || '');
  const id = cleanString(body.id || request.nextUrl.searchParams.get('id'));

  if (!email || !id) {
    return NextResponse.json({ success: false, error: 'Email and focus id are required' }, { status: 400 });
  }

  const context = await requireFocusContext(request, email);
  if ('error' in context) return context.error;

  // Delete only a focus the caller may see (same rule as GET); anything else answers as not found.
  const { data: row, error: readErr } = await getAppSupabase()
    .from('mi_beta_market_focuses')
    .select('id, user_email, workspace_id')
    .eq('id', id)
    .or(context.asClient ? `workspace_id.eq.${context.workspaceId}` : `workspace_id.eq.${context.workspaceId},user_email.eq.${context.email}`)
    .maybeSingle();
  if (readErr) return NextResponse.json({ success: false, error: readErr.message }, { status: 500 });
  // Coach Mode: a focus saved inside ANOTHER client's workspace is never writable from here (re-checked on write).
  const otherClient = !!row && String((row as { workspace_id?: string | null }).workspace_id || '') !== context.workspaceId
    && (await isClientWorkspace(String((row as { workspace_id?: string | null }).workspace_id || '')));
  if (!row || otherClient || !(await rowsVisibleToCaller([row as { user_email?: string | null }], context.email, context.workspaceId, { asClient: context.asClient })).length) {
    return NextResponse.json({ success: false, error: 'Not found' }, { status: 404 });
  }
  const { error } = await getAppSupabase()
    .from('mi_beta_market_focuses')
    .delete()
    .eq('id', id);

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });

  await recordAppActivity({
    workspaceId: context.workspaceId,
    userEmail: email,
    actorEmail: email,
    entityType: 'market_focus',
    entityId: id,
    action: 'deleted',
    summary: 'Deleted market focus',
  });

  return NextResponse.json({ success: true });
}

const getChecked = withAccessCheck(getHandler);
export async function GET(request: NextRequest) {
  return getChecked(request);
}
const postChecked = withAccessCheck(postHandler);
export async function POST(request: NextRequest) {
  return postChecked(request);
}
const deleteChecked = withAccessCheck(deleteHandler);
export async function DELETE(request: NextRequest) {
  return deleteChecked(request);
}
