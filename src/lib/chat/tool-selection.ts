/**
 * Per-question tool offer guard for Ask Mindy (B2).
 *
 * Why: "what opportunities are open for janitorial in Florida" was planned as a
 * get_expiring_contracts call. That tool returns AWARDED contracts with incumbents, not open
 * solicitations; the answer was about the wrong thing and the oversized result overflowed the
 * model's context window.
 *
 * Rule (deterministic, narrow): a question that asks about open / current opportunities and
 * says nothing about expiring work, recompetes, incumbents or end dates is not offered the
 * expiring-contracts tool for that turn, so the planner has to pick an opportunity tool.
 * Anything that mentions expiring / recompete / incumbent keeps every tool, so a recompete
 * question is never starved. This does not change how any search tool retrieves results.
 */
import { noticeIdFromSamLink } from '@/lib/sam/sam-link';
import { normalizeStateCode } from '@/lib/utils/us-states';
import { compileIntent } from '@/lib/chat/intent-compiler';

export const EXPIRING_CONTRACTS_TOOL = 'get_expiring_contracts';

export const EXPIRING_SIGNAL =
  /\b(expir\w*|recompet\w*|re-compet\w*|incumbent\w*|ending|ends?|end dates?|renewals?|follow[- ]on|option years?|period of performance|run(?:s|ning)? out|coming due|lapsing)\b/i;

export const OPEN_OPPORTUNITY_SIGNAL =
  /\b(opportunit(?:y|ies)|solicitations?|rfps?|rfqs?|rfis?|sources sought|open bids?|biddable|bid on|open|current(?:ly)?|active|available|posted)\b/i;

export function isOpenOpportunityQuestion(message: string): boolean {
  const m = String(message || '');
  return OPEN_OPPORTUNITY_SIGNAL.test(m) && !EXPIRING_SIGNAL.test(m);
}

export function filterToolsForQuestion<T extends { function?: Record<string, unknown> }>(
  defs: T[],
  message: string,
): { defs: T[]; removed: string[] } {
  if (!isOpenOpportunityQuestion(message)) return { defs, removed: [] };
  const removed: string[] = [];
  const kept = defs.filter((d) => {
    const name = String(d.function?.name ?? '');
    if (name === EXPIRING_CONTRACTS_TOOL) { removed.push(name); return false; }
    return true;
  });
  return { defs: kept, removed };
}

// ── CURRENT_FIND: the three-horizon contract (F1, 2026-11-15) ────────────────────────────────
// Eric's side-by-side: Claude via the Mindy MCP answered "What open opportunities are there for janitorial
// services in Florida?" with Open now + Coming back (44 recompetes) + related notices, because the MCP host
// is told (P2_FIRST_TURN_INSTRUCTIONS) to call find_opportunities ONCE for a current find. Ask Mindy's
// planner had no such rule and picked the open-only search_sam_opportunities 3/3 times on a replay of that
// exact turn. These helpers make chat follow the same contract deterministically.

export const FIND_TOOL = 'find_opportunities';
export const SAM_ONLY_TOOL = 'search_sam_opportunities';

/** Retrospective intent ("the bid we submitted", "what happened to…"): lookup_solicitation, never FIND. */
export const HISTORICAL_SIGNAL =
  /\b(submitted|we bid|bid we|our bid|our proposal|proposal we|worked on|what happened|previous(?:ly)?|last (?:month|year|week)|the solicitation we|we (?:lost|won|responded))\b/i;

/** A FIND phrased without the word "opportunity": "where's the money", "who buys", "I sell X to Y". */
export const FIND_PHRASE_SIGNAL =
  /\b(where(?:'s| is) the money|what(?:'s| is) available|find (?!out\b)(?:me )?(?:(?!(?:past|awarded|prior|previous|won|closed|completed|expired)\b)[a-z-]+ ){0,2}(?:work|contracts|opportunit\w*)\b(?! (?:breakdown|history|involved))|where (?:do|should) (?:i|we) (?:start|begin)|(?:any|are there(?: any)?) (?:[a-z-]+ )?contracts? (?:for|in) (?!(?:dispute|default|protest|litigation|termination|question|progress|place|effect|force)\b)|show me (?:(?!(?:past|awarded|prior|previous|won|closed|completed|your|how)\b)[a-z-]+ ){0,2}(?:work|bids)\b(?! (?:history|experience|samples?|breakdown|plan|statement))|i sell|we sell|sell to (?:the )?(?:government|federal|navy|army|air force|va|dod|agencies)|work for the (?:government|federal)|(?:want|like|looking) to work with (?!(?:you|your|yours|me|us|my|our|this|that|it|him|her|them|their)\b))\b/i;

/** The customer explicitly limited the search to open solicitations / SAM. "Open opportunities" alone is NOT this. */
export const OPEN_ONLY_SIGNAL =
  /\b(only open|open only|just (?:the )?open|only (?:the )?(?:live|biddable|current) (?:ones|solicitations|bids|notices)|biddable (?:right )?now|on sam(?:\.gov)? only|only on sam(?:\.gov)?|sam(?:\.gov)? only|solicitations only|only solicitations|no recompetes|exclude recompetes|not recompetes)\b/i;

export type FindIntent = 'KNOWN_ID' | 'HISTORICAL' | 'CURRENT_FIND' | 'OTHER';

function hasSolicitationId(text: string): boolean {
  // A pasted SAM.gov opportunity link names one notice: route it like the bare id (#3262).
  if (text.split(/\s+/).some((w) => noticeIdFromSamLink(w.replace(/[),.;!?]+$/g, '')))) return true;
  return text.split(/[\s,;()]+/).some((tok) => {
    const t = tok.replace(/[.?!:]+$/, '');
    if (t.length < 8 || t.length > 40 || !/\d/.test(t) || !/[A-Za-z]/.test(t)) return false;
    if (/^[0-9a-f]{32}$/i.test(t.replace(/-/g, ''))) return true; // notice UUID
    // Solicitation numbers are code-like: mostly capitals/digits (W912DY26R0001, 70Z08726QKEYWEST, N00189-26-R-0001).
    return /^[A-Z0-9][A-Z0-9._/-]{7,}$/.test(t);
  });
}

/** A buyer named generically: the government, a federal agency, the military. Named agencies come from compileIntent. */
const GENERIC_BUYER_SIGNAL = /\b(federal|government|govt|agenc(?:y|ies)|military)\b/i;

/** The turn asks for something other than finding work: a document, a report, a price, a record, an account step. */
const OTHER_ASK_SIGNAL =
  /\b(write|draft|rewrite|review|capability statement|proposal|reports?|pric(?:e|es|ing)|rates?|average|cost|holds?|held|won|wins|incumbents?|your|yours|show me how|breakdown|find out|disputes?|default|protests?|litigation|in progress|past|prior|previous|history|historical|awarded|awards|completed|closed|expired|award history|naics codes?|psc codes?|register|registration|status|profile|tell me about|compare|explain|what is|define|competitors?|how much|spen[dt]|spending|obligat\w*|budgets?|who (?:has|have)|(?:biggest|largest|leading|main|major) (?:[a-z-]+ ){0,3}(?:companies|contractors|vendors|firms|primes)|(?:which|what|list|find|top) (?:[a-z-]+ ){0,3}(?:companies|contractors|vendors|firms|primes|subs|offices|buying offices|contracting officers|contacts|people))\b/i;

/**
 * Structural CURRENT_FIND (loop 2, 2026-12-12): a phrase list only learns the wordings it is shown (cycles 2-5 fixed
 * 4 trained cases and 0 of 3 held-out). P2's broad intent is "what I sell" + "who I want to sell to": a capability
 * the planner recognizes, plus a buyer (a named agency or office, or the government in general) or a state the
 * customer named, with no ask for something else. Implied states from city names are ignored (they misfire on
 * company names like "Booz Allen").
 */
export function isTradeWithBuyerOrPlace(customerText: string): boolean {
  const t = String(customerText || '');
  if (OTHER_ASK_SIGNAL.test(t) || EXPIRING_SIGNAL.test(t)) return false;
  const intent = compileIntent(t, new Date(0));
  if (intent.capabilitySource !== 'request' || !intent.capabilityCodes.length) return false;
  return intent.agencyPhrases.length > 0 || intent.officePhrases.length > 0 || intent.explicitStates.length > 0 || GENERIC_BUYER_SIGNAL.test(t);
}

/** Classify the CUSTOMER's words (callers strip the map view preamble first). Mirrors the MCP P2 classes. */
export function classifyFindIntent(customerText: string): FindIntent {
  const t = String(customerText || '');
  if (hasSolicitationId(t)) return 'KNOWN_ID';
  if (HISTORICAL_SIGNAL.test(t)) return 'HISTORICAL';
  if ((OPEN_OPPORTUNITY_SIGNAL.test(t) || FIND_PHRASE_SIGNAL.test(t)) && !EXPIRING_SIGNAL.test(t)) return 'CURRENT_FIND';
  if (isTradeWithBuyerOrPlace(t)) return 'CURRENT_FIND';
  return 'OTHER';
}

export function isOpenOnlyRequest(customerText: string): boolean {
  return OPEN_ONLY_SIGNAL.test(String(customerText || ''));
}

/**
 * The offer for one turn. Unchanged B2 rule: an open-opportunity question is not offered the
 * expiring-contracts tool. F1: a CURRENT_FIND question (and not explicitly open-only) is not offered the
 * open-only search_sam_opportunities when find_opportunities is offered, so the planner has to use the
 * three-horizon FIND. Card chat (its own allowlist, no find_opportunities) is therefore unaffected.
 */
/** A short refinement of a FIND ("What about in Florida?", "and Georgia?"): no new intent of its own. */
const REFINEMENT_SIGNAL = /^\s*(?:what|how) about\b|^\s*(?:and|also|same|now|ok(?:ay)?|how about)\b|^\s*(?:in|for|near|around)\s+\S/i;
export function inheritFindIntent(customerText: string, priorCustomerText: string | null | undefined): FindIntent {
  const own = classifyFindIntent(customerText);
  if (own !== 'OTHER' || !priorCustomerText) return own;
  const words = String(customerText || '').trim().split(/\s+/).filter(Boolean).length;
  if (words > 10 || !REFINEMENT_SIGNAL.test(customerText) || EXPIRING_SIGNAL.test(customerText)) return own;
  return classifyFindIntent(priorCustomerText) === 'CURRENT_FIND' ? 'CURRENT_FIND' : own;
}

// ── MARKET_RESEARCH: packaged one-shot (Mindy IP), same engine as MCP generate_market_report ──
// Ask used to answer "build a comprehensive market research report" by picking ad-hoc tools and
// stuffing scraps into create_document. MCP called generate_market_report once. Same federal data;
// different orchestration — that gap is why quality diverged. These helpers close it.
export const MARKET_REPORT_TOOL = 'generate_market_report';

/** Customer asked for a full / packaged market research report (not a one-line market fact).
 * "Comprehensive market research for Koamana" / "comprehensive MR …" must match even without
 * the word "report" — otherwise forceMarketReport never fires and Ask answers in chat only
 * until the user insists on a document (Map Ask acceptance gap, 2026-11). */
export const MARKET_RESEARCH_SIGNAL =
  /\b((?:comprehensive|full|complete|client[- ]ready|one[- ]shot)\s+(?:federal\s+)?market\s+research\b|(?:comprehensive|full|complete)\s+MR\b|(?:comprehensive|full|complete|client[- ]ready|one[- ]shot)\s+(?:federal\s+)?(?:market\s+)?(?:research\s+)?report|(?:market\s+research|deep[- ]dive)\s+report|(?:generate|create|build|write|prepare|make)\s+(?:me\s+)?(?:a\s+)?(?:comprehensive\s+|full\s+|federal\s+)?(?:market\s+research\s+)?report|(?:market\s+research)\s+for\s+(?:my|our|the)\s+(?:company|firm|business))\b/i;

export function isMarketResearchRequest(customerText: string): boolean {
  return MARKET_RESEARCH_SIGNAL.test(String(customerText || ''));
}

// ── FEDERAL_MARKET_PROFILE: company-first pathway profile ─────────
// Distinct from packaged keyword generate_market_report. Awards establish what the firm actually
// wins (primary NAICS from award codes) BEFORE any market-size NAICS. Pathways = vehicles,
// sources sought, direct 8(a) — not a FIND-first open-bid list. Every query, code, state, buyer and contact
// comes from THIS customer's words and tool results; nothing from any benchmark company is in code
// (guarded by no-benchmark-answers.unit.test.ts).
export const AWARD_HISTORY_TOOL = 'get_contractor_award_history';

export const FEDERAL_MARKET_PROFILE_SIGNAL =
  /\b(federal\s+market\s+profile|pathways?\s+in\s+priority\s+order|first\s+establish\s+what\s+they\s+actually\s+win|from\s+their\s+award\s+history|direct\s+8\s*\(\s*a\s*\)\s+routes|vehicles,\s*sources\s+sought)\b/i;

export function isFederalMarketProfileRequest(customerText: string): boolean {
  return FEDERAL_MARKET_PROFILE_SIGNAL.test(String(customerText || ''));
}

/**
 * Ask host contract for a Federal Market Profile. Injected when isFederalMarketProfileRequest is true — replaces
 * the CURRENT_FIND contract for that turn so "sources sought" in the ask does not flip into FIND-first
 * open-opportunity framing. Generic: it names steps and tools, never a company, project, person, solicitation,
 * region or code.
 */
export const FEDERAL_MARKET_PROFILE_CHAT_CONTRACT = [
  'FEDERAL MARKET PROFILE (company-first pathway report — not a keyword market-size report):',
  '- PHASE PLAN (server-enforced): identity → awards → pathways → vehicles → market_size → contacts → web → writeup. The server only offers tools for unlocked phases and forces the next required call. Do not skip ahead. A PHASE PLAN note names the current required phase.',
  '- Identity first. Resolve the legal name and UEI with search_contractors and/or lookup_sam_entity. The server rewrites identity-tool company args to the LEGAL name from the customer message when one was given — a trade nickname alone can hit a different firm with a similar name. Prefer UEI when you have it.',
  '- Awards establish the market. Call get_contractor_award_history (and get_contractor_profile / get_recipient_annual_obligations as needed) BEFORE any NAICS assumption or generate_market_report. Primary NAICS = dominant codes on THEIR awards. Never map a generic word like "construction" to a code when the award history shows another code.',
  '- Self-reported facts (bonding, equipment, credentials, JV, self-perform scopes) come ONLY from what the customer typed. The server surfaces any it can parse into a SELF-REPORTED note — use those as customer-stated, never as federal-tool facts. If the note says none were provided (name-only ask), do not invent bonding, equipment counts, credentials, or joint ventures.',
  '- Pathways first, in priority order: vehicles (MATOC/IDIQ/MACC), sources sought / market research, and direct 8(a) routes. Do NOT frame the deliverable as a list of single open bids.',
  '- Pathways (after award NAICS): call find_opportunities AND search_sam_opportunities with keywords for the work THIS firm performs (from its awards and the customer\'s words; never a bare generic word that pulls in a different trade) and the states the customer named or the firm\'s awards show, as a comma list. Then lookup_solicitation + get_solicitation_documents for the vehicles / MATOCs / MACCs those results name. Call get_agency_forecasts with the same work keywords for upcoming work. Frame results as vehicles, sources sought, and direct 8(a) — not a list of single open bids.',
  '- Vehicles (step 4): for each MATOC/IDIQ/MACC from pathway results, call search_past_contracts with piid_prefix (contract-number stem), search_idv_contracts with search_type:"task" and parent_id, then get_award_detail on the vehicle. Holders and order sizes come from past/IDV; ceilings, end dates, and set-aside (including women-owned small business) often ONLY appear on get_award_detail — never skip it.',
  '- Market size (step 5): AFTER award history, call generate_market_report once PER state in scope with the award-derived NAICS. Do NOT pass set_aside — it rewrites agency dollar tables even though it is documented as forecast-only. Combine top-buyer lists across those runs by hand; read the firm\'s rank off each state\'s competitor list only when the tool states it. One multi-state call is wrong.',
  '- Contacts + policy (step 6): notice POCs first (from the solicitations and documents already pulled). Then lookup_federal_osbp for defense buyers that appeared and search_federal_contacts for the rest — never invent names or emails. Every named contact needs the question to ask them. When defense buyers appear, call get_legislation_status for the current NDAA — STATUS only, never bill text; do not invent what a bill requires.',
  '- When defense buyers appear, include how PAE (or the current Navy construction oversight model in the data) affects those buyers. Include 8(a) timing for THIS firm when SAM/profile evidence supports it. Readiness checklist includes DSBS keywords.',
  '- Outside Mindy (step 7): call search_web for the buyer pressures behind THIS firm\'s pathways (budget, backlog, funding and policy changes for those buyers, GAO/IG findings, 8(a) rule changes) — one focused query per topic. Quote only returned snippets + URLs. If search_web returns available=false or grounded=false after trying, disclose that as a known gap (not a failure) — never fabricate figures, bill text or findings from memory.',
  '- Write-up (step 8): pathways FIRST in priority order. Frame = vehicles, sources sought, and direct awards ONLY — never a list of single open bids. Include a PAE section (when defense buyers appear), buyer pain points, a "Who to talk to and what to say" table (named contact + the question), and DSBS keywords in the readiness checklist. No em dashes. Do not grade or score the company. Do NOT include a pricing CTA.',
  '- match_company_to_pathways is not required for this profile; skip it if it errors.',
].join('\n');

export function filterToolsForTurn<T extends { function?: Record<string, unknown> }>(
  defs: T[],
  customerText: string,
  priorCustomerText?: string | null,
  /** strategyPlan: an Ask Mindy strategy-plan turn (flag-gated by the caller): runs the FMP research pipeline. */
  /**
   * sectionedDocument: the customer asked for a report with named sections the packaged market report does not
   * carry, and create_document can build it from research already in this chat (requested-doc-sections.ts). The
   * packaged report is not offered (its fixed template is never presented as fulfilling the request) and
   * create_document stays offered.
   */
  opts: { strategyPlan?: boolean; sectionedDocument?: boolean } = {},
): {
  defs: T[];
  removed: string[];
  intent: FindIntent;
  openOnly: boolean;
  marketResearch: boolean;
  federalMarketProfile: boolean;
  /** The ask is only about Mindy's previous answer: its searches are withheld and no tool may be forced. */
  aboutPriorAnswer: boolean;
} {
  // A strategy-plan turn runs the same company-first research pipeline as the Federal Market Profile.
  const federalMarketProfile = isFederalMarketProfileRequest(customerText) || !!opts.strategyPlan;
  // FMP takes precedence: skip the open-opportunity / CURRENT_FIND offer stripping (the profile
  // prompt names "sources sought" but must keep search_sam + expiring/vehicle tools), and do not
  // force packaged keyword generate_market_report (wrong product shape vs pathway profile).
  const base = federalMarketProfile
    ? { defs, removed: [] as string[] }
    : filterToolsForQuestion(defs, customerText);
  const intent = federalMarketProfile ? 'OTHER' : inheritFindIntent(customerText, priorCustomerText);
  const openOnly = isOpenOnlyRequest(customerText);
  const marketResearch = !federalMarketProfile && !opts.strategyPlan && !opts.sectionedDocument && isMarketResearchRequest(customerText);
  const findOffered = base.defs.some((d) => String(d.function?.name ?? '') === FIND_TOOL);
  const removed = [...base.removed];
  let kept = base.defs;
  if (intent === 'CURRENT_FIND' && !openOnly && findOffered) {
    kept = kept.filter((d) => {
      const name = String(d.function?.name ?? '');
      // FIND covers recompetes (its Coming back horizon), so the expiring-contracts tool is also not offered on
      // a CURRENT_FIND turn, including one inherited from the previous question.
      if (name === SAM_ONLY_TOOL || name === EXPIRING_CONTRACTS_TOOL) { if (!removed.includes(name)) removed.push(name); return false; }
      return true;
    });
  }
  // Packaged market research (Mindy IP): when the customer asked for a full market report AND
  // generate_market_report is offered, do not also offer create_document or capability_market_match
  // on that turn — those are the scrap-assembly paths that diverge from MCP quality.
  const reportOffered = kept.some((d) => String(d.function?.name ?? '') === MARKET_REPORT_TOOL);
  if (marketResearch && reportOffered) {
    kept = kept.filter((d) => {
      const name = String(d.function?.name ?? '');
      if (name === 'create_document' || name === 'capability_market_match') {
        if (!removed.includes(name)) removed.push(name);
        return false;
      }
      return true;
    });
  }
  if (opts.sectionedDocument && !federalMarketProfile) {
    kept = kept.filter((d) => {
      const name = String(d.function?.name ?? '');
      if (name === MARKET_REPORT_TOOL || name === 'capability_market_match') {
        if (!removed.includes(name)) removed.push(name);
        return false;
      }
      return true;
    });
  }
  // A question about Mindy's own previous answer ("Why did you put the first one at the top?") is answered from that
  // answer: the opportunity searches are not offered, so no planner re-runs the search (replace-gpt4o run 2026-12-15:
  // Luna re-ran find_opportunities on it in 3 of 3 runs; gpt-4o and Haiku answered from the prior turn).
  const aboutPriorAnswer = !!priorCustomerText && isAboutPriorAnswer(customerText);
  if (aboutPriorAnswer) {
    kept = kept.filter((d) => {
      const name = String(d.function?.name ?? '');
      if (name === FIND_TOOL || name === SAM_ONLY_TOOL || name === EXPIRING_CONTRACTS_TOOL) { if (!removed.includes(name)) removed.push(name); return false; }
      return true;
    });
  }
  // An explanation of the previous answer is not a search: intent OTHER, and the caller must not force a tool on it
  // (gemini-4-neon review of #3487: OPP_INTENT forced tool_choice 'required' on "How did you rank those opportunities?").
  return { defs: kept, removed, intent: aboutPriorAnswer ? 'OTHER' : intent, openOnly, marketResearch, federalMarketProfile, aboutPriorAnswer };
}

/**
 * The customer asks why Mindy's previous answer said or ranked something, and asks nothing else. Any new request in the
 * same message keeps the search tools: a search verb anywhere ("why did you pick that? also find roofing bids"), a
 * second sentence or ";" clause that is more than a courtesy ("Why that one first? Are there open landscaping bids in
 * Georgia?"), "what about …" anywhere ("Why did you put that first, what about Georgia?"), or a joined discovery clause ("why did you pick that one and which VA contracts expire next year") (Codex review of #3487).
 */
const ABOUT_PRIOR_ANSWER = /\b(?:why\s+(?:did|do|would)\s+you|how\s+did\s+you\s+(?:rank|pick|choose|order|sort|decide)|what\s+made\s+you|why\s+(?:is|was)\s+(?:that|this|the\s+first|it|number\s+\w+)\s+(?:one\s+)?(?:first|at\s+the\s+top|ranked|on\s+top|#?\d))\b/i;
const NEW_SEARCH_IN_ASK = /\b(?:find|search|look\s+(?:up|for)|show\s+me|pull|list|any\s+(?:more|other)|(?:what|how)\s+about|what\s+else|check)\b/i;
const COURTESY_ONLY = /^(?:thanks|thank\s+you|ok(?:ay)?|just\s+curious|curious|hmm+|got\s+it)[\s.!?]*$/i;
const JOINED_DISCOVERY = /\b(?:and|also|plus)\b[^.?!\n]*\b(?:(?:are|is)\s+there|which|where|expir\w*|opportunit\w*|bids?|solicitations?|rfps?)\b/i;
export function isAboutPriorAnswer(customerText: string): boolean {
  const text = String(customerText || '');
  if (NEW_SEARCH_IN_ASK.test(text)) return false;
  const sentences = text.split(/(?<=[.?!;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  let about = false;
  for (const sentence of sentences) {
    const m = ABOUT_PRIOR_ANSWER.exec(sentence);
    if (!m) {
      if (!COURTESY_ONLY.test(sentence)) return false;
      continue;
    }
    if (JOINED_DISCOVERY.test(sentence.slice(m.index + m[0].length))) return false;
    about = true;
  }
  return about;
}

/**
 * The tool the round-1 planner must call on this turn, or null (tool_choice as before). A CURRENT_FIND turn, including
 * one inherited from the previous question ("What about in Georgia?"), calls find_opportunities first: P2 says ONE find,
 * first, before anything else. Before this, only the older OPP_INTENT regex forced a tool, so "We do commercial
 * landscaping and want to work with the Army" (no opportunity noun) ran on tool_choice:auto and gpt-4o answered from
 * memory with no tool, and the Georgia follow-up called get_buying_offices (standard-chat baseline, 2026-12-13, 0/3 each).
 * Not when the customer limited the search to open solicitations (search_sam_opportunities answers that), not on a
 * Federal Market Profile or packaged market report turn (they force their own tool), and only when find is offered.
 */
/**
 * The customer wants new results delivered on a schedule, not a list now: "send me new HVAC bids in Texas every week",
 * "alert me when…", "email me daily". Mindy answers that with schedule_market_search, so find is never forced on it
 * (re-run 2026-12-13: forcing find made std:action-weekly-alerts list bids and never set the alert, 0/3).
 */
export const RECURRING_DELIVERY_SIGNAL =
  /\b(every\s+(?:day|week|weekday|morning|month|monday|tuesday|wednesday|thursday|friday)|each\s+(?:day|week|morning|month)|(?:weekly|daily|monthly)\s+(?:alerts?|e-?mails?|digests?|updates?|notifications?|summar(?:y|ies)|reports?)|(?:send|e-?mail|text)\s+(?:me|us)\b[^.?!]{0,60}\b(?:weekly|daily|monthly)\b|alerts?\s+(?:me|for|when|on)|set\s+(?:up\s+)?(?:an?\s+)?alerts?|notify\s+me|email\s+me|keep\s+me\s+(?:posted|updated)|subscribe|save\s+(?:this|the|my|a)\s+search|whenever\s+(?:a\s+)?new|as\s+(?:soon\s+as\s+)?new)\b/i;

export function isRecurringDeliveryRequest(customerText: string): boolean {
  return RECURRING_DELIVERY_SIGNAL.test(String(customerText || ''));
}

export const SCHEDULE_TOOL = 'schedule_market_search';

/**
 * A request to SET UP new-work delivery, phrased as an instruction: "send me new HVAC bids in Texas every week",
 * "alert me when…", "set up an alert for…", "save this search with weekly alerts". Narrower than
 * RECURRING_DELIVERY_SIGNAL because it forces a write: a how-to question ("how do I get alerts?") and a change to an
 * existing alert (update/stop/pause/cancel/delete) never match.
 */
const ALERT_SETUP_SIGNAL =
  /(?:^|[.!?;:\-\u2013\u2014]\s*|\b(?:and|so)\s+)(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:(?:i\s+(?:want|need|would\s+like)|i'd\s+like|create|make|add)\s+(?:me\s+)?(?:an?\s+)?(?:weekly\s+|daily\s+|monthly\s+|new\s+)?(?:e-?mail\s+)?alerts?\b|(?:send|email|text)\s+me\b.*\b(?:every|each|weekly|daily|monthly|when|whenever|as\s+soon\s+as)\b|(?:alert|notify)\s+me\b|set\s+(?:me\s+)?up\s+(?:an?\s+|with\s+)?(?:\w+\s+)?alerts?\b|set\s+(?:an?\s+)?(?:\w+\s+)?alerts?\b|save\s+(?:this|the|my)\s+search\b|keep\s+me\s+(?:posted|updated)\b)/i;
/** Alert asks the market-search alert cannot answer: one notice (amendments), a bill, a pursuit or a document being
 * written, or recompetes (schedule_market_search emails new notices only). Neon review 2026-12-13. */
const NOT_A_MARKET_ALERT =
  /\b(ndaa|bills?|law(?!\s+enforcement)|legislation|congress|signed|pursuits?|(?:my|our|the|this)\s+pipeline\b(?!\s+(?:construction|inspection|maintenance|repair|installation|work|projects?|contracts?|bids?|services?))|capability statement|(?:my|our|the|this)\s+proposals?|draft\w*|when you(?:'re| are)?\s+(?:done|finish\w*)|amendments?)\b/i;
const ALERT_CHANGE_OR_HOWTO = /\b(how\s+(?:do|can|would)\s+i|update|change|edit|stop|pause|cancel|delete|remove|unsubscribe|turn\s+off)\b/i;

/**
 * Round-1 tool for a request to set up an alert: schedule_market_search, when it is offered (with app actions on, the
 * write is owned by the proposed action and the tool is not offered, so nothing is forced). Re-run 2 (2026-12-13):
 * on tool_choice auto, gpt-4o skipped the tool in 1 of 3 runs, said it could not set alerts and named the tool.
 */
export function scheduleToolForcedForTurn(customerText: string, offeredToolNames: readonly string[]): typeof SCHEDULE_TOOL | null {
  const t = String(customerText || '');
  if (!ALERT_SETUP_SIGNAL.test(t) || ALERT_CHANGE_OR_HOWTO.test(t)) return null;
  if (hasSolicitationId(t) || NOT_A_MARKET_ALERT.test(t) || EXPIRING_SIGNAL.test(t)) return null;
  return offeredToolNames.includes(SCHEDULE_TOOL) ? SCHEDULE_TOOL : null;
}

/**
 * The system prompt's ALERTS line tells the planner to call schedule_market_search. That tool is not offered on every
 * turn: app actions own alert writes on the Map (map.save_search / map.update_alert), card turns block it, and a turn
 * with document text in the planner drops every write. On an alert ask in such a turn, this note says what is true
 * here, so the answer never claims an alert was made and never contradicts the page's own action.
 * Max review of #3408 (2026-12-13): "never say you cannot set up alerts" must stay honest when the tool is withheld.
 */
export function alertsNoteForTurn(
  customerText: string,
  offeredToolNames: readonly string[],
  /** App actions own alert writes on this surface (map.save_search / map.update_alert) and propose_app_action is offered. */
  appActionOwnsAlerts = false,
): string | null {
  const t = String(customerText || '');
  // A change to an existing alert still gets the page-action guidance (map.update_alert); a one-off delivery does not.
  const changesAnAlert = ALERT_CHANGE_OR_HOWTO.test(t) && /\balerts?\b/i.test(t) && isRecurringDeliveryRequest(t);
  if (!isAlertAsk(t) && !changesAnAlert) return null;
  if (offeredToolNames.includes(SCHEDULE_TOOL)) return null;
  if (appActionOwnsAlerts && offeredToolNames.includes('propose_app_action')) {
    return 'ALERTS on this page: schedule_market_search is not available here. Set up or change an alert only by'
      + ' proposing map.save_search or map.update_alert with propose_app_action, then say in plain words what the customer'
      + ' will confirm. Never write a tool name in the answer.';
  }
  return 'ALERTS on this turn: no alert can be created from this conversation. Do not say an alert was set up.'
    + ' Say plainly that you can\'t set it up from here, answer the rest of the ask, and never write a tool name in the answer.';
}

/**
 * Delivery wording that sets up an alert without being phrased as an instruction the setup signal knows:
 * "weekly alerts for HVAC", "new bids every Monday", "as soon as new work posts". A one-off delivery ("email me the
 * top 5 results as a list") is not here: RECURRING_DELIVERY_SIGNAL is broader on purpose (it keeps find unforced) and
 * must not decide that an alert was asked for.
 */
const SCHEDULED_NEW_WORK_SIGNAL =
  /\b(?:(?:weekly|daily|monthly)\s+alerts?|alerts?\s+(?:me|us|for|when|on)\b|(?:every|each)\s+(?:day|week|weekday|morning|month|monday|tuesday|wednesday|thursday|friday)\b[^.?!]{0,80}\b(?:new|bids?|opportunit\w*|solicitations?|rfps?)\b|\b(?:new|bids?|opportunit\w*|solicitations?|rfps?)\b[^.?!]{0,80}\b(?:every|each)\s+(?:day|week|weekday|morning|month|monday|tuesday|wednesday|thursday|friday)\b|(?:whenever|as\s+soon\s+as)\s+(?:a\s+)?new\b|subscribe\s+me\b)/i;

/** "Email me when you finish…": a one-off delivery of something being made now, not a standing alert. */
const DELIVERY_WHEN_DONE = /\bwhen\s+you(?:'re|\s+are)?\s+(?:done|finish\w*|ready)\b/i;

/**
 * A real alert or saved-search setup ask: an instruction to start sending new work (ALERT_SETUP_SIGNAL, or scheduled
 * new-work wording). A one-off delivery ("email me the top 5 results") and a how-to or a change to an existing alert
 * are not setup asks.
 */
export function isAlertAsk(customerText: string): boolean {
  const t = String(customerText || '');
  if (ALERT_CHANGE_OR_HOWTO.test(t) || DELIVERY_WHEN_DONE.test(t)) return false;
  return ALERT_SETUP_SIGNAL.test(t) || SCHEDULED_NEW_WORK_SIGNAL.test(t);
}

/**
 * Answer-step guard (Neon review 2026-12-13): on an alert ask where no alert write succeeded this turn (the planner
 * skipped schedule_market_search, it failed, or no planner ran), the answer must not say an alert was set up. A
 * proposed app action (map.save_search) that the customer still has to confirm is not a created alert either.
 *
 * `scheduleToolUnavailable` says alertsNoteForTurn already put its own note on this turn because the tool was not
 * offered: 'unavailable' (it already says plainly that no alert can be set up from here, so nothing more is added)
 * or 'app_action' (the page's own action owns the write: never "offer to set it up" through a tool that is not there).
 */
export function alertAnswerNote(
  customerText: string,
  executions: ReadonlyArray<{ tool: string; status: string }>,
  scheduleToolUnavailable: 'unavailable' | 'app_action' | null = null,
): string | null {
  if (!isAlertAsk(customerText)) return null;
  if (executions.some((e) => e.tool === SCHEDULE_TOOL && e.status === 'success')) return null;
  if (scheduleToolUnavailable === 'unavailable') return null;
  const proposed = executions.some((e) => e.tool === 'propose_app_action' && e.status === 'success');
  if (proposed) return 'ALERT STATUS: no alert has been created yet. Say the alert is ready for them to confirm on the page; do not say it is set up.';
  if (scheduleToolUnavailable === 'app_action') return 'ALERT STATUS: no alert has been created or proposed in this turn. Do not say one was set up.';
  return 'ALERT STATUS: no alert was created in this turn. Do not say one was set up. Say plainly that it is not set up yet and offer to set it up.';
}

/**
 * Asks that classify CURRENT_FIND on a loose word (current, active, open, RFP) but want something other than a list of
 * work: a person, the customer's own pipeline, a definition. They are never forced to find (OPP_INTENT may still
 * require some tool). Neon review 2026-12-13: "Who is the current contracting officer at Fort Bragg?", "Show me my
 * active pursuits", "What is the difference between an RFP and an RFQ?".
 */
const NOT_A_FIND_ASK =
  /\b(contracting officers?|contacts?|points? of contact|poc|who(?:'s| is| are)|my (?:pipeline|pursuits?|saved|account|alerts?|documents?)|our (?:pipeline|pursuits?|registration|account)|pursuits?|difference between|mean(?:s|ing)?)\b/i;

export function findToolForcedForTurn(
  offer: Pick<ReturnType<typeof filterToolsForTurn>, 'intent' | 'openOnly' | 'federalMarketProfile' | 'marketResearch'>,
  offeredToolNames: readonly string[],
  customerText = '',
): typeof FIND_TOOL | null {
  if (offer.intent !== 'CURRENT_FIND' || offer.openOnly || offer.federalMarketProfile || offer.marketResearch) return null;
  if (isRecurringDeliveryRequest(customerText)) return null;
  const t = String(customerText || '');
  if ((OTHER_ASK_SIGNAL.test(t) || NOT_A_FIND_ASK.test(t)) && !FIND_PHRASE_SIGNAL.test(t)) return null;
  return offeredToolNames.includes(FIND_TOOL) ? FIND_TOOL : null;
}

/** Tools whose company/name arg can hit the wrong firm if a trade alias is used alone. */
export const FEDERAL_MARKET_PROFILE_IDENTITY_TOOLS: ReadonlySet<string> = new Set([
  'get_contractor_award_history',
  'get_contractor_profile',
  'lookup_sam_entity',
  'get_recipient_annual_obligations',
  'search_contractors',
]);

export type ProfileCompanyIdentity = {
  legalName: string | null;
  /** Parenthetical trade names / DBAs from the prompt (e.g. "Acme Construction & Engineering"). */
  aliases: string[];
  /** 12-char UEI when the customer typed one. */
  uei: string | null;
};

const LEGAL_ENTITY_SUFFIX =
  /(?:PLLC|P\.L\.L\.C\.|LLC|L\.L\.C\.|Inc\.?|Incorporated|Corp\.?|Corporation|Co\.|Company|LP|L\.P\.|LLP|L\.L\.P\.)\b/i;

/**
 * Cut a legal name at the entity suffix so `8(a)` paren-capture cannot leave
 * "Acme Engineering International PLLC. 8" (withAlias treats `8(a)` as `(…)`).
 */
export function cleanLegalCompanyName(raw: string): string {
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  const m = t.match(
    /^(.+?\b(?:PLLC|P\.L\.L\.C\.|LLC|L\.L\.C\.|Inc\.?|Incorporated|Corp\.?|Corporation|LP|L\.P\.|LLP|L\.L\.P\.))\b/i,
  );
  if (m) return m[1].replace(/\s+/g, ' ').trim();
  return t.replace(/[.,;:\s]+$/g, '').trim();
}

function normCompany(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pull the profiled firm's legal name (and optional alias / UEI) from the customer message.
 * "for Acme Engineering International PLLC (Acme Construction & Engineering, Springfield VA)"
 * → legalName PLLC, alias "Acme Construction & Engineering".
 */
export function extractProfileCompanyIdentity(customerText: string): ProfileCompanyIdentity {
  const t = String(customerText || '');
  let uei: string | null = null;
  for (const tok of t.split(/[\s,;:()]+/)) {
    const u = tok.replace(/[.?!:]+$/, '').toUpperCase();
    if (/^[A-Z0-9]{12}$/.test(u) && /[A-Z]/.test(u) && /\d/.test(u)) {
      uei = u;
      break;
    }
  }

  let legalName: string | null = null;
  const aliases: string[] = [];

  // Prefer the legal-suffix form first so "PLLC. 8(a)" never becomes the name.
  const forLegal = t.match(
    /\bfor\s+([A-Z][^.]{1,120}?(?:PLLC|P\.L\.L\.C\.|LLC|L\.L\.C\.|Inc\.?|Incorporated|Corp\.?|Corporation|LP|LLP))\b/i,
  );
  if (forLegal) legalName = cleanLegalCompanyName(forLegal[1]);

  // for Legal Name PLLC (Trade Alias, City ST) — skip 8(a) cert parens (inside="a").
  const withAlias = t.match(
    /\bfor\s+([A-Z][^()]{1,120}?)\s*\(([^)]{1,160})\)/i,
  );
  if (withAlias) {
    const before = cleanLegalCompanyName(withAlias[1].replace(/,\s*$/, ''));
    if (!legalName && before && (LEGAL_ENTITY_SUFFIX.test(before) || before.length >= 8)) {
      legalName = before;
    }
    const inside = withAlias[2].trim();
    // `8(a)` makes the capture group inside="a" — not a trade alias.
    const eightAParen = /^a\b/i.test(inside) && inside.length <= 4;
    if (!eightAParen) {
      const firstChunk = inside.split(',')[0]?.trim() || '';
      if (firstChunk && normCompany(firstChunk) !== normCompany(legalName || '')) {
        aliases.push(firstChunk);
      }
    }
  }

  if (legalName) legalName = cleanLegalCompanyName(legalName);

  return { legalName, aliases, uei };
}

/** True when `company` is empty or matches a known trade alias (similar-name trap class). */
export function isTradeAliasCompany(
  company: string,
  identity: ProfileCompanyIdentity,
): boolean {
  const c = normCompany(company);
  if (!c) return true;
  if (identity.legalName && c === normCompany(identity.legalName)) return false;
  for (const a of identity.aliases) {
    const an = normCompany(a);
    if (!an) continue;
    if (c === an) return true;
    // "Acme Construction" ⊂ "Acme Construction & Engineering"
    if (an.startsWith(c) || c.startsWith(an)) return true;
  }
  return false;
}

/**
 * Close the identity gate on Federal Market Profile turns: identity/award tools must look up
 * the LEGAL name (and UEI when present), never a trade nickname alone. Measured failure mode:
 * a trade nickname matched a different, similarly named firm in another state instead of the customer's legal entity.
 */
export type SelfReportedProfileFacts = {
  bonding: string | null;
  equipment: string | null;
  credentials: string | null;
  selfPerforms: string | null;
  jointVenture: string | null;
  /** Other explicit "Self-reported: …" clauses not covered above. */
  other: string[];
};

/**
 * Parse customer-stated facts that are NOT in federal award/SAM data.
 * A full prompt carries bonding / equipment / PE·CCM / self-perform; name-only carries none.
 * Pedro / JV only appear when the customer typed them — never inferred.
 */
export function extractSelfReportedProfileFacts(customerText: string): SelfReportedProfileFacts {
  const t = String(customerText || '');
  const bondM = t.match(/\$?\s*([\d.]+)\s*M\s+single\s*\/\s*\$?\s*([\d.]+)\s*M\s+aggregate\s+bonding/i);
  const bonding = bondM
    ? `$${bondM[1]}M single / $${bondM[2]}M aggregate bonding`
    : null;
  const equipment =
    t.match(/(\d+\+?\s+owned\s+equipment\s+assets?)/i)?.[1]
    || null;
  const credentials =
    t.match(/\b((?:President|owner|principal)[^.;]{0,60}\b(?:PE|P\.E\.)\b[^.;]{0,40}\bCCM\b)/i)?.[1]?.trim()
    || (/\bPE\b/i.test(t) && /\bCCM\b/i.test(t) ? 'President is a PE and CCM' : null);
  const selfM = t.match(/\bself[- ]performs?\s+([^.;]+)/i);
  const selfPerforms = selfM
    ? `self-performs ${selfM[1].trim().replace(/\s+/g, ' ')}`
    : null;
  const jointVenture =
    t.match(/\b((?:joint\s+venture|JV)\b[^.;]{0,80})/i)?.[1]?.trim() || null;

  const other: string[] = [];
  const selfBlock = t.match(/\bSelf[- ]reported\s*:\s*([^]+?)(?:\.\s+First\s+establish|\.\s+Frame\s+it|\.\s+Include\b|$)/i);
  if (selfBlock) {
    const chunk = selfBlock[1].replace(/\s+/g, ' ').trim();
    if (chunk && chunk.length < 400) other.push(chunk);
  }

  return { bonding, equipment, credentials, selfPerforms, jointVenture, other };
}

export function hasSelfReportedProfileFacts(facts: SelfReportedProfileFacts): boolean {
  return !!(facts.bonding || facts.equipment || facts.credentials || facts.selfPerforms || facts.jointVenture || facts.other.length);
}

/**
 * System note for Federal Market Profile turns: pin customer-stated facts so the write-up
 * can use them without treating them as USASpending/SAM evidence. Empty → explicit ban on inventing.
 */
/** Tools whose geography / keyword shape the pathway search (step 3). */
export const FEDERAL_MARKET_PROFILE_PATHWAY_TOOLS: ReadonlySet<string> = new Set([
  'find_opportunities',
  'search_sam_opportunities',
  'get_agency_forecasts',
]);

/**
 * All states named for the profiled firm's market (e.g. "DC, Maryland and Virginia" → DC,MD,VA).
 * Multi-state OR lists are required — a single-state search fails the Mid-Atlantic pathway bar.
 */
export function extractProfileStates(customerText: string): string[] {
  const t = String(customerText || '');
  const found: string[] = [];
  const push = (code: string | null) => {
    if (code && !found.includes(code)) found.push(code);
  };
  // "in DC, Maryland and Virginia" / "firm in DC, Maryland and Virginia"
  const region = t.match(
    /\bin\s+((?:[A-Za-z.]{2,}(?:\s*,\s*|\s+and\s+|\s+&\s+))+[A-Za-z.]{2,})\b/i,
  );
  if (region) {
    for (const part of region[1].split(/\s*,\s*|\s+and\s+|\s+&\s+/i)) {
      push(normalizeStateCode(part.trim()));
    }
  }
  // Also catch standalone DC / Maryland / Virginia anywhere in an FMP ask
  for (const name of ['District of Columbia', 'Washington DC', 'Washington D.C.', 'Maryland', 'Virginia', 'DC', 'MD', 'VA']) {
    if (new RegExp(`\\b${name.replace(/\./g, '\\.')}\\b`, 'i').test(t)) {
      push(normalizeStateCode(name === 'Washington DC' || name === 'Washington D.C.' ? 'DC' : name));
    }
  }
  return found;
}

const BUILDINGS_CONSTRUCTION_QUERY =
  /^(?:8\s*\(\s*a\s*\)\s+)?(?:general\s+)?(?:building\s+)?construction(?:\s+services)?$/i;

/** Buildings / facilities NAICS — never the primary pin for a civil FMP pathway or market-size call. */
const BUILDINGS_NAICS = new Set(['236220', '236210', '236200', '236']);

/**
 * Pathway keywords from the customer's self-report / prompt — never bare "construction" (it pulls in buildings).
 * Empty when the customer's words name no work: no default trade is ever substituted.
 */
export function derivePathwaySearchQuery(customerText: string): string {
  const facts = extractSelfReportedProfileFacts(customerText);
  const bits: string[] = [];
  if (facts.selfPerforms) {
    const s = facts.selfPerforms.toLowerCase();
    if (/\bbridge/.test(s)) bits.push('bridge');
    if (/\bhighway|road|pavement/.test(s)) bits.push('highway');
    if (/\bheavy\s+civil|\bcivil\b/.test(s)) bits.push('heavy civil');
    if (/\bmarine|waterfront|pier/.test(s)) bits.push('marine');
    if (/\bstructural\s+concrete|concrete/.test(s)) bits.push('structural concrete');
  }
  if (/\bbridge/.test(customerText)) bits.push('bridge');
  if (/\bhighway|parkway/.test(customerText)) bits.push('highway');
  const uniq = [...new Set(bits.map((b) => b.trim()).filter(Boolean))];
  if (uniq.length) return uniq.join(' ');
  // No civil work words: use what the customer said they do. Unknown stays empty (callers keep the planner's own
  // query); there is no default trade.
  return '';
}

/**
 * Step 3 gate: pathway FIND/SAM/forecast calls use Mid-Atlantic states + civil keywords.
 * Stops Hawaii/single-state drift and "construction" → buildings solicitations.
 */
export function enforceFederalMarketProfilePathwayArgs(
  toolName: string,
  rawArgs: string,
  customerText: string,
  opts?: { awardStates?: readonly string[] },
): { args: string; changes: string[] } {
  if (!isFederalMarketProfileRequest(customerText)) return { args: rawArgs, changes: [] };
  if (!FEDERAL_MARKET_PROFILE_PATHWAY_TOOLS.has(toolName)) return { args: rawArgs, changes: [] };

  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];

  const textStates = extractProfileStates(customerText);
  const awardStates = (opts?.awardStates || [])
    .map((s) => normalizeStateCode(String(s).trim()) || '')
    .filter(Boolean);
  const states = textStates.length ? textStates : [...new Set(awardStates)];
  const stateList = states.length ? states.join(',') : '';
  const civilQuery = derivePathwaySearchQuery(customerText);

  if (toolName === 'find_opportunities') {
    const loc = typeof a.location === 'string' ? a.location.trim() : '';
    const st = typeof a.states === 'string' ? a.states.trim()
      : Array.isArray(a.states) ? (a.states as unknown[]).map(String).join(',') : '';
    if (stateList) {
      const have = new Set(
        [...loc.split(/[,;|/]/), ...st.split(/[,;|/]/)]
          .map((x) => normalizeStateCode(x.trim()) || '')
          .filter(Boolean),
      );
      const missing = states.some((s) => !have.has(s));
      if ((!loc && !st) || missing || have.size < states.length) {
        a.location = stateList;
        if ('states' in a) a.states = stateList;
        changes.push('pathway_states_enforced');
      }
    }
    const q = typeof a.query === 'string' ? a.query.trim() : '';
    if (civilQuery && (!q || BUILDINGS_CONSTRUCTION_QUERY.test(q))) {
      a.query = civilQuery;
      changes.push('pathway_civil_query_enforced');
    }
    // Strip a buildings-only NAICS pin the planner may have invented from "construction".
    // Do not replace it with award NAICS — adjacent-code vehicles and sources sought would drop out.
    const adv = (a.advanced && typeof a.advanced === 'object' && !Array.isArray(a.advanced))
      ? { ...(a.advanced as Record<string, unknown>) }
      : null;
    if (adv) {
      const curNaics = typeof adv.naics === 'string' ? adv.naics.replace(/\D/g, '').slice(0, 6) : '';
      if (curNaics && (BUILDINGS_NAICS.has(curNaics) || BUILDINGS_NAICS.has(curNaics.slice(0, 3)))) {
        delete adv.naics;
        if (Object.keys(adv).length) a.advanced = adv;
        else delete a.advanced;
        changes.push('pathway_buildings_naics_stripped');
      }
    }
  }

  if (toolName === 'search_sam_opportunities') {
    if (stateList) {
      const cur = typeof a.state === 'string' ? a.state.trim() : '';
      const have = new Set(
        cur.split(/[,;|/]/).map((x) => normalizeStateCode(x.trim()) || '').filter(Boolean),
      );
      if (!cur || states.some((s) => !have.has(s))) {
        a.state = stateList;
        changes.push('pathway_states_enforced');
      }
    }
    const kw = typeof a.keyword === 'string' ? a.keyword.trim() : '';
    if (civilQuery && (!kw || BUILDINGS_CONSTRUCTION_QUERY.test(kw))) {
      a.keyword = civilQuery;
      changes.push('pathway_civil_query_enforced');
    }
  }

  if (toolName === 'get_agency_forecasts') {
    // Do not force state on forecasts (37% lack a place of performance — a state filter hides them).
    // Do force the customer's work keywords when empty or buildings-construction.
    const kw = typeof a.keyword === 'string' ? a.keyword.trim() : '';
    if (civilQuery && (!kw || BUILDINGS_CONSTRUCTION_QUERY.test(kw))) {
      a.keyword = civilQuery;
      changes.push('pathway_civil_query_enforced');
    }
  }

  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes: [] };
}

export function federalMarketProfilePathwayNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  const states = extractProfileStates(customerText);
  const q = derivePathwaySearchQuery(customerText);
  const stateLine = states.length
    ? `Search geography: ${states.join(', ')} (pass as a comma list on find_opportunities location and search_sam_opportunities state).`
    : 'Search geography: the states the customer named, else the states in this firm\'s award history; do not substitute another state.';
  return [
    'PATHWAY SEARCH (step 3 — vehicles, sources sought, forecasts; not a single-open-bid list):',
    stateLine,
    q ? `Work keywords from the customer's words (not bare "construction"): ${q}.` : 'Work keywords: the work THIS firm performs, from its award history (not a bare generic word).',
    'Call find_opportunities and search_sam_opportunities with those states + keywords. Then lookup_solicitation / get_solicitation_documents for the MATOCs / MACCs / IDIQs those results name. Call get_agency_forecasts with the same work keywords.',
  ].join('\n');
}

/** Tools for vehicle-holder follow-through (step 4). */
export const FEDERAL_MARKET_PROFILE_VEHICLE_TOOLS: ReadonlySet<string> = new Set([
  'search_past_contracts',
  'search_idv_contracts',
  'get_award_detail',
]);

/** PIID / vehicle stems that look like contract-number prefixes (a 6-character office code + FY + instrument letter). */
const PIID_PREFIX_SHAPE = /^[A-Z0-9]{6,20}$/i;

/**
 * Collect vehicle PIID prefixes typed in the customer message (rare on cold ask; common when pasted).
 */
export function extractVehiclePiidPrefixes(customerText: string): string[] {
  const found: string[] = [];
  for (const tok of String(customerText || '').split(/[\s,;:()/"']+/)) {
    const t = tok.replace(/[.?!:]+$/, '').toUpperCase();
    if (!PIID_PREFIX_SHAPE.test(t)) continue;
    // Prefer stems that look like federal PIIDs (digit + letter mix), not pure words.
    // Do NOT skip length-12 tokens: a 12-character vehicle stem is common (and a UEI is
    // handled separately via extractProfileCompanyIdentity).
    if (!/\d/.test(t) || !/[A-Z]/.test(t)) continue;
    if (!found.includes(t)) found.push(t);
  }
  return found;
}

function looksLikePiidPrefix(value: string): boolean {
  const t = String(value || '').trim().toUpperCase();
  return PIID_PREFIX_SHAPE.test(t) && /\d/.test(t) && /[A-Z]/.test(t) && t.length !== 12;
}

/**
 * Step 4 gate: IDV task-order search must use search_type:"task" when a parent/vehicle is scoped;
 * past-contract keyword that is actually a PIID stem moves to piid_prefix; award detail stays available
 * for ceilings / end dates / set-aside (WOSB often only surfaces there).
 */
export function enforceFederalMarketProfileVehicleArgs(
  toolName: string,
  rawArgs: string,
  customerText: string,
): { args: string; changes: string[] } {
  if (!isFederalMarketProfileRequest(customerText)) return { args: rawArgs, changes: [] };
  if (!FEDERAL_MARKET_PROFILE_VEHICLE_TOOLS.has(toolName)) return { args: rawArgs, changes: [] };

  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];

  if (toolName === 'search_idv_contracts') {
    const hasParent = !!(
      (typeof a.parent_id === 'string' && a.parent_id.trim())
      || (typeof a.vehicle === 'string' && a.vehicle.trim())
    );
    const st = typeof a.search_type === 'string' ? a.search_type.trim().toLowerCase() : '';
    if (hasParent && st !== 'task') {
      a.search_type = 'task';
      changes.push('vehicle_idv_task_enforced');
    }
  }

  if (toolName === 'search_past_contracts') {
    const prefix = typeof a.piid_prefix === 'string' ? a.piid_prefix.trim() : '';
    const kw = typeof a.keyword === 'string' ? a.keyword.trim() : '';
    if (!prefix && looksLikePiidPrefix(kw)) {
      a.piid_prefix = kw.toUpperCase();
      delete a.keyword;
      changes.push('vehicle_piid_prefix_from_keyword');
    }
    // Typed prefixes in the ask (when the customer pasted vehicle numbers).
    if (!a.piid_prefix) {
      const fromText = extractVehiclePiidPrefixes(customerText);
      if (fromText.length === 1) {
        a.piid_prefix = fromText[0];
        changes.push('vehicle_piid_prefix_from_customer');
      }
    }
    // Prefix search should not also drag a wrong state from pathway geography.
    if (typeof a.piid_prefix === 'string' && a.piid_prefix.trim() && a.state) {
      delete a.state;
      changes.push('vehicle_prefix_cleared_state');
    }
  }

  // get_award_detail: no arg rewrite — the contract/note require the call for set-aside/ceiling.

  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes: [] };
}

export function federalMarketProfileVehicleNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  const typed = extractVehiclePiidPrefixes(customerText);
  const typedLine = typed.length
    ? `Customer-typed vehicle prefixes to run: ${typed.join(', ')}.`
    : 'Vehicle prefixes come from pathway/solicitation results (MATOC/IDIQ/MACC stems) — copy each into piid_prefix / parent_id.';
  return [
    'VEHICLE HOLDERS (step 4 — who owns the MATOC/IDIQ and what orders look like):',
    typedLine,
    'For each vehicle: (1) search_past_contracts with piid_prefix = the contract-number stem from the results (office code + fiscal year + instrument letter) to see holders;',
    '(2) search_idv_contracts with search_type:"task" and parent_id for active task-order sizes;',
    '(3) get_award_detail on the vehicle for ceiling, end date, and set-aside.',
    'CRITICAL: set-aside (including women-owned small business) often appears ONLY on get_award_detail — if you skip it, you will miss that catch.',
  ].join('\n');
}

/**
 * Step 5 gate: generate_market_report on FMP must use award NAICS + one state per call.
 * Strips set_aside (known trap that rewrites agency $). Rejects buildings NAICS / bare
 * "construction" keyword. Rejects multi-state or off-profile state on a single call.
 */
export function enforceFederalMarketProfileMarketSizeArgs(
  toolName: string,
  rawArgs: string,
  customerText: string,
): { args: string; changes: string[] } {
  if (!isFederalMarketProfileRequest(customerText)) return { args: rawArgs, changes: [] };
  if (toolName !== MARKET_REPORT_TOOL) return { args: rawArgs, changes: [] };

  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];

  // Known trap: set_aside changes agency dollar figures even though documented as forecast-only.
  if (a.set_aside != null && String(a.set_aside).trim() !== '') {
    delete a.set_aside;
    changes.push('market_size_set_aside_stripped');
  }

  const profileStates = extractProfileStates(customerText);
  const rawState = typeof a.state === 'string' ? a.state.trim() : '';
  if (rawState.includes(',') || rawState.includes(';') || /\band\b/i.test(rawState)) {
    delete a.state;
    changes.push('market_size_multi_state_rejected');
  } else if (rawState) {
    const code = normalizeStateCode(rawState);
    if (!code) {
      delete a.state;
      changes.push('market_size_state_cleared');
    } else if (profileStates.length && !profileStates.includes(code)) {
      // Hawaii / off-profile geography — do not silently pick a Mid-Atlantic state.
      delete a.state;
      changes.push('market_size_off_profile_state_cleared');
    } else if (code !== rawState) {
      a.state = code;
      changes.push('market_size_state_normalized');
    }
  }

  const naicsRaw = typeof a.naics === 'string' ? a.naics.trim() : '';
  if (naicsRaw) {
    const codes = naicsRaw.split(/[,\s]+/).map((c) => c.trim()).filter(Boolean);
    const rejected = codes.filter((c) => BUILDINGS_NAICS.has(c) || BUILDINGS_NAICS.has(c.slice(0, 3)));
    const kept = codes.filter((c) => !BUILDINGS_NAICS.has(c) && !BUILDINGS_NAICS.has(c.slice(0, 3)));
    if (rejected.length) {
      if (kept.length) a.naics = kept.join(',');
      else delete a.naics;
      changes.push('market_size_rejected_buildings_naics');
    }
  }

  const kw = typeof a.keyword === 'string' ? a.keyword.trim() : '';
  if (kw && BUILDINGS_CONSTRUCTION_QUERY.test(kw)) {
    delete a.keyword;
    changes.push('market_size_rejected_construction_keyword');
  }

  // Prefer an explicit NAICS axis for FMP market size (award-derived). If keyword remains and
  // looks like a company name, drop it so the planner must pass award NAICS.
  if (!a.naics && typeof a.keyword === 'string') {
    const k = String(a.keyword).trim();
    if (/\b(pllc|llc|inc|corp|engineering|construction)\b/i.test(k) && k.split(/\s+/).length >= 2) {
      delete a.keyword;
      changes.push('market_size_rejected_company_keyword');
    }
  }

  const identity = extractProfileCompanyIdentity(customerText);
  if (identity.legalName && (!a.client_name || isTradeAliasCompany(String(a.client_name || ''), identity))) {
    a.client_name = identity.legalName;
    changes.push('market_size_client_legal_name');
  }

  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes: [] };
}

export function federalMarketProfileMarketSizeNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  const states = extractProfileStates(customerText);
  const stateLine = states.length
    ? `Call generate_market_report ONCE PER state with state=${states.join(' | ')} (three separate calls for ${states.join(', ')}). Never one call with a comma-joined state list.`
    : 'Call generate_market_report once per state in scope: the states the customer named, else the states in this firm\'s award history; with none, one national report (separate calls).';
  return [
    'MARKET SIZE (step 5 — after award history established primary NAICS):',
    stateLine,
    'Pass naics = the dominant code from get_contractor_award_history. Never a code guessed from a generic word like "construction".',
    'Do NOT pass set_aside — it rewrites agency dollar tables (documented forecast-only filter; known trap).',
    'After the per-state reports: combine the top-buyer lists by hand for this firm\'s buyers; read the firm\'s rank off each competitor list only when the tool states it. Do not invent a combined market figure the tool did not return.',
  ].join('\n');
}

/**
 * Host-built args for the next FMP per-state market report.
 * Rotates profile states by `marketReportCount` so dup-fingerprint cannot stall the phase
 * (measured 2026-11-20: second generate_market_report reused VA args → skipped → budget stop).
 */
/**
 * The company a strategy-plan turn is about (Ask Mindy, ASK_MINDY_STRATEGY_PLAN), from the saved company profile.
 * When present, the FMP host builders use THIS company's work, codes and states. Without it they use the customer's
 * words and award history; there is no default trade, code or region.
 */
export interface FmpCompanyContext {
  legalName?: string;
  /** What the company does, in its own words (profile keywords / capabilities). */
  workPhrase?: string;
  /** Primary NAICS from the profile; award-history NAICS still wins when present. */
  naics?: string;
  states?: string[];
}

export function buildFmpNextMarketReportArgs(
  customerText: string,
  marketReportCount: number,
  opts?: { awardNaics?: string | null; company?: FmpCompanyContext | null },
): Record<string, unknown> {
  const company = opts?.company ?? null;
  const textStates = extractProfileStates(customerText);
  const states = textStates.length ? textStates : (company?.states ?? []);
  const state = states.length
    ? states[Math.min(Math.max(0, marketReportCount), states.length - 1)]
    : undefined;
  const identity = extractProfileCompanyIdentity(customerText);
  const naics = (opts?.awardNaics || '').replace(/\D/g, '').slice(0, 6);
  const args: Record<string, unknown> = {};
  if (state) args.state = state;
  if (naics && naics.length >= 3 && !BUILDINGS_NAICS.has(naics) && !BUILDINGS_NAICS.has(naics.slice(0, 3))) {
    args.naics = naics;
  } else if (company) {
    // Strategy plan: what the company wins (award NAICS, above) or its own primary code. Never a civil default.
    const own = (company.naics || '').replace(/\D/g, '').slice(0, 6);
    if (own.length >= 3) args.naics = own;
  } else {
    // No award NAICS and no profile: measure by the work the customer named. A company name is not a market, so with
    // no recognised work word the measurement axis stays unknown (no default code); the tool then reports it.
    const withoutName = identity.legalName ? customerText.split(identity.legalName).join(' ') : customerText;
    const kw = industryWordIn(withoutName);
    if (kw) args.keyword = kw;
  }
  const clientName = identity.legalName || company?.legalName;
  if (clientName) args.client_name = clientName;
  return args;
}

/**
 * Geography for pathway FIND when the customer typed a short name-only FMP ask
 * (no "in DC, Maryland and Virginia"). Prefer award-history / profile state fields
 * already returned this turn — never invent a Mid-Atlantic trio from thin air.
 */
export function extractAwardGeographyStates(toolContents: readonly string[]): string[] {
  const found: string[] = [];
  const push = (raw: string) => {
    const code = normalizeStateCode(raw.trim());
    if (code && !found.includes(code)) found.push(code);
  };
  for (const content of toolContents) {
    if (!content) continue;
    for (const m of content.matchAll(
      /"(?:state|pop_state|place_of_performance_state|recipient_state|hq_state|hqState)"\s*:\s*"([A-Za-z .]{2,32})"/g,
    )) {
      push(m[1]);
    }
    // Compact award-row shape: "where":"VA" / "where":"DC"
    for (const m of content.matchAll(/"where"\s*:\s*"([A-Z]{2})"/g)) {
      push(m[1]);
    }
  }
  return found;
}

/**
 * Host-built args for FMP `find_opportunities` (pathways phase).
 * A short name-only ask has no states in the prompt — without this pin, force-inject `{}` searches nationally.
 * States come from the customer's words, else the saved profile, else this firm's award history.
 *
 * Do NOT pin award NAICS on FIND: vehicles and sources sought in adjacent codes are real pathways and a
 * single-code FIND never sees them. Geography + the firm's work keywords are the pin; write-up ranking filters
 * the noise.
 */
export function buildFmpPathwayFindArgs(
  customerText: string,
  opts?: { awardStates?: readonly string[]; company?: FmpCompanyContext | null; plannerQuery?: string | null },
): Record<string, unknown> {
  const company = opts?.company ?? null;
  const textStates = extractProfileStates(customerText);
  const awardStates = (opts?.awardStates || [])
    .map((s) => normalizeStateCode(String(s).trim()) || '')
    .filter(Boolean);
  const states = textStates.length ? textStates : company?.states?.length ? company.states : [...new Set(awardStates)];
  // The planner's query (it read the firm's awards), else the company's own work phrase, else the work words in the
  // customer's message, else the customer's words. Never a default trade.
  const query = company
    ? (opts?.plannerQuery?.trim() || company.workPhrase?.trim() || customerText.trim().slice(0, 200))
    : (derivePathwaySearchQuery(customerText) || opts?.plannerQuery?.trim() || customerText.trim().slice(0, 200));
  const args: Record<string, unknown> = {
    query,
    limit_per_horizon: 15,
  };
  if (states.length) args.location = states.join(',');
  return args;
}

export type FmpPathwayToolCall = { name: string; args: Record<string, unknown> };

/**
 * Host-forced pathway follow-ups on a Federal Market Profile turn, built ONLY from this customer's words: one
 * search_sam_opportunities and one get_agency_forecasts on the work keywords the customer named, in the states they
 * named (else the states in their award history). No keyword means no follow-up. Nothing here names a project,
 * buyer, solicitation or region: the follow-ups find what THIS firm's market holds, not what a benchmark answer held.
 */
export function buildFmpPathwaySupplementalCalls(
  customerText: string,
  opts?: { awardStates?: readonly string[] },
): FmpPathwayToolCall[] {
  if (!isFederalMarketProfileRequest(customerText)) return [];
  const keyword = derivePathwaySearchQuery(customerText);
  if (!keyword) return [];
  const textStates = extractProfileStates(customerText);
  const awardStates = (opts?.awardStates || [])
    .map((s) => normalizeStateCode(String(s).trim()) || '')
    .filter(Boolean);
  const states = textStates.length ? textStates : [...new Set(awardStates)];
  const stateList = states.length ? states.join(',') : '';
  return [
    { name: 'search_sam_opportunities', args: { keyword, limit: 8, ...(stateList ? { state: stateList } : {}) } },
    { name: 'get_agency_forecasts', args: { keyword, limit: 8 } },
  ];
}

/** Pull a dominant 6-digit NAICS from award-history tool JSON when present. */
export function extractDominantAwardNaics(toolContent: string): string | null {
  if (!toolContent) return null;
  try {
    const parsed = JSON.parse(toolContent) as {
      primary_naics?: string;
      naics?: string;
      top_naics?: Array<{ code?: string } | string>;
      awards?: Array<{ naics?: string; naics_code?: string }>;
      _meta?: { primary_naics?: string };
    };
    const direct = parsed.primary_naics || parsed._meta?.primary_naics || parsed.naics;
    if (typeof direct === 'string' && /^\d{3,6}$/.test(direct.trim())) return direct.trim().slice(0, 6);
    if (Array.isArray(parsed.top_naics) && parsed.top_naics[0]) {
      const first = parsed.top_naics[0];
      const code = typeof first === 'string' ? first : first.code;
      if (code && /^\d{3,6}$/.test(String(code))) return String(code).slice(0, 6);
    }
    if (Array.isArray(parsed.awards)) {
      const counts = new Map<string, number>();
      for (const a of parsed.awards) {
        const c = String(a.naics || a.naics_code || '').replace(/\D/g, '').slice(0, 6);
        if (c.length === 6) counts.set(c, (counts.get(c) || 0) + 1);
      }
      let best: string | null = null;
      let n = 0;
      for (const [c, k] of counts) if (k > n) { best = c; n = k; }
      return best;
    }
  } catch { /* ignore */ }
  // Loose text fallback: a 6-digit code the text itself labels as NAICS ("Primary NAICS Codes: 123456").
  const m = toolContent.match(/\bnaics[\w\s"':=-]{0,24}?(\d{6})\b/i);
  return m ? m[1] : null;
}

/** Tools for contacts + legislation (step 6). */
export const FEDERAL_MARKET_PROFILE_CONTACTS_TOOLS: ReadonlySet<string> = new Set([
  'lookup_federal_osbp',
  'search_federal_contacts',
  'get_legislation_status',
]);

/** Two-letter profile states that collide with agency abbreviations (VA = Virginia vs Veterans Affairs). */
const STATE_AGENCY_COLLISION = new Set(['VA', 'MD', 'DC']);

/** Default legislation query for FMP defense-buyer policy (Claude+MCP chain used FY27 NDAA). */
export const FMP_LEGISLATION_QUERY_DEFAULT = 'FY2027 NDAA';

/**
 * Step 6 gate: legislation needs a real query (default FY2027 NDAA); contacts/OSBP must not treat
 * profile state codes as agency names (VA → Veterans Affairs trap). The agency the planner names is otherwise
 * passed through: no office is substituted from code.
 */
export function enforceFederalMarketProfileContactsArgs(
  toolName: string,
  rawArgs: string,
  customerText: string,
): { args: string; changes: string[] } {
  if (!isFederalMarketProfileRequest(customerText)) return { args: rawArgs, changes: [] };
  if (!FEDERAL_MARKET_PROFILE_CONTACTS_TOOLS.has(toolName)) return { args: rawArgs, changes: [] };

  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];

  if (toolName === 'get_legislation_status') {
    const q = typeof a.query === 'string' ? a.query.trim() : '';
    if (!q) {
      a.query = FMP_LEGISLATION_QUERY_DEFAULT;
      changes.push('contacts_legislation_query_ndaa');
    } else if (/^ndaa$/i.test(q) || /^fy\s*27\s*ndaa$/i.test(q)) {
      a.query = FMP_LEGISLATION_QUERY_DEFAULT;
      changes.push('contacts_legislation_query_fy27');
    }
  }

  if (toolName === 'lookup_federal_osbp' || toolName === 'search_federal_contacts') {
    const agency = typeof a.agency === 'string' ? a.agency.trim() : '';
    if (agency && STATE_AGENCY_COLLISION.has(agency.toUpperCase()) && agency.length <= 2) {
      // "VA" alone is Veterans Affairs in these tools — wrong for a Mid-Atlantic civil profile.
      delete a.agency;
      changes.push('contacts_state_code_agency_cleared');
    }
  }

  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes: [] };
}

export function federalMarketProfileContactsNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  return [
    'CONTACTS + POLICY (step 6):',
    '1) Prefer notice POCs already on the solicitations/documents pulled in pathways — do not invent names or emails.',
    '2) lookup_federal_osbp for the defense buyers that appeared in this firm\'s results, using the buyer named there. Never pass a bare state code as agency (VA ≠ Virginia here; it resolves to Veterans Affairs).',
    '3) search_federal_contacts with agency or dodaac from those buyers for the rest of the roster; grounded=false means no match — leave the slot empty.',
    '4) get_legislation_status with query "FY2027 NDAA" (or "FY27 NDAA") when defense buyers appear — STATUS only (stage / public law). It cannot say what a bill requires; do not invent bill text or PAE press from this tool.',
    '5) In the write-up: every named contact gets the specific question to ask them.',
  ].join('\n');
}

export function federalMarketProfileOutsideWebNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  return [
    'OUTSIDE MINDY (step 7 — use search_web):',
    'Call search_web once per topic with a focused query on the buyer pressures behind THIS firm\'s pathways: budget or backlog reports for those buyers, funding and policy changes that affect them, GAO / IG findings, PAE / Navy construction oversight when defense buyers appear, and 8(a) rule changes.',
    'Quote only returned snippets and cite the URL. If available=false (web not configured) or grounded=false after searching: disclose the gap — do NOT fabricate figures, bill text, GAO findings, or press. Missing web ≠ fail the profile.',
  ].join(' ');
}

export function federalMarketProfileWriteupNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  return [
    'WRITE-UP (step 8) — follow these rules exactly:',
    '1) Pathways FIRST, in priority order. Frame = vehicles, sources sought, and direct awards ONLY. Do not lead with (or flatten into) a list of single open bids.',
    '2) PAE section when defense buyers appear (how PAE / Navy construction oversight affects those buyers).',
    '3) Buyer pain points (what these buyers are under pressure to fix).',
    '4) A "Who to talk to and what to say" table: every named contact gets the specific question to ask them.',
    '5) Readiness checklist includes DSBS keywords.',
    '6) No em dashes (use commas, periods, or hyphens).',
    '7) Do not grade, score, or rank the company — facts and questions only.',
    '8) Do NOT include any pricing CTA or upsell in this profile (no Mindy pricing in research deliverables).',
  ].join('\n');
}

export function federalMarketProfileSelfReportNote(customerText: string): string | null {
  if (!isFederalMarketProfileRequest(customerText)) return null;
  const facts = extractSelfReportedProfileFacts(customerText);
  if (!hasSelfReportedProfileFacts(facts)) {
    return [
      'SELF-REPORTED (customer-stated — not federal data): none provided in this message.',
      'Do not invent bonding capacity, owned-equipment counts, PE/CCM or other credentials, joint ventures, or self-perform claims.',
      'In the readiness / checklist sections, say which of those were not provided.',
    ].join(' ');
  }
  const lines: string[] = [
    'SELF-REPORTED (customer-stated — not from SAM, USASpending, or other federal tools). Use these in the profile write-up and readiness checklist. Label them as self-reported / as stated by the firm. Do not add bonding, equipment, credentials, or JV details beyond this list:',
  ];
  if (facts.bonding) lines.push(`- Bonding: ${facts.bonding}`);
  if (facts.equipment) lines.push(`- Equipment: ${facts.equipment}`);
  if (facts.credentials) lines.push(`- Credentials: ${facts.credentials}`);
  if (facts.selfPerforms) lines.push(`- Capacity: ${facts.selfPerforms}`);
  if (facts.jointVenture) lines.push(`- Joint venture: ${facts.jointVenture}`);
  if (facts.other.length && !facts.bonding) {
    // Full self-reported clause when structured fields missed pieces.
    for (const o of facts.other) lines.push(`- As stated: ${o}`);
  }
  return lines.join('\n');
}

export function enforceFederalMarketProfileIdentityArgs(
  toolName: string,
  rawArgs: string,
  customerText: string,
): { args: string; changes: string[] } {
  if (!isFederalMarketProfileRequest(customerText)) return { args: rawArgs, changes: [] };
  if (!FEDERAL_MARKET_PROFILE_IDENTITY_TOOLS.has(toolName)) return { args: rawArgs, changes: [] };

  const identity = extractProfileCompanyIdentity(customerText);
  if (!identity.legalName && !identity.uei) return { args: rawArgs, changes: [] };

  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];

  const nameField =
    toolName === 'get_contractor_profile' ? 'company_name'
      : toolName === 'lookup_sam_entity' ? 'name'
        : toolName === 'get_recipient_annual_obligations' ? 'recipient'
          : toolName === 'search_contractors' ? 'keyword'
            : 'company'; // get_contractor_award_history

  const current = typeof a[nameField] === 'string' ? String(a[nameField]).trim() : '';
  if (identity.legalName && (isTradeAliasCompany(current, identity) || normCompany(current) !== normCompany(identity.legalName))) {
    a[nameField] = identity.legalName;
    changes.push('legal_name_enforced');
  }

  // UEI is authoritative on tools that accept it — closes nickname ambiguity entirely.
  if (identity.uei && (toolName === 'get_contractor_award_history' || toolName === 'lookup_sam_entity')) {
    if (String(a.uei || '').trim().toUpperCase() !== identity.uei) {
      a.uei = identity.uei;
      changes.push('uei_enforced');
    }
  }

  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes: [] };
}

/**
 * Make a find_opportunities call on a CURRENT_FIND turn match what the MCP host sends (Claude's input), so
 * Ask Mindy reads the same data Claude does (Eric's side-by-side, 2026-11-15):
 *  - all three horizons, unless the customer limited it. The planner sets horizons:{…, coming_back:false}
 *    on "open opportunities"; the tool includes a horizon unless it is explicitly false.
 *  - no industry code the customer did not type. The planner added advanced.naics (561720 / 238220 /
 *    561612), which narrowed Florida janitorial recompetes 44 -> 40 and dropped real Texas HVAC solicitations
 *    (FPC Bryan, Fort Sam Houston). P2 says query = what they sell; find_opportunities interprets the words.
 *  - up to 25 rows per horizon (the tool's max; default 5), so a "Coming back" table is not 4 rows plus
 *    "35 counted but not returned". Bounded downstream by the B2 token budget.
 */
export const FIND_ROWS_PER_HORIZON = 25;
export function enforceFindArgs(
  toolName: string,
  rawArgs: string,
  intent: FindIntent,
  openOnly: boolean,
  customerTypedCodes: string[] = [],
): { args: string; changes: string[] } {
  if (toolName !== FIND_TOOL || intent !== 'CURRENT_FIND') return { args: rawArgs, changes: [] };
  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];
  const h = (a.horizons && typeof a.horizons === 'object' ? a.horizons : null) as Record<string, unknown> | null;
  if (!openOnly && h && (h.open_now === false || h.coming_back === false || h.coming_soon === false)) {
    a.horizons = { open_now: true, coming_back: true, coming_soon: true };
    changes.push('horizons');
  }
  const adv = (a.advanced && typeof a.advanced === 'object' && !Array.isArray(a.advanced) ? a.advanced : null) as Record<string, unknown> | null;
  if (adv) {
    for (const k of ['naics', 'psc'] as const) {
      if (adv[k] == null || adv[k] === '') continue;
      const vals = (Array.isArray(adv[k]) ? adv[k] as unknown[] : String(adv[k]).split(',')).map((x) => String(x).trim()).filter(Boolean);
      const typed = vals.filter((v) => customerTypedCodes.some((c) => c === v || c.startsWith(v) || v.startsWith(c)));
      if (typed.length === vals.length) continue;
      if (typed.length) adv[k] = Array.isArray(adv[k]) ? typed : typed.join(',');
      else delete adv[k];
      changes.push(`untyped_${k}`);
    }
    if (!Object.keys(adv).length) delete a.advanced;
  }
  const lim = Number(a.limit_per_horizon);
  if (!Number.isFinite(lim) || lim < FIND_ROWS_PER_HORIZON) { a.limit_per_horizon = FIND_ROWS_PER_HORIZON; changes.push('limit_per_horizon'); }
  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes };
}

/**
 * Packaged market-report args (Ask ↔ MCP parity). The planner was forced to call
 * generate_market_report but often passed only client_name + "Hawaii" and no keyword —
 * the required market-total measurement then failed, the deliverable was withheld, and
 * Ask narrated thin leftovers. Normalize state codes and ensure a measurement axis.
 */
export function enforceMarketReportArgs(
  toolName: string,
  rawArgs: string,
  customerText: string,
): { args: string; changes: string[] } {
  if (toolName !== MARKET_REPORT_TOOL) return { args: rawArgs, changes: [] };
  let a: Record<string, unknown>;
  try { a = JSON.parse(rawArgs || '{}'); } catch { return { args: rawArgs, changes: [] }; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { args: rawArgs, changes: [] };
  const changes: string[] = [];

  if (typeof a.state === 'string' && a.state.trim()) {
    const code = normalizeStateCode(a.state);
    if (code && code !== a.state) { a.state = code; changes.push('state_normalized'); }
    else if (!code) {
      // Try the customer's words (planner may have put a place name elsewhere).
      const fromText = extractStateFromCustomerText(customerText);
      if (fromText) { a.state = fromText; changes.push('state_from_customer'); }
    }
  } else {
    const fromText = extractStateFromCustomerText(customerText);
    if (fromText) { a.state = fromText; changes.push('state_from_customer'); }
  }

  const hasAxis = [a.keyword, a.naics, a.psc].some((v) => typeof v === 'string' && String(v).trim());
  if (!hasAxis) {
    const derived = deriveMarketReportKeyword(customerText);
    if (derived) { a.keyword = derived; changes.push('keyword_from_customer'); }
  }

  if (typeof a.client_name !== 'string' || !String(a.client_name).trim()) {
    const client = extractClientName(customerText);
    if (client) { a.client_name = client; changes.push('client_name_from_customer'); }
  }

  return changes.length ? { args: JSON.stringify(a), changes } : { args: rawArgs, changes: [] };
}

function extractStateFromCustomerText(text: string): string | null {
  const t = String(text || '');
  // "in Hawaii" / "in HI" / trailing state name
  const m = t.match(/\bin\s+([A-Za-z][A-Za-z.\s]{1,30}?)\s*[.?!]?\s*$/i)
    || t.match(/\b(?:for|serving|based in)\s+[^.]+?\bin\s+([A-Za-z][A-Za-z.\s]{1,30}?)\s*[.?!]?\s*$/i);
  if (m) {
    const code = normalizeStateCode(m[1].trim());
    if (code) return code;
  }
  // Bare 2-letter code as its own word
  for (const tok of t.split(/[\s,;]+/)) {
    if (/^[A-Za-z]{2}$/.test(tok)) {
      const code = normalizeStateCode(tok);
      if (code) return code;
    }
  }
  // Full state name anywhere
  for (const name of ['Hawaii', 'Florida', 'California', 'Texas', 'Alaska', 'Virginia', 'Maryland', 'Pennsylvania', 'New York', 'Washington']) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(t)) {
      const code = normalizeStateCode(name);
      if (code) return code;
    }
  }
  return null;
}

const INDUSTRY_NOUN_RE = /^(construction|janitorial|custodial|roofing|hvac|staffing|cybersecurity|cyber|guard|security|catering|plumbing|electrical|landscaping|demolition|facilities|logistics|trucking|cleaning)$/i;

/** The first recognised industry word in the customer's own text ("a janitorial and custodial firm" → janitorial). */
function industryWordIn(text: string): string | null {
  for (const w of String(text || '').toLowerCase().split(/[^a-z]+/)) if (INDUSTRY_NOUN_RE.test(w)) return w;
  return null;
}

/** Industry / activity keyword when the planner forgot the measurement axis. */
function deriveMarketReportKeyword(text: string): string | null {
  const t = String(text || '');
  // "for Acme Construction in Hawaii" → company phrase before "in <state>"
  const forMatch = t.match(/\bfor\s+(.+?)(?:\s+in\s+[A-Za-z][A-Za-z.\s]{1,30})?\s*[.?!]?\s*$/i);
  const phrase = (forMatch?.[1] || t)
    .replace(/\b(my|our|the|a|an)\s+(company|firm|business)\b/gi, ' ')
    .replace(/\b(comprehensive|federal|market|research|report|build|generate|create|write|prepare|make)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!phrase) return null;
  // Prefer a distinctive industry noun at the end of a company name ("Acme Construction" → construction)
  const words = phrase.split(/\s+/).filter(Boolean);
  const last = words[words.length - 1] || '';
  if (INDUSTRY_NOUN_RE.test(last)) {
    return last.toLowerCase();
  }
  // Drop all-caps acronyms (e.g. a 3-letter company initialism) and keep the rest as a keyword phrase
  const meaningful = words.filter((w) => !/^[A-Z]{2,5}$/.test(w) && w.length > 2);
  if (meaningful.length) return meaningful.join(' ').toLowerCase().slice(0, 80);
  return phrase.toLowerCase().slice(0, 80);
}

function extractClientName(text: string): string | null {
  const m = String(text || '').match(/\bfor\s+(.+?)(?:\s+in\s+[A-Za-z][A-Za-z.\s]{1,30})?\s*[.?!]?\s*$/i);
  if (!m) return null;
  const name = m[1].replace(/\b(my|our|the)\s+(company|firm|business)\b/gi, '').trim();
  if (!name || name.length < 2 || name.length > 80) return null;
  if (/^(a|an|the|comprehensive|federal|market)$/i.test(name)) return null;
  return name;
}

/** The one write tool allowed while document text is in the planner context. */
export const DOCUMENT_TEXT_WRITE_TOOL = 'create_document';

/**
 * Prompt-injection guard (Agent 4 / Agent 5, 2026-11-17): on any turn where uploaded or third-party
 * document text is in the PLANNER context, a planted "delete my schedules" or "add these contacts to the
 * CRM" must never reach a real write. Keeps every tool whose chat policy is 'allowed_read', plus
 * create_document; drops every other tool — schedule_market_search, update/delete_market_schedule,
 * add_contacts_to_crm, generate_market_report, and any write added later (policy-driven, not a name list).
 *
 * The route adds `removed` to notOfferedThisTurn, so a planned call to a removed tool is refused BEFORE
 * execution (an execution guard, not only an offer filter). One copy: #2138 (create_document turns) and
 * the revise turn both call this.
 */
export function restrictWritesWhenDocumentText<T extends { function?: Record<string, unknown> }>(
  defs: T[],
  policyFor: (name: string) => { decision: string },
): { defs: T[]; removed: string[] } {
  const kept: T[] = [];
  const removed: string[] = [];
  for (const d of defs) {
    const name = String(d.function?.name ?? '');
    if (name === DOCUMENT_TEXT_WRITE_TOOL || policyFor(name).decision === 'allowed_read') kept.push(d);
    else removed.push(name);
  }
  return { defs: kept, removed };
}
