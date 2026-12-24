/**
 * GET /api/public/company-lookup?cage=|uei=|name= [&state=FL] [&limit=10]
 *
 * Looks a company up in Mindy's stored SAM.gov copy. It never calls SAM.gov, so it never spends a SAM.gov key.
 * Contract, limits and the caller key: docs/public-company-lookup-api.md
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, getClientIP, rateLimitResponse, type RateLimitResult } from '@/lib/rate-limit';
import { lookupCompanies, parseCompanyQuery } from '@/lib/sam/public-company-lookup';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

const NO_STORE = 'no-store';
// Shared (CDN) cache only: a browser always asks again, so it never holds a day-old answer of its own.
const CACHE_FOUND = 'public, max-age=0, s-maxage=86400';
const CACHE_NOT_FOUND = 'public, max-age=0, s-maxage=300';

const PER_PERSON_PER_MIN = 30;
const ALL_ANONYMOUS_PER_MIN = 120;
const KEYED_SITE_PER_MIN = 300;

const json = (body: unknown, status: number, cache: string) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': cache } });

const sha = (s: string) => createHash('sha256').update(s).digest();

/** True only for a caller holding COMPANY_LOOKUP_KEY. No key configured = nobody is. */
function isKeyedSite(request: NextRequest): boolean {
  const want = process.env.COMPANY_LOOKUP_KEY?.trim();
  const got = request.headers.get('x-company-lookup-key')?.trim();
  return Boolean(want && got && timingSafeEqual(sha(got), sha(want)));
}

/**
 * govcongiants.com calls from its server, so by IP all its visitors look like one person. A keyed site has its own
 * allowance and may name each visitor (x-visitor-id, any opaque value) to be limited per person. Only a keyed
 * caller's visitor id counts: anyone else could send a new one each time to avoid the limit.
 */
async function overLimit(request: NextRequest): Promise<RateLimitResult | null> {
  const checks: Array<[key: string, limit: number]> = [];
  if (isKeyedSite(request)) {
    const visitor = request.headers.get('x-visitor-id')?.trim();
    if (visitor) checks.push([`company-lookup:visitor:${sha(visitor).toString('hex').slice(0, 32)}`, PER_PERSON_PER_MIN]);
    checks.push(['company-lookup:keyed', KEYED_SITE_PER_MIN]);
  } else {
    checks.push([`company-lookup:ip:${getClientIP(request)}`, PER_PERSON_PER_MIN], ['company-lookup:anonymous', ALL_ANONYMOUS_PER_MIN]);
  }
  // In order, so one person over their own limit does not use up everybody's.
  for (const [key, limit] of checks) {
    const r = await checkRateLimit(key, limit, 60);
    if (!r.allowed) return r;
  }
  return null;
}

export async function GET(request: NextRequest) {
  const parsed = parseCompanyQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return json({ error: parsed.error }, 400, NO_STORE);

  const limited = await overLimit(request);
  if (limited) {
    const res = rateLimitResponse(limited);
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }

  let result: Awaited<ReturnType<typeof lookupCompanies>>;
  try {
    result = await lookupCompanies(parsed.query);
  } catch (err) {
    console.error('[company-lookup] lookup threw:', err instanceof Error ? err.message : err);
    result = { status: 'unavailable' };
  }

  if (result.status === 'unavailable') {
    return json({ status: 'unavailable', companies: [], message: 'The lookup could not run. This does not mean the company is not registered.' }, 503, NO_STORE);
  }
  if (result.status === 'not_found') {
    const { by, state } = parsed.query;
    const message = `No match${state ? ` in ${state}` : ''} in the stored SAM.gov copy. A recent registration may not be in it yet.`
      + (by === 'name' ? ' Names are matched word for word, so try the CAGE code, the UEI or another spelling.' : '');
    return json({ status: 'not_found', companies: [], message }, 200, CACHE_NOT_FOUND);
  }
  const { companies, truncated } = result;
  return json({
    status: 'found',
    companies,
    truncated,
    ...(truncated ? { message: `More companies match. Showing the first ${companies.length}.` } : {}),
  }, 200, CACHE_FOUND);
}
