/**
 * Harness v2, ported from the evaluation runner (scripts/eval/mcp-arm/harness-v2.mts and harness-pilot.mts, Eric
 * 2026-12-11/12). The wording is unchanged from what was measured: on 8 held-out questions over 3 runs, Haiku + harness
 * v2 stated 335 decision-critical facts against 255 for plain Haiku. Only the module location changes; behaviour is
 * identical except for the name check (names.ts), which v2 lacked.
 *
 *  - Requirements per question type: CORE requirements (the records a bid decision turns on) and supporting ones.
 *    Question types are matched with plural and phrasing variants; the first match wins.
 *  - Evidence status per requirement is computed in code from each tool's result_state (src/lib/mcp/result-contract.ts):
 *    results -> confirmed · partial / filter_not_applied -> partial · none_found -> confirmed zero · unavailable / error ->
 *    unavailable · no call to any mapped tool -> not investigated.
 *  - Only a CORE requirement that was not investigated (or partial/unavailable with an untried tool) forces a
 *    continuation, and every continuation and the final step carry the current draft forward.
 */

import { classifyFindIntent } from '@/lib/chat/tool-selection';
import { BAD_ID, BAD_VEHICLE, DATA_DATE, KEYWORD_STYLE, NO_CUTOFF, NONE_IN_LIST, ROUNDED } from './checks';
import { P2_JARGON, P2_QUALIFICATION, questionSentences } from '@/lib/evals/trajectory';

export const DEPTH_METHOD = [
  'Research like an experienced government-contracting consultant conducting an investigation, not like a lookup.',
  '1. Before calling tools, list the material dimensions this question needs (what is being bought, by whom, how often, who holds it now, how competed, what is coming back, eligibility, who to contact), and which tools can evidence each.',
  '2. Investigate each material dimension with the tools. Use what each result shows (a named incumbent, office, solicitation, code) to decide the next investigation.',
  '3. A tool result that says none found is a real answer (a confirmed zero); a result that is unavailable is not a zero. For recent awards, a none-found can be the publication lag (defense awards reach the record months late): say that awards newer than about 90 days may not be published yet, and give no data date. Do not repeat an identical call.',
  '4. Stop only when every material dimension is either evidenced, a confirmed zero, or clearly not available from the tools. Do not stop after one broad search for a strategic question.',
  '5. Base every recommendation on the evidence you retrieved, and say plainly what you could not establish.',
].join('\n');

export type Req = { id: string; need: string; tools: string[]; core: boolean };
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
/** A requirement any tool call can evidence (the general type). */
export const ANY_TOOL = '*';

/** Order matters: the first match wins, most specific first. */
export const TEMPLATES_V2: Template[] = [
  // Keyword asks (gate r10:R6): the evidence is a keyword tool, not a market search, and places are not keywords.
  { type: 'keywords', match: /\b(keywords?|search terms?|key words)\b/i, requirements: [
    r('keywords', 'search keywords for the work itself (trades, job titles, products, services), never place names or company names; call derive_company_keywords without naics unless the customer gave a code, and list every job title it returns', ['derive_company_keywords', 'get_market_vocabulary', 'get_keyword_coverage'], true),
  ] },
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
    r('recompete', 'the contracts coming back, with end dates and incumbents, for every place and every kind of work the question names', RECOMPETE, true),
    r('detail', 'their size and how they were competed (set-aside, offers received)', [...AWARDS, 'get_award_detail'], true),
    r('open', 'any related open or forecast notices', [...OPEN, 'get_agency_forecasts'], false),
  ] },
  { type: 'competitor_landscape', match: /\b(competitors?|who (won|holds|has)|companies (won|hold)|incumbents?|only bidder|one bidder|sole source|single offer)\b/i, requirements: [
    r('winners', 'the named companies that won or hold this work, with amounts and dates (for recent awards, say that awards newer than about 90 days may not be published yet; never give a data date)', AWARDS, true),
    r('measured', 'how the work was competed: offers received, set-aside, sole source', [...COMPETITION, 'get_award_detail'], true),
    r('current', 'which of those contracts are current or coming back', RECOMPETE, false),
  ] },
  { type: 'competition', match: /\b(least competition|less competition|crowded|easiest to win|competitive)\b/i, requirements: [
    r('open', 'open opportunities in the market asked', OPEN, true),
    r('recompete', 'contracts coming back and their incumbents', RECOMPETE, true),
    r('measured', 'measured competition: offers received, bidder counts or incumbent concentration', COMPETITION, true),
    r('buyers', 'which agencies or locations buy it, with contract sizes', BUYERS, false),
  ] },
  // "8(a)" ends in ")", so a closing \b never matched it before a space or the end ("I own an 8(a) IT firm" fell to
  // general: action-plan benchmark 2026-12-19, AP3). The status words keep \b; 8(a) needs only no letter after it.
  { type: 'eligibility_goal', match: /\b(?:sdvosb|hubzone|wosb|edwosb|service-disabled|veteran-owned|set-asides?|small business share)\b|\b8\(a\)s?(?!\w)/i, requirements: [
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

/** A named solicitation (an id or a past bid): the record itself is the evidence, never a market search. */
const SOLICITATION_RECORD = ['lookup_solicitation', 'get_solicitation_documents', 'get_solicitation_incumbent', 'find_predecessor_award', 'get_award_detail'];
/** Broad first-value FIND types (Potato P2). A specific ask (recompete, contact, competition...) keeps its own template. */
const FIRST_VALUE_OVER = new Set(['general', 'open_search', 'company_market', 'buyers']);
/** Types whose rules fix the number of calls: no extra research passes and no final-step note, only the claim check. */
export const NO_EXTRA_PASSES = new Set(['first_value']);

/** Standards and clause numbers look like solicitation numbers ("NIST-800-171", "ISO-27001"): never a record. */
const STANDARD_ID = /\b(?:NIST|ISO|IEC|CMMC|FAR|DFARS|NFPA|ASTM|ANSI|IEEE|SP|FIPS|MIL-STD|MIL-SPEC|UFC|OSHA)[-\s][A-Z0-9][A-Z0-9.\-/]*/gi;
/** The customer's own past bid or a named solicitation, in the past tense: our bid, the proposal we submitted. */
const OWN_PAST_BID = /\b(?:(?:we|i)\s+(?:\w+\s+){0,2}(?:bid|submitted|responded|proposed)|(?:our|my)\s+(?:bid|proposal|submission|quote)|(?:bid|proposal|solicitation|quote)\s+(?:that\s+)?(?:we|i)\b)/i;
/** A known id asked together with a wider search: the market part keeps its own requirements. */
const WIDER_SEARCH = /\b(what else|anything else|other (?:opportunit\w*|notices?|solicitations?|work|contracts)|similar (?:opportunit\w*|notices?|work|contracts)|more like (?:this|it))\b/i;
/** Report or company asks stay on the full research method even when they mention open work. */
const FULL_ASK = /\b(report|analysis|assessment|capability statement|my company|our company|deep dive|plan|how much|vs\.?|versus|compare|comparison|share|percent|breakdown|spending|spend)\b|%/i;

export function requirementsForV2(question: string): { type: string; requirements: Req[] } {
  // In-app gate run 2026-12-13: the general template sent known-id turns to find_opportunities after
  // lookup_solicitation, and its checklist and continuations broke the P2 first-turn rules. The planner's own
  // intent classes (the ones the standard path and the MCP host rules use) decide first, with three guards from the
  // review of #3353: a standard number is not a solicitation id; HISTORICAL counts only for the customer's own past
  // bid ("who won ... last year" is a market question); a known id with "what else" keeps the market requirements.
  const intent = classifyFindIntent(question.replace(STANDARD_ID, ' '));
  const t = TEMPLATES_V2.find((x) => x.match.test(question));
  const record = r('record', 'the solicitation record itself (status, buyer, dates, documents or award)', SOLICITATION_RECORD, true);
  if (intent === 'KNOWN_ID' && !WIDER_SEARCH.test(question)) return { type: 'known_solicitation', requirements: [record] };
  if (intent === 'KNOWN_ID') return { type: 'known_solicitation_plus', requirements: [record, ...(t?.requirements ?? [r('open', 'other open notices that match', OPEN, true)])] };
  if (intent === 'HISTORICAL' && OWN_PAST_BID.test(question)) return { type: 'known_solicitation', requirements: [record] };
  // A plan phrased without the word "plan" ("what should I do this week ... to win") is never first value (Neon review of #3527).
  if (intent === 'CURRENT_FIND' && FIRST_VALUE_OVER.has(t?.type ?? 'general') && !FULL_ASK.test(question) && !isActionPlan(question)) {
    return { type: 'first_value', requirements: [r('find', 'where the money is: one find_opportunities call, every horizon it returns', ['find_opportunities'], true)] };
  }
  // No template: any tool that answers the question is evidence ('*'). With only market-search tools counted, a
  // keyword, pricing or award-history question was pushed into find_opportunities by the continuation (gate r10:R3, R6).
  const base = t ? { type: t.type, requirements: t.requirements } : { type: 'general', requirements: [r('evidence', 'retrieved evidence for every claim', [ANY_TOOL], true)] };
  return isActionPlan(question) ? withPlanRequirements(base) : base;
}

/**
 * Action plans (benchmark 2026-12-19, docs/benchmarks/action-plan/prompts.json): Haiku + harness lost to Fable 4-2-21 on
 * coverage, not invented facts. Fable found open notices due within weeks (AP3: three DHS notices) and the buyer's
 * recently expired order (AP7: Kennedy fire alarm order); Haiku did not look. A plan's first steps turn on exactly
 * those records, but the templates left them optional or let one call cover them: AP1 and AP3 matched no template
 * (any single call passed), AP2 and AP5 had open notices as optional, AP7's one "demand" line was met by any one search.
 */
const PLAN_ASK = /\b(?:action plan|capture plan|game plan|\d+[- ]day (?:action )?plan|plan (?:to|for) (?:win|compet|bid|break|approach|get|enter|land)\w*|(?:my|our) first steps)\b/i;
/** Sequence words count only with a way into work ("what should I do this week ... to win"): bare "this week" or
 * "first steps of FAR part 15" is not a plan (Neon review of #3527). */
// No bare "this week / this quarter": those are date filters ("what bids are due this week?"), and the verbs are
// verbs only, so "window", "winner", "competitors", "bids" and "approaching" are not a way into work (Neon re-review).
const PLAN_SEQUENCE = /\b(?:step[- ]by[- ]step|first steps|next steps|what should (?:i|we) do|what (?:i|we) should do)\b/i;
const WIN_INTENT = /\b(?:win|winning|compete|competing|bid on|bidding|break(?:ing)? into|approach|target|enter|entering|land|get (?:into|my first|our first|work|a contract))\b/i;

export function isActionPlan(question: string): boolean {
  return PLAN_ASK.test(question) || (PLAN_SEQUENCE.test(question) && WIN_INTENT.test(question));
}

/** What every action plan needs evidenced, whatever else the question asks. */
export const PLAN_REQUIREMENTS: Req[] = [
  r('open', 'open notices from this buyer for this kind of work right now, with response deadlines (search the buyer named and the work itself; a notice due in the next weeks is the first step of the plan)', OPEN, true),
  r('recompete', 'this buyer\'s current contracts for this work that are coming back, with end dates and incumbents', RECOMPETE, true),
  r('history', 'who did this work for this buyer (or in this market) before: past awards and orders with numbers, amounts and end dates, including ones that recently ended', [...AWARDS, 'find_predecessor_award', 'get_award_detail'], true),
  r('contact', 'who to contact first: the small business office or named buyer contacts', CONTACTS, true),
];

/**
 * Adds the plan requirements to a question's template. A template requirement on the same dimension (same id, or any
 * contact tool) is replaced by the plan's, so its tools are the plan's too: a template "open" that also counts
 * get_agency_forecasts would let a forecast alone stand for open notices (Neon review of #3527). A missing one is
 * added. With no template, the plan requirements replace the catch-all "evidence" line.
 */
export function withPlanRequirements(base: { type: string; requirements: Req[] }): { type: string; requirements: Req[] } {
  const general = base.type === 'general';
  const reqs = general ? [] : base.requirements.map((x) => ({ ...x }));
  for (const p of PLAN_REQUIREMENTS) {
    const i = reqs.findIndex((x) => x.id === p.id || (p.id === 'contact' && x.tools.some((t) => CONTACTS.includes(t))));
    if (i >= 0) reqs[i] = { ...p, tools: [...p.tools] };
    else reqs.push({ ...p, tools: [...p.tools] });
  }
  return { type: general ? 'action_plan' : base.type, requirements: reqs };
}

/** P2 first value under the harness: the same rules the standard path and the MCP host follow. */
export const FIRST_VALUE_RULES = [
  "Mindy's rules for this question (a broad \"where is the work\" ask). They come before the general research rules above:",
  "- Call find_opportunities once with the customer's words, present what it returns (open now, coming back, coming soon; an unavailable horizon is a gap, never zero), then ask at most ONE plain-English refinement question and stop. Present the items as found; do not open each one first.",
  '- If the customer has not said what they sell or do, ask that one question instead of searching.',
  '- Do not ask about the company, set-aside or certification status, size, clearance, NAICS, PSC, ATO or vehicles, and do not use those terms unless the customer already did. When a result is reserved for a group, say it in plain words ("reserved for small businesses", "for veteran-owned firms").',
  '- End with exactly one question: the refinement. Do not add a second offer or question ("Do you want me to...?").',
  'Name only companies, offices, installations and programs that appear in the tool results. Do not add a name from memory, even a well-known one.',
  'Every line that gives a contact (email or phone) carries the citation marker [n] of its source, listed in Sources.',
].join('\n');

/** The only tool a first-value turn is offered (P2: one find; gate re-run 2026-12-13: get_buying_offices came first). */
export const FIRST_VALUE_TOOLS = ['find_opportunities'];

/**
 * The P2 first-answer rules, checked with the trajectory grader's own definitions (src/lib/evals/trajectory.ts), so the
 * harness and the grader cannot disagree: jargon the customer did not use (plurals count: "PSCs"), more than one
 * question, and a question about the company's status (set-aside, certification, clearance) before first value.
 */
export function firstValueStyle(answer: string, question: string): string[] {
  const out: string[] = [];
  const used = P2_JARGON.filter((w) => new RegExp(`\\b${w}s?\\b`).test(answer) && !new RegExp(`\\b${w}\\b`, 'i').test(question));
  if (used.length) out.push(`${P2_STYLE}terms the customer did not use: ${used.join(', ')}`);
  const questions = questionSentences(answer);
  if (questions.length > 1) out.push(`${P2_STYLE}${questions.length} questions; keep only one`);
  const qual = questions.filter((q) => P2_QUALIFICATION.test(q));
  if (qual.length) out.push(`${P2_STYLE}a question about the company's status before first value ("${qual[0].slice(0, 100)}"); ask instead what they sell or which result is closest`);
  return out;
}

/** First value answered with no find and no question back: one nudge to search (review of #3353). */
export const FIRST_VALUE_NUDGE = 'Mindy evidence check: this answer needs one find_opportunities call with the customer\'s words (or, if they have not said what they sell, one question asking that). Call it now, then return the answer.';

export function promptRequirementsV2(reqs: Req[]): string {
  const core = reqs.filter((x) => x.core), extra = reqs.filter((x) => !x.core);
  return [
    "Mindy's minimum evidence requirements for this question. You may add dimensions; the required ones cannot be dropped:",
    ...core.map((x) => `- required: ${x.need}`),
    ...extra.map((x) => `- if useful: ${x.need}`),
    'Lead the answer with the specific records you find (notice titles and numbers, incumbents, end dates, amounts, set-asides, named offices or contacts). Context comes after the records.',
    'Name only companies, offices, installations and programs that appear in the tool results. Do not add a name from memory, even a well-known one.',
    'Every line that gives a contact (email or phone) carries the citation marker [n] of its source, listed in Sources.',
  ].join('\n');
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
  // The app's own refusal shape (chat-tool-executor: failure, timeout, refusal) carries no result_state and does not
  // start with ERROR: {"ok":false,"state":"unavailable",...}. It is never evidence (Codex review of #3355).
  if (/\\?"ok\\?"\s*:\s*false\b/.test(text) || /\\?"state\\?"\s*:\s*\\?"unavailable/.test(text)) return 'unavailable';
  return text.trim().length > 40 ? 'confirmed' : 'unavailable'; // a tool without a result-state stamp that returned content
}

/** One tool call of the turn. `is_error`: the executor marked it failed (timeout, refusal) — never evidence. */
/** One tool call as the harness sees it. `args` (optional) is what the model asked for, used to tell which record an opener inspected. */
export type ToolCallEvidence = { tool: string; result_excerpt: string; is_error?: boolean; args?: unknown };

/** Mindy's evidence status per requirement, from the calls made so far. */
export function statusV2(reqs: Req[], calls: ToolCallEvidence[]) {
  return reqs.map((req) => {
    let best: Status = 'not_investigated';
    const any = req.tools.includes(ANY_TOOL);
    const used = calls.filter((c) => any || req.tools.includes(c.tool));
    for (const c of used) { const s = c.is_error ? 'unavailable' : stateOf(c.result_excerpt); if (RANK[s] > RANK[best]) best = s; }
    const untried = any ? [] : req.tools.filter((t) => !used.some((c) => c.tool === t));
    return { id: req.id, need: req.need, status: best, untried, core: req.core };
  });
}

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

/** Prefix of a citation violation: the contact is in the evidence, its line has no [n]. Fixed by citing, never removing. */
export const UNCITED = 'contact without its [n] citation: ';

/** Prefix of a first-value style violation (P2): a term the customer did not use, or a second question. */
export const P2_STYLE = 'first answer: ';

export const claimFixV2 = (violations: string[]) => {
  const take = (prefix: string) => violations.filter((v) => v.startsWith(prefix)).map((v) => v.slice(prefix.length));
  const uncited = take(UNCITED);
  const style = take(P2_STYLE);
  const ids = take(BAD_ID);
  const noneInList = take(NONE_IN_LIST);
  const cutoff = take(NO_CUTOFF);
  const vehicles = take(BAD_VEHICLE);
  const keywords = take(KEYWORD_STYLE);
  const dataDates = take(DATA_DATE);
  const rounded = take(ROUNDED);
  const absence = violations.filter((v) => v.startsWith('unsupported_absence'));
  const PREFIXES = [UNCITED, P2_STYLE, BAD_ID, NONE_IN_LIST, NO_CUTOFF, BAD_VEHICLE, KEYWORD_STYLE, DATA_DATE, ROUNDED, 'unsupported_absence'];
  const bad = violations.filter((v) => !PREFIXES.some((p) => v.startsWith(p)));
  return [
    bad.length ? `Mindy claim check: these figures, dates or contacts are not in the tool evidence: ${bad.slice(0, 12).join('; ')}. Remove only these, or replace them with values from the tool results.` : '',
    ids.length ? `Mindy id check: these contract or notice numbers are not in the tool results: ${ids.slice(0, 8).join('; ')}. Copy each number exactly from the record it describes (use the record's number where one is shown), or remove it.` : '',
    absence.length ? `Mindy claim check: these claims say something does not exist or stopped, and the records do not show that: ${absence.slice(0, 6).join('; ')}. Delete each claim, or say the records Mindy searched do not show it.` : '',
    noneInList.length ? `Mindy wording check: the answer lists records, and these sentences read as if nothing was found: ${noneInList.slice(0, 6).join('; ')}. Rewrite each to name the search it is about and say the records Mindy searched do not show any for it (for example "For Arkansas admin support, the records Mindy searched do not show a small firm"). Do not use "none found", "returned nothing" or "no records".` : '',
    cutoff.length ? `Mindy reporting-delay check: this asks about a recent Defense award. Add one plain line: awards newer than about 90 days may not be published yet. Give no data date, and never say an award is not yet published.` : '',
    vehicles.length ? `Mindy name check: ${vehicles.join('; ')}. Do not name the vehicle; say "an order under contract <the parent vehicle number in the record>" instead.` : '',
    keywords.length ? `Mindy keyword check: ${keywords.join('; ')}.` : '',
    dataDates.length ? `Mindy date check: these phrases date Mindy's data: ${dataDates.slice(0, 6).join('; ')}. Never say how current the data is. For a contract or order's end date write "current period ends <date>".` : '',
    rounded.length ? `Mindy figure check: ${rounded.slice(0, 6).join('; ')}. Write the exact figure in both places.` : '',
    uncited.length ? `Mindy citation check: these contacts are in the tool results but their line has no citation marker: ${uncited.slice(0, 12).join('; ')}. Keep each contact and add on its line the [n] of the source it came from (the notice or page), listed in Sources.` : '',
    style.length ? `Mindy first-answer check: ${style.join('; ')}. Replace those terms with plain words (or drop them), and end with exactly one question.` : '',
    'Keep every other record and sentence exactly as it is, and return the full answer.',
  ].filter(Boolean).join(' ');
};
