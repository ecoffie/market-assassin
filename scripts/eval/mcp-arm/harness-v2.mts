/**
 * Harness version 2 (session user, 2026-12-11: "yes build version 2"). Evaluation only; no product code.
 *
 * Why: on the version 1 held-out set, Haiku lost decision-critical facts on every question where the harness forced a
 * continuation (67 -> 45). The continuation sent it after required-but-low-value items (goal shares, contacts,
 * spending), and the rewritten answer dropped the specific records the first search had found. Version 1 also missed
 * plural wordings ("competitors"), so some questions got no template.
 *
 * What changes:
 *  1. Records are carried forward. Every continuation and the final step show the model its current draft and tell
 *     it to keep every specific record in it and add to it. The claim-check rewrite removes only the listed items.
 *  2. Requirements are weighted. Each question type has CORE requirements (the records a bid decision turns on) and
 *     SUPPORTING ones. Only a core requirement that was not investigated triggers a continuation. Supporting ones are
 *     listed as optional in the prompt and never force a round.
 *  3. Question types are matched by category, with plural and phrasing variants, and a competitor-landscape type.
 * Evidence status is computed in code from each tool's result_state, as in version 1 (harness-pilot.mts).
 * Written from the question categories of the regression set, tuned only on B1-B7.
 */
import { evidenceStatus } from './harness-pilot.mjs';

export { DEPTH_METHOD } from './harness-pilot.mjs';

type Req = { id: string; need: string; tools: string[]; core: boolean };
type Template = { type: string; match: RegExp; requirements: Req[] };

const OPEN = ['find_opportunities', 'search_sam_opportunities', 'search_agency_opps_by_office'];
const RECOMPETE = ['get_expiring_contracts', 'find_opportunities', 'get_solicitation_incumbent', 'find_predecessor_award', 'match_recompete_sow'];
const AWARDS = ['search_past_contracts', 'search_contractors', 'find_capable_contractors', 'get_contractor_profile', 'get_contractor_award_history', 'search_idv_contracts'];
const COMPETITION = ['assess_market_depth', 'search_past_contracts', 'search_contractors', 'get_pricing_intel', 'search_idv_contracts'];
const BUYERS = ['get_agency_spending_detail', 'search_past_contracts', 'get_naics_spending_by_year', 'get_agency_intel', 'understand_customer', 'search_agency_opps_by_office'];
const CONTACTS = ['lookup_federal_osbp', 'get_sblo_contact', 'search_federal_contacts'];
const GOALS = ['get_sba_goaling_share', 'get_legislation_status'];
const EVENTS = ['search_federal_events', 'get_federal_event_series'];
const COMPANY = ['capability_market_match', 'derive_company_keywords', 'lookup_sam_entity'];

const r = (id: string, need: string, tools: string[], core: boolean): Req => ({ id, need, tools, core });

/** Order matters: the first match wins, most specific first. */
export const TEMPLATES_V2: Template[] = [
  { type: 'event_plan', match: /\b(events?|industry days?|conferences?|outreach sessions?|matchmaking)\b/i, requirements: [
    r('event', 'the specific event(s), with date and place', EVENTS, true),
    r('demand', 'what the buyers there are buying now or soon (open notices, contracts coming back)', [...OPEN, 'get_expiring_contracts'], true),
    r('people', 'who to meet: the small business office or named buyer contacts', CONTACTS, false),
  ] },
  { type: 'contact', match: /\b(who (should|do|can) i (call|contact|email|reach)|contacts?|introduction email|small business office|reach out|point of contact)\b/i, requirements: [
    r('office', 'the buying office for that work and a named contact or small business office', CONTACTS, true),
    r('demand', 'what that office buys now or soon (current contracts, open notices), to reference', [...OPEN, ...RECOMPETE, 'search_past_contracts'], true),
  ] },
  { type: 'recompete', match: /\b(coming back|expiring|expires?|recompet\w*|follow-on|ending soon|up for renewal)\b/i, requirements: [
    r('recompete', 'the contracts coming back, with end dates and incumbents', RECOMPETE, true),
    r('detail', 'their size and how they were competed (set-aside, offers received)', [...AWARDS, 'get_award_detail'], true),
    r('open', 'any related open or forecast notices', [...OPEN, 'get_agency_forecasts'], false),
  ] },
  { type: 'competitor_landscape', match: /\b(competitors?|who (won|holds|has)|companies (won|hold)|incumbents?|only bidder|one bidder|sole source|single offer)\b/i, requirements: [
    r('winners', 'the named companies that won or hold this work, with amounts and dates', AWARDS, true),
    r('measured', 'how the work was competed: offers received, set-aside, sole source', [...COMPETITION, 'get_award_detail'], true),
    r('current', 'which of those contracts are current or coming back', RECOMPETE, false),
  ] },
  { type: 'competition', match: /\b(least competition|less competition|crowded|easiest to win|competitive)\b/i, requirements: [
    r('open', 'open opportunities in the market asked', OPEN, true),
    r('recompete', 'contracts coming back and their incumbents', RECOMPETE, true),
    r('measured', 'measured competition: offers received, bidder counts or incumbent concentration', COMPETITION, true),
    r('buyers', 'which agencies or locations buy it, with contract sizes', BUYERS, false),
  ] },
  { type: 'eligibility_goal', match: /\b(sdvosb|8\(a\)|hubzone|wosb|edwosb|service-disabled|veteran-owned|set-asides?|small business share)\b/i, requirements: [
    r('open', 'open set-aside opportunities for this status in the place asked', OPEN, true),
    r('recompete', 'contracts of that kind coming back there, and their incumbents', RECOMPETE, true),
    r('goal', 'the statutory goal and how agencies perform against it', GOALS, false),
    r('contact', 'who to contact first (small business office)', CONTACTS, false),
  ] },
  { type: 'buyers', match: /\b(which (offices?|agencies|buyers|commands?)|who buys|buying offices?|how does .* buy)\b/i, requirements: [
    r('offices', 'the named offices or agencies that buy this work, with what they spend or award', BUYERS, true),
    r('examples', 'example awards from those offices and their contractors', AWARDS, true),
    r('open', 'open or upcoming opportunities from those offices', [...OPEN, 'get_agency_forecasts'], false),
  ] },
  { type: 'company_market', match: /\b(market report|my company|capability statement|where (do|should) i start|new to government)\b/i, requirements: [
    r('open', 'matching open opportunities', OPEN, true),
    r('recompete', 'matching contracts coming back and their incumbents', RECOMPETE, true),
    r('buyers', 'which agencies buy this work and how much', BUYERS, true),
    r('company', 'what the company does and its codes or registration', COMPANY, false),
  ] },
  { type: 'open_search', match: /\b(opportunit\w*|open (notices?|solicitations?|projects?|bids?)|are there any|available)\b/i, requirements: [
    r('open', 'the open notices that match, with deadlines and buyers', OPEN, true),
    r('recompete', 'matching contracts coming back and their incumbents', RECOMPETE, false),
  ] },
];

export function requirementsForV2(question: string): { type: string; requirements: Req[] } {
  const t = TEMPLATES_V2.find((x) => x.match.test(question));
  return t ? { type: t.type, requirements: t.requirements } : { type: 'general', requirements: [r('evidence', 'retrieved evidence for every claim', [...OPEN, ...BUYERS], true)] };
}

export function promptRequirementsV2(reqs: Req[]): string {
  const core = reqs.filter((x) => x.core), extra = reqs.filter((x) => !x.core);
  return [
    "Mindy's minimum evidence requirements for this question. You may add dimensions; the required ones cannot be dropped:",
    ...core.map((x) => `- required: ${x.need}`),
    ...extra.map((x) => `- if useful: ${x.need}`),
    'Lead the answer with the specific records you find (notice titles and numbers, incumbents, end dates, amounts, set-asides, named offices or contacts). Context comes after the records.',
    'Name only companies, offices, installations and programs that appear in the tool results. Do not add a name from memory, even a well-known one.',
  ].join('\n');
}

export const statusV2 = (reqs: Req[], calls: Array<{ tool: string; result_excerpt: string }>) => evidenceStatus(reqs, calls).map((s, i) => ({ ...s, core: reqs.at(i)?.core ?? false }));

/** Continue only for a CORE requirement that was not investigated, or partial/unavailable with an untried tool. */
export function continuationV2(st: ReturnType<typeof statusV2>, draft: string): string | null {
  const gaps = st.filter((s) => s.core && (s.status === 'not_investigated' || ((s.status === 'partial' || s.status === 'unavailable') && s.untried.length)));
  if (!gaps.length) return null;
  return [
    'Mindy evidence check: a required part of this question still needs evidence:',
    ...gaps.map((g) => `- ${g.need}: ${g.status.replace('_', ' ')}${g.untried.length ? `; tools not yet used for it: ${g.untried.slice(0, 3).join(', ')}` : ''}`),
    'Investigate it now with the tools (use what earlier results showed; do not repeat an identical call). A none-found result is an acceptable answer.',
    'Then return your answer. Your current draft is below. Keep every specific record in it (notices, incumbents, end dates, amounts, set-asides, offices, contacts) and add what the new evidence shows. Do not remove records to make room.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

export function finalStepV2(st: ReturnType<typeof statusV2>, draft: string): string {
  const open = st.filter((s) => s.status !== 'confirmed');
  return [
    'Write the final answer. Start from your draft below and keep every specific record in it. Remove any company, office, installation or program name that does not appear in the tool results.',
    open.length ? `Close with at most three short lines on what could not be established: ${open.map((s) => `${s.need} (${s.status.replace('_', ' ')})`).join('; ')}.` : 'Every required part has evidence; no closing section is needed.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

export const claimFixV2 = (violations: string[]) =>
  `Mindy claim check: these figures, dates or contacts are not in the tool evidence: ${violations.slice(0, 12).join('; ')}. Remove only these, or replace them with values from the tool results. Keep every other record and sentence exactly as it is, and return the full answer.`;
