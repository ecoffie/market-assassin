import { NextRequest, NextResponse } from 'next/server';
import { getReportUsage, getContentUsage } from '@/lib/rate-limit';
import { corsHeaders, usageIdentity } from './usage-identity';


export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

/**
 * Get usage stats for authenticated user
 * Returns report and content generation limits
 */
export async function GET(request: NextRequest) {
  const who = await usageIdentity(request, request.nextUrl.searchParams.get('email'));
  if ('response' in who) return who.response;

  const [reportUsage, contentUsage] = await Promise.all([
    getReportUsage(who.email),
    getContentUsage(who.email),
  ]);

  return NextResponse.json({
    success: true,
    email: who.email,
    reports: {
      used: reportUsage.used,
      limit: reportUsage.limit,
      remaining: reportUsage.remaining,
      resetDate: new Date(reportUsage.resetAt * 1000).toISOString(),
    },
    content: {
      used: contentUsage.used,
      limit: contentUsage.limit,
      remaining: contentUsage.remaining,
      resetDate: contentUsage.resetAt == null ? null : new Date(contentUsage.resetAt * 1000).toISOString(), // null = unknown / no window
    },
    // Legacy fields for backwards compatibility
    used: reportUsage.used,
    limit: reportUsage.limit,
    remaining: reportUsage.remaining,
    canGenerate: reportUsage.remaining > 0,
  }, { headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const { action, email: bodyEmail, type = 'reports' } = body;
  const who = await usageIdentity(request, bodyEmail);
  if ('response' in who) return who.response;

  if (action === 'check') {
    const usage = type === 'content'
      ? await getContentUsage(who.email)
      : await getReportUsage(who.email);

    return NextResponse.json({
      success: true,
      used: usage.used,
      limit: usage.limit,
      remaining: usage.remaining,
      canGenerate: usage.remaining === null ? null : usage.remaining > 0,
      resetDate: usage.resetAt == null ? null : new Date(usage.resetAt * 1000).toISOString(), // null = unknown / no window
    }, { headers: corsHeaders });
  }

  // For increment/reset actions, just return current usage
  // (actual incrementing is done by the generate endpoints)
  const reportUsage = await getReportUsage(who.email);
  return NextResponse.json({
    success: true,
    used: reportUsage.used,
    limit: reportUsage.limit,
    remaining: reportUsage.remaining,
    canGenerate: reportUsage.remaining > 0,
  }, { headers: corsHeaders });
}
