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
 * Task/delivery ORDERS: when the order's own record leaves competition or the offer count unestablished, the parent
 * vehicle's record fills it, labelled as the vehicle's (offers_source / set_aside_source = usaspending_parent_idv).
 * That is the same rule get_expiring_contracts applies (mergeParentVehicleFacts, via applyParentVehicleFallback); the
 * parent id comes from the order's own generated id (parseAwardLineage), never guessed. The parent is read cache-first
 * too, and the limit is charged at most once per request, only when USAspending is actually called.
 *
 * Every null means "not reported on the award record" (or not reachable within the budget), never zero.
 * agency/recipient only confirm a raw-PIID resolution; they never change the facts.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getCached } from '@/lib/mcp/external-cache';
import {
  COMPETITION_CACHE_API,
  classifyCompetition,
  compactCompetition,
  competitionCacheKey,
  competitionFactsFor,
  mergeParentVehicleFacts,
  type AwardCompetitionFields,
  type CompetitionFacts,
} from '@/lib/opportunities/competition-facts';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { parseAwardLineage } from '@/lib/recompete/award-lineage';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

/** USAspending generated ids (CONT_AWD_/CONT_IDV_) or a PIID: letters, digits, _ - . only. */
export const CONTRACT_ID_RE = /^(?:CONT_(?:AWD|IDV)_[A-Z0-9_\-.]{1,110}|[A-Z0-9][A-Z0-9\-.]{4,49})$/i;
export const MISS_LIMIT_PER_HOUR = 60;

function respond(f: CompetitionFacts | undefined, fromCache: boolean, parentVehicleId: string | null = null) {
  if (!f) return NextResponse.json({ success: true, checked: false, competition: null });
  return NextResponse.json({
    success: true,
    checked: f.source !== 'none',
    competition: compactCompetition(f),
    detail: f.detail,
    source: f.source,
    from_cache: fromCache,
    // Set only when a fact on this answer was read from the parent vehicle's record.
    ...(parentVehicleId ? { parent_vehicle_id: parentVehicleId } : {}),
  });
}

const BUDGET_MS = 8000;

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const id = (p.get('id') || '').trim();
  if (!CONTRACT_ID_RE.test(id)) return NextResponse.json({ success: false, error: 'A valid contract id is required' }, { status: 400 });
  const clean = (v: string | null) => (v || '').replace(/[\u0000-\u001f]/g, '').slice(0, 200) || null;
  const hint = { agency: clean(p.get('agency')), recipient: clean(p.get('recipient')) };

  const started = Date.now();
  let fromCache = true;
  let charged: Response | null | undefined; // undefined = not charged yet; null = allowed; Response = refused
  const chargeMiss = async (): Promise<Response | null> => {
    if (charged !== undefined) return charged;
    fromCache = false;
    const rl = await checkRateLimit(`recompete-competition:ip:${getClientIP(request)}`, MISS_LIMIT_PER_HOUR, 3600);
    charged = rl.allowed ? null : rateLimitResponse(rl);
    return charged;
  };

  // Cache first: no USAspending call, no rate-limit charge.
  let own: CompetitionFacts | undefined;
  const cached = await getCached<AwardCompetitionFields>(COMPETITION_CACHE_API, competitionCacheKey(id, hint));
  if (cached) {
    own = classifyCompetition(cached);
  } else {
    const refused = await chargeMiss();
    if (refused) return refused;
    own = (await competitionFactsFor([id], undefined, { budgetMs: BUDGET_MS, hints: new Map([[id, hint]]) })).get(id);
  }

  // An order whose own record leaves competition or the offer count open: read its parent vehicle (shared rule).
  const parentId = parseAwardLineage({ contract_id: id }).parent_vehicle_id;
  if (own && parentId && (own.class === 'unknown' || own.offers_received == null)) {
    let parent: CompetitionFacts | undefined;
    const parentCached = await getCached<AwardCompetitionFields>(COMPETITION_CACHE_API, competitionCacheKey(parentId));
    if (parentCached) {
      parent = classifyCompetition(parentCached);
    } else {
      const remaining = BUDGET_MS - (Date.now() - started);
      // Over the limit here: answer with the order's own facts rather than refuse what was already read.
      if (remaining > 500 && !(await chargeMiss())) {
        parent = (await competitionFactsFor([parentId], undefined, { budgetMs: remaining })).get(parentId);
      }
    }
    const merged = mergeParentVehicleFacts(own, parent);
    if (merged) return respond(merged, fromCache, parentId);
  }
  return respond(own, fromCache);
}
