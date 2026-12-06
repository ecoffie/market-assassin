import { NextRequest, NextResponse } from 'next/server';
import { checkReportRateLimit, checkContentRateLimit } from '@/lib/rate-limit';
import { corsHeaders, usageIdentity } from '../usage-identity';


export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

/**
 * Increment usage counter for a user
 * Note: This is typically called by generate endpoints automatically
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const { email: bodyEmail, type = 'reports' } = body;

  // Only the verified session's own counter can be incremented (it had NO auth: anyone could burn
  // anyone's quota by posting their email).
  const who = await usageIdentity(request, bodyEmail);
  if ('response' in who) return who.response;
  const email = who.email;

  // Increment by checking rate limit (which uses atomic INCR)
  const result = type === 'content'
    ? await checkContentRateLimit(email)
    : await checkReportRateLimit(email);

  return NextResponse.json({
    success: true,
    used: result.limit - result.remaining,
    limit: result.limit,
    remaining: result.remaining,
    canGenerate: result.allowed,
  }, { headers: corsHeaders });
}
