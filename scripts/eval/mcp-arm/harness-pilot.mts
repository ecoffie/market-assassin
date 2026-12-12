/**
 * Harness pilot (Eric 2026-12-11, approved with revisions): arms B (depth instructions) and C (Mindy-enforced evidence)
 * for the existing T7 runner. Evaluation-only; no product code. What the pilot proves is ported into research mode by
 * the Ask Mindy lane.
 *
 * C's evidence check is done by Mindy in code, not by a model: each required dimension maps to the Mindy tools that
 * can evidence it, and its status comes from the result state those tools already return (src/lib/mcp/result-contract.ts):
 *   results -> confirmed · partial / filter_not_applied -> partial · none_found -> confirmed zero (an answer, not retried)
 *   unavailable / error -> unavailable · no call to any mapped tool -> not investigated.
 * Contradictory and not relevant are declared by the model in its answer (the code cannot detect them).
 * Requirements are written per QUESTION TYPE from contracting practice, not per benchmark question.
 */

export const DEPTH_METHOD = [
  'Research like an experienced government-contracting consultant conducting an investigation, not like a lookup.',
  '1. Before calling tools, list the material dimensions this question needs (what is being bought, by whom, how often, who holds it now, how competed, what is coming back, eligibility, who to contact), and which tools can evidence each.',
  '2. Investigate each material dimension with the tools. Use what each result shows (a named incumbent, office, solicitation, code) to decide the next investigation.',
  '3. A tool result that says none found is a real answer (a confirmed zero); a result that is unavailable is not a zero. Do not repeat an identical call.',
  '4. Stop only when every material dimension is either evidenced, a confirmed zero, or clearly not available from the tools. Do not stop after one broad search for a strategic question.',
  '5. Base every recommendation on the evidence you retrieved, and say plainly what you could not establish.',
].join('\n');

type Req = { id: string; need: string; tools: string[] };
type Template = { type: string; match: RegExp; requirements: Req[] };

const OPEN = ['find_opportunities', 'search_sam_opportunities', 'search_agency_opps_by_office'];
const RECOMPETE = ['get_expiring_contracts', 'find_opportunities', 'get_solicitation_incumbent', 'find_predecessor_award', 'match_recompete_sow'];
const COMPETITION = ['assess_market_depth', 'search_past_contracts', 'search_contractors', 'find_capable_contractors', 'get_pricing_intel', 'search_idv_contracts'];
const BUYERS = ['get_agency_spending_detail', 'search_past_contracts', 'get_naics_spending_by_year', 'get_agency_intel', 'understand_customer'];
const CONTACTS = ['lookup_federal_osbp', 'get_sblo_contact', 'search_federal_contacts'];
const GOALS = ['get_sba_goaling_share'];
const EVENTS = ['search_federal_events', 'get_federal_event_series'];
const COMPANY = ['capability_market_match', 'derive_company_keywords', 'lookup_sam_entity']; // get_company_profile returns the account's own record and is not offered (run.mts ACCOUNT_TOOLS); no pilot question used this list

/** Mindy-owned minimum requirements by question type. A model may add dimensions; it cannot drop these. */
export const TEMPLATES: Template[] = [
  { type: 'event_plan', match: /\b(event|industry day|conference|outreach session|matchmaking)\b/i, requirements: [
    { id: 'event', need: 'the specific event(s), with date and place', tools: EVENTS },
    { id: 'people', need: 'who to meet: the small business office or named buyer contacts', tools: CONTACTS },
    { id: 'demand', need: 'what those buyers are buying now or soon (open notices, recompetes)', tools: [...OPEN, 'get_expiring_contracts'] },
  ] },
  { type: 'eligibility_goal', match: /\b(sdvosb|8\(a\)|hubzone|wosb|edwosb|service-disabled|veteran-owned|set-aside share|share of federal)\b/i, requirements: [
    { id: 'goal', need: 'the statutory goal and how agencies perform against it', tools: [...GOALS, 'get_legislation_status'] },
    { id: 'open', need: 'open set-aside opportunities for this status in the place asked', tools: OPEN },
    { id: 'recompete', need: 'contracts coming back in that place and their incumbents', tools: RECOMPETE },
    { id: 'contact', need: 'who to contact first (small business office)', tools: CONTACTS },
  ] },
  { type: 'competition', match: /\b(least competition|less competition|competitor|compete|one bidder|sole source|crowded)\b/i, requirements: [
    { id: 'open', need: 'open opportunities in the market asked', tools: OPEN },
    { id: 'recompete', need: 'contracts coming back and their incumbents', tools: RECOMPETE },
    { id: 'measured', need: 'measured competition: offers received, bidder counts or incumbent concentration', tools: COMPETITION },
    { id: 'buyers', need: 'which agencies or locations buy it, with contract sizes', tools: BUYERS },
  ] },
  { type: 'company_market', match: /\b(market report|my company|capability statement|where do i start|where should i start|new to government)\b/i, requirements: [
    { id: 'company', need: 'what the company does and its codes or registration', tools: COMPANY },
    { id: 'open', need: 'matching open opportunities', tools: OPEN },
    { id: 'recompete', need: 'matching contracts coming back and their incumbents', tools: RECOMPETE },
    { id: 'buyers', need: 'which agencies buy this work and how much', tools: BUYERS },
  ] },
  { type: 'contact', match: /\b(who should i call|contact|introduction email|small business office|reach out)\b/i, requirements: [
    { id: 'office', need: 'the right office and a named contact', tools: CONTACTS },
    { id: 'demand', need: 'what that office buys now, to reference', tools: [...OPEN, 'get_expiring_contracts'] },
  ] },
];

export function requirementsFor(question: string): { type: string; requirements: Req[] } {
  const t = TEMPLATES.find((x) => x.match.test(question));
  return t ? { type: t.type, requirements: t.requirements } : { type: 'general', requirements: [{ id: 'evidence', need: 'retrieved evidence for every claim', tools: [...OPEN, ...BUYERS] }] };
}

export type Status = 'confirmed' | 'confirmed_zero' | 'partial' | 'unavailable' | 'not_investigated';
const RANK: Record<Status, number> = { confirmed: 4, partial: 3, confirmed_zero: 2, unavailable: 1, not_investigated: 0 };

function stateOf(text: string): Status {
  if (/^ERROR/.test(text)) return 'unavailable';
  const m = text.match(/\\?"result_state\\?"\s*:\s*\\?"([a-z_]+)/);
  const s = m?.[1];
  if (s === 'results') return 'confirmed';
  if (s === 'partial' || s === 'filter_not_applied') return 'partial';
  if (s === 'none_found') return 'confirmed_zero';
  if (s === 'unavailable') return 'unavailable';
  return text.trim().length > 40 ? 'confirmed' : 'unavailable'; // a tool without a result-state stamp that returned content
}

/** Mindy's evidence status per required dimension, from the calls made so far. */
export function evidenceStatus(reqs: Req[], calls: Array<{ tool: string; result_excerpt: string }>) {
  return reqs.map((r) => {
    let best: Status = 'not_investigated';
    const used = calls.filter((c) => r.tools.includes(c.tool));
    for (const c of used) { const s = stateOf(c.result_excerpt); if (RANK[s] > RANK[best]) best = s; }
    const untried = r.tools.filter((t) => !used.some((c) => c.tool === t));
    return { id: r.id, need: r.need, status: best, untried };
  });
}

/** Continue only where a required dimension is not investigated, or partial / unavailable with an untried tool. Never for a confirmed zero. */
export function continuation(st: ReturnType<typeof evidenceStatus>): string | null {
  const gaps = st.filter((s) => s.status === 'not_investigated' || ((s.status === 'partial' || s.status === 'unavailable') && s.untried.length));
  if (!gaps.length) return null;
  return [
    'Mindy evidence check: your answer is not ready. These required dimensions still need evidence:',
    ...gaps.map((g) => `- ${g.need}: ${g.status.replace('_', ' ')}${g.untried.length ? `; tools not yet used for it: ${g.untried.slice(0, 3).join(', ')}` : ''}`),
    'Investigate them now with the tools (use what earlier results showed; do not repeat an identical call). A none-found result is an acceptable answer for a dimension. Then write the answer.',
  ].join('\n');
}

export function statusSection(st: ReturnType<typeof evidenceStatus>): string {
  return [
    'Before your final answer, Mindy recorded this evidence status for the required dimensions. End the answer with a short "What I could and could not establish" section consistent with it (you may mark a dimension contradictory or not relevant if the evidence shows that):',
    ...st.map((s) => `- ${s.need}: ${s.status.replace('_', ' ')}`),
  ].join('\n');
}
