/**
 * GET /api/app/recompete-competition?id=<contract_id>&agency=<awarding agency>&recipient=<incumbent>
 *
 * How the CURRENT award behind a Map recompete row was competed: offers received, the set-aside on the
 * record (and where it came from), and the current vs potential end (options remaining). Presentation
 * feed for the recompete drawer; the facts come from the shared lookup the MCP expiring-contracts tool
 * uses (src/lib/opportunities/competition-facts.ts), so the Map and the MCP answer read the same record
 * the same way.
 *
 * ACCESS: public, no sign-in (public USAspending award data; the Map shows recompetes to signed-out
 * visitors). Guarded instead by:
 *   - strict input: the id must look like a USAspending generated award id or a PIID, else 400;
 *   - cache-first: a cached record (mcp_external_cache, 7 days) answers without touching USAspending
 *     and without counting against the limit;
 *   - rate limit on a cache MISS only (the call that reaches USAspending): 60 per IP per hour, the
 *     KV fixed window from src/lib/rate-limit.ts. Over the limit -> 429 with the standard headers.
 *   - a failure is never cached as a fact (the shared lookup throws on a miss; withCache skips it).
 *
 * Task orders: when the order's own record leaves competition or the offer count unestablished, the parent
 * vehicle's record is read through the shared applyParentVehicleFallback (competition-facts.ts), the same rule
 * get_expiring_contracts and chat use. Borrowed values carry source "usaspending_parent_idv" so the drawer says
 * "on the parent vehicle, not this order".
 *
 * Every null means "not reported on the award record" (or not reachable within the budget), never zero.
 * agency/recipient only confirm a raw-PIID resolution; they never change the facts.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getCached } from '@/lib/mcp/external-cache';
import {
  COMPETITION_CACHE_API,
  applyParentVehicleFallback,
  classifyCompetition,
  compactCompetition,
  competitionCacheKey,
  competitionFactsFor,
  type AwardCompetitionFields,
  type CompetitionFacts,
} from '@/lib/opportunities/competition-facts';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

/**
 * The parent vehicle of a task order, read from the order's own USAspending generated id:
 * CONT_AWD_<piid>_<agency>_<parent piid>_<parent agency> -> CONT_IDV_<parent piid>_<parent agency>.
 * A definitive contract (parent "-NONE-"), an IDV, or a raw PIID has no derivable parent -> null.
 */
export function parentVehicleId(contractId: string): string | null {
  const m = /^CONT_AWD_([^_]+)_([^_]+)_([^_]+)_([^_]+)$/i.exec(contractId.trim());
  if (!m) return null;
  const [, , , ppiid, pagency] = m;
  if (ppiid === '-NONE-' || pagency === '-NONE-') return null;
  return `CONT_IDV_${ppiid}_${pagency}`;
}

/** USAspending generated ids (CONT_AWD_/CONT_IDV_) or a PIID: letters, digits, _ - . only. */
export const CONTRACT_ID_RE = /^(?:CONT_(?:AWD|IDV)_[A-Z0-9_\-.]{1,110}|[A-Z0-9][A-Z0-9\-.]{4,49})$/i;
export const MISS_LIMIT_PER_HOUR = 60;

function respond(f: CompetitionFacts | undefined, fromCache: boolean) {
  if (!f) return NextResponse.json({ success: true, checked: false, competition: null });
  return NextResponse.json({
    success: true,
    checked: f.source !== 'none',
    competition: compactCompetition(f),
    detail: f.detail,
    source: f.source,
    from_cache: fromCache,
  });
}

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const id = (p.get('id') || '').trim();
  if (!CONTRACT_ID_RE.test(id)) return NextResponse.json({ success: false, error: 'A valid contract id is required' }, { status: 400 });
  const clean = (v: string | null) => (v || '').replace(/[\u0000-\u001f]/g, '').slice(0, 200) || null;
  const hint = { agency: clean(p.get('agency')), recipient: clean(p.get('recipient')) };

  const parent = parentVehicleId(id);
  // Cache first: no USAspending call, no rate-limit charge. An order whose own record leaves competition or the
  // offer count unestablished still needs its parent vehicle, so it falls through to the shared fallback.
  const cached = await getCached<AwardCompetitionFields>(COMPETITION_CACHE_API, competitionCacheKey(id, hint));
  if (cached) {
    const own = classifyCompetition(cached);
    if (!parent || (own.class !== 'unknown' && own.offers_received != null)) return respond(own, true);
  }

  const rl = await checkRateLimit(`recompete-competition:ip:${getClientIP(request)}`, MISS_LIMIT_PER_HOUR, 3600);
  if (!rl.allowed) return rateLimitResponse(rl);

  const started = Date.now();
  const budgetMs = 8000;
  const facts = await competitionFactsFor([id], undefined, { budgetMs, hints: new Map([[id, hint]]) });
  // Orders: the same parent-vehicle rule as get_expiring_contracts and chat (one fix, every surface).
  if (parent) await applyParentVehicleFallback(facts, new Map([[id, parent]]), undefined, budgetMs - (Date.now() - started));
  return respond(facts.get(id), false);
}
