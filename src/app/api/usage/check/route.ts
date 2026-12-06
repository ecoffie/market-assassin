import { NextRequest, NextResponse } from 'next/server';
import { getReportUsage, getContentUsage } from '@/lib/rate-limit';
import { corsHeaders, usageIdentity } from '../usage-identity';


export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

export async function GET(request: NextRequest) {
  const type = request.nextUrl.searchParams.get('type') || 'reports';
  const who = await usageIdentity(request, request.nextUrl.searchParams.get('email'));
  if ('response' in who) return who.response;

  const usage = type === 'content'
    ? await getContentUsage(who.email)
    : await getReportUsage(who.email);

  return NextResponse.json({
    success: true,
    canGenerate: usage.remaining === null ? null : usage.remaining > 0,
    used: usage.used,
    limit: usage.limit,
    remaining: usage.remaining,
    resetDate: usage.resetAt == null ? null : new Date(usage.resetAt * 1000).toISOString(), // null = unknown / no window
  }, { headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const { email: bodyEmail, type = 'reports' } = body;
  const who = await usageIdentity(request, bodyEmail);
  if ('response' in who) return who.response;

  const usage = type === 'content'
    ? await getContentUsage(who.email)
    : await getReportUsage(who.email);

  return NextResponse.json({
    success: true,
    canGenerate: usage.remaining === null ? null : usage.remaining > 0,
    used: usage.used,
    limit: usage.limit,
    remaining: usage.remaining,
    resetDate: usage.resetAt == null ? null : new Date(usage.resetAt * 1000).toISOString(), // null = unknown / no window
  }, { headers: corsHeaders });
}
