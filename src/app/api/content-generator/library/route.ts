/**
 * Content Library API
 *
 * Every method works on the signed-in Mindy account (x-mi-auth-token). `email` is optional and only
 * cross-checked against that account (src/lib/content-reaper/account-auth.ts).
 *
 * GET /api/content-generator/library
 *   Returns the account's saved posts (most recent first)
 *   Optional: ?limit=50&offset=0&agency=X&template=Y
 *
 * POST /api/content-generator/library
 *   Body: { title, content, ... }
 *   Saves a post
 *
 * DELETE /api/content-generator/library
 *   Body: { postId }
 *   Deletes a specific post from the library
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasContentGeneratorAccess } from '@/lib/access-codes';
import { authorizeContentAccount, otherAccountResponse } from '@/lib/content-reaper/account-auth';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function OPTIONS() {
  return new NextResponse(null, { headers: corsHeaders });
}

export async function GET(request: NextRequest) {
  const auth = await authorizeContentAccount(request, corsHeaders);
  if (!auth.ok) return auth.response;
  const { email } = auth;

  const { searchParams } = new URL(request.url);
  const otherAccount = otherAccountResponse(email, searchParams.get('email'), corsHeaders);
  if (otherAccount) return otherAccount;

  const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 200);
  const offset = parseInt(searchParams.get('offset') || '0');
  const agency = searchParams.get('agency');
  const template = searchParams.get('template');

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({ error: 'Server config error' }, { status: 500, headers: corsHeaders });
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  // Try full query first (with new columns), fall back to basic columns if table hasn't been migrated
  let data: Record<string, unknown>[] | null = null;
  let error: { message: string } | null = null;
  let count: number | null = null;

  // First try with all columns
  let query = supabase
    .from('content_library')
    .select('id, title, content, tags, template_key, angle, pain_point, target_agencies, created_at', { count: 'exact' })
    .eq('user_email', email)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (agency) {
    query = query.contains('target_agencies', [agency]);
  }
  if (template) {
    query = query.eq('template_key', template);
  }

  const fullResult = await query;

  if (fullResult.error) {
    // Fall back to basic columns (table may not have new columns yet)
    console.warn('[Library] Full query failed, trying basic columns:', fullResult.error.message);
    const basicQuery = supabase
      .from('content_library')
      .select('id, title, content, tags, created_at', { count: 'exact' })
      .eq('user_email', email)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    const basicResult = await basicQuery;
    data = basicResult.data;
    error = basicResult.error;
    count = basicResult.count;
  } else {
    data = fullResult.data;
    error = fullResult.error;
    count = fullResult.count;
  }

  if (error) {
    console.error('[Library] Query error:', error.message);
    return NextResponse.json({ error: 'Failed to fetch library' }, { status: 500, headers: corsHeaders });
  }

  return NextResponse.json({
    success: true,
    posts: data || [],
    total: count || 0,
    limit,
    offset,
  }, { headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authorizeContentAccount(request, corsHeaders);
    if (!auth.ok) return auth.response;
    const { email } = auth;

    const body = await request.json();
    const otherAccount = otherAccountResponse(email, body.email, corsHeaders);
    if (otherAccount) return otherAccount;

    if (!(await hasContentGeneratorAccess(email))) {
      return NextResponse.json({ error: 'No access' }, { status: 403, headers: corsHeaders });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json({ error: 'Server config error' }, { status: 500, headers: corsHeaders });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    let userId: string | null = null;
    const { data: profileRow } = await supabase
      .from('user_profiles')
      .select('user_id')
      .eq('email', email)
      .maybeSingle();
    userId = profileRow?.user_id || null;

    const insertRow: Record<string, unknown> = {
      user_email: email,
      title: body.title || 'Untitled',
      content: body.content || '',
      tags: body.tags || [],
      post_type: body.post_type || 'linkedin',
      goal: body.goal || null,
      template_key: body.template_key || null,
      angle: body.angle || null,
      pain_point: body.pain_point || null,
      target_agencies: body.target_agencies || null,
      created_at: new Date().toISOString(),
    };
    if (userId) insertRow.user_id = userId;

    const { data, error } = await supabase
      .from('content_library')
      .insert(insertRow)
      .select('id')
      .single();

    if (error) {
      console.error('[Library] Insert error:', error.message);
      return NextResponse.json({ error: 'Failed to save post' }, { status: 500, headers: corsHeaders });
    }

    return NextResponse.json({ success: true, id: data?.id }, { headers: corsHeaders });
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: corsHeaders });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await authorizeContentAccount(request, corsHeaders);
    if (!auth.ok) return auth.response;
    const { email } = auth;

    const body = await request.json();
    const otherAccount = otherAccountResponse(email, body.email, corsHeaders);
    if (otherAccount) return otherAccount;

    const { postId } = body;
    if (!postId) {
      return NextResponse.json({ error: 'postId required' }, { status: 400, headers: corsHeaders });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json({ error: 'Server config error' }, { status: 500, headers: corsHeaders });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    const { error } = await supabase
      .from('content_library')
      .delete()
      .eq('id', postId)
      .eq('user_email', email);

    if (error) {
      return NextResponse.json({ error: 'Failed to delete post' }, { status: 500, headers: corsHeaders });
    }

    return NextResponse.json({ success: true }, { headers: corsHeaders });
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: corsHeaders });
  }
}
