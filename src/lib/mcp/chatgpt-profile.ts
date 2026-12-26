/**
 * The ChatGPT MCP PROFILE — everything that makes https://mcp.getmindy.ai/chatgpt/mcp
 * different from the full Claude/general endpoint, in one module.
 *
 * Owner decisions (tasks/chatgpt-plugin-path-a.md):
 *   1. Commerce cleanup is /chatgpt/mcp ONLY. The full endpoint is untouched.
 *   2. No prices, purchase/top-up links, upgrade pitches, checkout, continue_url, saved
 *      purchase retries, credit footer or `_meta.credits` on this surface.
 *   3. No new-user free-credit acquisition via ChatGPT.
 *   4. A call may debit an existing balance (runMeteredTool — billing seam intact) but
 *      never triggers auto-recharge in-request.
 *   5. TOOL SET (Eric, 2026-12-14, reversing the 2026-10-03 freeze of a 15-tool list): the
 *      ChatGPT app matches the PUBLIC Mindy MCP catalog exactly. There is no allowlist to
 *      maintain here: the set IS `PUBLIC_MCP_TOOLS` (public-catalog-config.ts), so a tool
 *      added there reaches ChatGPT with no change to this file.
 *
 * Input schemas are NOT redefined here: chatgptRegistrationList() reuses the registry's
 * mcpRegistrationList() entries and overrides only title / description / annotations,
 * plus the DESCRIPTION TEXT of selected parameters (CHATGPT_PARAM_COPY — types, required,
 * enums and bounds unchanged). So a schema fix in the registry reaches ChatGPT
 * automatically, and the ChatGPT surface can never accept an argument the dispatcher doesn't.
 *
 * Copy: every tool in CHATGPT_TOOL_COPY has ChatGPT-specific wording. A public tool with
 * NO entry falls back to its registry title/description/annotations with every sentence
 * that contradicts this surface (credits, prices, purchase language, userEmail, tools that
 * are not public) removed, so a new tool is usable on ChatGPT the day it is public.
 * Annotations are fail-closed: a tool the registry classifies as a write can never be
 * presented read-only here.
 *
 * Annotation justifications (per tool, per hint) live in docs/chatgpt-plugin/annotations.json
 * for the submission package; a unit test keeps that file and this module in agreement.
 */
import type { Implementation } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape, type ZodTypeAny } from 'zod';
import { mcpRegistrationList, type McpRegistrationEntry, type McpToolAnnotations } from './tool-schemas';
import { listMcpTools } from './tool-registry';
import { isPublicMcpTool } from './public-catalog-config';
import { buildChatgptRefusal, CHATGPT_REFUSAL_CODES, type ChatgptRefusal } from './chatgpt-refusals';

// ── 1. The tool set (derived, never hand-listed) ─────────────────────────────

/** True when the name is on the ChatGPT surface — exactly the public MCP catalog. */
export function isChatgptTool(name: string): boolean {
  return isPublicMcpTool(name);
}

// ── 2. ChatGPT-specific titles, descriptions, annotations ───────────────────
//
// Written for USER INTENT: what the user asks → what they get → key limits. No internal
// table names, no result-enum labels, no host-orchestration rules, no credits, no plan
// names. Sibling tools are named only when they are PUBLIC (a hidden tool is not callable
// here, so naming it would send the model nowhere).
//
// openWorldHint is decided per implementation (see annotations.json): true when the tool
// can make a live call to an external system (SAM.gov, USASpending, Grants.gov, the open
// web, a third-party model API); false when it reads only Mindy's own stored copy of
// public records (Postgres tables / Mindy's BigQuery warehouse) and nothing else.
//
// `effect` is absent for a read-only lookup. A tool that saves, changes, deletes, publishes
// or drafts something on the user's behalf declares what it does, so ChatGPT asks before
// running it. Nothing here may be less restrictive than the registry (TOOL_META.write):
// chatgptAnnotations() enforces that.

export type ChatgptEffectKind = 'additive' | 'destructive' | 'draft';

export interface ChatgptEffect {
  kind: ChatgptEffectKind;
  /** The same arguments, repeated, change nothing further. */
  idempotent: boolean;
}

export interface ChatgptToolCopy {
  title: string;
  description: string;
  openWorldHint: boolean;
  effect?: ChatgptEffect;
}

export const CHATGPT_TOOL_COPY: Readonly<Record<string, ChatgptToolCopy>> = {
  find_opportunities: {
    title: 'Find Opportunities',
    description:
      'Find federal contract opportunities for what a business sells, in plain English (for example "cybersecurity in Florida" or "janitorial for the VA"). One call returns three horizons: Open now (live SAM.gov solicitations), Coming back (contracts likely to be recompeted) and Coming soon (agency procurement forecasts). Each horizon is reported separately as found, empty or unavailable, and an empty horizon is not a market-wide zero. Optional filters: location or states, agency, set-aside, timeframe and stage. To identify one specific or past solicitation, use lookup_solicitation.',
    openWorldHint: true,
  },
  lookup_solicitation: {
    title: 'Look Up a Solicitation',
    description:
      'Identify one specific federal solicitation. Paste a solicitation number or SAM.gov notice ID, or describe a past or closed one in your own words (for example "the Navy bid at Indian Head we submitted"). Closed and archived notices are included; closed does not mean awarded. A description returns a likely match for the user to confirm, not a certain one; after they confirm, call again with confirm_notice_id. Amendments collapse to the latest version. Then use get_solicitation_documents to read it, or get_solicitation_incumbent for its contract holder. To find new work, use find_opportunities.',
    openWorldHint: false,
  },
  get_solicitation_documents: {
    title: 'Solicitation Documents',
    description:
      'Read the full text and attachments of one federal solicitation: notice body, statement of work and every file, with download links. Give a notice ID or solicitation number. Long files arrive in windows: page only when the question needs more of a file, calling again with next_page unchanged. For a summary, read each first window and say what is unread. If scope_document is not_found, say the statement of work is not in these files instead of paging to find it. Unread text is unknown, not absent. Files outside SAM.gov are named, not read. To identify a solicitation, use lookup_solicitation.',
    openWorldHint: true,
  },
  get_solicitation_incumbent: {
    title: 'Solicitation Incumbent',
    description:
      'Who currently holds the contract behind a solicitation. Give a SAM.gov solicitation number (for example 140L6226Q0013) or notice ID. Returns the solicitation\'s current status and the likely prior award from USASpending: the incumbent company, contract number, value and ceiling, and end date. The incumbent is a best-match inference, and when no clear prior award exists it says so instead of guessing. A solicitation number is not a contract number. To read the solicitation itself, use get_solicitation_documents.',
    openWorldHint: true,
  },
  get_expiring_contracts: {
    title: 'Expiring Contracts',
    description:
      'Federal contracts ending soon that are likely recompete targets. Filter by NAICS, agency, place-of-performance state, months until expiration, contract value and recompete likelihood. Returns the incumbent, agency, value and ceiling, end date and a suggested capture start (end date minus 12 months, not an announced recompete date), soonest first. Task orders are grouped under their parent contract vehicle. If nothing matches, widen the months window. For one combined view of open, recompete and forecast opportunities, use find_opportunities.',
    openWorldHint: true,
  },
  search_past_contracts: {
    title: 'Search Past Contracts',
    description:
      'Search already-awarded federal prime contracts on USASpending by location plus NAICS, PSC, agency, recipient, value or date range, for example "contracts awarded in Florida for IT services". state_scope chooses place of performance (the default), the winning company\'s home state, or both. Each award comes back with recipient, amount, agency, codes, locations, dates and a USASpending link. These are past awards, not open bids: for open work use find_opportunities, and for one company\'s record use get_contractor_profile. Empty results are reported, never filled in.',
    openWorldHint: true,
  },
  search_grants: {
    title: 'Search Grants',
    description:
      'Search federal grant opportunities on Grants.gov by keyword, agency or funding category, for example "rural broadband" or "veteran health". Returns title, agency, status, close date, award ceiling, assistance listing number and a Grants.gov link. Without a status it searches posted and forecasted programs together, ranked with title matches first; a forecasted program is planned, not yet open. Closed and archived ones are also available. Grants are financial assistance with a different application path from contracts; for contract opportunities, use find_opportunities.',
    openWorldHint: true,
  },
  find_capable_contractors: {
    title: 'Find Capable Contractors',
    description:
      'Who could compete for, or team on, work in a market? Give a 6-digit NAICS code, plus optionally a PSC product or service code for a sharper match and a 2-letter state for firms based there. Returns companies that have won federal awards in that market, closest past work first, each with UEI, state, award dollars and count, and whether it has won set-aside work. Leans toward smaller firms: companies with more than 25 million dollars of matching awards are left out. For one named company, use get_contractor_profile.',
    openWorldHint: false,
  },
  get_contractor_profile: {
    title: 'Contractor Profile',
    description:
      'Federal award history for one company by name (for example "Leidos"): total awards, top customer agencies and recent contracts, from USASpending award data. When several companies match, it returns the candidates instead of picking one. No awards found means none in this award dataset; it is not proof the company has never won federal work and says nothing about its certifications. For registration status, UEI or certifications, use lookup_sam_entity; for the firms active in a market, use find_capable_contractors.',
    openWorldHint: false,
  },
  lookup_sam_entity: {
    title: 'SAM.gov Registration',
    description:
      'Check a company\'s SAM.gov registration in Mindy\'s copy of SAM.gov (not a live check): UEI and CAGE code, legal name, registration status, NAICS codes, small-business certifications (such as 8(a), HUBZone, WOSB and SDVOSB), location, and the names of its registered points of contact. Search by UEI for an exact match, or by company name with an optional state. SAM.gov does not publish contact emails or phone numbers, so only names are returned. A recent change on SAM.gov may not show yet. No match means Mindy\'s copy has no row, not that the company is unregistered.',
    openWorldHint: true,
  },
  assess_market_depth: {
    title: 'Small-Business Market Depth (Rule of Two)',
    description:
      'Are there enough capable small businesses to set a requirement aside (the Rule of Two)? Give a 6-digit NAICS code, optionally a set-aside type and a state. Returns how many capable small businesses exist, whether the Rule of Two is met, not met or undetermined, how complete the underlying sample was, and up to 15 ranked firms with registration details. Firms registered but with no proven performance are counted separately and never satisfy the rule. Undetermined is not a negative finding. For a list of award winners in a market, use find_capable_contractors.',
    openWorldHint: false,
  },
  get_agency_intel: {
    title: 'Agency Intel',
    description:
      'Research a federal agency before pursuing it. Look it up by name, abbreviation or code (for example "VA", "Department of the Navy" or "069"). Returns where it sits in the federal hierarchy, curated challenges and priorities (Mindy\'s research, not official statements), its contract spending for the fiscal year with top NAICS codes when available, and the defense authorization bills on record for it with their status. Bill text is not held. For bill status not tied to an agency, use get_legislation_status.',
    openWorldHint: true,
  },
  get_legislation_status: {
    title: 'Legislation Status (NDAA)',
    description:
      'Status of defense authorization (NDAA) legislation in Congress, for example "Has the FY2027 NDAA become law?", "H.R. 8800" or "PL 119-60". Returns each bill and version with its stage (introduced, reported, passed House or Senate, enrolled, public law), dates, the latest recorded action and congress.gov links. House and Senate bills are kept separate, and only a public law is law. Covers NDAA-titled bills in the current Congress; other bills and appropriations are not tracked. It holds status, not bill text, so it cannot say what a bill requires.',
    openWorldHint: false,
  },
  capability_market_match: {
    title: 'Capability Market Match',
    description:
      'Where does my company fit in the federal market? Describe what the company does in its own words, plus optional capabilities and past performance, and get its addressable market: the terms buyers use, total federal spending and the NAICS codes it flows through (marked verified or unverified), the competitors already winning there, upcoming agency forecasts and contracts expiring soon. Sections that run out of time are listed as omitted, not empty. Starts from a description; when the user already has a NAICS code, use find_capable_contractors or assess_market_depth.',
    openWorldHint: true,
  },
  get_keyword_coverage: {
    title: 'Keyword Market Coverage',
    description:
      'How big is the federal market for a product or service, and which industry codes does it really flow through? Give a keyword such as "drones" or "demolition". Returns total federal contract spending in the latest complete fiscal year (matched on award descriptions), the NAICS codes ranked by share, the smallest set covering about 90% of it, and the top product and service (PSC) codes. Shows why a single NAICS code usually misses most of a market. A result that could not be established is reported separately from a true zero.',
    openWorldHint: false,
  },
  search_sam_opportunities: {
    title: 'Search Open SAM.gov Solicitations',
    description:
      'Search open federal solicitations on SAM.gov by keyword, optionally narrowed by NAICS code, set-aside program and place-of-performance state. Returns compact summaries of active, not-yet-closed notices, paged with offset. An unrecognized NAICS code, set-aside or state returns an error instead of an empty result. This is the open-notices-only search: for open work plus recompetes and forecasts in one call, use find_opportunities.',
    openWorldHint: false,
  },
  get_market_vocabulary: {
    title: 'Market Vocabulary',
    description:
      'The distinctive words and phrases buyers use in winning contracts for one or more NAICS codes: the language to search with and to use in a capability statement. Give 6-digit NAICS codes. To start from a company description instead of a code, use derive_company_keywords.',
    openWorldHint: false,
  },
  find_predecessor_award: {
    title: 'Find Predecessor Award',
    description:
      'The likely incumbent contract behind an open opportunity, inferred as the largest recent award matching the NAICS code and agency (and title when given). Returns the award detail (incumbent, ceiling, expiry, parent vehicle) with a match confidence. It is a best-match inference, not a confirmed link, so present it as likely; when no good match exists it says so. When the user has a solicitation number, use get_solicitation_incumbent instead.',
    openWorldHint: true,
  },
  get_pricing_intel: {
    title: 'Labor Rate Intelligence (GSA CALC)',
    description:
      'Labor-rate benchmarks from awarded GSA CALC+ labor categories. Give a NAICS code or a labor-category keyword, not both. Returns the market median with aggressive, competitive and premium rate points, the small-versus-large business gap, the top labor categories and the top competing vendors. These are GSA Schedule ceiling rates, not commercial rates. When CALC has no rates the result says so; never invent rates.',
    openWorldHint: true,
  },
  get_award_detail: {
    title: 'Award Detail',
    description:
      'Full USASpending detail for one federal award: obligated amount versus ceiling, the parent vehicle needed to compete, period of performance, recipient, NAICS and PSC, and whether it is still active with days until it ends. Give a contract number (PIID) or a USASpending award ID, never a SAM.gov solicitation number (use get_solicitation_incumbent for those). An expired or soon-ending award also gets a likely-successor check that lists what was checked. Mindy checks the record against itself and flags suspect fields: report a flagged value as an issue, never as fact. When no award matches, it says so; do not invent figures. A DoD-announced award not yet in the federal record shows the announced amount, which is often a ceiling, not money obligated.',
    openWorldHint: true,
  },
  search_contractors: {
    title: 'Search Contractors by Market',
    description:
      'The competitive landscape for a market: top federal contractors ranked by total obligated dollars for a keyword, NAICS code or state, with award counts and how many agencies each sells to (a broad seller versus one dependent on a single buyer). Dollars are cumulative historical obligations, not a bid list. No match is reported as such: broaden the NAICS prefix or drop the state, and never invent firms. For firms that have won work in a specific NAICS or PSC code, use find_capable_contractors.',
    openWorldHint: false,
  },
  search_govcon_jobs: {
    title: 'Federal Contracting Jobs',
    description:
      'Federal contracting job openings from USAJobs (default series 1102 Contracting: contract specialists, contracting officers, procurement analysts) posted in the last N days. Filter by keyword, agency, state, clearance or remote. Returns title, agency, location, pay, clearance, dates and apply link, plus which agencies are hiring (an office adding buyers often plans to buy more). Federal jobs only, not private-sector jobs. If USAJobs cannot be reached the result is marked degraded, which never means nobody is hiring.',
    openWorldHint: true,
  },
  get_agency_forecasts: {
    title: 'Agency Procurement Forecasts',
    description:
      'Planned federal buys, often months before a solicitation posts. Filter by NAICS code, agency (names, abbreviations and many sub-agencies resolve), state, set-aside, fiscal year or keyword. Returns title, agency, NAICS, fiscal year and quarter, estimated value, set-aside and incumbent when known. A forecast is a plan, not a posted opportunity: dates slip and some cancel. Many forecasts carry no place of performance, so a state filter returns a subset, never the whole market. An empty result can be a coverage gap, not an absence of demand.',
    openWorldHint: false,
  },
  get_current_acquisition_intelligence: {
    title: 'What Changed at This Buyer',
    description:
      'What has changed in how an agency is buying a capability, and what to do differently, from observed records only (recompete changes, solicitations, forecasts and events). Give the agency and the capability in plain language; office, DoDAAC, NAICS, PSC, keywords and known notice or contract IDs narrow it, and window_days sets the lookback (default 90, max 365). It never invents an acquisition pathway without observed evidence and lists what it could not measure; an empty list of changes is a real answer. Records show past behavior, not a promise about future acquisitions. For bill or NDAA status use get_legislation_status.',
    openWorldHint: false,
  },
  match_company_to_pathways: {
    title: 'Company Pathway Fit',
    description:
      'Match a company\'s public record (federal awards plus SAM.gov certifications) to the acquisition doors in a get_current_acquisition_intelligence result. Pass that result as cai with the company\'s UEI (or its name when the UEI is unknown). Each door is rated supported fit, possible fit, not established or not applicable, with evidence from both sides; finding no proven door is a valid answer, and it never invents contract-vehicle portfolios. When no result is in hand, run get_current_acquisition_intelligence for the buyer first.',
    openWorldHint: false,
  },
  understand_customer: {
    title: 'Understand This Customer',
    description:
      'Understand the buyer behind one opportunity in three labelled parts: what can be verified from the SAM.gov notice and buyer, what Mindy\'s broader agency research indicates (curated, not what the buyer says it cares about), and what that suggests the company emphasize (a suggestion, not buyer fact). Pass the notice_id from a find_opportunities result. It does not draft capability statements, emails or responses. For an agency without a notice, use get_agency_intel.',
    openWorldHint: false,
  },
  search_idv_contracts: {
    title: 'Search IDV Contracts and Task Orders',
    description:
      'Find indefinite-delivery vehicles (IDIQ, GWAC, BPA) and the task orders flowing through them. search_type "idv" returns the base vehicles a company must be on to compete; "task" returns delivery and task orders (demand and typical order size). Filter by NAICS, PSC, agency, state, minimum value and dates. To limit task orders to one vehicle, pass vehicle (for example "OASIS+") or an exact parent_id, optionally with work; scoped results cover active orders and include a shareable Map link. Filters a scoped search cannot honor are refused and named, never silently dropped, and an unresolved vehicle means nothing was searched, never zero orders. Being on a vehicle says nothing about a company\'s eligibility.',
    openWorldHint: true,
  },
  get_recipient_annual_obligations: {
    title: 'Company Obligations by Fiscal Year',
    description:
      'A company\'s federal prime-contract obligations per fiscal year (Oct 1 to Sep 30), rolled up to its parent company, for revenue-share and customer-concentration work. Give a company name or UEI; optionally scope to one NAICS code or awarding agency. Each row is the dollars obligated inside that year, so years can be compared; do not add up award totals from search_past_contracts, which repeat lifetime values. Obligations are not recognized revenue and exclude subcontract earnings. When nothing matches, try the exact legal name or the UEI; never report zero as fact.',
    openWorldHint: true,
  },
  get_naics_spending_by_year: {
    title: 'Industry Spending by Year',
    description:
      'An industry\'s (NAICS) federal contract spending per fiscal year, with the dollars and share won by small businesses and through set-asides (small business, 8(a), SDVOSB, WOSB, HUBZone). Pass several comma-separated codes to combine them, or call once per code to compare; a shorter code includes everything beneath it. Defaults to the last 5 complete fiscal years, with an optional place-of-performance state. Small-business share here is a public proxy, not the official SBA Scorecard figure. A missing column means the source failed, not zero.',
    openWorldHint: true,
  },
  generate_market_report: {
    title: 'Generate Market Report',
    description:
      'Build a full market report in one call from a keyword (best, because it captures the whole market), a NAICS code or an agency: total market, buying NAICS and top PSC codes, top agencies, leading contractors, recompetes on the horizon and upcoming forecasts, plus an agency deep-dive and set-aside gap when an agency is given. It saves the report and returns a shareable report page (deliverable.url, with its expiry) that anyone with the link can open, so tell the user the report was saved and shareable before giving the link. Never invent figures or a report link.',
    openWorldHint: true,
    effect: { kind: 'additive', idempotent: false },
  },
  build_pursuit_dossier: {
    title: 'Pursuit Dossier',
    description:
      'A capture package for one opportunity in a single call. Give a solicitation number or notice ID and get the stored notice (latest version), the likely incumbent and prior award, how crowded the market is (Rule of Two), labor-rate benchmarks, named buying-office contacts and the solicitation documents. The incumbent is a best-match inference. Nothing is invented: when the solicitation resolves to nothing the result says so. For a quick incumbent check use get_solicitation_incumbent; to decide whether to bid, pair it with evaluate_bid_decision.',
    openWorldHint: true,
  },
  schedule_market_search: {
    title: 'Create a Market Watch',
    description:
      'Save a recurring watch on a market so the signed-in user is emailed new matching opportunities. It creates a saved search on the user\'s Mindy account with the same filters as the Opportunity Map; unsupported filter keys are rejected, never dropped. Cadence is daily, weekly or paused only, with no clock times: if the user asks for a time, explain this and confirm first. Emails go to the signed-in account only, so never pass an address. Saving the same filters and cadence again returns the existing watch. Confirm the filters and cadence with the user before saving. Report delivery from alert_status and do not promise a future alert.',
    openWorldHint: true,
    effect: { kind: 'additive', idempotent: true },
  },
  list_market_schedules: {
    title: 'List Market Watches',
    description:
      'List the signed-in user\'s saved market watches (the same ones in the Opportunity Map watchlist): schedule ID, cadence, filters, map link and alert_status for each. Use it to find a schedule_id before updating or deleting a watch, or when the user asks what is being monitored.',
    openWorldHint: false,
  },
  get_company_profile: {
    title: 'My Company Profile',
    description:
      'What Mindy has saved about the signed-in user\'s own company: name, UEI, NAICS codes, certifications, saved past performance (title, customer, role, period, value, scope) and counts of capabilities and key personnel. Proposal drafts are grounded in this record. It reads only the signed-in user\'s record. It lists what is missing to add next; a section marked unavailable could not be read, so its count is unknown, never zero.',
    openWorldHint: false,
  },
  save_past_performance: {
    title: 'Save Past Performance',
    description:
      'Save ONE real project to the signed-in user\'s own company record so proposal and capability-statement drafts can cite it. Federal, state and local, commercial and subcontract work all count. Interview the user for the facts (what, for whom, role, dates, value, what they did, results, a reference) and never invent, embellish or save an example project. Tell the user what will be saved before calling. confirm_real must be true, set only after the user confirms the company or its key personnel actually did this work. It adds a new record and never overwrites one; saving the same project twice creates two records.',
    openWorldHint: true,
    effect: { kind: 'additive', idempotent: false },
  },
  update_market_schedule: {
    title: 'Update a Market Watch',
    description:
      'Change the cadence (daily, weekly or paused), pause or resume alerts, or rename one of the signed-in user\'s own market watches. Get the schedule_id from list_market_schedules or schedule_market_search, and say what will change before calling. Cadence presets only, with no clock times. Only watches owned by the signed-in account can be changed.',
    openWorldHint: true,
    effect: { kind: 'additive', idempotent: true },
  },
  delete_market_schedule: {
    title: 'Delete a Market Watch',
    description:
      'Permanently delete one of the signed-in user\'s market watches. This cannot be undone: prefer update_market_schedule with alerts_enabled false to pause it, and confirm with the user before deleting. confirm must be true. A schedule that is missing or already deleted is a harmless no-op.',
    openWorldHint: false,
    effect: { kind: 'destructive', idempotent: true },
  },
  get_contractor_award_history: {
    title: 'Contractor Award History',
    description:
      'A contractor\'s federal prime-award history. Prefer the 12-character UEI; a company name is resolved against the award index: one match loads that company, several return candidates for the user to choose from, and no match means none in this award dataset, not proof the company has never won federal work. For a quick rollup by name use get_contractor_profile; for registration status use lookup_sam_entity.',
    openWorldHint: false,
  },
  search_federal_events: {
    title: 'Search Federal Events',
    description:
      'Upcoming federal-contracting events for an agency, state or city: industry days, matchmaking, sources-sought and association conferences. Returns dated SAM.gov notices (office-anchored), curated conferences and regional events, with attendable events first; sources-sought (rfi) rows are notices to respond to, not events to attend. Web-discovered conferences appear only when include_ai_discovery is set and carry a confidence score, so verify before attending. include_ics also returns a calendar file of the dated events. Events with no stated location are counted, never shown as matches. For recurring series, use get_federal_event_series.',
    openWorldHint: true,
  },
  scan_proposal_compliance: {
    title: 'Scan Proposal for Disqualifiers',
    description:
      'Pre-submit disqualification check. Given the RFP requirements and a proposal draft, flag what could get the bid thrown out: a missed deadline, an ineligible set-aside, a page-limit overage, missing representations or required plans, unaddressed evaluation factors and un-acknowledged amendments. Findings carry a severity (dq, warning, info) and an at_risk flag. It is rule-based and works only on the text provided; pair it with extract_compliance_matrix for the requirements list.',
    openWorldHint: false,
  },
  evaluate_bid_decision: {
    title: 'Bid / No-Bid Evaluation',
    description:
      'GovCon Giants\' bid / no-bid framework. Called with no arguments it returns the 5 eliminator gates (set-aside eligibility, licenses, past performance, bonding, deadline) and the 10-factor scorecard rubric. Called again with gate answers and factor ratings it scores them: any failed gate is an automatic no-bid, otherwise pursue (70 or more), watch (40 to 69) or skip (under 40). Use it for every should-I-bid question, including hypotheticals; for a named solicitation, build_pursuit_dossier gathers the facts to rate.',
    openWorldHint: false,
  },
  lookup_federal_osbp: {
    title: 'Small Business Office Lookup (OSBP)',
    description:
      'Find the Office of Small Business Programs (OSBP/OSDBU), the small-business front door, for a federal command or agency (for example NAVFAC, USACE or the Department of the Navy). Returns the office, director (with the month verified, since names rotate), email with a verified or unverified status, phone, address, acquisition office and forecast link. A parent agency returns all its commands\' offices. Never present an unverified email as confirmed. Not in the curated directory (weighted to DoD, DLA, Navy and Army) means no contact on file: do not invent one.',
    openWorldHint: false,
  },
  search_agency_opps_by_office: {
    title: 'Open Opportunities by Buying Office',
    description:
      'Open SAM.gov solicitations from one specific buying office rather than a whole department. A DoD sub-agency shares one department label, so this anchors on the 6-character office code at the start of solicitation numbers: a DoDAAC (for example W912PL for the USACE Los Angeles District) or a civilian office code (for example 36C262 for a VA office, 1240BG for a Forest Service office). Pass a command or agency name, or a known office code, plus optional NAICS and state. The result says whether it was anchored on the office or only the department (a broad civilian preview). A code that is not valid is not applied and is reported in the result, so an empty result then does not mean that office has nothing open. Nothing open for an office-anchored search is a real empty result, not an error.',
    openWorldHint: false,
  },
  get_sblo_contact: {
    title: 'Prime Contractor SBLO Contact',
    description:
      'The Small Business Liaison Officer at a prime contractor: who to call to team on a subcontract. Give a company name (for example AECOM or Leidos). Returns the curated SBLO name, title, email, phone and portal when one is on file; otherwise the company\'s supplier portal and, when held, the people it registered as points of contact on SAM.gov (labelled as registered contacts, not liaison officers). SAM.gov redacts their email and phone, and a blank contact means none was found: never invent one.',
    openWorldHint: false,
  },
  search_federal_contacts: {
    title: 'Federal Buying-Office Contacts',
    description:
      'Named people at a federal buying office (contracting officers, contract specialists and small-business contacts), anchored on the office\'s 6-character DoDAAC so a DoD sub-agency returns its own people. Pass an agency or command name or a DoDAAC, optionally with an office, role or free-text search. The agency\'s small-business office contact is listed first. Rows labelled contractor-operated (for example DOE lab procurement) are not federal contracting officers. No match means no contacts: never invent one, and only suggest emailing a contact that has a real address.',
    openWorldHint: false,
  },
  derive_company_keywords: {
    title: 'Company Search Keywords',
    description:
      'Turn a company\'s own words (what it does, capabilities and past-performance descriptions) into ranked search keywords that buyers actually use. A company\'s real vocabulary finds markets its NAICS codes miss. It also draws grounded market terms (NAICS vocabulary, GSA CALC labor categories, solicitation wording), and keyword_sources says where each keyword came from. The company name and place names are never returned as keywords. Too little text means no keywords, never invented ones. Feed the result to find_opportunities.',
    openWorldHint: true,
  },
  get_agency_spending_detail: {
    title: 'Agency Spending Detail',
    description:
      'Who inside a department buys, and whether a small business can win there: sub-agency (component) contract obligations and the set-aside mix (small business, 8(a), SDVOSB, WOSB, HUBZone and overall small-business share) for a fiscal year, from USASpending. Pass a department, military service or sub-agency (for example "U.S. Coast Guard", "FEMA" or "NIH"). Contract obligations only, not the agency\'s total budget. A component USASpending does not report separately is named under its parent, never invented, and a USASpending error is reported as degraded, not zero. Complements get_agency_intel.',
    openWorldHint: true,
  },
  extract_compliance_matrix: {
    title: 'Extract Compliance Matrix',
    description:
      'Extract a source-verified compliance matrix from a federal solicitation: the shall and must obligations, instructions to offerors and evaluation factors. Pass a notice_id (the body and attachments are read for you) or the rfp_text itself. Every returned requirement carries a quote found in the source text; paraphrases are marked as interpretations and candidates that could not be verified are withheld, so never present withheld rows as requirements. _meta.extraction_completeness says whether the set is complete: unproven, partial or unavailable means it is not the full requirement set. Amendments keep their own source; superseded language is not resolved.',
    openWorldHint: true,
  },
  referee_proposal_compliance: {
    title: 'Referee Proposal Compliance',
    description:
      'Closing check for a proposal: an independent model that did not write the draft rates each requirement met, partial or missing with a one-line evidence note, plus an overall compliance score. Pass the requirements from extract_compliance_matrix and the assembled draft (the first 24,000 characters are read). Fix every missing or partial item and run it again. A high score confirms coverage, not competitiveness. With no requirements or no draft it does not run.',
    openWorldHint: true,
  },
  match_recompete_sow: {
    title: 'Match Recompete to Open Solicitation',
    description:
      'Given an expiring contract\'s scope, find the open solicitation that is likely its recompete by semantic similarity of statements of work. Pass the contract\'s description (title or scope text); optional NAICS and agency narrow the candidates. It reports a match only when the top score is high and clearly ahead of the runner-up: a cluster of similar scopes returns no confident match, with candidates to review. Always verify through the SAM.gov link. Pairs with get_expiring_contracts and find_predecessor_award.',
    openWorldHint: true,
  },
  get_federal_event_series: {
    title: 'Recurring Federal Event Series',
    description:
      'The curated calendar of recurring federal-contracting event series (AFCEA, NDIA, SAME, APEX Accelerators, GSA and others) and major annual conferences: where contractors network in a market year after year. Filter by agency, category (matchmaking, training, conference, industry_day) or keyword. Complements search_federal_events, which finds dated one-off notices. Nothing matching means no series fit the filter.',
    openWorldHint: false,
  },
  get_sba_goaling_share: {
    title: 'SBA Goaling Share',
    description:
      'Is this a good small-business market? The statutory government-wide small-business goals (15 U.S.C. 644(g): small business 23%, WOSB 5%, SDB/8(a) 5%, SDVOSB 3% through FY2024 and 5% from FY2025, HUBZone 3%) set against an agency\'s actual set-aside obligations from USASpending, with the gap and an above or below flag per category. It is a set-aside-code indicator, not the official SBA Scorecard, and does not state an agency\'s own negotiated goals. No agency match means no result.',
    openWorldHint: true,
  },
  draft_proposal: {
    title: 'Draft Proposal',
    description:
      'Draft a full multi-section federal proposal response from a solicitation, grounded in the signed-in user\'s saved company record (past performance, identity, team). Provide ONE of notice_id (the body, statement of work and attachments are read for you) or rfp_text. It picks the section set itself (an RFP gets Executive Summary, Technical, Management, Past Performance and Pricing; a Sources Sought or RFI gets the capability-statement set) or you can pass sections. This is a DRAFT returned in the chat and not saved: every [placeholder] is an unknown to fill with real data, so never present it as submission-ready or fabricate content. Check it with extract_compliance_matrix and referee_proposal_compliance before submission.',
    openWorldHint: true,
    effect: { kind: 'draft', idempotent: false },
  },
  draft_proposal_section: {
    title: 'Draft Proposal Section',
    description:
      'Draft ONE section of a federal proposal, grounded in the signed-in user\'s saved company record, for iterating on a single volume. Pass section_type (RFP: exec_summary, technical, management, past_performance, pricing; capability statement: company_overview, cap_past_performance, capabilities, differentiators, poc) and ONE of notice_id or rfp_text. Optionally pass requirements (from extract_compliance_matrix) so the section answers each shall-statement. This is a DRAFT returned in the chat and not saved: fill every [placeholder] with real data. Nothing drafted means an invalid section or no source, so do not fabricate.',
    openWorldHint: true,
    effect: { kind: 'draft', idempotent: false },
  },
  get_balance: {
    title: 'Account Balance',
    description:
      'Show the current balance on the signed-in Mindy account and which Mindy account the connector is using (for a team account, the shared team balance that calls draw on). Use it when the user asks how much they have left or suspects the wrong account is connected. Nothing is charged for this check.',
    openWorldHint: false,
  },
};

/**
 * The four hints for one tool. A read-only lookup is read-only, non-destructive and
 * idempotent; a tool with an `effect` is never read-only, is destructive only when it
 * deletes, and reports its own idempotence. FAIL CLOSED against the registry: a tool the
 * registry marks as a write (TOOL_META.write) can never be presented read-only or
 * non-destructive here, so a copy edit cannot quietly weaken a safety hint.
 */
export function chatgptAnnotations(
  name: string,
  copy: ChatgptToolCopy,
  registry: McpToolAnnotations,
): McpToolAnnotations & { title: string } {
  const effect = copy.effect;
  if (!effect && registry.readOnlyHint === false) {
    throw new Error(`chatgpt-profile: "${name}" is a write in the registry but its ChatGPT copy declares no effect`);
  }
  if (effect?.kind !== 'destructive' && registry.destructiveHint === true) {
    throw new Error(`chatgpt-profile: "${name}" is destructive in the registry but its ChatGPT copy is not`);
  }
  if (!effect) {
    return { title: copy.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: copy.openWorldHint };
  }
  return {
    title: copy.title,
    readOnlyHint: false,
    destructiveHint: effect.kind === 'destructive',
    idempotentHint: effect.idempotent,
    openWorldHint: copy.openWorldHint,
  };
}

// ── 2a. Fallback for a public tool with no ChatGPT copy ─────────────────────
//
// What contradicts this surface: Mindy-commerce wording (credits, per-call cost, purchase,
// top-up, upgrade, subscription, checkout, Stripe, the paid-MCP page), an instruction to pass
// the caller's email (identity is the verified OAuth user, never an argument), and a pointer
// to a tool that is not public (not callable here). GovCon vocabulary such as "price-to-win",
// a "pricing volume" or "free-text" is NOT commerce and is never matched.

export const CHATGPT_COMMERCE_LEAK: readonly RegExp[] = [
  /\bcredits?\b/i, /\bper[- ]call\b/i, /\bMindy Pro\b/i, /\bupgrad/i, /\bsubscri/i, /\bcheckout\b/i,
  /\btop[ -]?up\b/i, /\bstripe\b/i, /\bpurchas/i, /getmindy\.ai\/mcp/i, /\bcontinue_url\b/, /\bfree (?:credits?|trial|tier|plan)\b/i,
];

const SENTENCE_BOUNDARY = /(?<=[.!?])\s+(?=[A-Z(])/;

/** Tool names that are registered but not public: present in the registry text, uncallable here. */
function nonPublicToolNames(): string[] {
  return [...KNOWN_TOOL_NAMES].filter((n) => n && !isPublicMcpTool(n));
}

function contradictsChatgpt(sentence: string): boolean {
  if (CHATGPT_COMMERCE_LEAK.some((re) => re.test(sentence))) return true;
  if (/\buserEmail\b/.test(sentence)) return true;
  return nonPublicToolNames().some((n) => new RegExp(`\\b${n}\\b`).test(sentence));
}

/** Drop every sentence that contradicts the ChatGPT surface; never rewrites what it keeps. */
export function scrubForChatgpt(text: string): string {
  return text
    .split(SENTENCE_BOUNDARY)
    .filter((sentence) => !contradictsChatgpt(sentence))
    .join(' ')
    .trim();
}

// ── 2b. ChatGPT-only PARAMETER descriptions (owner decision 2, GO 2026-10-02) ──
//
// Only the `description` TEXT of a parameter changes on /chatgpt/mcp. Type, required,
// enum values, defaults and bounds stay exactly the registry's (the zod type is cloned
// with a new description, never rebuilt). Overrides remove per-call cost talk, internal
// table/field names, result-enum labels and journey jargon. A parameter without an entry
// here keeps the registry text, minus any sentence that contradicts this surface
// (scrubForChatgpt: "a larger set has no per-call cost" is dropped, never shown). The unit
// tests ban commerce terms on every ChatGPT parameter of every tool. An override naming a
// parameter the registry does not have THROWS (drift guard) — a renamed param must never
// silently lose its override.

export const CHATGPT_PARAM_COPY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  find_opportunities: {
    location:
      'Optional state, as a name or 2-letter code ("Florida" or "FL"). Each horizon applies it slightly differently; the result says how.',
    agency: 'Optional government customer the user wants to sell to ("Navy", "VA", "Department of Defense").',
    limit_per_horizon: 'Maximum items returned for each horizon (default 5, max 25). Each horizon is limited separately.',
    offset_per_horizon: 'Paging: the first item to return in each horizon, starting at 0. For the next page, pass the next_offset value from the previous result with the same query.',
    advanced: 'Optional specialist codes (for example NAICS or PSC). Prefer a plain-English query.',
    uei:
      'Optional 12-character SAM.gov UEI of the user\'s company, only if the user already gave it (do not ask for it before showing results). When provided, the company\'s registered NAICS and PSC codes widen the search (shown as a company-registration match, never as a direct match), and each item is marked eligible, not eligible (with the reason) or unknown, based on the company\'s size standard for that notice\'s NAICS code.',
    states:
      'Optional region: several states at once, as names or 2-letter codes (["GA","AL","TN"]). Combined with location. There is no radius or military-installation lookup; a value that is not a US state is reported back in the result and never widens the search.',
    stage:
      'Optional acquisition stage, applied to open solicitations only: market research (RFIs and sources sought), contract-vehicle solicitations (IDIQ, MACC, MATOC, JOC, SABER, BPA) or non-FAR awards (CSO, OTA, BAA). Matched on the SAM.gov notice type first, then on title wording; notices with no recognizable type are left out and counted. Recompetes and forecasts are not filtered by stage. Only pass it when the user asked for a stage.',
  },
  lookup_solicitation: {
    confirm_notice_id:
      'After the user confirms a suggested match ("yes, that\'s the one"), pass that notice ID to get the confirmed, current record.',
  },
  get_expiring_contracts: {
    limit: 'Records per page (default 25, max 200). Keep the default and page with offset.',
    offset: 'First record to return, starting at 0. For the next page, pass the next_offset value from the previous result with the same filters.',
  },
  search_grants: {
    agency: 'Top-level agency code, for example "DOD" or "HHS". Matches agencies whose code starts with it.',
  },
  capability_market_match: {
    client_name: 'Optional company name to show at the top of the result.',
  },
  get_solicitation_documents: {
    notice_id: 'SAM.gov notice ID or solicitation number, for example from lookup_solicitation or find_opportunities results.',
  },
  find_capable_contractors: {
    limit: 'Maximum contractors returned (1 to 200, default 50).',
  },
  get_current_acquisition_intelligence: {
    notice_ids: 'Optional SAM.gov notice IDs for this buying activity, for example from find_opportunities results.',
    window_days: 'How many days back to look for observed changes (default 90, max 365).',
  },
  get_contractor_award_history: {
    uei: '12-character SAM.gov UEI. When supplied it takes priority over company.',
  },
  search_federal_events: {
    agency: 'Agency name, e.g. "Department of Defense", "Navy", "GSA". Common variations of an agency name are matched. Optional when state or near is given.',
    state:
      'Optional LOCATION filter: state code(s) or name(s), e.g. "CT", "Connecticut", "CT, MA". SAM.gov events match on the notice\'s place of performance, else the buying office\'s state; events with no stated location are counted in the result, never shown as matches. Also returns regional_events (state matchmakers, APEX Accelerator events) and regional_coverage.',
    include_ics:
      'Return `ics`: a base64 .ics calendar file of the matching events for one-shot import into Google, Outlook or Apple Calendar. Only events with a real source date are included; undated ones are counted, never guessed onto a day. Default false.',
  },
  assess_market_depth: {
    set_aside: "Optional set-aside to measure, one of '8(a)', 'HUBZone', 'SDVOSB', 'WOSB', 'EDWOSB' or 'Small Business'.",
    limit: 'Maximum firms to list (1 to 15, default 15). Does not shrink the evaluated market sample.',
  },
};

/** zod 4 keeps `.describe()` text on the inner type of an optional(). */
function descriptionOf(schema: ZodTypeAny): string | undefined {
  const own = (schema as { description?: string }).description;
  if (own !== undefined) return own;
  return schema instanceof z.ZodOptional ? (schema.unwrap() as { description?: string }).description : undefined;
}

/** Clone a zod param with a new description; optional() is re-applied around the clone. */
function withDescription(schema: ZodTypeAny, description: string): ZodTypeAny {
  if (schema instanceof z.ZodOptional) {
    return (schema.unwrap() as ZodTypeAny).describe(description).optional();
  }
  return schema.describe(description);
}

/** Apply CHATGPT_PARAM_COPY to one tool's registry shape (new object; registry untouched). */
export function chatgptInputSchema(
  name: string,
  base: ZodRawShape,
  overrides: Readonly<Record<string, string>> | undefined = CHATGPT_PARAM_COPY[name],
): ZodRawShape {
  const shape: Record<string, ZodTypeAny> = { ...(base as Record<string, ZodTypeAny>) };
  for (const [param, schema] of Object.entries(shape)) {
    if (overrides && param in overrides) continue;
    const current = descriptionOf(schema);
    if (current === undefined) continue;
    const scrubbed = scrubForChatgpt(current);
    if (scrubbed !== current) shape[param] = withDescription(schema, scrubbed);
  }
  for (const [param, description] of Object.entries(overrides ?? {})) {
    const current = shape[param];
    if (!current) {
      throw new Error(`chatgpt-profile: CHATGPT_PARAM_COPY overrides "${name}.${param}", which is not a parameter in the MCP registry`);
    }
    shape[param] = withDescription(current, description);
  }
  return shape as ZodRawShape;
}

/**
 * One registry entry with its ChatGPT copy applied. A tool with a CHATGPT_TOOL_COPY entry
 * gets that title, description and annotations; one without gets the registry's, scrubbed
 * (descriptions) and fail-closed (annotations are the registry's own, which already mark
 * every write).
 */
export function chatgptEntryFor(base: McpRegistrationEntry): McpRegistrationEntry {
  const copy = CHATGPT_TOOL_COPY[base.name];
  const inputSchema = chatgptInputSchema(base.name, base.inputSchema);
  if (copy) {
    const annotations = chatgptAnnotations(base.name, copy, base.annotations);
    return { name: base.name, title: annotations.title, description: copy.description, inputSchema, annotations };
  }
  const scrubbed = scrubForChatgpt(base.description);
  return {
    name: base.name,
    title: base.title,
    description: scrubbed || `${base.title}.`,
    inputSchema,
    annotations: { ...base.annotations, title: base.title },
  };
}

/**
 * The ChatGPT registration entries — one per PUBLIC tool, registry schemas, ChatGPT copy.
 * Derived from the public catalog (mcpRegistrationList() = listPublicMcpTools(), #1777), so
 * there is nothing to keep in step: a public tool is on ChatGPT, a hidden one never is.
 * Throws if a param override names an unknown param, or a copy entry names a tool that is
 * not public (a rename must fail loudly, never silently ship a smaller profile).
 */
export function chatgptRegistrationList(): McpRegistrationEntry[] {
  const entries = mcpRegistrationList();
  const publicNames = new Set(entries.map((e) => e.name));
  for (const name of [...Object.keys(CHATGPT_TOOL_COPY), ...Object.keys(CHATGPT_PARAM_COPY)]) {
    if (!publicNames.has(name) || !isPublicMcpTool(name)) {
      throw new Error(`chatgpt-profile: ChatGPT copy exists for "${name}", which is not in the public MCP catalog`);
    }
  }
  return entries.map(chatgptEntryFor);
}

// ── 3. Server identity + instructions ───────────────────────────────────────

export const CHATGPT_SERVER_INFO: Implementation = {
  name: 'Mindy',
  version: '1.0.0',
  description: 'Federal contracting research and capture support from public government records: opportunities, solicitation documents, awards, contractors, small-business market depth, grants, agencies, buying-office contacts and NDAA status, plus the user\'s own company record, market watches and proposal drafts.',
  websiteUrl: 'https://getmindy.ai',
  icons: [{ src: 'https://getmindy.ai/icon.png', mimeType: 'image/png', sizes: ['512x512'] }],
};

/**
 * Server instructions. The key guidance sits in the first 512 characters (some hosts
 * truncate); everything references only PUBLIC tools (the ChatGPT set is the public
 * catalog); no commerce.
 */
export const CHATGPT_SERVER_INSTRUCTIONS = [
  'Mindy answers federal contracting questions from public government records (SAM.gov, USASpending, Grants.gov, Congress). Pick one tool by intent: find_opportunities to find work for what a business sells; lookup_solicitation to identify a specific or past solicitation; get_solicitation_documents to read its text and files; get_solicitation_incumbent for who holds its contract; get_legislation_status for NDAA or bill status. Report only what tools return. Unavailable is not zero; never invent records.',
  '',
  'Every result carries _meta grounding flags: grounded (real records were returned; get_solicitation_incumbent splits it into grounded_notice and grounded_incumbent) and degraded (a source failed or timed out). When a result is not grounded, say nothing was found or the source was unavailable, and suggest one way to broaden; do not fill the gap with estimates.',
  'Never invent solicitations, awards, companies, contacts, dollar amounts, dates or bill provisions. get_legislation_status and get_agency_intel hold bill status, not bill text: do not describe what a bill requires.',
  'lookup_sam_entity returns registered point-of-contact names only (SAM.gov does not publish their emails or phone numbers); never supply contact details a tool did not return.',
  'Some tools act on the signed-in user\'s own Mindy account: get_company_profile and save_past_performance (the company record), schedule_market_search, list_market_schedules, update_market_schedule and delete_market_schedule (market watches that email new matches), generate_market_report (saves a report with a shareable link) and get_balance. Before any of the saving, changing or deleting ones, say what will be saved or changed and wait for the user\'s yes; save a project only when the user confirms it is real work, and prefer pausing a watch to deleting it. Never pass an email address: the signed-in account is used.',
  'draft_proposal and draft_proposal_section return drafts that are not saved. Leave every [placeholder] visible, say what the user still has to fill in, and never present a draft as ready to submit; check one with extract_compliance_matrix and referee_proposal_compliance. get_balance reports the account balance: state it as returned.',
  'Make one well-aimed call per question rather than several variants of it. Keep record identifiers (notice IDs, solicitation and contract numbers) and source links (sam.gov, usaspending.gov, grants.gov, congress.gov) in answers so the user can verify them.',
  'Show results first; ask at most one clarifying question afterwards.',
].join('\n');

// ── 4. Response projection ──────────────────────────────────────────────────
//
// ONE function, applied identically to the text block and structuredContent (the route
// serialises the same projected object into both). Pure: never mutates the tool result.
//
// `_meta` is an ALLOWLIST — grounding / provenance / coverage keys survive, everything
// else (billing, timing, diagnostics, plan versions, model/composition labels, and any
// key a tool adds tomorrow) is dropped until someone decides it belongs on ChatGPT.
// Key names were taken from the real tool outputs (survey 2026-10-02, recorded in
// tasks/chatgpt-plugin-path-a.md), not guessed.

export const CHATGPT_META_ALLOW: ReadonlySet<string> = new Set([
  // grounding (every tool)
  'grounded', 'degraded', 'degraded_reason', 'validation_error', 'confidence', 'as_of', 'source_count',
  'note', 'source_note',
  // argument names the host sent that the tool does not declare (not commerce, not diagnostics)
  'ignored_parameters',
  // search_agency_opps_by_office: the office code the caller passed that was not applied (a disclosure, not commerce)
  'ignored_dodaac',
  // capability_market_match: grounded | candidate | empty | degraded (2026-10-04)
  'result_tier',
  // section / coverage accounting
  'sections', 'sections_omitted', 'sections_failed', 'section_status', 'sample_coverage',
  'count', 'total', 'match_count', 'candidate_count',
  // find_opportunities (expansion_note is an honest scope disclosure, e.g. "these IT
  // codes can contain cyber work but are not cybersecurity" — kept)
  'find_shape', 'watch_coverage', 'expansion_note',
  // get_solicitation_incumbent
  'grounded_notice', 'grounded_incumbent', 'status', 'amendment', 'matched_by', 'version_count',
  'deadline_conflict', 'notice_ids', 'incumbent_certainty', 'incumbent_reason',
  // get_expiring_contracts
  'vehicle_count', 'orders_rolled_up', 'vehicles_ordering_end_unknown', 'orders_parent_unknown',
  // search_past_contracts
  'state_scope', 'auto_widened', 'field_status',
  // lookup_sam_entity
  'mode', 'source', 'lookup_status', 'match_status', 'reconciliation',
  // when Mindy's copy of the registration was taken; the host rule tells ChatGPT to quote it (sam-expiry-as-of-date)
  'registration_as_of',
  // the returned mirror row's date; the mirror's date on a miss
  'synced_at', 'mirror_as_of',
  // get_agency_intel
  'has_spending', 'spending_scope', 'sourced_pain_points', 'legacy_pain_points',
  // claims withheld for having no GAO / IG citation: a grounding/provenance count, not commerce or diagnostics
  'withheld_unsourced_pain_points', 'withheld_unsourced_lower_bound',
  'legislation_status', 'legislative_measures',
  // get_solicitation_documents (paging + completeness disclosures; `source` is dropped
  // for this tool by projectDocuments — it names Mindy's cache path, not a public source)
  'doc_count', 'signed_url_ttl_seconds', 'returned_chars', 'total_chars', 'coverage_complete',
  'attachments_listed', 'attachments_with_text', 'piee', 'piee_links', 'retrieval_limitation',
  // assess_market_depth
  'market_depth', 'capable_depth', 'rule_of_two_met', 'businesses_returned', 'businesses_available',
  // get_legislation_status
  'resolution_kind',
  // capability_market_match
  'anchor_verified', 'anchor_confidence', 'anchor_note', 'selected_anchor', 'lead_keyword',
  'lead_naics', 'tam_verified', 'evidence',
  // completeness / scope disclosures the tools emit so the host can say what a result does NOT
  // cover (none is commerce or diagnostics): paging cursor, the filters actually applied,
  // publication-lag note, near-term count, office/department anchoring, location-filter
  // accounting and requirement-extraction coverage + completeness
  'page', 'applied_filters', 'lag_note', 'near_term', 'anchor', 'location_filter',
  'extraction_completeness', 'completeness_reasons', 'extraction_coverage',
  // get_keyword_coverage
  'evidence_status', 'naics_identity_status', 'naics_count', 'total_market', 'transaction_count',
  'unique_award_count', 'fiscal_year', 'window_kind', 'window_label', 'question_kind',
]);

/**
 * Documented deny list — every key below is dropped by the allowlist anyway; listing them
 * lets the tests prove the specific internals named by the owner never reach ChatGPT.
 */
export const CHATGPT_META_DENY_DOCUMENTED: readonly string[] = [
  'credits', 'elapsed_ms', 'db_ms', 'requests_fired', 'from_cache', 'billing_outcome',
  'rows_before_collapse', 'history_matches', 'corpus_matches', 'collapsed_count', 'sow_text_used',
  'external_api', 'discovery', 'composition', 'competitor_derivation', 'resolved_id',
  'notice_source', 'model', 'model_name',
];

/** Keys removed at ANY depth: commerce continuations + narration that stays off here. */
const STRIP_EVERYWHERE: ReadonlySet<string> = new Set([
  'continue_url', 'continuation_available', 'attempt_id', 'attemptId', '_ai_hint',
]);

/** Incumbent-match scoring internals (incumbent / prior_awards[] of get_solicitation_incumbent and build_pursuit_dossier). */
const INCUMBENT_SCORING_INTERNALS: readonly string[] = [
  'matchScore', 'distinctiveHits', 'workHits', 'locationHits', 'noticeSector', 'awardSector',
];

/** find_opportunities filters_consumed entries that are ranking internals, not user filters. */
// Kept (user-meaningful): location→…, status=active, timeframe.…, pop_end≥today,
// exclude_past_fy, horizon_disabled. Dropped: plan versions, eligibility/rank/query
// plumbing, retrieval routes and data-quality flags.
function isInternalFilterTag(tag: unknown): boolean {
  return typeof tag === 'string' && /^(canonical_discovery:|eligibility:|rank→|query→|agency→|quality_flag=)|_via=/.test(tag);
}

/** A host rule that steers toward a tool this profile does not expose (or `_next`/artifacts). */
const NON_SUBSET_TOOL_RE = /\b[a-z]+(?:_[a-z]+)+\b/g;
function ruleMentionsForeignTool(rule: string): boolean {
  if (/_next|artifact/i.test(rule)) return true;
  for (const m of rule.match(NON_SUBSET_TOOL_RE) ?? []) {
    // only words that are actual MCP tool names count (snake_case field names like
    // related_market_candidate are not tools)
    if (KNOWN_TOOL_NAMES.has(m) && !isPublicMcpTool(m)) return true;
  }
  return false;
}
// The FULL registry (listMcpTools, 64), not just the public catalog: a rule that steers
// to a hidden tool must be filtered too.
const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set(
  listMcpTools().map((t) => ((t as { function?: { name?: string } }).function?.name) ?? ''),
);

type Json = unknown;
type Obj = Record<string, unknown>;
const isObj = (v: Json): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function projectMeta(meta: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(meta)) {
    if (CHATGPT_META_ALLOW.has(k)) out[k] = deepClean(v);
  }
  return out;
}

/** Generic recursive pass: `_meta` allowlist at every depth + STRIP_EVERYWHERE keys. */
function deepClean(v: Json): Json {
  if (Array.isArray(v)) return v.map(deepClean);
  if (!isObj(v)) return v;
  const out: Obj = {};
  for (const [k, val] of Object.entries(v)) {
    if (STRIP_EVERYWHERE.has(k)) continue;
    out[k] = k === '_meta' && isObj(val) ? projectMeta(val) : deepClean(val);
  }
  return out;
}

/** `_next`: keep the follow-up prompt, drop credits; drop offers for tools not on this surface. */
function projectNext(next: Json): Json {
  if (!Array.isArray(next)) return next;
  return next
    .filter((n) => !(isObj(n) && typeof n.tool === 'string' && !isPublicMcpTool(n.tool)))
    .map((n) => {
      if (!isObj(n)) return n;
      const { credits: _credits, ...rest } = n;
      void _credits;
      return rest;
    });
}

function projectFind(r: Obj): Obj {
  const out: Obj = { ...r };
  if (isObj(out.query_summary)) {
    const { interpreted_as: _ia, ...qs } = out.query_summary;
    void _ia;
    out.query_summary = qs;
  }
  if (isObj(out.market_interpretation)) {
    const { retrieval_plan: _rp, ...mi } = out.market_interpretation;
    void _rp;
    if (isObj(mi.buyer)) {
      const { needles: _n, ...buyer } = mi.buyer;
      void _n;
      mi.buyer = buyer;
    }
    if (isObj(mi.truth)) {
      const { records: _rec, ...truth } = mi.truth;
      void _rec;
      mi.truth = truth;
    }
    out.market_interpretation = mi;
  }
  if (isObj(out.horizons)) {
    const hz: Obj = {};
    for (const [key, h] of Object.entries(out.horizons)) {
      if (!isObj(h)) { hz[key] = h; continue; }
      const { allowed_handoffs: _ah, orders_excluded: _oe, unmapped_count: _uc, ...rest } = h;
      void _ah; void _oe; void _uc;
      if (Array.isArray(rest.filters_consumed)) {
        rest.filters_consumed = rest.filters_consumed.filter((t) => !isInternalFilterTag(t));
      }
      hz[key] = rest;
    }
    out.horizons = hz;
  }
  if (isObj(out.presentation) && Array.isArray(out.presentation.host_rules)) {
    out.presentation = {
      ...out.presentation,
      host_rules: out.presentation.host_rules.filter((rule) => typeof rule === 'string' && !ruleMentionsForeignTool(rule)),
    };
  }
  return out;
}

function stripScoring(v: Json): Json {
  if (!isObj(v)) return v;
  const out: Obj = { ...v };
  for (const k of INCUMBENT_SCORING_INTERNALS) delete out[k];
  return out;
}

/** get_solicitation_documents: drop `_meta.source` (cache / on_demand / none = Mindy's retrieval path). */
function projectDocuments(r: Obj): Obj {
  if (!isObj(r._meta)) return r;
  const { source: _src, ...meta } = r._meta;
  void _src;
  return { ...r, _meta: meta };
}

/**
 * Tier-2 tools emit no `_meta` (get_contractor_profile, find_capable_contractors): derive
 * the two grounding flags from the tool's OWN fields, no inference beyond them.
 */
function deriveTier2Meta(tool: string, r: Obj): Obj | null {
  // The route always attaches an object `_meta` (result contract, ignored parameters) before
  // projection, so "has a _meta" says nothing about grounding: only a boolean `grounded`
  // means the tool made its own claim.
  if (isObj(r._meta) && typeof r._meta.grounded === 'boolean') return null;
  if (tool === 'get_contractor_profile') {
    // found=true ⇒ grounded; lookup_failed ⇒ degraded.
    return { grounded: r.found === true, degraded: r.resolution === 'lookup_failed' };
  }
  if (tool === 'get_balance') {
    // A number is a real read; 'unknown' is a failed read (never coerced to zero).
    return { grounded: typeof r.balance === 'number', degraded: r.balance === 'unknown' };
  }
  if (tool === 'find_capable_contractors') {
    // ok + a positive count ⇒ grounded. ok=false is either a missing code (validation) or the
    // warehouse lookup being throttled (degraded: unavailable, never a market-wide zero).
    const count = typeof r.count === 'number' ? r.count : 0;
    if (r.ok === false && r.error === 'naics_or_psc_required') {
      return { grounded: false, degraded: false, validation_error: 'naics_or_psc_required' };
    }
    return { grounded: r.ok === true && count > 0, degraded: r.ok === false };
  }
  return null;
}

/**
 * get_balance: the balance is the answer, so it is returned plainly. Only the reconnect hint
 * is reworded, because the registry text names API keys, which this surface does not accept.
 */
function projectBalance(r: Obj): Obj {
  if (!('account_hint' in r)) return r;
  return {
    ...r,
    account_hint:
      'If this is not the Mindy account you expected, disconnect and reconnect Mindy in the app\'s settings while signed in to the right Mindy account.',
  };
}

function projectIncumbent(r: Obj): Obj {
  const out: Obj = { ...r };
  if ('incumbent' in out) out.incumbent = stripScoring(out.incumbent);
  if (Array.isArray(out.prior_awards)) out.prior_awards = out.prior_awards.map(stripScoring);
  return out;
}

/**
 * Project a tool result for ChatGPT. Tool-specific trims first (they know the shape),
 * then the generic pass (`_meta` allowlist everywhere, `_next` credits, commerce keys).
 */
export function projectChatgptResult(tool: string, result: Record<string, unknown>): Record<string, unknown> {
  let r: Obj = { ...result };
  if (tool === 'find_opportunities') r = projectFind(r);
  if (tool === 'get_solicitation_incumbent' || tool === 'build_pursuit_dossier') r = projectIncumbent(r);
  if (tool === 'get_solicitation_documents') r = projectDocuments(r);
  if (tool === 'get_balance') r = projectBalance(r);
  const derived = deriveTier2Meta(tool, r);
  if (derived) r._meta = { ...(isObj(r._meta) ? r._meta : {}), ...derived };
  if ('_next' in r) r._next = projectNext(r._next);
  const cleaned = deepClean(r) as Obj;
  // Every tool result keeps an object `_meta` (empty when the tool emits none — e.g.
  // get_contractor_profile), so hosts can always read `_meta.grounded` safely.
  if (!isObj(cleaned._meta)) cleaned._meta = {};
  return cleaned;
}

// ── 5. Neutral refusals ─────────────────────────────────────────────────────

export interface MeteredErrorLike {
  code: string;
  message: string;
  commercial?: { required_credits: number | null; available_credits: number | null } | undefined;
}

/**
 * Map a metered failure onto the ChatGPT tool result.
 *   · refusal codes (credits / plan / limits / billing account) → a NON-error structured
 *     refusal with neutral copy and no commerce fields.
 *   · genuine tool failures → isError with the code + a neutral message (never a link).
 */
export function chatgptToolResultFromMeteredError(
  toolName: string,
  error: MeteredErrorLike,
  numbers: { requiredCredits: number | null; availableCredits: number | null },
): { isError: boolean; content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown> } {
  if (CHATGPT_REFUSAL_CODES.has(error.code)) {
    const refusal: ChatgptRefusal = buildChatgptRefusal({
      code: error.code,
      toolName,
      requiredCredits: error.commercial?.required_credits ?? numbers.requiredCredits,
      availableCredits: error.commercial?.available_credits ?? numbers.availableCredits,
    });
    const structured = { ...refusal } as unknown as Record<string, unknown>;
    return {
      isError: false,
      content: [
        { type: 'text', text: refusal.message },
        { type: 'text', text: JSON.stringify(structured) },
      ],
      structuredContent: structured,
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: `${error.code}: ${error.message}` }],
  };
}
