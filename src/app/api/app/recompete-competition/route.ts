/**
 * GET /api/app/recompete-competition?id=<contract_id>&agency=<awarding agency>&recipient=<incumbent>
 *
 * How the CURRENT award behind a Map recompete row was competed: offers received, the set-aside on the
 * record (and where it came from), and the current vs potential end (options remaining). Presentation
 * feed for the recompete drawer; the facts come from the shared lookup the MCP expiring-contracts tool
 * uses (src/lib/opportunities/competition-facts.ts, cached 7 days in mcp_external_cache), so the Map and
 * the MCP answer read the same record the same way.
 *
 * Every null means "not reported on the award record" (or not reachable within the budget), never zero.
 * agency/recipient only confirm a raw-PIID resolution; they never change the facts.
 */
import { NextRequest, NextResponse } from 'next/server';
import { compactCompetition, competitionFactsFor } from '@/lib/opportunities/competition-facts';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

const ID_RE = /^[A-Za-z0-9_.:\-]{3,120}$/;

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const id = (p.get('id') || '').trim();
  if (!ID_RE.test(id)) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 });
  const agency = (p.get('agency') || '').slice(0, 200) || null;
  const recipient = (p.get('recipient') || '').slice(0, 200) || null;

  const facts = await competitionFactsFor([id], undefined, { budgetMs: 8000, hints: new Map([[id, { agency, recipient }]]) });
  const f = facts.get(id);
  if (!f) return NextResponse.json({ success: true, checked: false, competition: null });
  return NextResponse.json({
    success: true,
    checked: f.source !== 'none',
    competition: compactCompetition(f),
    detail: f.detail,
    source: f.source,
  });
}
