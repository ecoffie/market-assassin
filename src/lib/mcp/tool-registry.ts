/**
 * Mindy MCP tool registry — the transport-agnostic catalog + dispatcher.
 *
 * Phase 1 Slice 2. The hosted HTTP transport (added with the mcp.getmindy.ai
 * subdomain) calls `listMcpTools()` for tools/list and `runMcpTool()` for
 * tools/call. This layer is deliberately independent of the transport AND of
 * billing:
 *   - It REUSES the already-wired chat toolsets (Tier-1 public data + Tier-2
 *     intelligence) via their `execute(name,args)` interface — zero re-implementation.
 *   - Tier-0 (pipeline/Vault, private PII) is intentionally EXCLUDED from v1
 *     (PRD §6 — its own hardening pass is Phase 2).
 *   - Per-tool credit prices are surfaced as metadata here, but NOTHING is debited
 *     yet. The atomic debit-on-success + get_balance land in Slice 3 (money slice),
 *     which will wrap runMcpTool.
 *
 * Data-first: tools return their raw grounded results. Optional narration/enrichment
 * stays gated by mcpFlags (see src/lib/mcp/flags.ts).
 */
import { getWriteClient } from '@/lib/supabase/server-clients';
import { annotateResultContract } from '@/lib/mcp/result-contract';
import { annotateLag } from '@/lib/mcp/lag-note';
import { parseStageGroup } from '@/lib/opportunities/acquisition-stage';
import { makeTier1Tools, TIER1_TOOL_DEFS, TIER1_TOOL_NAMES, type Tier1Db } from '@/lib/chat/tier1-tools';
import { makeTier2Tools, TIER2_TOOL_DEFS, TIER2_TOOL_NAMES } from '@/lib/chat/tier2-tools';
import { getWinningPlaybook } from '@/mcp/tools/winning-playbook';
import { getPricingIntel } from '@/mcp/tools/pricing-intel';
import { getIncumbentFinancials } from '@/mcp/tools/incumbent-financials';
import { getRegulatoryDemand } from '@/mcp/tools/regulatory-demand';
import { getAwardDetail } from '@/mcp/tools/award-detail';
import { findPredecessor } from '@/mcp/tools/predecessor-award';
import { getSolicitationIncumbent } from '@/mcp/tools/solicitation-incumbent';
import { lookupSamEntity } from '@/mcp/tools/sam-entity';
import { searchContractors } from '@/mcp/tools/search-contractors';
import { getAgencyIntel } from '@/mcp/tools/agency-intel';
import { getLegislationStatus } from '@/mcp/tools/legislation-status';
import { grantsSearch } from '@/mcp/tools/grants';
import { govconJobsSearch } from '@/mcp/tools/govcon-jobs';
import { agencyForecasts } from '@/mcp/tools/forecasts';
import { sbirSearch } from '@/mcp/tools/sbir';
import { expiringContracts } from '@/mcp/tools/expiring-contracts';
import { findOpportunitiesTool } from '@/mcp/tools/find-opportunities';
import { lookupSolicitationTool } from '@/mcp/tools/lookup-solicitation';
import { currentAcquisitionIntelligenceTool } from '@/mcp/tools/current-acquisition-intelligence';
import { matchCompanyToPathwaysTool } from '@/mcp/tools/match-company-to-pathways';
import { understandCustomerTool } from '@/mcp/tools/understand-customer';
import { getKeywordCoverage } from '@/mcp/tools/keyword-coverage';
import { idvContracts } from '@/mcp/tools/idv-contracts';
import { searchPastContracts } from '@/mcp/tools/past-contracts';
import { getAnnualObligations } from '@/mcp/tools/annual-obligations';
import { naicsSpendingByYear } from '@/mcp/tools/naics-spending-by-year';
import { generateMarketReport } from '@/mcp/tools/market-report';
import { capabilityMarketMatch } from '@/mcp/tools/capability-market-match';
import { buildPursuitDossier } from '@/mcp/tools/pursuit-dossier';
import { oneClickProposal } from '@/mcp/tools/one-click-proposal';
import { getProposalJobTool } from '@/mcp/tools/proposal-job';
import { verifyMScale } from '@/mcp/tools/verify-m-scale';
import { addContactsToCrm } from '@/mcp/tools/crm-contacts';
import {
  scheduleMarketSearch,
  listMarketSchedules,
  updateMarketSchedule,
  deleteMarketSchedule,
} from '@/mcp/tools/schedule-market-search';
import { SCHEDULE_MARKET_SEARCH_DESCRIPTION } from '@/lib/mcp/schedule-discovery';
import type { CrmContactInput } from '@/lib/ghl/contacts';
import { contractorAwardHistory } from '@/mcp/tools/contractor-award-history';
import { assessMarketDepth } from '@/mcp/tools/market-depth';
import { solicitationDocuments } from '@/mcp/tools/solicitation-documents';
import { searchFederalEvents } from '@/mcp/tools/federal-events';
import { scanProposalCompliance } from '@/mcp/tools/scan-compliance';
import { evaluateBidDecisionTool } from '@/mcp/tools/bid-decision';
import { lookupFederalOsbp } from '@/mcp/tools/federal-osbp';
import { searchAgencyOppsByOffice } from '@/mcp/tools/agency-opps-by-office';
import { getSbloContact } from '@/mcp/tools/sblo-contact';
import { searchFederalContacts } from '@/mcp/tools/federal-contacts';
import { searchPodcastLessons } from '@/mcp/tools/podcast-lessons';
import { getAgencyBudgetTrends } from '@/mcp/tools/agency-budget-trends';
import { deriveCompanyKeywords } from '@/mcp/tools/company-keywords';
import { getAgencySpendingDetailTool } from '@/mcp/tools/agency-spending-detail';
import { extractComplianceMatrix } from '@/mcp/tools/compliance-matrix';
import { buildProposalStructureTool, type ProposalStructureInputReq } from '@/mcp/tools/proposal-structure';
import { refereeProposalCompliance, type RefereeInputReq } from '@/mcp/tools/referee-compliance';
import { matchRecompeteSowTool } from '@/mcp/tools/recompete-sow';
import { extractStatementOfWork } from '@/mcp/tools/statement-of-work';
import { getFederalEventSeries } from '@/mcp/tools/event-series';
import { getSbaGoalingShare } from '@/mcp/tools/sba-goaling';
import { getBuyingOffices } from '@/mcp/tools/buying-offices';
import { getDistrictProfileTool } from '@/mcp/tools/district-profile';
import { getVehicleSpendMix } from '@/mcp/tools/vehicle-spend-mix';
import { draftProposal, draftProposalSection } from '@/mcp/tools/draft-proposal';
import { exportProposal } from '@/mcp/tools/export-proposal';
import { creditAccountFor } from '@/lib/mcp/credit-account';
import { getCompanyProfile, savePastPerformance } from '@/mcp/tools/company-profile';
import { tierFor } from '@/lib/mcp/entitlements';

export interface McpToolContext {
  /** The verified key owner — used for user-bound tools + (Slice 3) the debit. */
  userEmail: string;
  /**
   * Whose Vault grounds a draft, when that is not the caller's own. Set only by Ask Mindy
   * for a coach acting in an authorized client workspace (src/lib/chat/chat-acting-scope.ts).
   * MCP transports never set it, so hosted MCP behaviour is unchanged.
   */
  vaultEmail?: string;
  /**
   * Ask Mindy research mode (Eric, 2026-11-25: "we have sam cache no need to make live calls"): tools that would reach
   * live SAM serve Mindy's SAM cache instead, and say so in _meta. MCP transports never set it, so hosted MCP
   * behaviour is unchanged. Wired: lookup_sam_entity, find_opportunities (company anchor), get_solicitation_incumbent,
   * get_solicitation_documents.
   */
  samCacheOnly?: boolean;
}

/**
 * Per-tool credit price — VALUE-BASED ladder (locked 2026-07-20 with Eric + Branden).
 * Debited on success; exposed as `_credits` so clients/docs show the price. Priced by the
 * LEVERAGE each call gives a pursuit, not by infra cost. Floor lifted 1 → 5. Tiers:
 *   5   scan (search/lookup)          10  profile (competitor/market reads + no-AI utils)
 *   15  edge-light (single-op edge)   20  edge (intel that moves a specific bid)
 *   40  multi-agent (draft_proposal — parallel section writers)
 *   100 combination (generate_market_report — chains 6 tools into a client-ready report)
 *   0   free meta (get_balance)
 * The 100 tier grows as we ship more combination workflows (pursuit dossier, one-click
 * proposal, recompete attack list, competitor war room). Supersedes the old cost-based
 * model (measured BigQuery scan cost × markup, PRD §9 R1).
 */
export const TOOL_CREDITS: Readonly<Record<string, number>> = {
  // 5 — Scan: search & lookup (top-of-funnel retrieval)
  search_sam_opportunities: 5,
  lookup_solicitation: 5,
  search_agency_opps_by_office: 5,
  get_agency_forecasts: 5,
  get_expiring_contracts: 5,
  // 10 — Unified Opportunity Map FIND (Open + Coming back + Coming soon). One composed debit.
  find_opportunities: 10,
  // 8 — CURRENT INTELLIGENCE: what changed + what to do differently (LIVE compose, journey slot after FIND).
  get_current_acquisition_intelligence: 8,
  // 8 — PATHWAY FIT: two-sided match of CAI doors to company public record.
  match_company_to_pathways: 8,
  search_grants: 5,
  // 5 — USAJobs read (cached 6h): federal contracting openings + which offices are adding buyers.
  search_govcon_jobs: 5,
  search_sbir: 5,
  search_idv_contracts: 5,
  search_past_contracts: 5,
  get_keyword_coverage: 5,
  get_market_vocabulary: 5,
  get_regulatory_demand: 5,
  // 5 — owned-corpus legislation status read (3 PostgREST reads, ~0.3 s, no external call).
  get_legislation_status: 5,
  get_agency_budget_trends: 5,
  get_federal_event_series: 5,
  search_federal_events: 5,
  search_podcast_lessons: 5,
  lookup_federal_osbp: 5,
  lookup_sam_entity: 5,
  get_pricing_intel: 5,
  derive_company_keywords: 5,
  evaluate_bid_decision: 5,
  get_agency_intel: 5,
  understand_customer: 5,
  // 10 — Profile: synthesized read on a competitor / market / agency + no-AI proposal utilities
  search_contractors: 10,
  get_contractor_profile: 10,
  get_contractor_award_history: 10,
  get_recipient_annual_obligations: 10,
  get_incumbent_financials: 10,
  assess_market_depth: 10,
  get_agency_spending_detail: 10,
  get_sba_goaling_share: 10,
  get_naics_spending_by_year: 5,
  // Ask Mindy only (hidden from public MCP). Same tier as the other BigQuery profile reads.
  get_buying_offices: 10,
  get_district_contracting_profile: 10,
  get_vehicle_spend_mix: 10,
  get_award_detail: 10,
  add_contacts_to_crm: 10,
  schedule_market_search: 0,
  update_market_schedule: 0,
  delete_market_schedule: 0,
  list_market_schedules: 0,
  // Free: reading/filling the caller's OWN company record (Vault) — it makes every draft tool better.
  get_company_profile: 0,
  save_past_performance: 0,
  export_proposal: 10,
  build_proposal_structure: 10,
  scan_proposal_compliance: 10,
  get_solicitation_documents: 10,
  // 15 — Edge-light: lighter single-op edge tools
  search_federal_contacts: 15,
  extract_statement_of_work: 15,
  referee_proposal_compliance: 15,
  // 20 — Edge: the intel that moves a specific bid
  get_solicitation_incumbent: 20,
  find_predecessor_award: 20,
  match_recompete_sow: 20,
  get_sblo_contact: 20,
  extract_compliance_matrix: 20,
  find_capable_contractors: 20,
  draft_proposal_section: 20,
  get_winning_playbook: 20,
  // 40 — Multi-agent: parallel per-section proposal writers
  draft_proposal: 40,
  // 50 — Combination, no LLM: composes data we already hold into a deliverable.
  //
  // capability_market_match was priced 100 with the other Combination tools, by CATEGORY
  // rather than by cost or by its role in a session. Two measurements (2026-09-08) say that
  // was wrong on both counts:
  //   • It makes ZERO callLLM calls — it composes existing data, so it carries none of the
  //     per-run inference cost that justifies the 100 band for its former neighbours.
  //   • It is a natural FIRST action ("where do I actually fit?"), and at 100 it consumed
  //     100% of the signup grant in one call: 8 of 8 users who opened with it were zeroed
  //     on action #1 and 7 of those 8 never returned, against a 4.5% (4/89) one-and-done
  //     baseline for every other first tool.
  // 50 keeps it a premium deliverable while leaving a new user half their grant to keep
  // exploring. This is a price correction for THIS tool on THIS evidence — the other
  // Combination tools genuinely run LLM chains and are deliberately unchanged.
  capability_market_match: 50,
  // 100 — Combination: chains multiple tools into one client-ready deliverable
  generate_market_report: 100,
  build_pursuit_dossier: 100,
  // 200 — full pipeline: chains several LLM-heavy tools end to end into a submittable .docx
  one_click_proposal: 200,
  get_proposal_job: 0,
  // Free meta / QA tools (never charge to prove your own numbers)
  get_balance: 0,
  verify_m_scale: 0,
};

/**
 * Proprietary tools whose RESULTS are the un-copyable moat — they return curated /
 * teaching content (corpus passages, extracted lessons, curated contact rows), NOT a
 * public-API passthrough. These are the ONLY tools the extraction guard protects
 * (Layers A+B, `src/lib/mcp/extraction-guard.ts`); the public-data wrappers wrap free
 * APIs and are deliberately left ungated (nothing to steal + gating kills day-one
 * utility). Curated-but-public-source tools (search_federal_contacts / get_agency_intel)
 * are intentionally NOT here — their underlying data is public SAM/curated intel.
 */
export const PROPRIETARY_TOOLS: ReadonlySet<string> = new Set([
  'get_winning_playbook', // the teaching corpus — the crown jewel
  'search_podcast_lessons', // extracted key_lessons from the proprietary podcast corpus
  'get_sblo_contact', // curated 200-prime SBLO teaming roster
  'lookup_federal_osbp', // curated DoD command / OSBP directory
]);

/** True if `name` is a proprietary tool the extraction guard should protect. */
export function isProprietaryTool(name: string): boolean {
  return PROPRIETARY_TOOLS.has(name);
}

/** Free meta-tool: report the caller's live credit balance. */
const GET_BALANCE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_balance',
    description:
      'Return the caller\'s current Mindy MCP credit balance and the signed-in Mindy account (email) ' +
      'the connector is using. Free (0 credits).',
    parameters: { type: 'object', properties: {} },
  },
};

/**
 * OpenAI-style def for the playbook tool (mirrors src/mcp/server.ts's zod schema).
 *
 * PRO-GATED (`TOOL_TIER.get_winning_playbook = 'pro'`) + extraction-guarded — the only
 * tool on the surface that is. Removed 2026-07-29, restored 2026-08-06 with the Pro
 * entitlement check corrected; see the HISTORY note in entitlements.ts before touching.
 */
const PLAYBOOK_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_winning_playbook',
    description:
      "GovCon Giants' proprietary coaching on HOW TO WIN a federal contracting scenario, " +
      'from 8 years of course/proposal/podcast content. Teaching intelligence, not a public ' +
      'data lookup. Optionally pass NAICS for a matched real contractor win story. ' +
      'Mindy Pro only — a non-Pro caller gets a clean `requires_pro` message and is NOT charged.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'The scenario in plain language.' },
        naics_codes: { type: 'array', items: { type: 'string' }, description: 'Optional NAICS (4-6 digit).' },
        limit: { type: 'number', description: 'Max guidance passages (default 6).' },
      },
      required: ['topic'],
    },
  },
};

/** OpenAI-style def for the GSA CALC pricing-intel tool (mirrors src/mcp/server.ts zod schema). */
const PRICING_INTEL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_pricing_intel',
    description:
      'Price-to-win labor-rate intelligence from the GSA CALC+ API (~240K awarded labor categories, ' +
      'daily refresh). Pass a NAICS code OR a labor-category keyword to get the market median, ' +
      'aggressive/competitive/premium price-to-win rates, small-vs-large gap, top labor categories, ' +
      'and top competing vendors. Returns grounded=false when CALC has no rates — do not invent rates. ' +
      'Rates are GSA Schedule ceiling rates (not commercial). rate_summary gives every rate with its population and n: ' +
      'aggressive (25th pct) <= competitive (= market median, 50th pct) <= premium (75th pct), all over ONE population; ' +
      'per_title_medians are single-title subsets, not the market median. Quote rate_summary.statement to state all three.',
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code, e.g. "541512". Mutually exclusive with keyword.' },
        keyword: { type: 'string', description: 'Labor-category keyword(s), e.g. "Software Engineer". Mutually exclusive with naics.' },
      },
    },
  },
};

/** OpenAI-style def for the SEC EDGAR incumbent-financials tool. */
const INCUMBENT_FINANCIALS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_incumbent_financials',
    description:
      'Turn an incumbent company NAME into a competitive financial read via SEC EDGAR (revenue, net ' +
      'income, gross margin, public float, employees, latest 10-K). Public filers only — returns ' +
      'grounded=false for private contractors (do not invent figures). EDGAR does not break out ' +
      'government-vs-commercial revenue; pair with get_contractor_profile for federal award totals.',
    parameters: {
      type: 'object',
      properties: {
        company_name: { type: 'string', description: 'Company name, e.g. "Leidos".' },
        as_of_year: { type: 'number', description: 'Optional fiscal year to surface first.' },
      },
      required: ['company_name'],
    },
  },
};

/** OpenAI-style def for the legislation status tool (stored NDAA corpus, status + metadata only). */
export const LEGISLATION_STATUS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_legislation_status',
    description:
      'Status of federal LEGISLATION from Mindy\'s stored Congress record. Use for NDAA / National Defense ' +
      'Authorization Act, Congress bill status, House bills (H.R.), Senate bills (S.), committee reports and ' +
      'public law (PL) questions — e.g. "What is the status of the FY2027 NDAA?", "Has it become law?", ' +
      '"Show me H.R. 8800", "PL 119-60". Returns each bill with its versions, stage (introduced / reported / ' +
      'passed House / passed Senate / enrolled / public law), law status, dates, the latest STORED action and ' +
      'congress.gov links; House and Senate bills are never merged. Only a public-law record is law. Covers ' +
      'NDAA-titled bills in the current Congress; other bills and appropriations are not tracked. Holds status, ' +
      'NOT bill text — it cannot say what a bill contains, requires or directs. Not for agency priorities (use ' +
      'get_agency_intel), Federal Register regulations (use get_regulatory_demand) or selling/finding work (use ' +
      'find_opportunities). Credits: 5.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'The user\'s words or an identifier: "FY2027 NDAA", "H.R. 8800", "S 4784", "PL 119-60", "S. Rept. 119-127".',
        },
      },
      required: ['query'],
    },
  },
};

/** OpenAI-style def for the Federal Register regulatory-demand tool. */
const REGULATORY_DEMAND_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_regulatory_demand',
    description:
      'Leading "demand before SAM" indicator: recent Federal Register rules/notices for a topic or ' +
      'agency. A proposed/final rule can precede agency solicitations by months. Federal ' +
      'Register does NOT tag items to NAICS — any NAICS mapping is inference, not data. Pass at least ' +
      'one of query/agency. Federal Register regulation only (rules, proposed rules, notices) — NOT ' +
      'congressional bills, NDAA status or public-law status: use get_legislation_status for those.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword / CFR topic, e.g. "cybersecurity".' },
        agency: { type: 'string', description: 'Agency slug or name, e.g. "defense".' },
        document_type: { type: 'string', enum: ['RULE', 'PROPOSED_RULE', 'NOTICE'], description: 'Filter to a document type.' },
        days_back: { type: 'number', description: 'Look-back window in days (default 90, max 365).' },
        limit: { type: 'number', description: 'Max items (default 15, max 50).' },
      },
    },
  },
};

/** OpenAI-style def for the USASpending award-detail tool. */
const AWARD_DETAIL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_award_detail',
    description:
      'Full USASpending detail for one federal award: obligated→ceiling (the real prize size), the ' +
      'parent IDV/vehicle you must hold to compete, period of performance (recompete timing), recipient, ' +
      'NAICS/PSC, funding account. Pass a contract number (PIID) OR a generated_internal_id. When another Mindy result ' +
      'already gives the full id (contract_id from get_expiring_contracts), pass it as id: exact, and no number search. ' +
      'If live USASpending does not answer, the award may come from Mindy\'s weekly warehouse: _meta.data_source says so and ' +
      '_meta.not_available lists what is unknown there (offers, competition, ceiling). Do NOT pass a ' +
      'SAM solicitation/RFQ number — use get_solicitation_incumbent for those. Returns grounded=false when ' +
      'no award matches — do not invent figures. ' +
      'USE THIS for "is this contract/order still active?" and "when does it end?": returns status ' +
      '(active | expired | not_started | unknown, computed against today from the period-of-performance end), ' +
      'days_until_end, and, when expired or ending within 180 days, a successor probe (likely follow-on awards ' +
      'from the same awarding office PIID prefix with the same NAICS or PSC starting near the old end date, each ' +
      'with its evidence; or state none_found with exactly what was checked). If you only have a description ' +
      '("the Navy ID card order in Millington"), first find the PIID with search_past_contracts (keyword + agency, ' +
      'e.g. keyword "identification card"), then call this. ' +
      'parent_award: when the award is an order under a vehicle, compact parent-vehicle context (PIID, recipient, ' +
      'NAICS/PSC, description, period), or status "unknown" if the parent could not be fetched; null for standalone contracts. ' +
      'record_checks: Mindy compares record fields against each other (NAICS/PSC vs the work described, place of performance ' +
      'vs the site named, placeholder recipients, filler offer counts) and lists issues as recorded vs likely, plus the ' +
      'fields passed through unverified. No automated conflict does not show the codes, place, or dates are right for the work ' +
      'described; USAspending records contain errors — report an issue and never repeat an unverified value as confirmed. ' +
      'When award is null but announced_award is present, the award exists (announced by DoD; not yet in the federal award ' +
      'record): present announced_award as the award (contractor(s), announced_amount_usd, announcement_date, buying command, ' +
      'description). Its amount is the value announced on the award date (often a maximum or ceiling), not money obligated. ' +
      'A multiple_award row\'s shared_ceiling_usd is one ceiling shared by every listed contractor, never one firm\'s amount. ' +
      'When parse_status is "partial", state which fields are not stated rather than asserting them as fact. ' +
      'When award is present and it is a Defense award, dod_announcement shows the matching DoD contract announcement beside ' +
      'the record: per field (description, work location, completion date, every firm on a multiple award) the record\'s ' +
      'value first, the announcement\'s beside it with its source ("from DoD announcement, <date>"); a field the record ' +
      'leaves empty is filled from the announcement and labelled. Never replace a record value; never take an amount from it. ' +
      'If dod_announcement.shared or announced_awards_sharing_number lists more than one announcement, the contract number is ' +
      'shared by different announced awards: show all, pick none. ' +
      'An announced award may carry corrections (DoD CORRECTION notices, verbatim with their date): state them; a corrected ' +
      'contract number is the one shown. ' +
      'related_announced_actions are orders or modifications referencing that contract: each amount is that action\'s value, ' +
      'never the award\'s; never present them as the parent award. ' +
      'When one contract number names several awards (task-order PIIDs are reused under different vehicles), award is null and ' +
      'candidates lists them (recipient, parentPiid, agency, dates, generatedId): never present one candidate as the award; ask which ' +
      'one is meant, or call again with parent_piid, recipient, recipient_uei or agency, or the chosen generatedId as id.',
    parameters: {
      type: 'object',
      properties: {
        piid: { type: 'string', description: 'Contract number (PIID), e.g. "140F0822D0024".' },
        id: { type: 'string', description: 'USASpending generated_internal_id, if already known (skips the resolve).' },
        parent_piid: { type: 'string', description: 'Parent vehicle PIID, to pick one award when the contract number is shared.' },
        agency: { type: 'string', description: 'Awarding agency or sub-agency (name or acronym), to narrow a shared contract number.' },
        recipient: { type: 'string', description: 'Recipient (vendor) name, to narrow a shared contract number.' },
        recipient_uei: { type: 'string', description: 'Recipient UEI, to narrow a shared contract number exactly.' },
      },
    },
  },
};

/** OpenAI-style def for the incumbent/predecessor-award inference tool. */
const PREDECESSOR_AWARD_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'find_predecessor_award',
    description:
      'The LIKELY incumbent contract behind an open opportunity, inferred as the largest recent award ' +
      'matching the NAICS + agency (+ title). Returns full award detail (incumbent, ceiling, expiry, ' +
      'parent vehicle) plus a match-confidence. Best-match inference, NOT a certified link — present as ' +
      '"likely". Returns grounded=false when no good match exists. Prefer get_solicitation_incumbent when ' +
      'the user only has a solicitation NUMBER (RFQ/sol#) — that tool resolves the notice first.',
    parameters: {
      type: 'object',
      properties: {
        naics_code: { type: 'string', description: 'The opportunity NAICS (4-6 digit).' },
        agency_name: { type: 'string', description: 'Buying agency, e.g. "Department of Defense". Sharpens the match.' },
        title: { type: 'string', description: 'Opportunity title — raises match confidence when present.' },
      },
    },
  },
};

/** Sol # / notice UUID → stored notice (latest version) + likely prior award (Chat "who held this?" path). */
const SOLICITATION_INCUMBENT_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_solicitation_incumbent',
    description:
      'PRIMARY tool when the user pastes a SAM solicitation number (e.g. 140L6226Q0013) or notice UUID ' +
      'and asks who won the prior work, what it cost, or "was this awarded before." Resolves the stored ' +
      'solicitation on SAM (latest version; status derived from active + deadline — never assumed open), ' +
      'then finds the LIKELY prior award on USASpending (recipient, PIID, ceiling, expiry). Do NOT call ' +
      'get_award_detail with an RFQ/solicitation number — those are not award PIIDs. ' +
      'grounded_notice=false = sol# not found; grounded_incumbent=false = notice found but no clear prior award.',
    parameters: {
      type: 'object',
      properties: {
        solicitation_number: {
          type: 'string',
          description: 'SAM solicitation number, e.g. "140L6226Q0013".',
        },
        notice_id: {
          type: 'string',
          description: 'Optional SAM notice UUID (32-char hex) if that is what the user pasted.',
        },
      },
      required: [],
    },
  },
};

/** OpenAI-style def for the SAM entity lookup tool. */
const SAM_ENTITY_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'lookup_sam_entity',
    description:
      'Live SAM.gov registration for a contractor: UEI/CAGE, legal name, registration status, NAICS, ' +
      'certifications (8(a), HUBZone, …), location, AND the company\'s registered points of contact ' +
      '(government-business / electronic-business / past-performance POC NAMES). The "is this vendor real, ' +
      'registered, set-aside eligible, and who is registered on their SAM profile?" check. Pass a UEI for an ' +
      'exact entity, or a company name to search (the top match is auto-enriched with its POC block). ' +
      'IMPORTANT: SAM redacts POC email/phone on the public API — you get POC NAMES only, never invent an ' +
      'email/phone. Set-aside eligibility depends on the CURRENT status shown, not past awards.',
    parameters: {
      type: 'object',
      properties: {
        uei: { type: 'string', description: '12-char SAM UEI for an exact lookup.' },
        name: { type: 'string', description: 'Company legal name to search (when no UEI given).' },
        state: { type: 'string', description: 'Optional 2-letter state filter for name search.' },
        limit: { type: 'number', description: 'Max name-search matches (default 10, max 25).' },
      },
    },
  },
};

const SEARCH_CONTRACTORS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_contractors',
    description:
      'The competitive landscape for a market: top federal contractors by total obligated dollars for a ' +
      'keyword / NAICS / state, with award count and how many distinct agencies each sells to (a capture ' +
      'signal — broad seller vs. single-buyer dependent). The "size up the competition / find teaming ' +
      'partners" lookup. Dollars are cumulative historical USASpending obligations, not a bid list. Returns ' +
      'grounded=false when nothing matches — broaden the NAICS prefix or drop the state; do not invent firms.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Free-text company-name match, e.g. "Booz".' },
        naics: { type: 'string', description: 'NAICS code(s), comma/space separated; 2-6 digit prefixes allowed, e.g. "541512".' },
        state: { type: 'string', description: 'Optional 2-letter state filter, e.g. "VA".' },
        sort_by: { type: 'string', enum: ['total_obligated', 'award_count', 'recipient_name'], description: 'Ranking (default total_obligated).' },
        limit: { type: 'number', description: 'Max rows (default 50, max 100). Cached index — a larger set has no per-call cost.' },
      },
    },
  },
};

const AGENCY_INTEL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_agency_intel',
    description:
      'Target-research read on a federal agency: resolves it by name / abbreviation / CGAC code, then returns ' +
      'identity + hierarchy, pain points, and priorities. An agency keeps its fixed-file budget and priorities ' +
      'until that agency has live rows (priorityBasis and budget year labels say which). Pass program_keyword to list agencies whose ' +
      'live federal-account obligations for that word are growing or surging; an empty budget_programs table is ' +
      'unavailable, not zero. Also (when available) live USASpending ' +
      'obligations for the fiscal year with top NAICS. The "size up a buyer before I pursue them" lookup. Pain ' +
      'points are only cited GAO / Inspector General findings (report number, date, link); unsourced claims are withheld and counted. Also returns `legislation`: the NDAA record Mindy ' +
      'holds for the department — each bill and version with its stage and law status (enacted law vs House/' +
      'Senate activity vs committee report) and a congress.gov link. Bill text is not held, so it cannot say ' +
      'what a version requires. Returns grounded=false when no agency matches — try the full name or a CGAC ' +
      'code; do not guess an agency. The legislation section is agency-scoped context — for bill or NDAA ' +
      'status not tied to an agency, use get_legislation_status.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Agency name, abbreviation, or CGAC code, e.g. "VA", "Department of Defense", or "069". Omit only when program_keyword asks which agencies have growing federal-account obligations for that word.' },
        fiscal_year: { type: 'number', description: 'Optional fiscal year for spending (defaults to current federal FY).' },
        program_keyword: { type: 'string', description: 'Optional. USASpending federal-account obligations whose name matches and whose stored trend is growing or surging, e.g. "cybersecurity". These are obligations, not agency budgetary resources. Empty live table is unavailable, not zero agencies. The fixed file is not a program-activity source.' },
      },
      required: [],
    },
  },
};

const GRANTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_grants',
    description:
      'Federal GRANT opportunities from Grants.gov (assistance funding — a different lane than ' +
      'SAM.gov contracts). Search by keyword / agency / funding category. Returns title, agency, close date, ' +
      'award ceiling, CFDA, link. Grants are assistance (a different application path than contracts). ' +
      'grounded=false when nothing matches — broaden the keyword; do not invent grants.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Search term, e.g. "broadband" or "veteran health".' },
        agency: { type: 'string', description: 'Top-level agency code, e.g. "DOD" / "HHS" (client-side prefix filter).' },
        category: { type: 'string', description: 'Grants.gov funding category code, e.g. "HL" (health), "ST" (science).' },
        status: { type: 'string', enum: ['posted', 'forecasted', 'closed', 'archived'], description: 'Opportunity status. Omit to search posted AND forecasted (forecasted = a planned program, not yet open).' },
        limit: { type: 'number', description: 'Max results (default 25, max 100).' },
      },
    },
  },
};

const GOVCON_JOBS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_govcon_jobs',
    description:
      'Federal CONTRACTING job openings from USAJobs (default occupational series 1102 Contracting: contract ' +
      'specialists, contracting officers, procurement analysts) posted in the last N days. Filter by keyword, ' +
      'agency, state, clearance, remote. Returns title, agency, location, pay, clearance, posted/closing dates, ' +
      'apply link, plus agencies_hiring (offices adding buyers usually plan to buy more). Federal jobs only, ' +
      'not private-sector contractor jobs. grounded=false when nothing matches; degraded=true when USAJobs ' +
      'could not be reached (never read that as "nobody is hiring").',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Word in the title or summary, e.g. "contracting officer" or "construction".' },
        agency: { type: 'string', description: 'Agency or department name contains, e.g. "Air Force", "Veterans".' },
        state: { type: 'string', description: 'State name or 2-letter code, e.g. "VA" or "Virginia".' },
        clearance: { type: 'string', enum: ['required', 'none-stated'], description: 'Only jobs that list a clearance, or only jobs that list none.' },
        remote_only: { type: 'boolean', description: 'Only remote-eligible jobs.' },
        days: { type: 'number', description: 'Posted within the last N days (default 30, max 60).' },
        series: { type: 'string', description: 'OPM occupational series (default "1102" Contracting; e.g. "1101" Business).' },
        limit: { type: 'number', description: 'Max jobs returned (default 25, max 100).' },
      },
    },
  },
};

const FORECASTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_agency_forecasts',
    description:
      'Upcoming federal procurement FORECASTS — planned buys, often months before a solicitation posts (the ' +
      '"get in early" signal, ~33,000 records across 21 agencies and 388 buying offices). Filter by NAICS / ' +
      'agency / state / set-aside / ' +
      'fiscal year / keyword. Returns title, agency, NAICS, fiscal year+quarter, estimated value, set-aside, ' +
      'incumbent. A forecast is a PLAN, not a posted opportunity — dates slip and some cancel. grounded=false ' +
      'when nothing matches (may be a coverage gap, not absence of demand). ' +
      'LOCATION CAVEAT: many forecasts carry NO place of performance — the agency said "TBD" or ' +
      '"vendor\'s facility", withheld it, or published no location field at all. A state filter therefore ' +
      'CANNOT see them, and a state-filtered result is a subset, never the whole market. Say so rather than ' +
      'implying the state has no upcoming work.',
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code(s), comma-separated; ≤4 digits = prefix.' },
        agency: { type: 'string', description: 'Agency identity — abbreviation, full name, or alias ("DoD", "Department of the Navy", "Army Corps of Engineers"). Resolved to exact source agencies, so a parent rolls up to the components we hold (DoD -> Navy/ONR/NRL/USACE; Army is represented through USACE only). SUBAGENCIES are also resolvable and return ONLY their own rows, never the parent\u2019s: USCG, CBP, FEMA, TSA, USSS, ICE, USCIS (DHS) · CMS, NIH, FDA, CDC, IHS (HHS) · IRS, BEP, Fiscal Service, FinCEN, TTB (Treasury) · Fish and Wildlife Service, National Park Service, Bureau of Reclamation, BLM (DOI) · Forest Service, Agricultural Marketing Service (USDA) · Federal Acquisition Service, Public Buildings Service (GSA) · NAVFAC, NAVAIR, NAVSEA (Navy, matched on buying-office code — partial coverage, some offices are unmapped) · BOP, FBI, DEA, USMS, ATF, OBDs, FPI/UNICOR, OJP (DOJ) · FHWA, MARAD, FAA (DOT) · OASAM (DOL). National Park Service holds only 14 forecast rows; treat it as thin, not comprehensive. A known agency we hold no forecasts for returns an honest empty result rather than a loose text match.' },
        state: { type: 'string', description: 'Place-of-performance state (full name matches best).' },
        set_aside: { type: 'string', description: 'Set-aside type, e.g. "8(a)", "SDVOSB".' },
        fiscal_year: { type: 'string', description: 'Fiscal year, "FY2026" or "2026".' },
        keyword: { type: 'string', description: 'Free-text over title + description.' },
        limit: { type: 'number', description: 'Max results (default 25, max 200).' },
      },
    },
  },
};

const SBIR_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_sbir',
    description:
      'SBIR/STTR small-business R&D opportunities from NIH RePORTER (awarded projects — competitive intel on ' +
      'who won what) + a multisite aggregate of open notices. source="nih" = awarded NIH projects; ' +
      'source="multisite"/"all" = open notices. Filter by keyword / agency / phase. Returns title, agency, ' +
      'phase, amount, organization, dates. grounded=false when nothing matches — try source="all".',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Search term, e.g. "machine learning" or "vaccine".' },
        agency: { type: 'string', description: 'NIH institute (NCI, NIAID, …) or broad agency (NSF, DOD, …).' },
        phase: { type: 'string', enum: ['1', '2', 'all'], description: 'SBIR/STTR phase (default all).' },
        source: { type: 'string', enum: ['nih', 'dod', 'multisite', 'all'], description: 'Data source: nih=awarded NIH projects; dod=open DoD SBIR/STTR topics; multisite=open notices; all.' },
        limit: { type: 'number', description: 'Max results (default 25, max 50).' },
      },
    },
  },
};

const FIND_OPPORTUNITIES_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'find_opportunities',
    description:
      'PRIMARY market FIND — the Opportunity Map mental model. Finds work across THREE horizons in one call: ' +
      'OPEN NOW (live SAM solicitations), COMING BACK (contracts likely to recompete), COMING SOON (agency ' +
      'forecasts / planned demand). Use this when the user says "find opportunities", "what\'s available", ' +
      '"cybersecurity in Florida", or any market hunt — they should NOT need to know SAM / recompete / ' +
      'forecast vocabulary. Accepts plain-English query + optional location / agency / timeframe / set-aside. ' +
      'Each horizon reports independently (grounded | empty | unavailable) — an empty Open result is NOT a ' +
      'market-wide zero if Coming back or Coming soon hit. Does NOT invent a solicitation for recompetes or ' +
      'forecasts. Watch/email coverage today is Open + Coming soon only (Coming back not emailed yet). ' +
      'First-turn: ONE call using the user\'s words, then present presentation.host_rules — do not parallel-variant or requery before showing the result. ' +
      'For SAM-only / Open-only advanced search use search_sam_opportunities. Credits: 10 (one compose).',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Plain-English description of what to find (what they sell / keyword), e.g. "cybersecurity", "commercial cleaning".',
        },
        location: {
          type: 'string',
          description: 'Optional geography — state name or 2-letter code ("Florida" / "FL"). Semantics differ by horizon (documented in result).',
        },
        agency: {
          type: 'string',
          description: 'Optional buying agency / customer ("Navy", "VA", "Department of Defense").',
        },
        set_aside: {
          type: 'string',
          description: 'Optional set-aside program ("8(a)", "SDVOSB", "WOSB", …).',
        },
        timeframe: {
          type: 'object',
          description: 'Optional timing knobs per horizon.',
          properties: {
            open_closing_days: { type: 'number', description: 'Open now: only notices closing within N days.' },
            recompete_months: { type: 'number', description: 'Coming back: expiration window in months (default 18).' },
            forecast_include_past: { type: 'boolean', description: 'Coming soon: include past fiscal years (default false).' },
          },
        },
        horizons: {
          type: 'object',
          description: 'Optional horizon toggles (default all true).',
          properties: {
            open_now: { type: 'boolean' },
            coming_back: { type: 'boolean' },
            coming_soon: { type: 'boolean' },
          },
        },
        limit_per_horizon: {
          type: 'number',
          description: 'Max items returned per horizon (default 5, max 25). Not a cross-horizon merge. Keep it small and page with offset_per_horizon.',
        },
        offset_per_horizon: {
          type: 'number',
          description: 'Paging: first item to return in each horizon (0-based). Pass horizons.<h>.page.next_offset from the previous call with the same query.',
        },
        advanced: {
          type: 'object',
          description: 'Optional power-user codes. Prefer plain query for customers.',
          properties: {
            naics: { type: 'string', description: 'Comma-separated NAICS codes.' },
            psc: { type: 'string', description: 'PSC code (Open applies directly; other horizons crosswalk or skip).' },
            keyword_exact: { type: 'string', description: 'Bypass search-brain free-text path when needed.' },
          },
        },
        uei: {
          type: 'string',
          description:
            'Optional 12-character SAM UEI of the company searching. When present FIND is company-anchored: its SAM-registered ' +
            'NAICS/PSC widen recall (labelled company_registered_psc / company_registered_naics — never a direct match) and every item ' +
            'gets eligibility ELIGIBLE | NOT_ELIGIBLE (+reason) | UNKNOWN, judged per the notice NAICS against the company\'s size for ' +
            'THAT NAICS. Only pass it when the user already gave it — never ask for it before first value.',
        },
        states: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional REGION — several states at once, names or 2-letter codes (["GA","AL","TN"]). ORed together and with `location`. ' +
            'No radius / installation lookup: a value that is not a US state is reported in query_summary.region.unresolved and never widens the search.',
        },
        stage: {
          type: 'string',
          enum: ['MARKET_RESEARCH', 'VEHICLE_SOLICITATIONS', 'NON_FAR'],
          description:
            'Optional acquisition stage for OPEN NOW only: MARKET_RESEARCH (RFI / sources sought), VEHICLE_SOLICITATIONS (IDIQ, MACC, MATOC, JOC, SABER, BPA), ' +
            'NON_FAR (CSO, OTA, BAA). SAM notice type first; title keywords are a labelled secondary signal; notices with no recognisable type are excluded and counted. ' +
            'Coming back / Coming soon are not stage-filtered. Only pass it when the user asked for that stage.',
        },
      },
      required: ['query'],
    },
  },
};

const LOOKUP_SOLICITATION_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'lookup_solicitation',
    description:
      'Look up a specific solicitation by known id OR historical context — closed/archived notices included. ' +
      'Use when the user submitted/bid/proposed, asks "what happened with …", names a past program, or pastes a ' +
      'solicitation number / notice UUID. Closed ≠ gone. Closed is not awarded. Returns RESOLVED_SOLICITATION ' +
      'only when identity is established (known id or user confirm); otherwise MATCHED_CANDIDATE — never treat ' +
      'the top hit as identity. Collapses amendments to the latest stored version. Does NOT find a current ' +
      'market (use find_opportunities). Does NOT accept a user email argument. Credits: 5.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Plain-English recall ("Navy manufacturing bid at Indian Head") OR a solicitation number / notice UUID.',
        },
        confirm_notice_id: {
          type: 'string',
          description:
            'After the user confirms a MATCHED_CANDIDATE ("yes, that\'s the one"), pass that notice_id to upgrade to current truth.',
        },
      },
      required: ['query'],
    },
  },
};

const CURRENT_ACQUISITION_INTELLIGENCE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_current_acquisition_intelligence',
    description:
      'CURRENT INTELLIGENCE — after FIND, answers what CHANGED about how this buyer is buying for a capability ' +
      'and what to do differently (cited OBSERVED_CHANGE + CURRENT_STATE only). Composes LIVE reads from ' +
      'recompete_changes, recompete_opportunities, sam_opportunities, agency_forecasts, and sam_events. ' +
      'Never invents CSO/OT/consortium/rapid/PAE pathways without observed evidence; exposes gaps in ' +
      'not_yet_measurable. Empty what_changed is honest. Observed pathways are record evidence only — not ' +
      'future-acquisition certainty; never treat an unavailable horizon as zero. Journey: FIND → CURRENT ' +
      'INTELLIGENCE → PATHWAY. Procurement-behavior changes only — not congressional bill or NDAA status ' +
      '(use get_legislation_status). Credits: 8. When the user also asks whether their own company fits those ' +
      'pathways, follow with match_company_to_pathways, passing this result as cai.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Buying organization (required unless notice/contract anchors resolve it).' },
        office: { type: 'string', description: 'Optional buying office label.' },
        dodaac: { type: 'string', description: 'Optional 6-char DoDAAC to narrow office scope.' },
        capability: { type: 'string', description: 'Capability / market scope in plain language (discovery key).' },
        keywords: { type: 'array', items: { type: 'string' }, description: 'Optional keyword list.' },
        naics: { type: 'array', items: { type: 'string' }, description: 'Optional NAICS codes (6-digit preferred).' },
        psc: { type: 'array', items: { type: 'string' }, description: 'Optional PSC codes.' },
        notice_ids: { type: 'array', items: { type: 'string' }, description: 'Optional SAM notice anchors from FIND.' },
        contract_ids: { type: 'array', items: { type: 'string' }, description: 'Optional recompete contract_id anchors.' },
        piids: { type: 'array', items: { type: 'string' }, description: 'Optional PIID anchors.' },
        window_days: { type: 'number', description: 'Lookback for OBSERVED_CHANGE (default 90, max 365).' },
      },
    },
  },
};

const MATCH_COMPANY_TO_PATHWAYS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'match_company_to_pathways',
    description:
      'PATHWAY FIT — after CURRENT INTELLIGENCE, match a company’s stranger-verifiable public record ' +
      '(UEI awards + SAM certs) to buyer-side acquisition doors from the CAI package. Returns ' +
      'SUPPORTED_FIT / POSSIBLE_FIT / NOT_ESTABLISHED / NOT_APPLICABLE with two-sided evidence. ' +
      'Empty / no_proven_door is success. Never invents vehicle portfolios, Talent outcomes, or ' +
      'promotes CAI NOT_YET_MEASURABLE doors. Never set-aside-first. Pass cai package + uei. Credits: 8. ' +
      'Needs a get_current_acquisition_intelligence result for the buyer: when the user asks which pathways or ' +
      'buying doors at an agency fit their company and no CAI result is in hand, call ' +
      'get_current_acquisition_intelligence for that agency first, then this tool with its result as cai and the UEI.',
    parameters: {
      type: 'object',
      properties: {
        uei: { type: 'string', description: '12-char UEI (preferred).' },
        company_name: { type: 'string', description: 'Fallback name if UEI unknown — identity must still resolve.' },
        cage: { type: 'string', description: 'Optional CAGE.' },
        cai: {
          type: 'object',
          description:
            'Slim or full get_current_acquisition_intelligence result (required). Must include pathways.observed / potential_not_established and scope.',
        },
        include_owner_asserted: {
          type: 'boolean',
          description: 'If true, show vault-style owner assertions separately — never upgrades fit.',
        },
      },
    },
  },
};

const UNDERSTAND_CUSTOMER_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'understand_customer',
    description:
      'UNDERSTAND journey after a specific FIND hit. Returns three provenance-labeled sections: ' +
      '(1) What we can verify from this opportunity/buyer (SAM), (2) What broader Mindy research indicates ' +
      '(curated — not "what they actually care about"), (3) What that suggests you emphasize (suggestion, not buyer fact). ' +
      'Pass notice_id from find_opportunities. Ends with a capability/door ask — NOT set-aside-first. ' +
      'Does NOT draft capability statements, emails, responses, or meeting briefs. Credits: 5. ' +
      'For agency-only lookup without a notice use get_agency_intel.',
    parameters: {
      type: 'object',
      properties: {
        notice_id: {
          type: 'string',
          description: 'SAM notice UUID from find_opportunities open_now.items[].notice_id (preferred).',
        },
        agency: {
          type: 'string',
          description: 'Buying agency if known (also read from the notice when present).',
        },
      },
    },
  },
};

const EXPIRING_CONTRACTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_expiring_contracts',
    description:
      'Federal contracts EXPIRING soon — recompete targets ("who is about to lose their contract so I can ' +
      'pursue it"). Filter by NAICS / agency / state / expiration window (months) / value / recompete-likelihood. ' +
      'Returns incumbent, agency, NAICS, obligated + ceiling value, period-of-performance end, suggested capture start, ' +
      'likelihood — soonest-expiring first, starting 3 months out by default (contracts ending sooner are too late to pursue; they are counted in _meta.near_term, and months_min=0 includes them; a months_window of 3 or less lists them directly, with no _meta.near_term). Task/delivery orders are NOT listed as recompetes: they are rolled up ' +
      'into vehicles[] under their parent IDV with its ordering end (null = unknown); sibling holder IDVs of one ' +
      'multiple-award vehicle are NOT merged; orders whose parent is not recorded are listed individually in ' +
      'unresolved_orders[] (parent_vehicle=UNKNOWN). capture_start_date is a SUGGESTED capture start (PoP end − 12 ' +
      'months, capture_start_basis) — not a recompete date; estimated_recompete_date is null (not established). ' +
      'place_of_performance_state is the place of ' +
      'performance as reported by USASpending. ' +
      'expiring_orders_in_window[] lists every in-window task/delivery order at top level with its parent vehicle; ' +
      '_meta.records_in_window counts standalone + orders + unresolved orders, so contracts:[] alone never means none. ' +
      'grounded=false when nothing matches — widen months_window. For customer-facing market FIND across Open + ' +
      'Recompete + Forecast, prefer find_opportunities.',
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code or comma-separated codes (OR); ≤5 digits = prefix, 6 = exact. Example: "5613,5611,4931".' },
        agency: { type: 'string', description: 'Agency name, case-insensitive partial.' },
        state: { type: 'string', description: 'Place-of-performance state: 2-letter code or name; several comma-separated (OR). Example: "TN,MS,AR".' },
        months_window: { type: 'number', description: 'Expiration window in months (default 18, max 60).' },
        months_min: { type: 'number', description: 'Skip contracts ending sooner than this many months (capture window). Example: months_min=6 with months_window=18. Omit to start 3 months out (nearer ones are counted, not listed) unless months_window is 3 or less; months_min=0 includes the soonest expirations.' },
        min_value: { type: 'number', description: 'Minimum obligated dollars.' },
        max_value: { type: 'number', description: 'Maximum obligated dollars.' },
        likelihood: { type: 'string', enum: ['high', 'medium', 'low'], description: 'Recompete-likelihood filter.' },
        limit: { type: 'number', description: 'Records per page (default 25, max 200). Keep the default and page with offset: about 1,500 characters per record, so large pages flood the context.' },
        offset: { type: 'number', description: '0-based index of the first record (paging). Pass _meta.page.next_offset from the previous call to get the next page; same filters.' },
        eligible_set_asides: { type: 'array', items: { type: 'string' }, description: 'Set-aside codes the bidder may compete for ("8(a)", "SDVOSB", "VOSB", "WOSB", "EDWOSB", "HUBZone", "SB-Total", "Full & Open"). Keeps those PLUS contracts whose set-aside is unknown (unknown is never ineligible). Pass it when the user names what they are or a set-aside.' },
        max_offers: { type: 'number', description: '"One or two offers last time": keep only contracts whose recorded offer count is 1..max_offers (1-10). Offers not reported are left out and counted, never treated as low.' },
        competition: { type: 'string', enum: ['not_competed'], description: '"Sole source / no competition last time": keep only contracts recorded as not competed. With max_offers, either matches.' },
      },
    },
  },
};

const KEYWORD_COVERAGE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_keyword_coverage',
    description:
      'Market coverage for a PRODUCT/SERVICE keyword (e.g. "drones", "demolition"). Measures BigQuery ' +
      'usaspending.awards in the latest complete FY: description match (not NAICS/PSC titles), ' +
      'SUM(obligation_amount) at transaction grain. Returns TOTAL federal market ($), ranked NAICS, the smallest ' +
      'NAICS set covering ~90%, and top PSCs. Ranked NAICS shares are a measured distribution, not market identity — ' +
      'do not collapse the keyword to the lead NAICS. grounded=false + degraded=true means NOT ESTABLISHED (not $0). ' +
      'grounded=false + degraded=false means no description matches.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Product/service phrase. Matched as a word-boundary phrase against award descriptions. Not expanded into synonyms.' },
        coverage_target: { type: 'number', description: 'Fraction of the market the returned NAICS set should cover (0.5–0.99, default 0.9).' },
      },
      required: ['keyword'],
    },
  },
};

const IDV_CONTRACTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_idv_contracts',
    description:
      'Indefinite-Delivery Vehicles (IDIQ / GWAC / BPA) and the task orders flowing through them. search_type:"idv" ' +
      'returns the base vehicles you must be ON to compete; search_type:"task" returns the delivery/task orders being ' +
      'ordered through them (demand + typical order size). Filter by NAICS / PSC / agency / state / min value / date ' +
      'range. grounded=false when nothing matches. ' +
      'To restrict TASK ORDERS to one vehicle or parent contract, pass vehicle (e.g. "OASIS+", resolved only through ' +
      'a verified registry of parent IDVs by their awarding solicitation — "OASIS" alone is ambiguous and original ' +
      'OASIS is a different vehicle) or parent_id (exact CONT_IDV_<PIID>_<AGENCY>), optionally with work (e.g. ' +
      '"management consulting"). Scoped results cover ACTIVE orders, carry each order\'s parent id as evidence, and ' +
      'return a shareable Map link with the same scope. In a scoped search naics, agency, min_value and state (with ' +
      'state_scope:"pop") apply and are echoed in applied_filters; psc, date_from/date_to, search_type:"idv" and ' +
      'recipient-HQ state are REFUSED (status needs_refinement, refused_filters) rather than dropped. ' +
      'status "unresolved" means nothing was searched — never ' +
      'report it as zero orders. Vehicle membership of an order says nothing about any company\'s eligibility.',
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code.' },
        psc: { type: 'string', description: 'Product/Service Code.' },
        agency: { type: 'string', description: 'Awarding agency name.' },
        state: { type: 'string', description: '2-letter state code.' },
        state_scope: { type: 'string', enum: ['recipient', 'pop', 'both'], description: 'Which location the state filters: "recipient" HQ (default), "pop" place of performance, or "both" (union).' },
        min_value: { type: 'number', description: 'Minimum award amount (dollars).' },
        date_from: { type: 'string', description: 'Action date lower bound (YYYY-MM-DD).' },
        date_to: { type: 'string', description: 'Action date upper bound (YYYY-MM-DD).' },
        search_type: { type: 'string', enum: ['idv', 'task'], description: '"idv" = base vehicles (default); "task" = task/delivery orders.' },
        limit: { type: 'number', description: 'Max results per page (default 25).' },
        page: { type: 'number', description: '1-based page number.' },
        vehicle: { type: 'string', description: 'Task orders only: contract vehicle name, e.g. "OASIS+". Unknown or ambiguous names return status "unresolved".' },
        parent_id: { type: 'string', description: 'Task orders only: exact parent contract id(s), CONT_IDV_<PIID>_<AGENCY>, comma-separated. A bare PIID is accepted only if exactly one agency carries it.' },
        work: { type: 'string', description: 'With vehicle/parent_id: the work subject; every word must appear in the order description or its NAICS/PSC title.' },
        lead_months: { type: 'number', description: 'With vehicle/parent_id: orders ending within N months (1-60, default 60).' },
      },
    },
  },
};

const ANNUAL_OBLIGATIONS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_recipient_annual_obligations',
    description:
      "A company's federal prime-contract obligations PER FISCAL YEAR (Oct 1 - Sep 30) - for revenue-share, " +
      'segment-reporting (ASC 280) and customer-concentration work. Returns one row per FY with the dollars ' +
      'obligated INSIDE that year: a FLOW you can compare year over year. Rolled up to the PARENT using ' +
      "USASpending's own parent/child mapping, so subsidiaries and acquisitions are included; rolled_up_to_parent " +
      'tells you whether a parent record existed. ' +
      "USE THIS INSTEAD OF summing search_past_contracts: that returns each award's LIFETIME total, unchanged by " +
      'its date filter, so the same dollars come back in every window and summing double-counts (measured: one ' +
      'award returns the identical lifetime total in both an FY2023 and an FY2024 window, and its period of performance ' +
      'ended in 2021). Optionally scope to one NAICS or awarding agency. ' +
      'Obligations are NOT recognized revenue - timing can lead or lag, and this is prime-only, so subcontract ' +
      'earnings never appear. grounded=false when nothing matches: try the exact legal entity name or the UEI ' +
      'before concluding a company has no federal work; never report $0 as fact.',
    parameters: {
      type: 'object' as const,
      properties: {
        recipient: { type: 'string', description: 'Company name or UEI. Resolved to USASpending\'s parent recipient record.' },
        from_fy: { type: 'number', description: 'First fiscal year, inclusive. Defaults to to_fy - 2 (a 3-year series). Max 10-year span.' },
        to_fy: { type: 'number', description: 'Last fiscal year, inclusive. Defaults to the latest COMPLETE fiscal year.' },
        naics: { type: 'string', description: 'Optional NAICS to scope the series to one line of business.' },
        agency: { type: 'string', description: 'Optional awarding agency (toptier name, e.g. "Department of Defense").' },
      },
      required: ['recipient'],
    },
  },
};

const NAICS_SPENDING_BY_YEAR_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_naics_spending_by_year',
    description:
      'An INDUSTRY\'s (NAICS) federal contract spending PER FISCAL YEAR, with the dollars and % SMALL BUSINESSES won ' +
      'and the dollars and % that went through small-business SET-ASIDES (SB, 8(a), SDVOSB, WOSB, HUBZone). ' +
      'USE THIS to size or rank industries by spending and small-business wins over time ("which of these NAICS ' +
      'have the most small-business dollars", "is small-business share in 541512 growing"). Call once per NAICS to ' +
      'compare/rank; pass several codes in one call to COMBINE them. 6-digit codes are exact; shorter codes include ' +
      'everything beneath them. Optional place-of-performance state. Defaults to the last 5 complete fiscal years ' +
      '(max 10). Source: live USASpending, contracts only. Small-business share is the closest public proxy to SBA ' +
      'goaling but NOT the official Scorecard figure. A null column means the source failed (degraded=true) - never ' +
      'report it as $0.',
    parameters: {
      type: 'object' as const,
      properties: {
        naics: { type: 'string', description: 'One or more NAICS codes, comma-separated (2-6 digits each, max 10). Combined into one series.' },
        from_fy: { type: 'number', description: 'First fiscal year, inclusive. Defaults to to_fy - 4. Max 10-year span. Earliest 2008.' },
        to_fy: { type: 'number', description: 'Last fiscal year, inclusive. Defaults to the latest COMPLETE fiscal year.' },
        state: { type: 'string', description: 'Optional place-of-performance state (2-letter code or full name).' },
      },
      required: ['naics'],
    },
  },
};

const PAST_CONTRACTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_past_contracts',
    description:
      'Search AWARDED federal prime contracts (past/historical, from USASpending) BY LOCATION plus NAICS / PSC / ' +
      'agency / recipient / value / date. The "what contracts were awarded in <state>" lookup. state_scope controls ' +
      'the geography: "pop" (place of performance — where the work is done, the default and usual meaning of ' +
      '"contracts in Florida"), "recipient" (the awardee firm\'s HQ state), or "both" (union of the two). ' +
      'Returns each award\'s recipient, amount, agency, NAICS/PSC, place-of-performance + recipient state, dates, ' +
      'and a USASpending deep link. These are ALREADY-AWARDED contracts — for open solicitations use ' +
      'search_sam_opportunities; for one firm\'s full history use get_contractor_award_history. grounded=false ' +
      'when nothing matches — broaden the codes/date or try state_scope:"both"; do not invent awards. ' +
      'keyword finds an award by what it is (a phrase from its description, e.g. "identification card", ' +
      '"business management support"); piid_prefix finds an office\'s awards by contract-number prefix (e.g. ' +
      '"W912EQ" = USACE Memphis District, "N00189" = NAVSUP FLC Norfolk); congressional_district narrows to one House ' +
      'district ("MS-02"), on today\'s lines unless district_basis:"original". Only pass the filters the user asked ' +
      'for: do NOT add a state the user did not name. _meta.applied_filters lists every filter applied. When the ' +
      'date window is recent, _meta.lag_note explains that DoD awards publish with a ~90-day delay: report "recent ' +
      'awards may not be published yet" (in words, no data date), never "no award was made". In that window, ' +
      'when awards is empty, announced_awards lists recent Defense awards matching the filters (announced by DoD; not yet ' +
      'in the federal award record — contractor(s), amount, date): present them as awards, separately from awards, never ' +
      'add them to awards totals, with each amount as the value announced on the award date (often a ceiling), not money ' +
      'obligated. On parse_status: "partial" rows, state which fields are not stated; when _meta.announced_awards.complete=false, ' +
      'the fetch cap was reached so more matching announced awards may exist.',
    parameters: {
      type: 'object',
      properties: {
        state: { type: 'string', description: 'State — full name ("Florida") or 2-letter code ("FL").' },
        state_scope: { type: 'string', enum: ['pop', 'recipient', 'both'], description: 'Which location to match (default "pop" = place of performance).' },
        congressional_district: { type: 'string', description: 'Congressional district, e.g. "MS-02", "TX-33", "AK-AL" (at-large); or "02" with state. Matched on the same side as state_scope (default place of performance) and sets the state. Only pass when the user names a district.' },
        district_basis: { type: 'string', enum: ['current', 'original'], description: '"current" (default) = award locations mapped onto today\'s district lines; "original" = the district reported on the award at the time.' },
        naics: { type: 'string', description: 'NAICS code — 6-digit exact or 2-5 digit prefix.' },
        psc: { type: 'string', description: 'Product/Service Code.' },
        agency: { type: 'string', description: 'Awarding agency name. Military departments ("Navy", "Army", "Air Force") are matched as USASpending sub-tier agencies.' },
        recipient: { type: 'string', description: 'Recipient company-name keyword.' },
        min_value: { type: 'number', description: 'Minimum award amount (dollars).' },
        date_from: { type: 'string', description: 'Action-date lower bound (YYYY-MM-DD).' },
        date_to: { type: 'string', description: 'Action-date upper bound (YYYY-MM-DD).' },
        include_idv: { type: 'boolean', description: 'Also include IDV vehicles (IDIQ/GWAC/BPA), not just definitive contracts (default false).' },
        limit: { type: 'number', description: 'Max awards returned (default 25, max 100).' },
        keyword: { type: 'string', description: 'Phrase matched against award description / award id / recipient (USASpending keyword search, exact phrase). Use the formal wording ("identification card", not "ID card"). With piid_prefix, matched against description and recipient of that office\'s awards.' },
        piid_prefix: { type: 'string', description: 'Contract-number (PIID) prefix, e.g. an office DoDAAC "W912EQ" or "N00189". Only awards whose PIID starts with it are returned.' },
        include_status: { type: 'boolean', description: 'Also return status_checks for the top 3 matches: active/expired, days to end, end date, and a likely-successor check (candidates with evidence, or checked-none-found). Use for "is it still active" and "who replaced it".' },
      },
    },
  },
};

const MARKET_REPORT_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'generate_market_report',
    description:
      'ONE-SHOT full market report. Give a keyword (best — captures the whole market a product spans), or a NAICS ' +
      'code, or an agency, and this assembles the ENTIRE market in a single call: total market $ + all buying NAICS + ' +
      'top PSC (what was bought), the top buying agencies, the competitive landscape (leading contractors), recompetes ' +
      'on the horizon, upcoming forecasts, and — when an agency is given — an agency deep-dive + set-aside gap. ' +
      'Returns structured sections PLUS a client-ready Mindy-branded deliverable: deliverable.url is a hosted, ' +
      'SHAREABLE report page (send that link straight to a client; it has a Download PDF link). Read ' +
      'deliverable.expires_at for when the hosted link stops working (null = no expiry recorded); deliverable.html ' +
      'is the same report inline. Prefer a keyword over a single NAICS (one code typically misses most of a market). ' +
      'grounded=false only when nothing at all is found — do not invent figures, and never invent a report URL.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'What the market is about (e.g. "drones", "base operations support"). The best axis — captures the whole market.' },
        naics: { type: 'string', description: 'NAICS code, if you want a code-anchored report instead of a keyword.' },
        agency: { type: 'string', description: 'Agency name — adds an agency deep-dive + set-aside gap, and scopes recompetes/forecasts.' },
        state: { type: 'string', description: 'Limit to a state — full name ("Florida") or 2-letter code ("FL").' },
        set_aside: { type: 'string', description: 'Optional set-aside filter for the forecasts section.' },
        client_name: { type: 'string', description: 'Optional label for the report header (e.g. the client you are preparing this for).' },
      },
    },
  },
};

const CAPABILITY_MATCH_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'capability_market_match',
    description:
      "COMBINATION — 'where do I fit?' in one call. Give a company's OWN words (what they do, " +
      'capabilities, past performance) and this derives their buyer keywords, then assembles their ' +
      'addressable market: total market $ + the real NAICS they sell into, the buyer vocabulary, the ' +
      'top competitors already winning there, upcoming forecasts, and expiring/recompete opportunities ' +
      'open to them now. The onboarding reveal — turns a plain-English description into a real market ' +
      'map. grounded=false only when there is not enough company text to derive keywords; never invent.',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: "What the company does, in its own words." },
        capabilities: { type: 'array', items: { type: 'string' }, description: 'Capability statements / service lines.' },
        past_performance: { type: 'array', items: { type: 'string' }, description: 'Past-performance blurbs (work delivered, contracts won).' },
        client_name: { type: 'string', description: 'Optional label for the deliverable header.' },
      },
    },
  },
};

const PURSUIT_DOSSIER_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'build_pursuit_dossier',
    description:
      "COMBINATION — the capture package on ONE opportunity. Paste a solicitation number or notice_id and this " +
      "assembles a full should-I-bid + how-to-win dossier in one call: the stored notice (latest version), the LIKELY incumbent + " +
      "their prior award and financial health, how crowded the market is (Rule of Two), the price-to-win labor " +
      "rates, and the named buying-office contacts (COs / specialists) — plus the solicitation documents. A " +
      "capture manager's day of research in one deliverable. grounded=false only when the solicitation number " +
      "resolves to nothing; never invent a notice or an incumbent.",
    parameters: {
      type: 'object',
      properties: {
        solicitation_number: { type: 'string', description: 'Solicitation number (e.g. 140L6226Q0013) or 32-char notice UUID.' },
        notice_id: { type: 'string', description: 'Alias for solicitation_number.' },
        client_name: { type: 'string', description: 'Optional label for the deliverable header.' },
      },
    },
  },
};

const ONE_CLICK_PROPOSAL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'one_click_proposal',
    description:
      "COMBINATION — solicitation in, submittable .docx out. Runs the ENTIRE proposal pipeline in one call: " +
      "extract the compliance matrix, build the volume/section structure, draft every section (vault+RAG grounded), " +
      "run an INDEPENDENT compliance referee (met/partial/missing score), and assemble the Word document. Returns " +
      "the matrix, outline, full draft, the compliance score, and the .docx as base64. The heaviest tool in the " +
      "catalog (multiple LLM passes) — it replaces the $3,500-7,500 proposal effort. grounded=false when there is " +
      "no RFP to work from; each stage degrades honestly rather than fabricating. ASYNC by default: it returns a " +
      "job_id immediately (the pipeline takes a few minutes) — poll get_proposal_job with that id for the result.",
    parameters: {
      type: 'object',
      properties: {
        notice_id: { type: 'string', description: 'SAM notice UUID / solicitation number to respond to.' },
        rfp_text: { type: 'string', description: 'Or paste the RFP text directly.' },
        agency: { type: 'string', description: 'Agency name (helps the draft tone/positioning).' },
        title: { type: 'string', description: 'Title for the exported .docx.' },
        async: { type: 'boolean', description: 'Default true — return a job_id immediately + poll get_proposal_job. Set false to run inline (small RFPs only; may time out on large ones).' },
      },
    },
  },
};

const GET_PROPOSAL_JOB_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_proposal_job',
    description:
      "Poll an async one_click_proposal job by its job_id. Returns status (queued/running/done/error) and, " +
      "when done, the full proposal result (compliance matrix, outline, drafted sections, compliance score, and " +
      "the .docx as base64). Free + fast — poll every ~15-30s until status is 'done'. Ownership-scoped to you.",
    parameters: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: 'The job_id returned by one_click_proposal.' },
      },
      required: ['job_id'],
    },
  },
};

/** Free QA/meta tool: independently re-verify M-Estimate / M-Win / M-Scale against their oracle. */
const VERIFY_M_SCALE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'verify_m_scale',
    description:
      "Independently re-verify Mindy's three branded numbers against their authoritative oracle, and " +
      "return PASS/FAIL per check — so you can PROVE they're grounded, not take them on faith. " +
      "M-Estimate™ (value band): the RPC's low/median/high must equal the 25th/50th/75th percentiles " +
      "re-derived from the raw award table for that NAICS (a NAICS with no comparables → an honest " +
      "'No estimate', not a fabricated band). M-Win (win-probability): a fixed profile+opp must produce " +
      "the exact documented factor total 25+25+15+15+10+8=98 (the factor CEILINGS sum to 100, but the " +
      "Contract Vehicle factor tops out at 8 for a GSA Schedule holder, so 98 is the real achievable max). " +
      "M-Scale™ (size tier): the tier flips " +
      "exactly on fixed $ bands. Free (0 credits), read-only. Pass a `naics` to check any market.",
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code to verify M-Estimate for (6-digit best). Defaults to 541512.' },
      },
    },
  },
};

const SAVED_SEARCH_FILTER_SCHEMA = {
  type: 'object',
  description:
    'Opportunity Map filter snapshot (same keys as Save search on the map). At least one narrowing field is required. Unknown keys are rejected — never silently dropped.',
  properties: {
    q: { type: 'string', description: 'Keyword search (exact phrase in title/description).' },
    naics: { type: 'string', description: 'NAICS code(s), comma-separated.' },
    agency: { type: 'string', description: 'Department/agency short code (e.g. DEFENSE).' },
    subAgency: { type: 'string', description: 'Sub-tier agency (e.g. Navy).' },
    state: { type: 'string', description: 'Place-of-performance or office state (2-letter or full name).' },
    psc: { type: 'string', description: 'PSC code(s), comma-separated.' },
    setAside: { type: 'string', description: 'Set-aside group or code.' },
    noticeType: { type: 'string', description: 'Notice type label.' },
    strategy: {
      type: 'array',
      items: { type: 'string' },
      description: 'Opportunity DNA strand keys (repeat_buyer, set_aside, closes_soon, …).',
    },
    horizons: {
      type: 'object',
      properties: {
        open: { type: 'boolean' },
        recompete: { type: 'boolean' },
        forecast: { type: 'boolean' },
      },
    },
    scope: { type: 'string', description: 'profile = match the user profile NAICS/states.' },
    fullOpen: { type: 'boolean' },
    closingDays: { type: 'number' },
    postedDays: { type: 'number' },
    country: { type: 'string' },
    hideCommodity: { type: 'boolean' },
    hasDocs: { type: 'boolean' },
    hasContact: { type: 'boolean' },
    sapBuyer: { type: 'string', enum: ['', 'most', 'somewhat', 'vehicle'] },
    status: { type: 'string', enum: ['active', 'inactive', 'all'] },
  },
} as const;

const SCHEDULE_MARKET_SEARCH_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'schedule_market_search',
    // Shared discovery copy — see schedule-discovery.ts (must stay in sync with stdio + TOOL_META).
    description: SCHEDULE_MARKET_SEARCH_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name for this saved search (max 80 chars).' },
        filters: SAVED_SEARCH_FILTER_SCHEMA,
        mode: { type: 'string', enum: ['open', 'recompete'], description: 'Map dataset mode. Default open.' },
        alert_frequency: {
          type: 'string',
          enum: ['daily', 'weekly', 'paused'],
          description:
            'Cadence preset only: daily | weekly | paused. No clock times. If the user asked for an exact time, explain these options and confirm before calling.',
        },
        alerts_enabled: { type: 'boolean', description: 'Whether the watch emails new matches. Default true.' },
        bbox: {
          type: 'object',
          description: 'Optional viewport {w,s,e,n} at save time for map restoration.',
          properties: { w: { type: 'number' }, s: { type: 'number' }, e: { type: 'number' }, n: { type: 'number' } },
        },
      },
      required: ['name', 'filters'],
    },
  },
};

const COMPANY_PROFILE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_company_profile',
    description:
      "What Mindy knows about the caller's OWN company: name, UEI, NAICS, certifications, saved past performance " +
      '(title, customer, role, period, value, scope), and counts of capabilities and key personnel. Every proposal ' +
      'and capability-statement draft is grounded in this record. Returns `missing` (what to add next) and, when no ' +
      'past performance is saved, guidance on what legitimately counts. Free read. A section listed in `unavailable` ' +
      'could not be read — its count is null, never zero.',
    parameters: { type: 'object', properties: {} },
  },
};

const SAVE_PAST_PERFORMANCE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'save_past_performance',
    description:
      "Save ONE real project to the caller's own company record so proposal and capability-statement drafts can cite it. " +
      'Federal, state/local, commercial and subcontract work all count when relevant. Interview the user for the facts ' +
      '(what, for whom, role, when, value, what they did, results, a reference) — never invent, embellish or save an ' +
      'example project. confirm_real=true is required: the user confirms the company or its key personnel actually did ' +
      'this work. Free. Adds a row; never overwrites.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Project or contract name, e.g. "Grounds maintenance, Dayton parks".' },
        customer: { type: 'string', description: 'Who it was for: agency, city/state, commercial client, or the prime you subcontracted to.' },
        scope: { type: 'string', description: 'What the company did, 2–4 plain sentences.' },
        role: { type: 'string', enum: ['prime', 'sub', 'jv_partner', 'key_personnel'], description: 'The company\'s role.' },
        outcomes: { type: 'string', description: 'Results the user can document. Leave out if none.' },
        period_start: { type: 'string', description: 'YYYY-MM-DD' },
        period_end: { type: 'string', description: 'YYYY-MM-DD (omit if ongoing)' },
        value: { type: 'number', description: 'Contract value in dollars.' },
        contract_number: { type: 'string' },
        reference_name: { type: 'string' },
        reference_title: { type: 'string' },
        reference_email: { type: 'string' },
        reference_phone: { type: 'string' },
        naics_codes: { type: 'array', items: { type: 'string' }, description: 'Optional 2–6 digit NAICS codes for this work.' },
        confirm_real: { type: 'boolean', description: 'Must be true: the user confirmed this is real work the company did.' },
      },
      required: ['title', 'customer', 'scope', 'confirm_real'],
    },
  },
};

const LIST_MARKET_SCHEDULES_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'list_market_schedules',
    description:
      "List the authenticated user's market watches / scheduled searches (same rows as the Map Watchlist). " +
      'Use after schedule_market_search or when the user asks what is being monitored. ' +
      'Free read — returns schedule_id, cadence, filters, map_url, and alert_status per row ' +
      '(this search\'s own delivery vs system status — relay alert_status.summary).',
    parameters: { type: 'object', properties: {} },
  },
};

const UPDATE_MARKET_SCHEDULE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'update_market_schedule',
    description:
      'Update cadence, pause/resume, or rename an existing market watch / schedule. ' +
      'Cadence presets only: daily | weekly | paused (explain exact-time requests before saving). ' +
      'Only schedules owned by the authenticated account can be updated.',
    parameters: {
      type: 'object',
      properties: {
        schedule_id: { type: 'string', description: 'UUID from schedule_market_search or list_market_schedules.' },
        name: { type: 'string' },
        alert_frequency: {
          type: 'string',
          enum: ['daily', 'weekly', 'paused'],
          description: 'Cadence preset only — no clock times.',
        },
        alerts_enabled: { type: 'boolean', description: 'false = pause the watch (same as Watchlist Off).' },
      },
      required: ['schedule_id'],
    },
  },
};

const DELETE_MARKET_SCHEDULE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'delete_market_schedule',
    description:
      'Permanently delete a market watch / schedule (destructive). Prefer update_market_schedule with alerts_enabled=false to pause. ' +
      'Requires confirm=true. Missing or already-deleted schedules are uncharged no-ops.',
    parameters: {
      type: 'object',
      properties: {
        schedule_id: { type: 'string' },
        confirm: {
          type: 'boolean',
          description: 'Must be true to delete. Prefer pausing alerts instead of deleting.',
        },
      },
      required: ['schedule_id', 'confirm'],
    },
  },
};

const CRM_CONTACTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'add_contacts_to_crm',
    description:
      "Add contacts to the USER'S OWN connected CRM (GoHighLevel) in one call — dedupes by email/phone. Pairs with " +
      'the contact-discovery tools (search_federal_contacts, get_sblo_contact, find_capable_contractors, ' +
      'lookup_federal_osbp): find your teaming targets or buying-office POCs, then add them here. Each contact needs ' +
      'at least an email or a phone. The user must have connected their GoHighLevel in Mindy MCP account settings ' +
      'first — if not, this returns connected:false and adds nothing (do NOT claim a contact was added). Returns ' +
      'per-contact created/updated/failed with the CRM contact_id.',
    parameters: {
      type: 'object',
      properties: {
        contacts: {
          type: 'array',
          description: 'Contacts to add (max 200 per call). Each needs an email or phone.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Full name (used if first/last not given).' },
              first_name: { type: 'string' },
              last_name: { type: 'string' },
              email: { type: 'string' },
              phone: { type: 'string' },
              company: { type: 'string' },
              title: { type: 'string', description: 'Job title (kept for reference).' },
              tags: { type: 'array', items: { type: 'string' }, description: 'Per-contact tags.' },
            },
          },
        },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags applied to every contact in this call (e.g. a campaign or source label).' },
      },
      required: ['contacts'],
    },
  },
};

const CONTRACTOR_AWARD_HISTORY_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_contractor_award_history',
    description:
      "A contractor's federal prime-award history. Prefer uei. A company name is resolved against the award-warehouse name index: one match is loaded by that UEI; several matches return candidates and are not picked; zero matches is none_in_award_corpus, not a claim of no federal awards. grounded=false on ambiguous and on a dataset miss. Do not read match.method on a UEI payload as the company-parameter match.",
    parameters: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'Contractor name (legal business name matches best). Required when uei is omitted.' },
        uei: {
          type: 'string',
          description:
            '12-character SAM UEI. When supplied, UEI is authoritative over company and uses the shared BigQuery warehouse history path.',
        },
        award_limit: { type: 'number', description: 'Max recent awards to return.' },
      },
      // Either company or uei — validated in the tool (JSON Schema oneOf is uneven across hosts).
      required: [] as string[],
    },
  },
};

const MARKET_DEPTH_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'assess_market_depth',
    description:
      'Rule-of-Two market-depth determination for a NAICS (+ optional set-aside / state): how many CAPABLE small ' +
      'businesses exist, whether the Rule of Two is met (≥2 capable at a fair price → the requirement should be set ' +
      'aside), a scored/tiered vendor list (active_performer > capable > emerging), and memo-ready caveats. ' +
      'registered_only firms are shown separately and never inflate the count. grounded=false when no capable ' +
      'businesses are found.',
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code (6-digit).' },
        state: { type: 'string', description: '2-letter state to scope the market geographically.' },
        set_aside: { type: 'string', description: "Normalized label: '8(a)','HUBZone','SDVOSB','WOSB','EDWOSB','Small Business'." },
        include_emerging: { type: 'boolean', description: 'Include emerging (registered, not-yet-performed) firms in the count (default true).' },
        limit: {
          type: 'number',
          description: 'Max businesses to return in the list (1 to 15, default 15). Does not shrink the evaluated market sample.',
        },
      },
      required: ['naics'],
    },
  },
};

const SOLICITATION_DOCUMENTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_solicitation_documents',
    description:
      'Get the FULL text + downloadable raw files for a SAM solicitation by notice_id — the SOW/PWS, the notice ' +
      'body, and every attachment. Returns notice metadata + inline body/SOW text + a documents[] list, each with ' +
      'a WINDOW of extracted_text per document PLUS a short-lived signed download_url (~1h) to the full raw ' +
      'PDF/DOCX. PAGING: a response returns text_limit chars per document. Page only when the question needs more of ' +
      'a specific document — re-call with next_page (pass its document_ids, documents AND continuation verbatim); ' +
      'next_page=null is the end. For a summary, read the first window of each file and say which still have unread ' +
      'text instead of paging through everything. scope_document.status says whether a statement of work / PWS is in ' +
      'the package (found | not_found | unknown) — on not_found, say so rather than paging to look for it. A clause ' +
      'absent from a PARTIAL window is UNKNOWN, not missing. Coverage is in CHARACTERS — never convert it to pages. Cold notices ' +
      'are downloaded + extracted ON DEMAND. grounded=false when the notice has no text or attachments — verify the ' +
      'notice_id. SAM attachments are public federal data.',
    parameters: {
      type: 'object',
      properties: {
        notice_id: {
          type: 'string',
          description: 'SAM notice id (UUID) or solicitation number. Get it from search_sam_opportunities results.',
        },
        text_limit: {
          type: 'number',
          description:
            'Chars of text PER DOCUMENT. Default 20000, max 120000 per document. This is NOT a total ' +
            'response cap — a notice with N attachments can return up to N x this. Use document_ids to bound the total.',
        },
        text_offset: {
          type: 'number',
          description: 'Start offset applied to every document (use next_page for exact continuation).',
        },
        documents: {
          type: 'array',
          description:
            'Per-document windows. Pass next_page.documents verbatim to continue reading.',
          items: {
            type: 'object',
            properties: {
              document_id: { type: 'string', description: 'document_id from a previous response.' },
              offset: { type: 'number' },
              limit: { type: 'number' },
            },
          },
        },
        document_ids: {
          type: 'array',
          description: 'Only return these document_ids — page one long document without re-sending the rest.',
          items: { type: 'string' },
        },
        continuation: {
          type: 'string',
          description: 'Opaque token from the previous response\'s next_page. Pass it back unchanged with next_page.documents to read the next window of the same documents.',
        },
      },
      required: ['notice_id'],
    },
  },
};

const FEDERAL_EVENTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_federal_events',
    description:
      'Upcoming federal-contracting EVENTS for an agency — industry days, matchmaking, sources-sought, and ' +
      'association conferences. "Where do I show up in person to win this buyer?" Returns dated SAM.gov ' +
      'notices (source="sam", DoDAAC-office-anchored, trust the date), curated conferences with a date read from ' +
      'the organizer\'s page (source="catalog"), and, when include_ai_discovery is set, ' +
      'web-discovered conferences (source="ai", carry a confidence score — verify before attending). Attendable ' +
      'events are listed first; event_type="rfi" rows are sources-sought notices to respond to, not events to attend. ' +
      'Each event has title, type, date, location, registration URL, and the decoded buying office. grounded=false when no ' +
      'events match — widen months_ahead or enable AI discovery. Set include_ics to also get a base64 .ics ' +
      'calendar of the dated events — "put a year of federal events on my calendar" in one call.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Agency name, e.g. "Department of Defense", "Navy", "GSA". Messy raw names resolve via normalization. Optional when state or near is given.' },
        state: {
          type: 'string',
          description:
            'Optional LOCATION filter: state code(s) or name(s), e.g. "CT", "Connecticut", "CT, MA". SAM events match on the notice\'s place of performance, else the buying office\'s state (never free text); events with no stated location are counted in _meta.location_filter.location_unknown, never shown as matches. Also returns regional_events (state matchmakers, APEX Accelerator events) and regional_coverage.',
        },
        near: { type: 'string', description: 'Optional "City, ST" (e.g. "Hartford, CT"): filters to that state and lists that city\'s regional events first.' },
        months_ahead: { type: 'number', description: 'Look-ahead window in months (default 4, max 12).' },
        include_ai_discovery: { type: 'boolean', description: 'Also run a web search for association conferences not in SAM (slower, best-effort). Default false.' },
        limit: { type: 'number', description: 'Max SAM rows to return (default 50, max 100). Attendable events fill it first; notices keep at least a fifth of it when they exist. Local table — a larger set has no per-call cost.' },
        include_ics: {
          type: 'boolean',
          description:
            'Return `ics`: a base64 .ics (VCALENDAR) of the matching events for one-shot import into Google/Outlook/Apple Calendar. ' +
            'Only events with a real source date are included (undated ones are counted in _meta.ics_skipped_undated, never guessed onto a day). Default false.',
        },
      },
      required: [],
    },
  },
};

const SCAN_COMPLIANCE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'scan_proposal_compliance',
    description:
      'Pre-submit disqualification check: given the RFP requirements + a proposal draft, flag what could get the ' +
      'bid THROWN OUT — missed deadline (the #1 DQ), ineligible set-aside, page-limit overage, missing reps/certs ' +
      'or required plans, unaddressed evaluation factors, un-acknowledged amendments. Returns findings with ' +
      'severity dq/warning/info + an at_risk flag. Deterministic (no AI). Runs entirely on the inputs you pass — ' +
      'pair with extract_compliance_matrix for the requirements list.',
    parameters: {
      type: 'object',
      properties: {
        requirements: {
          type: 'array',
          description: 'RFP requirements to check against (from extract_compliance_matrix or your own read).',
          items: {
            type: 'object',
            properties: {
              requirement: { type: 'string', description: 'The requirement text (a shall-statement).' },
              category: { type: 'string', description: 'Category hint (submission/evaluation/technical/…); free-text is normalized.' },
              section: { type: 'string', description: 'RFP section, e.g. "L.3.2", "M.2".' },
              id: { type: 'string' },
            },
            required: ['requirement'],
          },
        },
        draft_text: { type: 'string', description: 'The full proposal / response text (all sections concatenated).' },
        sections: {
          type: 'array',
          description: 'Optional per-section drafts for finer page/coverage checks.',
          items: { type: 'object', properties: { label: { type: 'string' }, text: { type: 'string' } }, required: ['label', 'text'] },
        },
        bidder_set_asides: { type: 'array', items: { type: 'string' }, description: 'Set-asides the bidder actually holds (e.g. ["8(a)","WOSB"]).' },
      },
      required: ['requirements', 'draft_text'],
    },
  },
};

const BID_DECISION_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'evaluate_bid_decision',
    description:
      "GovCon Giants' bid / no-bid framework. ALWAYS returns the framework — the 5 universal eliminator GATES " +
      '(set-aside eligibility, licenses, past performance, bonding, deadline) + the 10-factor scorecard with its ' +
      'positive/neutral/negative rubric — so you know exactly what to assess. When you also pass gate answers + ' +
      'factor ratings, it SCORES the card: any failed gate = automatic No-Bid; otherwise pursue (≥70) / watch ' +
      '(40–69) / skip (<40). Call it once with no args to learn the rubric, then again with your assessment. ' +
      'Call it for EVERY should-I-bid or bid/no-bid question, including a hypothetical with no notice id, rather ' +
      'than answering from general knowledge: the gates are what a bidder must check. For a named solicitation, ' +
      'build_pursuit_dossier gathers the facts to rate it with.',
    parameters: {
      type: 'object',
      properties: {
        gates: {
          type: 'object',
          description: 'gateId → passed? (true/false), from the returned framework gates. A false on any = No-Bid.',
          additionalProperties: { type: 'boolean' },
        },
        ratings: {
          type: 'object',
          description: 'factorId → 0-10, from the returned framework factors.',
          additionalProperties: { type: 'number' },
        },
      },
    },
  },
};

const FEDERAL_OSBP_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'lookup_federal_osbp',
    description:
      'The Office of Small Business Programs (OSBP/OSDBU) — the small-business front door — for a federal ' +
      'command or agency. Pass a command/agency name or abbreviation (e.g. "NAVFAC", "USACE", "Department of ' +
      'the Navy"). Returns the OSBP office, director (with a director_verified YYYY-MM stamp — names rotate), ' +
      'email with email_status verified|unverified|none (email_verified YYYY-MM = seen on an official page; never ' +
      'present an unverified address as confirmed), phone/address, acquisition office, forecast URL, and key capabilities. ' +
      'A parent-agency input returns all its commands\' offices. grounded=false = not in the curated directory ' +
      '(DoD/DLA/Navy/Army-weighted) — do NOT invent a contact.',
    parameters: {
      type: 'object',
      properties: {
        agency: {
          type: 'string',
          description: 'Command/agency name or abbreviation, e.g. "NAVFAC", "USACE", "DLA Aviation", "Department of the Navy".',
        },
      },
      required: ['agency'],
    },
  },
};

const AGENCY_OPPS_BY_OFFICE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_agency_opps_by_office',
    description:
      'Open SAM.gov solicitations anchored to a specific BUYING OFFICE — not the whole department. A DoD ' +
      'sub-agency (a USACE district, DARPA, MDA) shares one department label, so a department filter returns the ' +
      'whole-DoD firehose; this anchors on the 6-char office code that prefixes the solicitation number: a DoDAAC (W912PL = USACE ' +
      'LA District) or a civilian office code (36C262 = VA, 1240BG = Forest Service), for THAT office\'s real open buys. ' +
      'Pass a command/agency name OR a known 6-char office code, plus optional NAICS/state. _meta.anchor="dodaac" = ' +
      'office-precise; "department" = a broad civilian preview (no office code used). An invalid code is not applied ' +
      'and is reported in _meta.ignored_dodaac, so an empty result then is not "nothing open". grounded=false with ' +
      'anchor="dodaac" = genuinely nothing open now, not an error.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Command / agency / sub-agency name, e.g. "USACE", "Naval Sea Systems Command".' },
        dodaac: { type: 'string', description: 'A known 6-char office code that starts the office\'s solicitation numbers: a DoDAAC (e.g. "W912PL") or a civilian office code (e.g. "36C262", "1240BG"); takes precedence over agency. A code that is not 6 alphanumeric characters with at least one letter and one digit is not applied and is reported in the result.' },
        naics: { type: 'string', description: 'NAICS filter; ≤4 digits = prefix, 6 = exact.' },
        state: { type: 'string', description: '2-letter place-of-performance state.' },
        limit: { type: 'number', description: 'Max results (default 25, max 100).' },
      },
    },
  },
};

const SBLO_CONTACT_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_sblo_contact',
    description:
      'The Small Business Liaison Officer (SBLO) at a prime contractor — WHO to call to team on a subcontract. ' +
      'Pass a company name (e.g. "AECOM", "Booz Allen Hamilton", "Leidos"). Curated SBLO names first (the canonical ' +
      '200-company Jun-2026 roster, then the broader 3,502-prime DB — the hand-verified moat), then a LIVE BigQuery ' +
      'fallback (~317K recipients) that confirms an out-of-snapshot company is a real federal prime + returns live ' +
      'award context. Returns SBLO name/title/email/phone/portal when curated; a blank name/email (including every ' +
      'BigQuery-tier match — BQ has award data, NOT SBLO contacts) means no public SBLO was found, so it surfaces the ' +
      'supplier portal and NEVER invents a contact. When no named SBLO is curated (most small firms), returns ' +
      'registered_points_of_contact: the people the firm listed on its SAM registration (names/titles, from Mindy\'s ' +
      'stored SAM data), labelled "registered SAM point of contact, not a designated small business ' +
      'liaison". SAM redacts POC email/phone; never invent them. grounded=false = not curated, not a matching federal ' +
      'prime, and no registered POC held.',
    parameters: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'Prime contractor / company name, e.g. "AECOM", "Leidos".' },
      },
      required: ['company'],
    },
  },
};
const FEDERAL_CONTACTS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_federal_contacts',
    description:
      'The named PEOPLE at a federal buying office — contracting officers, contract specialists, small-business POCs — ' +
      'anchored on the office\'s 6-char DoDAAC so a DoD sub-agency returns ITS people, not the whole-DoD firehose. Pass ' +
      'an agency/command name OR a 6-char DoDAAC (+ optional office / role / free-text search). The agency\'s OSBP ' +
      'small-business contact is prepended as the front door. _meta.anchor: "dodaac"/"agency-dodaac" = office-precise; ' +
      '"department" = broad civilian preview (may mix offices). Overseas offices are filtered out. grounded=false = no ' +
      'matching contacts (never an invented POC); email a contact only if it has a real address. Rows with ' +
      'buyer_type="mo_contractor" / role_category_label="M&O contractor procurement" are contractor-operated facility ' +
      '(e.g. DOE national lab) purchasing offices, not federal contracting officers — label them as contractor-operated.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Agency / command / sub-agency name, e.g. "USACE", "Department of Veterans Affairs".' },
        dodaac: { type: 'string', description: 'A known 6-char DoDAAC (e.g. "W912PL"); most precise, anchors directly on the office.' },
        office: { type: 'string', description: 'Office name filter (SAM office column; often null for POCs).' },
        role: { type: 'string', description: 'Soft role filter matched against each contact\'s title bucket — one of: contracting officer, contract specialist, small business, program/technical, leadership (or a title substring / acronym like CO, KO, OSBP). If it matches nobody, the filter is dropped and the full roster is still returned.' },
        search: { type: 'string', description: 'Free-text match on contact name OR title.' },
        limit: { type: 'number', description: 'Max contacts (default 50, max 200). Local table — a larger set has no per-call cost.' },
      },
    },
  },
};
const PODCAST_LESSONS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'search_podcast_lessons',
    description:
      "The proprietary GovCon Giants podcast corpus — real lessons from real contractor/agency guests, matched by " +
      'topic / agency / NAICS / set-aside / guest name. Un-copyable moat content: no public API has "what a winning ' +
      'SDVOSB actually learned breaking into VA construction." Returns episode cards with their key_lessons, guest, ' +
      'agencies/NAICS mentioned. grounded=false when nothing matches — do NOT invent a lesson or attribute an invented ' +
      'quote to a guest; every lesson must trace to a returned episode.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free-text: topic, agency, NAICS, set-aside, or a guest name.' },
        limit: { type: 'number', description: 'Max episodes (default 4, max 12).' },
      },
      required: ['query'],
    },
  },
};

const AGENCY_SPENDING_DETAIL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_agency_spending_detail',
    description:
      '"Who inside this department buys, and can a small business win here." Complements get_agency_intel with the ' +
      'sub-agency (component) spending breakdown + the set-aside distribution (Small Business / 8(a) / SDVOSB / WOSB / ' +
      'HUBZone shares + overall small-business share) — the small-business easy-entry read. Live USASpending contract ' +
      'obligations (award types A/B/C/D) for a fiscal year. Pass a toptier agency, military service, or USASpending ' +
      'awarding sub-agency (e.g. "U.S. Coast Guard", "FEMA", "FAA", "NIH"). grounded=false = no matching toptier or ' +
      'awarding sub-agency (sub_agency_structure="sub_agency_not_supported" names the parent when USASpending does not ' +
      'report the component separately — do NOT invent figures); degraded=true = USASpending errored (not $0). ' +
      'Contract obligations only, NOT total agency budget.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Agency, military service, or sub-agency name/abbreviation, e.g. "Department of Defense", "VA", "U.S. Coast Guard", "NASA".' },
        fiscal_year: { type: 'number', description: 'Fiscal year (defaults to the latest complete FY).' },
      },
      required: ['agency'],
    },
  },
};

const AGENCY_BUDGET_TRENDS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_agency_budget_trends',
    description:
      "An agency's discretionary budget authority and the FY2025→FY2026 trend (growing / cut / stable) — a budget " +
      'signal from budgetary resources. Pass an agency name or abbreviation ("VA", "Department of Defense", ' +
      '"NASA", "EPA"). Returns FY25 (enacted) + FY26 (President\'s request) budget authority, the $ + % change, and the ' +
      'trend. Figures are DISCRETIONARY budget authority, not the agency\'s whole budget. FY26 on the fixed file is a request, not enacted. ' +
      'Live years are USASpending budgetary resources. grounded=false = agency not in the 47-agency toptier set — do NOT invent a number.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Agency name or abbreviation, e.g. "VA", "Department of Defense", "NASA".' },
      },
      required: ['agency'],
    },
  },
};
const COMPANY_KEYWORDS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'derive_company_keywords',
    description:
      "Turn a company's OWN words (what they do + past performance) into the search keywords buyers actually use, " +
      'ranked by MEANING. NAICS is the wrong discovery key; a company\'s real vocabulary finds the market its codes miss. ' +
      'Pass a description and/or past-performance scope descriptions (the richest signal). Returns ranked keywords to ' +
      'feed an opportunity search. Uses semantic embeddings (no BigQuery); fails soft to lexical order if embeddings are ' +
      'down (_meta.ranked says which). grounded=false = not enough input text — do NOT invent keywords. ' +
      'City/state names and the company name are never returned as keywords (excluded_terms lists them). Besides ' +
      'phrases from the input, candidates come from grounded market sources: naics_vocabulary for the given or ' +
      'inferred NAICS, GSA CALC+ awarded labor-category titles, and occupational phrases in SAM solicitation text. ' +
      'keyword_sources names the source (and count) of every keyword; occupational_titles lists the job titles ' +
      'buyers price and staff.',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'What the company does — one-liner / pitch / capability summary.' },
        past_performance: { type: 'array', items: { type: 'string' }, description: 'Past-performance scope descriptions (richest signal).' },
        capabilities: { type: 'array', items: { type: 'string' }, description: 'Capability / service descriptions.' },
        code_titles: { type: 'array', items: { type: 'string' }, description: 'NAICS/PSC title text the caller already knows (optional).' },
        limit: { type: 'number', description: 'Max keywords (default 12, max 25).' },
        brand_exclude: { type: 'array', items: { type: 'string' }, description: "The company's own name / brand / other proper nouns to keep out of the keywords (e.g. [\"Example Staffing\"]). Only brand-distinctive words are removed; capability words like \"staffing\" stay." },
        naics: { type: 'array', items: { type: 'string' }, description: 'Optional 6-digit NAICS codes for the market sources. Inferred from the description when omitted (naics_used says how).' },
        include_market_terms: { type: 'boolean', description: 'Add grounded market terms (vocabulary, CALC labor categories, solicitation text). Default true.' },
      },
    },
  },
};

const COMPLIANCE_MATRIX_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'extract_compliance_matrix',
    description:
      'Extract a SOURCE-VERIFIED compliance matrix from a federal solicitation: the shall/must/required obligations, ' +
      'instructions to offerors and evaluation factors, wherever the solicitation places them. Pass ONE of: notice_id ' +
      "(fetches the notice's body + attachment text server-side — pairs with search_sam_opportunities) OR rfp_text. " +
      'Every candidate row is checked against the source text Mindy holds: requirements[] = trusted rows whose ' +
      'source_quote was found in source_doc (verification.found_in gives the character range); section appears only ' +
      'when the document prints it. interpretations[] = paraphrases carrying the real source sentence; withheld[] = ' +
      'candidates that could not be verified (never present them as requirements). Every requirement-bearing document ' +
      'in the package is read in full; _meta.extraction_coverage lists each document\'s disposition (read, or excluded ' +
      'with a reason: wage-rate tables, duplicates, a misfiled document for another contract) and any uncovered_ranges. ' +
      '_meta.extraction_completeness: source_text = complete; unproven / partial / unavailable = NOT the complete ' +
      'requirement set (completeness_reasons says why). grounded=false = ' +
      'nothing verified; degraded=true = the source or model failed, not "no requirements". Amendments keep their ' +
      'own source_doc but superseded language is not resolved.',
    parameters: {
      type: 'object',
      properties: {
        notice_id: { type: 'string', description: 'SAM notice id (UUID) or solicitation number — fetches the doc text server-side.' },
        rfp_text: { type: 'string', description: 'The solicitation text directly (use when you already have it, or notice_id has no extractable text).' },
      },
    },
  },
};

const PROPOSAL_STRUCTURE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'build_proposal_structure',
    description:
      'Turn a compliance matrix into the volume → section → subsection outline a federal proposal must follow. The ' +
      'next step after extract_compliance_matrix: pass its `requirements` array and get back the volumes (Technical, ' +
      'Past Performance, Price, Forms…), each section with the requirements it must satisfy, plus `critical` items ' +
      '(deadlines / mandatory plans & certs) surfaced up front and `crossCutting` format/admin rules that apply to ' +
      'every volume. Pure shaping — it neither invents requirements nor writes prose; it organizes what you pass. ' +
      'grounded=false when no requirements are supplied.',
    parameters: {
      type: 'object',
      properties: {
        requirements: {
          type: 'array',
          description: 'The compliance matrix — pass the requirements[] from extract_compliance_matrix.',
          items: {
            type: 'object',
            properties: {
              requirement: { type: 'string', description: 'The obligation text (required).' },
              category: { type: 'string', description: 'submission | evaluation | technical | past_performance | pricing | admin | other (coerced if omitted/unknown).' },
              section: { type: 'string', description: 'The L/M/C clause label, e.g. "L.3.2" (optional).' },
              id: { type: 'string', description: 'Stable id, e.g. "REQ-001" (optional).' },
            },
            required: ['requirement'],
          },
        },
      },
      required: ['requirements'],
    },
  },
};

const REFEREE_COMPLIANCE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'referee_proposal_compliance',
    description:
      'The CLOSING step of a proposal: run an assembled draft past an INDEPENDENT compliance referee (a fresh model that ' +
      'did NOT write the draft) and get a per-requirement verdict — met / partial / missing — with a one-line evidence ' +
      'note and an overall compliance score. Pass the `requirements` from extract_compliance_matrix plus your `draft` ' +
      'text. The point is independence: the drafter thinks it is done; the referee catches the unmet "shall" items before ' +
      'submission. Fix every missing/partial item, then re-referee. grounded=false when no requirements OR no draft is ' +
      'supplied (it does not run) — a high score confirms coverage, not competitiveness.',
    parameters: {
      type: 'object',
      properties: {
        requirements: {
          type: 'array',
          description: 'The compliance matrix to check the draft against — pass the requirements[] from extract_compliance_matrix.',
          items: {
            type: 'object',
            properties: {
              requirement: { type: 'string', description: 'The obligation text (required).' },
              category: { type: 'string', description: 'submission | evaluation | technical | past_performance | pricing | admin | other (optional).' },
              section: { type: 'string', description: 'The L/M/C clause label, e.g. "L.3.2" (optional).' },
              id: { type: 'string', description: 'Stable id, e.g. "REQ-001" (optional).' },
            },
            required: ['requirement'],
          },
        },
        draft: { type: 'string', description: 'The assembled proposal draft text to evaluate (read up to the first 24,000 chars).' },
      },
      required: ['requirements', 'draft'],
    },
  },
};

const RECOMPETE_SOW_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'match_recompete_sow',
    description:
      "Given an EXPIRING contract's scope, find the open solicitation that is likely its recompete — by semantic SOW " +
      'similarity over Mindy\'s embedded sam_opportunities corpus. The payoff step of the recompete chain: ' +
      'get_expiring_contracts → an expiring contract → match_recompete_sow → the open opp (pairs with ' +
      'find_predecessor_award for who holds it now). Pass the expiring contract\'s `description` (title/scope/SOW text); ' +
      'optionally `naics` + `agency` to scope candidates. Confidence is honest — it needs BOTH a high top score AND a ' +
      'gap over the runner-up, so a cluster of similar SOWs returns no_confident_match (with candidates to review) rather ' +
      'than a false single answer. grounded=false = no SOW-bearing candidates in scope. Always verify via the SAM link.',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: "The expiring contract's title / scope / SOW text to match against the corpus." },
        naics: { type: 'string', description: 'Optional NAICS code to scope candidates (widens to 2-digit if the set is thin).' },
        agency: { type: 'string', description: 'Optional agency/department to scope candidates (matched against the buying department).' },
        piid: { type: 'string', description: 'Optional PIID of the expiring contract (telemetry only).' },
      },
      required: ['description'],
    },
  },
};

const STATEMENT_OF_WORK_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'extract_statement_of_work',
    description:
      'Pull the Statement of Work / PWS / SOO out of a solicitation as clean text to brief subcontractors or seed a ' +
      'technical response. Complements extract_compliance_matrix (requirements) and get_solicitation_documents (raw ' +
      'files): this detects the SOW block by heading boundaries over the COMBINED/inline body — so it recovers scope ' +
      'buried in a Section C blob — and falls back to a CLIN-derived "scope at a glance" from the pricing schedule. Pass ' +
      'ONE of: notice_id (fetches the doc text server-side) OR rfp_text. grounded=false = no SOW block detected — do NOT ' +
      'invent scope.',
    parameters: {
      type: 'object',
      properties: {
        notice_id: { type: 'string', description: 'SAM notice id (UUID) or solicitation number — fetches the doc text server-side.' },
        rfp_text: { type: 'string', description: 'The solicitation text directly (use when you already have it).' },
      },
    },
  },
};

const EVENT_SERIES_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_federal_event_series',
    description:
      'The curated calendar of RECURRING federal-contracting event series (AFCEA, NDIA, SAME, APEX Accelerators, GSA…) ' +
      'plus major annual conferences — "where do contractors network in my market year over year." Filter by agency, ' +
      'category (matchmaking / training / conference / industry_day…), or keyword. Complements search_federal_events ' +
      '(dated one-off SAM notices) with the standing series to put on the BD calendar. grounded=false = nothing matched ' +
      'the filter.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Filter to series serving this agency (multi-agency/government-wide series always included).' },
        category: { type: 'string', description: 'Category filter, e.g. matchmaking, training, conference, industry_day.' },
        query: { type: 'string', description: 'Free-text filter over name / notes / audience.' },
      },
    },
  },
};

const SBA_GOALING_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_sba_goaling_share',
    description:
      'The "is this a good small-business market?" read: the STATUTORY government-wide small-business goals (15 U.S.C. 644(g): Small ' +
      'Business 23% · WOSB 5% · SDB/8(a) 5% · SDVOSB 3% through FY2024 and 5% from FY2025 per Pub. L. 118-31 §863 · HUBZone 3%) set against an agency\'s ACTUAL set-aside ' +
      'obligations from USASpending, per category, with the gap and an above/below flag. It is a SET-ASIDE-BASED ' +
      'INDICATOR, not an official SBA goaling scorecard: every row carries measure "set_aside_code_share". NOTE: actuals measure dollars ' +
      'through set-aside CODES — a floor on, not identical to, the official SBA Scorecard small-business achievement ' +
      '(small firms also win full-and-open); it is not the Scorecard number and does not assert an agency\'s own ' +
      'negotiated goals. grounded=false = no agency matched.',
    parameters: {
      type: 'object',
      properties: {
        agency: { type: 'string', description: 'Agency name or abbreviation, e.g. "Department of Defense", "VA", "NASA".' },
        fiscal_year: { type: 'number', description: 'Fiscal year (defaults to the latest complete FY).' },
      },
      required: ['agency'],
    },
  },
};

// Ask Mindy only (hidden from public MCP: public-catalog-config.ts). BigQuery award warehouse.
const BUYING_OFFICES_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_buying_offices',
    description:
      'WHO BUYS this work in a place: contracting offices ranked by net obligated dollars, from federal contract ' +
      'actions (USASpending, prime contracts). Use for "who buys X in <city / metro / state>". Returns each office ' +
      'with its name, office code (a DoDAAC for Defense offices), agency and sub-agency, award count, obligated ' +
      'dollars and share, top NAICS, example award ids, top place-of-performance cities, and the customer (funding) ' +
      'offices behind it; rank_by:"funding" ranks the customer organizations instead. Location is PLACE OF ' +
      'PERFORMANCE: an office located elsewhere (e.g. a regional contracting center) is ranked for a city when the ' +
      'work it bought is performed there, so name the office AND where the work is. For a metro, pass the core city in `city` with the state: ' +
      'it expands to every city within metro_radius_miles (default 30) automatically; cities_without_rows lists requested cities that had nothing. Requires a state, NAICS ' +
      'or PSC. Default window: the latest three complete fiscal years. _meta.result_state "unavailable" (including ' +
      'incomplete_reason "scope_too_broad") is NOT a zero: narrow the window and retry.',
    parameters: {
      type: 'object',
      properties: {
        state: { type: 'string', description: 'US state, 2-letter code or full name (place of performance).' },
        city: { type: 'string', description: 'One city, or several comma-separated (place of performance).' },
        cities: { type: 'array', items: { type: 'string' }, description: 'Several cities, e.g. a metro core city plus suburbs.' },
        metro_radius_miles: { type: 'number', description: 'Metro radius in miles around a single core `city` (default 30; 0 = that city only).' },
        naics: { type: 'string', description: 'NAICS code(s) or prefixes, comma-separated, e.g. "561320" or "5613,5611". Staffing and clerical: 5613 (employment services) and 5611/5614 (office administrative and business support).' },
        psc: { type: 'string', description: 'PSC code(s) or prefixes, comma-separated, e.g. "R6" or "R699".' },
        fiscal_year: { type: 'number', description: 'One federal fiscal year (Oct 1 - Sep 30).' },
        fiscal_year_from: { type: 'number', description: 'First fiscal year of the window, inclusive.' },
        fiscal_year_to: { type: 'number', description: 'Last fiscal year of the window, inclusive.' },
        date_from: { type: 'string', description: 'Action date lower bound (YYYY-MM-DD). Overrides fiscal years.' },
        date_to: { type: 'string', description: 'Action date upper bound (YYYY-MM-DD).' },
        rank_by: { type: 'string', enum: ['awarding', 'funding'], description: '"awarding" (default) = contracting offices; "funding" = the customer organizations whose money it is.' },
        limit: { type: 'number', description: 'Offices to return (default 10, max 50).' },
      },
    },
  },
};

// Ask Mindy only (hidden from public MCP: public-catalog-config.ts). BigQuery + USASpending IDV records.
// Ask Mindy only (hidden from public MCP: public-catalog-config.ts). Warehouse district rollups.
const DISTRICT_PROFILE_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_district_contracting_profile',
    description:
      'Federal CONTRACT money in one CONGRESSIONAL DISTRICT, per fiscal year (default FY2021-FY2025): obligations, ' +
      'award counts, and the dollars and share won by small businesses, 8(a), minority-owned, Black American-owned, ' +
      'woman-owned, SDVOSB and HUBZone firms (each share is of the money where that fact is known, with its coverage), ' +
      'plus top agencies, sub-agencies, recipients (parent rollup), NAICS and set-aside types, and rank within the state. ' +
      'Two separate views, never added together: PLACE OF PERFORMANCE (where the work is done) and RECIPIENT LOCATION ' +
      "(the contractor's address). Today's district boundaries are applied to every year by default (district_basis " +
      '"current"); "original" uses the district reported at award. Use for district scorecards and "how much federal ' +
      'contracting reaches MS-02". Contracts only, no grants. result_state "unavailable" is NOT $0.',
    parameters: {
      type: 'object',
      properties: {
        congressional_district: { type: 'string', description: 'State plus district, e.g. "MS-02", "CA52", "NY 13", "AK-AL" (at-large). A bare number needs `state`.' },
        state: { type: 'string', description: 'US state (2-letter or name), only needed with a bare district number.' },
        district_basis: { type: 'string', enum: ['current', 'original'], description: '"current" (default): today\'s boundaries for every year. "original": the district reported at award.' },
        from_fy: { type: 'number', description: 'First fiscal year, inclusive (2015 or later). Default 2021.' },
        to_fy: { type: 'number', description: 'Last fiscal year, inclusive. Default 2025.' },
        top_n: { type: 'number', description: 'How many agencies / recipients / NAICS to list (1-25, default 10).' },
      },
      required: ['congressional_district'],
    },
  },
};

const VEHICLE_SPEND_MIX_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'get_vehicle_spend_mix',
    description:
      'HOW a market buys: net obligated dollars and share by contract VEHICLE type for a NAICS (optionally one ' +
      'awarding agency and/or place-of-performance state). Buckets: GSA Schedules (GSA-administered MAS), ' +
      'VA-administered Federal Supply Schedules, other schedules, VA BPAs, other agencies\' BPAs, GWACs, GSA ' +
      'multi-agency IDIQs (non-schedule), agency IDIQs, BOAs, standalone awards (no parent vehicle), and ' +
      '"vehicle type not established". Each bucket carries obligated $, share %, award count, the rule used, and ' +
      'how much of it is verified from USASpending\'s own IDV record versus typed from the PIID pattern ' +
      '(heuristic_obligated). Shares sum to ~100% of the net total; rollups give all schedules / all BPAs / all ' +
      'IDIQs+GWACs. Use for "how much X runs through GSA Schedules vs BPAs vs IDIQs". State the verified share and ' +
      'any heuristic or unresolved share when you answer. Default window: the latest three complete fiscal years.',
    parameters: {
      type: 'object',
      properties: {
        naics: { type: 'string', description: 'NAICS code or prefix (required), comma-separated for several, e.g. "561320".' },
        agency: { type: 'string', description: 'Optional awarding agency or sub-agency, exact name or common abbreviation (e.g. "VA", "Department of Veterans Affairs").' },
        state: { type: 'string', description: 'Optional place-of-performance state, 2-letter code or full name.' },
        fiscal_year: { type: 'number', description: 'One federal fiscal year.' },
        fiscal_year_from: { type: 'number', description: 'First fiscal year, inclusive.' },
        fiscal_year_to: { type: 'number', description: 'Last fiscal year, inclusive.' },
      },
      required: ['naics'],
    },
  },
};

const DRAFT_PROPOSAL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'draft_proposal',
    description:
      'Draft a FULL multi-section federal proposal response from a solicitation — the writing step after ' +
      'extract_compliance_matrix / build_proposal_structure. A two-pass engine (strategic outline → parallel ' +
      'per-section write) grounded in the caller\'s Vault (real past performance, identity, team) + a curated ' +
      'proposal-writing corpus. Auto-picks the section set: an RFP gets Executive Summary / Technical / ' +
      'Management / Past Performance / Pricing; a Sources Sought / RFI gets the cap-statement set — or pass ' +
      '`sections` to choose. Provide ONE of notice_id (fetches the SOW + body + attachment text server-side) OR ' +
      'rfp_text. Pass userEmail to load the caller\'s Vault (without it the draft leans generic and brackets ' +
      'more). This is a DRAFT: every [placeholder] is an unknown to fill with real data — grounded=false means ' +
      'nothing was drafted, so do NOT fabricate a proposal. Feed the output to export_proposal (.docx) and ' +
      'referee_proposal_compliance before submission.',
    parameters: {
      type: 'object',
      properties: {
        notice_id: { type: 'string', description: 'SAM notice id (UUID) or solicitation number — fetches the doc text server-side.' },
        rfp_text: { type: 'string', description: 'The solicitation text directly (use when you already have it, or notice_id has no extractable text).' },
        sections: {
          type: 'array',
          items: { type: 'string' },
          description: 'Which sections to draft. RFP: exec_summary, technical, management, past_performance, pricing. Cap statement: company_overview, cap_past_performance, capabilities, differentiators, poc. Omit to auto-pick.',
        },
        agency: { type: 'string', description: 'The buying agency (skips detection; grounds agency-specific framing).' },
      },
    },
  },
};

const DRAFT_PROPOSAL_SECTION_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'draft_proposal_section',
    description:
      'Draft ONE section of a federal proposal, vault+RAG grounded — for iterating on a single volume without ' +
      're-running the whole proposal. Pass section_type (RFP: exec_summary | technical | management | ' +
      'past_performance | pricing; cap statement: company_overview | cap_past_performance | capabilities | ' +
      'differentiators | poc) and ONE of notice_id (fetches the doc text server-side) OR rfp_text. Optionally pass ' +
      'requirements[] (from extract_compliance_matrix) so the section addresses its shall-statements one-to-one. ' +
      'Pass userEmail to ground it in the caller\'s Vault. A DRAFT: fill every [placeholder] with real data. ' +
      'grounded=false = nothing was drafted (invalid section or no source) — do NOT fabricate.',
    parameters: {
      type: 'object',
      properties: {
        section_type: { type: 'string', description: 'The section to draft, e.g. "technical", "past_performance", "exec_summary".' },
        notice_id: { type: 'string', description: 'SAM notice id (UUID) or solicitation number — fetches the doc text server-side.' },
        rfp_text: { type: 'string', description: 'The solicitation text directly (use when you already have it).' },
        agency: { type: 'string', description: 'The buying agency (skips detection).' },
        requirements: {
          type: 'array',
          description: 'Optional compliance matrix — pass requirements[] from extract_compliance_matrix so the section covers its shalls.',
          items: {
            type: 'object',
            properties: {
              requirement: { type: 'string', description: 'The obligation text (required).' },
              category: { type: 'string', description: 'submission | evaluation | technical | past_performance | pricing | admin | other (coerced if free-form).' },
              section: { type: 'string', description: 'The L/M/C clause label, e.g. "L.3.2" (optional).' },
              id: { type: 'string', description: 'Stable id, e.g. "REQ-001" (optional).' },
            },
            required: ['requirement'],
          },
        },
      },
      required: ['section_type'],
    },
  },
};

const EXPORT_PROPOSAL_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: 'export_proposal',
    description:
      'Assemble supplied proposal sections into a downloadable Word (.docx) file — the delivery step after ' +
      'draft_proposal (or your own drafted content). Pass sections[] (each { heading, text }) and an optional ' +
      'title; returns the document as base64 (docx_base64) plus filename, mime, and byte_size. Deterministic ' +
      'formatting only — it adds NOTHING and invents NOTHING; [placeholders] in the text carry through verbatim. ' +
      'grounded=false when no sections are supplied (empty document). Decode docx_base64 to save the file.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional document title rendered at the top.' },
        sections: {
          type: 'array',
          description: 'The proposal sections to write into the document, in order.',
          items: {
            type: 'object',
            properties: {
              heading: { type: 'string', description: 'The section heading (rendered as Heading 1).' },
              text: { type: 'string', description: 'The section body; blank lines split it into paragraphs.' },
            },
            required: ['heading', 'text'],
          },
        },
      },
      required: ['sections'],
    },
  },
};

/** All tools exposed over MCP in v1, each annotated with its credit price. */
export function listMcpTools(): Array<Record<string, unknown>> {
  const defs = [
    ...TIER1_TOOL_DEFS,
    ...TIER2_TOOL_DEFS,
    PLAYBOOK_TOOL_DEF,
    PRICING_INTEL_TOOL_DEF,
    INCUMBENT_FINANCIALS_TOOL_DEF,
    REGULATORY_DEMAND_TOOL_DEF,
    LEGISLATION_STATUS_TOOL_DEF,
    AWARD_DETAIL_TOOL_DEF,
    PREDECESSOR_AWARD_TOOL_DEF,
    SOLICITATION_INCUMBENT_TOOL_DEF,
    SAM_ENTITY_TOOL_DEF,
    SEARCH_CONTRACTORS_TOOL_DEF,
    AGENCY_INTEL_TOOL_DEF,
    GRANTS_TOOL_DEF,
    GOVCON_JOBS_TOOL_DEF,
    FORECASTS_TOOL_DEF,
    SBIR_TOOL_DEF,
    FIND_OPPORTUNITIES_TOOL_DEF,
    LOOKUP_SOLICITATION_TOOL_DEF,
    CURRENT_ACQUISITION_INTELLIGENCE_TOOL_DEF,
    MATCH_COMPANY_TO_PATHWAYS_TOOL_DEF,
    UNDERSTAND_CUSTOMER_TOOL_DEF,
    EXPIRING_CONTRACTS_TOOL_DEF,
    KEYWORD_COVERAGE_TOOL_DEF,
    IDV_CONTRACTS_TOOL_DEF,
    PAST_CONTRACTS_TOOL_DEF,
    ANNUAL_OBLIGATIONS_TOOL_DEF,
    NAICS_SPENDING_BY_YEAR_TOOL_DEF,
    MARKET_REPORT_TOOL_DEF,
    CAPABILITY_MATCH_TOOL_DEF,
    PURSUIT_DOSSIER_TOOL_DEF,
    ONE_CLICK_PROPOSAL_TOOL_DEF,
    GET_PROPOSAL_JOB_TOOL_DEF,
    VERIFY_M_SCALE_TOOL_DEF,
    CRM_CONTACTS_TOOL_DEF,
    SCHEDULE_MARKET_SEARCH_TOOL_DEF,
    LIST_MARKET_SCHEDULES_TOOL_DEF,
    COMPANY_PROFILE_TOOL_DEF,
    SAVE_PAST_PERFORMANCE_TOOL_DEF,
    UPDATE_MARKET_SCHEDULE_TOOL_DEF,
    DELETE_MARKET_SCHEDULE_TOOL_DEF,
    CONTRACTOR_AWARD_HISTORY_TOOL_DEF,
    MARKET_DEPTH_TOOL_DEF,
    SOLICITATION_DOCUMENTS_TOOL_DEF,
    FEDERAL_EVENTS_TOOL_DEF,
    SCAN_COMPLIANCE_TOOL_DEF,
    BID_DECISION_TOOL_DEF,
    FEDERAL_OSBP_TOOL_DEF,
    AGENCY_OPPS_BY_OFFICE_TOOL_DEF,
    SBLO_CONTACT_TOOL_DEF,
    FEDERAL_CONTACTS_TOOL_DEF,
    PODCAST_LESSONS_TOOL_DEF,
    AGENCY_BUDGET_TRENDS_TOOL_DEF,
    COMPANY_KEYWORDS_TOOL_DEF,
    AGENCY_SPENDING_DETAIL_TOOL_DEF,
    COMPLIANCE_MATRIX_TOOL_DEF,
    PROPOSAL_STRUCTURE_TOOL_DEF,
    REFEREE_COMPLIANCE_TOOL_DEF,
    RECOMPETE_SOW_TOOL_DEF,
    STATEMENT_OF_WORK_TOOL_DEF,
    EVENT_SERIES_TOOL_DEF,
    SBA_GOALING_TOOL_DEF,
    BUYING_OFFICES_TOOL_DEF,
    DISTRICT_PROFILE_TOOL_DEF,
    VEHICLE_SPEND_MIX_TOOL_DEF,
    DRAFT_PROPOSAL_TOOL_DEF,
    DRAFT_PROPOSAL_SECTION_TOOL_DEF,
    EXPORT_PROPOSAL_TOOL_DEF,
    GET_BALANCE_TOOL_DEF,
  ];
  return defs.map((d) => ({ ...d, _credits: TOOL_CREDITS[d.function.name] ?? 0, _tier: tierFor(d.function.name) }));
}

/** Is `name` a tool this server exposes? (Fast reject for unknown calls.) */
export function isMcpTool(name: string): boolean {
  return (
    TIER1_TOOL_NAMES.has(name) ||
    TIER2_TOOL_NAMES.has(name) ||
    name === 'get_winning_playbook' ||
    name === 'get_pricing_intel' ||
    name === 'get_incumbent_financials' ||
    name === 'get_regulatory_demand' ||
    name === 'get_legislation_status' ||
    name === 'get_award_detail' ||
    name === 'find_predecessor_award' ||
    name === 'get_solicitation_incumbent' ||
    name === 'lookup_sam_entity' ||
    name === 'search_contractors' ||
    name === 'get_agency_intel' ||
    name === 'search_grants' ||
    name === 'search_govcon_jobs' ||
    name === 'get_agency_forecasts' ||
    name === 'search_sbir' ||
    name === 'find_opportunities' ||
    name === 'lookup_solicitation' ||
    name === 'get_current_acquisition_intelligence' ||
    name === 'match_company_to_pathways' ||
    name === 'understand_customer' ||
    name === 'get_expiring_contracts' ||
    name === 'get_keyword_coverage' ||
    name === 'search_idv_contracts' ||
    name === 'search_past_contracts' ||
    name === 'get_recipient_annual_obligations' ||
    name === 'get_naics_spending_by_year' ||
    name === 'generate_market_report' ||
    name === 'capability_market_match' ||
    name === 'build_pursuit_dossier' ||
    name === 'one_click_proposal' ||
    name === 'get_proposal_job' ||
    name === 'verify_m_scale' ||
    name === 'add_contacts_to_crm' ||
    name === 'schedule_market_search' ||
    name === 'list_market_schedules' ||
    name === 'get_company_profile' ||
    name === 'save_past_performance' ||
    name === 'update_market_schedule' ||
    name === 'delete_market_schedule' ||
    name === 'get_contractor_award_history' ||
    name === 'assess_market_depth' ||
    name === 'get_solicitation_documents' ||
    name === 'search_federal_events' ||
    name === 'scan_proposal_compliance' ||
    name === 'evaluate_bid_decision' ||
    name === 'lookup_federal_osbp' ||
    name === 'search_agency_opps_by_office' ||
    name === 'get_sblo_contact' ||
    name === 'search_federal_contacts' ||
    name === 'search_podcast_lessons' ||
    name === 'get_agency_budget_trends' ||
    name === 'derive_company_keywords' ||
    name === 'get_agency_spending_detail' ||
    name === 'extract_compliance_matrix' ||
    name === 'build_proposal_structure' ||
    name === 'referee_proposal_compliance' ||
    name === 'match_recompete_sow' ||
    name === 'extract_statement_of_work' ||
    name === 'get_federal_event_series' ||
    name === 'get_sba_goaling_share' ||
    name === 'get_buying_offices' ||
    name === 'get_district_contracting_profile' ||
    name === 'get_vehicle_spend_mix' ||
    name === 'draft_proposal' ||
    name === 'draft_proposal_section' ||
    name === 'export_proposal' ||
    name === 'get_balance'
  );
}

/** The credit price for a tool (0 if unknown/free). */
export function creditsFor(name: string): number {
  return TOOL_CREDITS[name] ?? 0;
}

export interface McpToolRun {
  /** The tool's raw result (data-first; narration stays flag-gated). */
  result: Record<string, unknown>;
  /** Credits this call WOULD cost — Slice 3 debits this on success. */
  credits: number;
}

/**
 * Run a tool by name with model-supplied args, as the given identity. Reuses the
 * existing chat toolsets' execute(). Throws on an unknown tool (the transport maps
 * that to an MCP error). Does NOT debit — that's Slice 3.
 */
export async function runMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
): Promise<McpToolRun> {
  const run = await dispatchMcpTool(name, args, ctx);
  // P1-1 shared result contract: every result states whether it is a verified zero, unavailable,
  // or missing an argument it was given. Additive `_meta` fields only; never throws.
  try {
    annotateResultContract(run.result, args, toolParameters(name));
  } catch (err) {
    console.error('[runMcpTool] result contract annotation failed', name, err);
  }
  // Structured lag note (source + rule, no data date) on every time-series award result.
  try {
    annotateLag(name, run.result, args);
  } catch (err) {
    console.error('[runMcpTool] lag annotation failed', name, err);
  }
  return run;
}

let PARAMS_BY_NAME: Map<string, Record<string, unknown>> | null = null;
/** Declared JSON-schema parameters for a tool (from the same defs listMcpTools serves). */
export function toolParameters(name: string): { properties?: Record<string, { type?: string | string[]; enum?: unknown[] }> } | null {
  if (!PARAMS_BY_NAME) {
    PARAMS_BY_NAME = new Map();
    for (const d of listMcpTools()) {
      const fn = (d as { function?: { name?: string; parameters?: Record<string, unknown> } }).function;
      if (fn?.name) PARAMS_BY_NAME.set(fn.name, fn.parameters ?? {});
    }
  }
  return (PARAMS_BY_NAME.get(name) as { properties?: Record<string, { type?: string }> } | undefined) ?? null;
}

async function dispatchMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
): Promise<McpToolRun> {
  const credits = creditsFor(name);

  if (TIER1_TOOL_NAMES.has(name)) {
    // Public data — no user binding. Service-role client adapts to the minimal
    // Tier1Db structural interface (same client the chat route passes; the strict
    // supabase-js generics just don't match the loose interface at the type level).
    const result = await makeTier1Tools(getWriteClient() as unknown as Tier1Db).execute(name, args);
    return { result, credits };
  }

  if (TIER2_TOOL_NAMES.has(name)) {
    // Intelligence tools — user email is the BQ cold-lookup rate-limit key (the
    // Tier-2 cost guard carries over to the MCP edge, per the PRD acceptance gate).
    const result = await makeTier2Tools(ctx.userEmail).execute(name, args);
    return { result, credits };
  }

  if (name === 'get_winning_playbook') {
    const result = (await getWinningPlaybook({
      topic: String(args.topic ?? ''),
      naics_codes: Array.isArray(args.naics_codes) ? (args.naics_codes as string[]) : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_pricing_intel') {
    const result = (await getPricingIntel({
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_incumbent_financials') {
    const result = (await getIncumbentFinancials({
      company_name: String(args.company_name ?? ''),
      as_of_year: typeof args.as_of_year === 'number' ? args.as_of_year : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_regulatory_demand') {
    const result = (await getRegulatoryDemand({
      query: typeof args.query === 'string' ? args.query : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      document_type: (args.document_type as 'RULE' | 'PROPOSED_RULE' | 'NOTICE' | undefined) ?? undefined,
      days_back: typeof args.days_back === 'number' ? args.days_back : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_legislation_status') {
    const result = (await getLegislationStatus({
      query: typeof args.query === 'string' ? args.query : '',
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_award_detail') {
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const result = (await getAwardDetail({
      piid: str(args.piid),
      id: str(args.id),
      parent_piid: str(args.parent_piid),
      agency: str(args.agency),
      recipient: str(args.recipient),
      recipient_uei: str(args.recipient_uei),
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'find_predecessor_award') {
    const result = (await findPredecessor({
      naics_code: typeof args.naics_code === 'string' ? args.naics_code : undefined,
      agency_name: typeof args.agency_name === 'string' ? args.agency_name : undefined,
      title: typeof args.title === 'string' ? args.title : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_solicitation_incumbent') {
    const result = (await getSolicitationIncumbent({
      solicitation_number: typeof args.solicitation_number === 'string' ? args.solicitation_number : undefined,
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
    }, { samCacheOnly: ctx.samCacheOnly === true })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'lookup_sam_entity') {
    const result = (await lookupSamEntity({
      uei: typeof args.uei === 'string' ? args.uei : undefined,
      name: typeof args.name === 'string' ? args.name : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    }, { cacheOnly: ctx.samCacheOnly === true })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_contractors') {
    const result = (await searchContractors({
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      sort_by:
        args.sort_by === 'total_obligated' || args.sort_by === 'award_count' || args.sort_by === 'recipient_name'
          ? args.sort_by
          : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_agency_intel') {
    const result = (await getAgencyIntel({
      agency: typeof args.agency === 'string' ? args.agency : '',
      fiscal_year: typeof args.fiscal_year === 'number' ? args.fiscal_year : undefined,
      program_keyword: typeof args.program_keyword === 'string' ? args.program_keyword : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_grants') {
    const result = (await grantsSearch({
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      category: typeof args.category === 'string' ? args.category : undefined,
      status: args.status === 'posted' || args.status === 'forecasted' || args.status === 'closed' || args.status === 'archived' ? args.status : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_govcon_jobs') {
    const result = (await govconJobsSearch({
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      clearance: args.clearance === 'required' || args.clearance === 'none-stated' ? args.clearance : undefined,
      remote_only: args.remote_only === true,
      days: typeof args.days === 'number' ? args.days : undefined,
      series: typeof args.series === 'string' ? args.series : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_agency_forecasts') {
    const result = (await agencyForecasts({
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      set_aside: typeof args.set_aside === 'string' ? args.set_aside : undefined,
      fiscal_year: typeof args.fiscal_year === 'string' ? args.fiscal_year : undefined,
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_sbir') {
    const result = (await sbirSearch({
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      phase: args.phase === '1' || args.phase === '2' || args.phase === 'all' ? args.phase : undefined,
      source: args.source === 'nih' || args.source === 'dod' || args.source === 'multisite' || args.source === 'all' ? args.source : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }


  if (name === 'understand_customer') {
    const result = (await understandCustomerTool({
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'find_opportunities') {
    const timeframe =
      args.timeframe && typeof args.timeframe === 'object' && !Array.isArray(args.timeframe)
        ? (args.timeframe as Record<string, unknown>)
        : undefined;
    const horizons =
      args.horizons && typeof args.horizons === 'object' && !Array.isArray(args.horizons)
        ? (args.horizons as Record<string, unknown>)
        : undefined;
    const advanced =
      args.advanced && typeof args.advanced === 'object' && !Array.isArray(args.advanced)
        ? (args.advanced as Record<string, unknown>)
        : undefined;
    const result = (await findOpportunitiesTool({
      query: typeof args.query === 'string' ? args.query : '',
      location: typeof args.location === 'string' ? args.location : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      set_aside: typeof args.set_aside === 'string' ? args.set_aside : undefined,
      timeframe: timeframe
        ? {
            open_closing_days: typeof timeframe.open_closing_days === 'number' ? timeframe.open_closing_days : undefined,
            recompete_months: typeof timeframe.recompete_months === 'number' ? timeframe.recompete_months : undefined,
            forecast_include_past: typeof timeframe.forecast_include_past === 'boolean' ? timeframe.forecast_include_past : undefined,
          }
        : undefined,
      horizons: horizons
        ? {
            open_now: typeof horizons.open_now === 'boolean' ? horizons.open_now : undefined,
            coming_back: typeof horizons.coming_back === 'boolean' ? horizons.coming_back : undefined,
            coming_soon: typeof horizons.coming_soon === 'boolean' ? horizons.coming_soon : undefined,
          }
        : undefined,
      limit_per_horizon: typeof args.limit_per_horizon === 'number' ? args.limit_per_horizon : undefined,
      offset_per_horizon: typeof args.offset_per_horizon === 'number' ? args.offset_per_horizon : undefined,
      advanced: advanced
        ? {
            naics: typeof advanced.naics === 'string' ? advanced.naics : undefined,
            psc: typeof advanced.psc === 'string' ? advanced.psc : undefined,
            keyword_exact: typeof advanced.keyword_exact === 'string' ? advanced.keyword_exact : undefined,
          }
        : undefined,
      uei: typeof args.uei === 'string' ? args.uei : undefined,
      states: Array.isArray(args.states)
        ? (args.states as unknown[]).filter((s): s is string => typeof s === 'string')
        : typeof args.states === 'string' ? args.states : undefined,
      stage: typeof args.stage === 'string' ? args.stage : undefined,
    }, { samCacheOnly: ctx.samCacheOnly === true })) as unknown as Record<string, unknown>;
    // Result contract: report the coerced arguments the tool DID apply, so a string `states`
    // (schema: array) or a normalized `stage` ("market research" -> MARKET_RESEARCH) is not
    // reported as ignored. An unrecognizable stage stays reported (the enum check flags it).
    const meta = (result._meta && typeof result._meta === 'object' ? result._meta : (result._meta = {})) as Record<string, unknown>;
    const applied = { ...((meta.applied_filters as Record<string, unknown>) ?? {}) };
    if (typeof args.states === 'string' && args.states.trim()) applied.states = args.states;
    const stageGroup = typeof args.stage === 'string' ? parseStageGroup(args.stage) : null;
    if (stageGroup && stageGroup !== 'invalid') applied.stage = stageGroup;
    if (Object.keys(applied).length) meta.applied_filters = applied;
    return { result, credits };
  }

  if (name === 'lookup_solicitation') {
    const result = (await lookupSolicitationTool(
      {
        query: typeof args.query === 'string' ? args.query : '',
        confirm_notice_id: typeof args.confirm_notice_id === 'string' ? args.confirm_notice_id : undefined,
      },
      { userEmail: ctx.userEmail },
    )) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_current_acquisition_intelligence') {
    const strArr = (v: unknown): string[] | undefined =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
    const result = (await currentAcquisitionIntelligenceTool({
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      office: typeof args.office === 'string' ? args.office : undefined,
      dodaac: typeof args.dodaac === 'string' ? args.dodaac : undefined,
      capability: typeof args.capability === 'string' ? args.capability : undefined,
      keywords: strArr(args.keywords),
      naics: strArr(args.naics),
      psc: strArr(args.psc),
      notice_ids: strArr(args.notice_ids),
      contract_ids: strArr(args.contract_ids),
      piids: strArr(args.piids),
      window_days: typeof args.window_days === 'number' ? args.window_days : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'match_company_to_pathways') {
    const result = (await matchCompanyToPathwaysTool({
      uei: typeof args.uei === 'string' ? args.uei : undefined,
      company_name: typeof args.company_name === 'string' ? args.company_name : undefined,
      cage: typeof args.cage === 'string' ? args.cage : undefined,
      cai: args.cai,
      include_owner_asserted: args.include_owner_asserted === true,
      actor: typeof ctx?.userEmail === 'string' ? ctx.userEmail : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_expiring_contracts') {
    // Strings, comma lists and arrays all reach the tool; it normalizes them and reports any
    // value it could not apply (it never silently drops one — the R1/R2 defect).
    const listArg = (v: unknown): string | string[] | undefined =>
      typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => String(x)) : typeof v === 'number' ? String(v) : undefined;
    const result = (await expiringContracts({
      naics: listArg(args.naics),
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      state: listArg(args.state),
      months_window: typeof args.months_window === 'number' ? args.months_window : undefined,
      months_min: typeof args.months_min === 'number' ? args.months_min : undefined,
      min_value: typeof args.min_value === 'number' ? args.min_value : undefined,
      max_value: typeof args.max_value === 'number' ? args.max_value : undefined,
      likelihood: args.likelihood === 'high' || args.likelihood === 'medium' || args.likelihood === 'low' ? args.likelihood : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      offset: typeof args.offset === 'number' ? args.offset : undefined,
      eligible_set_asides: Array.isArray(args.eligible_set_asides) ? args.eligible_set_asides.map((x) => String(x)) : typeof args.eligible_set_asides === 'string' ? args.eligible_set_asides.split(',').map((x) => x.trim()).filter(Boolean) : undefined,
      max_offers: typeof args.max_offers === 'number' ? args.max_offers : undefined,
      competition: args.competition === 'not_competed' ? 'not_competed' : undefined,
    }, { competition: true })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_keyword_coverage') {
    const result = (await getKeywordCoverage({
      keyword: typeof args.keyword === 'string' ? args.keyword : '',
      coverage_target: typeof args.coverage_target === 'number' ? args.coverage_target : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_idv_contracts') {
    const result = (await idvContracts({
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      psc: typeof args.psc === 'string' ? args.psc : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      state_scope:
        args.state_scope === 'recipient' || args.state_scope === 'pop' || args.state_scope === 'both'
          ? args.state_scope
          : undefined,
      min_value: typeof args.min_value === 'number' ? args.min_value : undefined,
      date_from: typeof args.date_from === 'string' ? args.date_from : undefined,
      date_to: typeof args.date_to === 'string' ? args.date_to : undefined,
      search_type: args.search_type === 'idv' || args.search_type === 'task' ? args.search_type : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      page: typeof args.page === 'number' ? args.page : undefined,
      vehicle: typeof args.vehicle === 'string' ? args.vehicle : undefined,
      parent_id: typeof args.parent_id === 'string' ? args.parent_id : undefined,
      work: typeof args.work === 'string' ? args.work : undefined,
      lead_months: typeof args.lead_months === 'number' ? args.lead_months : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_recipient_annual_obligations') {
    const result = (await getAnnualObligations({
      recipient: typeof args.recipient === 'string' ? args.recipient : '',
      from_fy: typeof args.from_fy === 'number' ? args.from_fy : undefined,
      to_fy: typeof args.to_fy === 'number' ? args.to_fy : undefined,
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_naics_spending_by_year') {
    const result = (await naicsSpendingByYear({
      naics: typeof args.naics === 'string' || Array.isArray(args.naics) ? (args.naics as string | string[]) : '',
      from_fy: typeof args.from_fy === 'number' ? args.from_fy : undefined,
      to_fy: typeof args.to_fy === 'number' ? args.to_fy : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_past_contracts') {
    const result = (await searchPastContracts({
      state: typeof args.state === 'string' ? args.state : undefined,
      state_scope:
        args.state_scope === 'pop' || args.state_scope === 'recipient' || args.state_scope === 'both'
          ? args.state_scope
          : undefined,
      congressional_district: typeof args.congressional_district === 'string' ? args.congressional_district : undefined,
      district_basis: args.district_basis === 'original' || args.district_basis === 'current' ? args.district_basis : undefined,
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      psc: typeof args.psc === 'string' ? args.psc : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      recipient: typeof args.recipient === 'string' ? args.recipient : undefined,
      min_value: typeof args.min_value === 'number' ? args.min_value : undefined,
      date_from: typeof args.date_from === 'string' ? args.date_from : undefined,
      date_to: typeof args.date_to === 'string' ? args.date_to : undefined,
      include_idv: typeof args.include_idv === 'boolean' ? args.include_idv : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      piid_prefix: typeof args.piid_prefix === 'string' ? args.piid_prefix : undefined,
      include_status: args.include_status === true,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'generate_market_report') {
    const result = (await generateMarketReport({
      keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      set_aside: typeof args.set_aside === 'string' ? args.set_aside : undefined,
      client_name: typeof args.client_name === 'string' ? args.client_name : undefined,
      // Report OWNER comes from the VERIFIED caller (ctx.userEmail) — never from args.
      userEmail: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'capability_market_match') {
    const result = (await capabilityMarketMatch({
      description: typeof args.description === 'string' ? args.description : undefined,
      capabilities: Array.isArray(args.capabilities) ? (args.capabilities as string[]) : undefined,
      past_performance: Array.isArray(args.past_performance) ? (args.past_performance as string[]) : undefined,
      client_name: typeof args.client_name === 'string' ? args.client_name : undefined,
      // Owner comes from the VERIFIED caller (ctx.userEmail) — never from args.
      userEmail: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'build_pursuit_dossier') {
    const result = (await buildPursuitDossier({
      solicitation_number: typeof args.solicitation_number === 'string' ? args.solicitation_number : undefined,
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      client_name: typeof args.client_name === 'string' ? args.client_name : undefined,
      userEmail: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'one_click_proposal') {
    const result = (await oneClickProposal({
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      rfp_text: typeof args.rfp_text === 'string' ? args.rfp_text : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      title: typeof args.title === 'string' ? args.title : undefined,
      async: typeof args.async === 'boolean' ? args.async : undefined,
      userEmail: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_proposal_job') {
    const result = (await getProposalJobTool({
      job_id: typeof args.job_id === 'string' ? args.job_id : undefined,
      userEmail: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'verify_m_scale') {
    const result = (await verifyMScale({
      naics: typeof args.naics === 'string' ? args.naics : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'add_contacts_to_crm') {
    // Identity comes from the VERIFIED caller (ctx.userEmail) — never from args.
    const result = (await addContactsToCrm({
      userEmail: ctx.userEmail,
      contacts: Array.isArray(args.contacts) ? (args.contacts as CrmContactInput[]) : [],
      tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'schedule_market_search') {
    // Pass cadence strings through — scheduleMarketSearch / createSavedSearch reject
    // unsupported values explicitly (never silently default to daily).
    const result = (await scheduleMarketSearch({
      userEmail: ctx.userEmail,
      name: typeof args.name === 'string' ? args.name : '',
      filters:
        args.filters && typeof args.filters === 'object' && !Array.isArray(args.filters)
          ? (args.filters as Record<string, unknown>)
          : {},
      mode: args.mode === 'recompete' ? 'recompete' : args.mode === 'open' ? 'open' : undefined,
      alert_frequency: typeof args.alert_frequency === 'string' ? args.alert_frequency : undefined,
      alerts_enabled: typeof args.alerts_enabled === 'boolean' ? args.alerts_enabled : undefined,
      bbox:
        args.bbox && typeof args.bbox === 'object' && !Array.isArray(args.bbox)
          ? (args.bbox as { w: number; s: number; e: number; n: number })
          : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_company_profile') {
    // Owner comes from the VERIFIED caller — never from args.
    const result = (await getCompanyProfile({ userEmail: ctx.userEmail, vaultEmail: ctx.vaultEmail })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'save_past_performance') {
    // Owner comes from the VERIFIED caller — never from args.
    // Writes only to the caller's own record — never a coach's client workspace (ctx.vaultEmail).
    const result = (await savePastPerformance({ ...args, userEmail: ctx.userEmail, vaultEmail: undefined })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'list_market_schedules') {
    const result = (await listMarketSchedules({ userEmail: ctx.userEmail })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'update_market_schedule') {
    const result = (await updateMarketSchedule({
      userEmail: ctx.userEmail,
      schedule_id: typeof args.schedule_id === 'string' ? args.schedule_id : '',
      name: typeof args.name === 'string' ? args.name : undefined,
      alert_frequency: typeof args.alert_frequency === 'string' ? args.alert_frequency : undefined,
      alerts_enabled: typeof args.alerts_enabled === 'boolean' ? args.alerts_enabled : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'delete_market_schedule') {
    const result = (await deleteMarketSchedule({
      userEmail: ctx.userEmail,
      schedule_id: typeof args.schedule_id === 'string' ? args.schedule_id : '',
      confirm: args.confirm === true,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_contractor_award_history') {
    const result = (await contractorAwardHistory({
      company: typeof args.company === 'string' ? args.company : undefined,
      uei: typeof args.uei === 'string' ? args.uei : undefined,
      award_limit: typeof args.award_limit === 'number' ? args.award_limit : undefined,
      actor: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'assess_market_depth') {
    const result = (await assessMarketDepth({
      naics: typeof args.naics === 'string' ? args.naics : '',
      state: typeof args.state === 'string' ? args.state : undefined,
      set_aside: typeof args.set_aside === 'string' ? args.set_aside : undefined,
      include_emerging: typeof args.include_emerging === 'boolean' ? args.include_emerging : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_federal_events') {
    const result = (await searchFederalEvents({
      agency: typeof args.agency === 'string' ? args.agency : '',
      state: typeof args.state === 'string' || Array.isArray(args.state) ? (args.state as string | string[]) : undefined,
      near: typeof args.near === 'string' ? args.near : undefined,
      months_ahead: typeof args.months_ahead === 'number' ? args.months_ahead : undefined,
      include_ai_discovery: args.include_ai_discovery === true,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      include_ics: args.include_ics === true,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_solicitation_documents') {
    const result = (await solicitationDocuments({
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : '',
      text_limit: typeof args.text_limit === 'number' ? args.text_limit : undefined,
      text_offset: typeof args.text_offset === 'number' ? args.text_offset : undefined,
      documents: Array.isArray(args.documents)
        ? (args.documents as Array<{ document_id?: string; offset?: number; limit?: number }>)
        : undefined,
      document_ids: Array.isArray(args.document_ids) ? (args.document_ids as string[]) : undefined,
      continuation: typeof args.continuation === 'string' ? args.continuation : undefined,
      // The VERIFIED caller from the transport — never an argument — binds continuation tokens.
      userEmail: ctx.userEmail,
    }, { samCacheOnly: ctx.samCacheOnly === true })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'scan_proposal_compliance') {
    const result = scanProposalCompliance({
      requirements: Array.isArray(args.requirements)
        ? (args.requirements as Array<{ id?: string; requirement: string; category?: string; section?: string }>)
        : [],
      draft_text: typeof args.draft_text === 'string' ? args.draft_text : '',
      sections: Array.isArray(args.sections) ? (args.sections as Array<{ label: string; text: string }>) : undefined,
      bidder_set_asides: Array.isArray(args.bidder_set_asides) ? (args.bidder_set_asides as string[]) : undefined,
    }) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'evaluate_bid_decision') {
    const result = evaluateBidDecisionTool({
      gates: args.gates && typeof args.gates === 'object' ? (args.gates as Record<string, boolean>) : undefined,
      ratings: args.ratings && typeof args.ratings === 'object' ? (args.ratings as Record<string, number>) : undefined,
    }) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'lookup_federal_osbp') {
    const result = lookupFederalOsbp({
      agency: typeof args.agency === 'string' ? args.agency : '',
    }) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_agency_opps_by_office') {
    const result = (await searchAgencyOppsByOffice({
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      dodaac: typeof args.dodaac === 'string' ? args.dodaac : undefined,
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      state: typeof args.state === 'string' ? args.state : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_sblo_contact') {
    const result = (await getSbloContact({
      company: typeof args.company === 'string' ? args.company : '',
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_federal_contacts') {
    const result = (await searchFederalContacts({
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      dodaac: typeof args.dodaac === 'string' ? args.dodaac : undefined,
      office: typeof args.office === 'string' ? args.office : undefined,
      role: typeof args.role === 'string' ? args.role : undefined,
      search: typeof args.search === 'string' ? args.search : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'search_podcast_lessons') {
    const result = (await searchPodcastLessons({
      query: typeof args.query === 'string' ? args.query : '',
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_agency_budget_trends') {
    const result = (await getAgencyBudgetTrends({
      agency: typeof args.agency === 'string' ? args.agency : '',
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'derive_company_keywords') {
    const result = (await deriveCompanyKeywords({
      description: typeof args.description === 'string' ? args.description : undefined,
      past_performance: Array.isArray(args.past_performance) ? (args.past_performance as string[]) : undefined,
      capabilities: Array.isArray(args.capabilities) ? (args.capabilities as string[]) : undefined,
      code_titles: Array.isArray(args.code_titles) ? (args.code_titles as string[]) : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
      brand_exclude: Array.isArray(args.brand_exclude) ? (args.brand_exclude as string[]) : undefined,
      naics: Array.isArray(args.naics) ? (args.naics as string[]) : undefined,
      include_market_terms: typeof args.include_market_terms === 'boolean' ? args.include_market_terms : true,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_agency_spending_detail') {
    const result = (await getAgencySpendingDetailTool({
      agency: typeof args.agency === 'string' ? args.agency : '',
      fiscal_year: typeof args.fiscal_year === 'number' ? args.fiscal_year : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'extract_compliance_matrix') {
    const result = (await extractComplianceMatrix({
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      rfp_text: typeof args.rfp_text === 'string' ? args.rfp_text : undefined,
      userEmail: ctx.userEmail,
      ...(ctx.samCacheOnly ? { samCacheOnly: true } : {}),
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'build_proposal_structure') {
    const result = buildProposalStructureTool({
      requirements: Array.isArray(args.requirements)
        ? (args.requirements as ProposalStructureInputReq[])
        : [],
    }) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'referee_proposal_compliance') {
    const result = (await refereeProposalCompliance({
      requirements: Array.isArray(args.requirements) ? (args.requirements as RefereeInputReq[]) : [],
      draft: typeof args.draft === 'string' ? args.draft : '',
      userEmail: ctx.userEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'match_recompete_sow') {
    const result = (await matchRecompeteSowTool({
      description: typeof args.description === 'string' ? args.description : '',
      naics: typeof args.naics === 'string' ? args.naics : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      piid: typeof args.piid === 'string' ? args.piid : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'extract_statement_of_work') {
    const result = (await extractStatementOfWork({
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      rfp_text: typeof args.rfp_text === 'string' ? args.rfp_text : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_federal_event_series') {
    const result = getFederalEventSeries({
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      category: typeof args.category === 'string' ? args.category : undefined,
      query: typeof args.query === 'string' ? args.query : undefined,
    }) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_buying_offices') {
    // Raw args on purpose: the tool normalizes arrays / comma lists / state names itself and
    // reports anything it could not apply in _meta.ignored_args (P1-1 contract).
    const { readDirectoryOfficeNames } = await import('@/lib/gov-contacts/directory-office-name');
    const result = (await getBuyingOffices(args, undefined, new Date(), {
      lookup: readDirectoryOfficeNames,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_district_contracting_profile') {
    const result = (await getDistrictProfileTool(args)) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_vehicle_spend_mix') {
    const result = (await getVehicleSpendMix(args)) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_sba_goaling_share') {
    const result = (await getSbaGoalingShare({
      agency: typeof args.agency === 'string' ? args.agency : '',
      fiscal_year: typeof args.fiscal_year === 'number' ? args.fiscal_year : undefined,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'draft_proposal') {
    const result = (await draftProposal({
      rfp_text: typeof args.rfp_text === 'string' ? args.rfp_text : undefined,
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      sections: Array.isArray(args.sections) ? (args.sections as string[]) : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      userEmail: ctx.userEmail,
      vaultEmail: ctx.vaultEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'draft_proposal_section') {
    const result = (await draftProposalSection({
      section_type: typeof args.section_type === 'string' ? args.section_type : '',
      rfp_text: typeof args.rfp_text === 'string' ? args.rfp_text : undefined,
      notice_id: typeof args.notice_id === 'string' ? args.notice_id : undefined,
      agency: typeof args.agency === 'string' ? args.agency : undefined,
      requirements: Array.isArray(args.requirements)
        ? (args.requirements as Array<{ requirement: string; category?: string; section?: string; id?: string }>)
        : undefined,
      userEmail: ctx.userEmail,
      vaultEmail: ctx.vaultEmail,
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'export_proposal') {
    const result = (await exportProposal({
      title: typeof args.title === 'string' ? args.title : undefined,
      sections: Array.isArray(args.sections)
        ? (args.sections as Array<{ heading: string; text: string }>)
        : [],
    })) as unknown as Record<string, unknown>;
    return { result, credits };
  }

  if (name === 'get_balance') {
    // Which account is this connector signed into? Only the VERIFIED caller (ctx.userEmail) —
    // never an arg — so a user can tell a low balance from a wrong-account connection.
    const signedIn = {
      account: ctx.userEmail,
      account_hint:
        'If this is not the Mindy account you expected: in an AI app, disconnect and reconnect Mindy in its ' +
        'connector settings while signed into the right Mindy account; with an API key, use a key issued to that account.',
    };
    // The balance the next call actually spends (credit-account.ts): a pooled Team member's
    // calls bill the TEAM pool and never their personal balance, so reporting the personal
    // balance alone told a funded team "0 credits". Same source as the app's Credits console.
    const account = await creditAccountFor(ctx.userEmail);
    if (!account.pool) {
      // Unknown is never 0 (#1975): a failed balance read reports "unknown", never "0 credits". It still names the
      // verified account, so a wrong-account connection can be spotted even while the balance read is down.
      // Keyed on SPENDABLE, not the personal read: when the payer lookup fails (a Team member's pool cannot be
      // resolved) the personal balance is readable but is NOT what the next call spends, so it must not be shown
      // as `balance` (Codex round 3 on #2998).
      if (account.spendable === null || account.personalBalance === null) {
        // Marked DEGRADED per the registry's result contract (grounded:false + degraded:true → result_state
        // 'unavailable'), so metering logs a system failure, never a success (Codex on #2998).
        return {
          result: {
            balance: 'unknown',
            ...signedIn,
            note: 'Your credit balance is temporarily unavailable. Please try again in a moment.',
            _meta: { grounded: false, degraded: true, degraded_reason: account.personalBalance === null ? 'balance_read_failed' : 'payer_unresolved', result_state: 'unavailable' },
          },
          credits,
        };
      }
      // Same balance shape for everyone not on a Team pool, plus the signed-in account.
      return { result: { balance: account.personalBalance, ...signedIn }, credits };
    }
    // A failed pool read is "unknown" (number | "unknown"), never null a client could coerce to 0, and the result is
    // marked degraded like the personal case (Codex on #2998).
    const poolUnknown = account.spendable === null;
    return {
      result: {
        balance: account.spendable ?? 'unknown',
        ...signedIn,
        billed_to: 'team_pool',
        team: {
          name: account.pool.orgName,
          balance: account.pool.balance ?? 'unknown',
          monthly_credits: account.pool.monthlyCredits,
          seats: account.pool.seatLimit,
        },
        personal_balance: account.personalBalance ?? 'unknown',
        note: poolUnknown
          ? 'Your tool calls are billed to your team\'s shared credit pool, whose balance is temporarily unavailable. Please try again in a moment.'
          : 'Your tool calls are billed to your team\'s shared credit pool, not your personal balance.',
        ...(poolUnknown ? { _meta: { grounded: false, degraded: true, degraded_reason: 'pool_balance_read_failed', result_state: 'unavailable' } } : {}),
      },
      credits,
    };
  }

  throw new Error(`Unknown MCP tool: ${name}`);
}
