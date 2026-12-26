/**
 * Mindy MCP server — Phase 0 spike (stdio transport).
 *
 * Exposes Mindy's GovCon intelligence tools to ANY MCP-capable agent (Claude
 * Desktop, Cursor, a customer's own tool) — including `get_winning_playbook`, the
 * proprietary teaching corpus, which is the one Pro-gated tool on the surface.
 * (Pulled 2026-07-29, restored 2026-08-06 with the Pro entitlement check fixed.)
 *
 * Transport: local stdio. Claude Desktop / Cursor spawn this process and speak
 * MCP over stdin/stdout. NO network port, NO auth in Phase 0 — it runs on the
 * operator's own machine against the operator's own env. Auth + credit ledger +
 * hosted HTTP transport are Phase 1+.
 *
 * Run: `npm run mcp:dev` (see scripts/mcp-dev.mjs) — that loads env then launches
 * this file via tsx. Do NOT `console.log` anything here: stdout is the MCP wire.
 * All diagnostics go to stderr (console.error).
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getWinningPlaybook } from './tools/winning-playbook';
import { getPricingIntel } from './tools/pricing-intel';
import { getIncumbentFinancials } from './tools/incumbent-financials';
import { getRegulatoryDemand } from './tools/regulatory-demand';
import { getAwardDetail } from './tools/award-detail';
import { findPredecessor } from './tools/predecessor-award';
import { lookupSamEntity } from './tools/sam-entity';
import { searchContractors } from './tools/search-contractors';
import { getAgencyIntel } from './tools/agency-intel';
import { getLegislationStatus } from './tools/legislation-status';
import { grantsSearch } from './tools/grants';
import { govconJobsSearch } from './tools/govcon-jobs';
import { agencyForecasts } from './tools/forecasts';
import { sbirSearch } from './tools/sbir';
import { expiringContracts } from './tools/expiring-contracts';
import { findOpportunitiesTool } from './tools/find-opportunities';
import { lookupSolicitationTool } from './tools/lookup-solicitation';
import { currentAcquisitionIntelligenceTool } from './tools/current-acquisition-intelligence';
import { matchCompanyToPathwaysTool } from './tools/match-company-to-pathways';
import { understandCustomerTool } from './tools/understand-customer';
import { getKeywordCoverage } from './tools/keyword-coverage';
import { idvContracts } from './tools/idv-contracts';
import { searchPastContracts } from './tools/past-contracts';
import { getAnnualObligations as annualObligations } from './tools/annual-obligations';
import { annotateLag } from '@/lib/mcp/lag-note';
import { generateMarketReport } from './tools/market-report';
import { addContactsToCrm } from './tools/crm-contacts';
import {
  deleteMarketSchedule,
  listMarketSchedules,
  scheduleMarketSearch,
  updateMarketSchedule,
} from './tools/schedule-market-search';
import { getCompanyProfile, savePastPerformance } from './tools/company-profile';
import { contractorAwardHistory } from './tools/contractor-award-history';
import { assessMarketDepth } from './tools/market-depth';
import { solicitationDocuments } from './tools/solicitation-documents';
import { searchFederalEvents } from './tools/federal-events';
import { scanProposalCompliance } from './tools/scan-compliance';
import { evaluateBidDecisionTool } from './tools/bid-decision';
import { lookupFederalOsbp } from './tools/federal-osbp';
import { searchAgencyOppsByOffice } from './tools/agency-opps-by-office';
import { officeEarlySignal } from './tools/office-early-signal';
import { getSbloContact } from './tools/sblo-contact';
import { searchFederalContacts } from './tools/federal-contacts';
import { searchPodcastLessons } from './tools/podcast-lessons';
import { getAgencyBudgetTrends } from './tools/agency-budget-trends';
import { deriveCompanyKeywords } from './tools/company-keywords';
import { getAgencySpendingDetailTool } from './tools/agency-spending-detail';
import { extractComplianceMatrix } from './tools/compliance-matrix';
import { buildProposalStructureTool } from './tools/proposal-structure';
import { refereeProposalCompliance } from './tools/referee-compliance';
import { matchRecompeteSowTool } from './tools/recompete-sow';
import { extractStatementOfWork } from './tools/statement-of-work';
import { getFederalEventSeries } from './tools/event-series';
import { getSbaGoalingShare } from './tools/sba-goaling';
import { naicsSpendingByYear } from './tools/naics-spending-by-year';
import { draftProposal, draftProposalSection } from './tools/draft-proposal';
import { exportProposal } from './tools/export-proposal';
import {
  MCP_CONNECTOR_INSTRUCTIONS,
  SCHEDULE_MARKET_SEARCH_DESCRIPTION,
  SCHEDULE_MARKET_SEARCH_TITLE,
} from '@/lib/mcp/schedule-discovery';

const server = new McpServer(
  {
    name: 'mindy-govcon',
    version: '0.1.0',
  },
  {
    instructions: MCP_CONNECTOR_INSTRUCTIONS,
  },
);

server.registerTool(
  'get_winning_playbook',
  {
    title: 'Get Winning Playbook',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "Retrieve GovCon Giants' proprietary coaching on HOW TO WIN a specific federal " +
      'contracting scenario — pulled from 8 years of course, proposal-template, and ' +
      'podcast-guest content. This is teaching intelligence, NOT a public data lookup: ' +
      'it answers "how do I actually win this," which no free API (SAM, USASpending) ' +
      'contains. Optionally pass NAICS codes to also get a real contractor win story ' +
      'matched to that industry. Returns grounded=false when the corpus has no match — ' +
      'in that case tell the user there is no coaching content, do not invent advice. ' +
      'Mindy Pro only on the hosted surface — a non-Pro caller gets a clean ' +
      '`requires_pro` message and is NOT charged.',
    inputSchema: {
      topic: z
        .string()
        .min(3)
        .describe(
          'The scenario in plain language, e.g. "win an 8(a) construction recompete at the VA" ' +
            'or "break into cybersecurity contracting as a first-time SDVOSB".',
        ),
      naics_codes: z
        .array(z.string())
        .optional()
        .describe('Optional NAICS codes (4-6 digits) to fetch a matching real win story.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(12)
        .optional()
        .describe('Max guidance passages to return (default 6).'),
    },
  },
  async ({ topic, naics_codes, limit }) => {
    const result = await getWinningPlaybook({ topic, naics_codes, limit });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_pricing_intel',
  {
    title: 'Get Pricing Intel (GSA CALC)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Price-to-win labor-rate intelligence from the GSA CALC+ API (~240K awarded labor ' +
      'categories, daily refresh). Pass a NAICS code OR a labor-category keyword (e.g. ' +
      '"Software Engineer, Project Manager") to get the market median, aggressive/competitive/' +
      'premium price-to-win rates, small-vs-large business gap, top labor categories, and top ' +
      'competing vendors. Returns grounded=false when CALC has no rates for the input — in that ' +
      'case tell the user no pricing data was found and suggest a broader/sibling term; do NOT ' +
      'invent rates. Rates are GSA Schedule ceiling rates only (not commercial). rate_summary gives every rate with ' +
      'its population and n (aggressive 25th <= competitive = market median 50th <= premium 75th, one population); ' +
      'per_title_medians are single-title subsets. Quote rate_summary.statement to state all three.',
    inputSchema: {
      naics: z
        .string()
        .optional()
        .describe('NAICS code, e.g. "541512". Mutually exclusive with keyword; pass exactly one.'),
      keyword: z
        .string()
        .optional()
        .describe(
          'Labor-category keyword(s), comma-separated, e.g. "Software Engineer, Project Manager". ' +
            'Mutually exclusive with naics; pass exactly one.',
        ),
    },
  },
  async ({ naics, keyword }) => {
    const result = await getPricingIntel({ naics, keyword });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_incumbent_financials',
  {
    title: 'Get Incumbent Financials (SEC EDGAR)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Turn an incumbent company name into a competitive financial read via SEC EDGAR (revenue, ' +
      'net income, gross margin, public float, employees, latest 10-K, recent filings). Public ' +
      'filers only — returns grounded=false for private contractors; in that case do NOT invent ' +
      'figures, tell the user no EDGAR filing exists (likely private) and suggest the contractor-' +
      'profile tool for their federal award history. EDGAR does not break out government-vs-' +
      'commercial revenue; any gov-dependence is an estimate, not a reported figure.',
    inputSchema: {
      company_name: z
        .string()
        .min(2)
        .describe('Company name, e.g. "Leidos" or "Booz Allen Hamilton".'),
      as_of_year: z
        .number()
        .int()
        .optional()
        .describe('Optional fiscal year to surface first (defaults to most recent reported).'),
    },
  },
  async ({ company_name, as_of_year }) => {
    const result = await getIncumbentFinancials({ company_name, as_of_year });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_legislation_status',
  {
    title: 'Legislation Status (NDAA · Bills · Public Law)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "Status of federal LEGISLATION from Mindy's stored Congress record. Use for NDAA / National Defense " +
      'Authorization Act, Congress bill status, House bills (H.R.), Senate bills (S.), committee reports and ' +
      'public law (PL) questions. Returns each bill with its versions, stage, law status, dates, the latest STORED ' +
      'action and congress.gov links; House and Senate bills are never merged; only a public-law record is law. ' +
      'Holds status, NOT bill text. Not for agency priorities (get_agency_intel), Federal Register regulations ' +
      '(get_regulatory_demand) or finding work (find_opportunities).',
    inputSchema: {
      query: z
        .string()
        .min(1)
        .describe('The user\'s words or an identifier: "FY2027 NDAA", "H.R. 8800", "S 4784", "PL 119-60", "S. Rept. 119-127".'),
    },
  },
  async ({ query }) => {
    const result = await getLegislationStatus({ query });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_regulatory_demand',
  {
    title: 'Get Regulatory Demand (Federal Register)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Leading "demand before SAM" indicator: recent Federal Register rules/notices for a topic ' +
      'or agency. A proposed or final rule in a subject area often precedes agency solicitations ' +
      'by 6-18 months as the agency staffs up to implement it — a signal SAM/USASpending cannot ' +
      'provide. Pass at least one of query/agency. Returns grounded=false when no items match — ' +
      'suggest a broader term or longer window; do NOT invent demand. Federal Register does NOT ' +
      'tag items to NAICS; any NAICS mapping is inference, not data — do not claim one. Federal Register ' +
      'regulation only — NOT congressional bills, NDAA status or public-law status (use get_legislation_status).',
    inputSchema: {
      query: z
        .string()
        .optional()
        .describe('Keyword / CFR topic, e.g. "cybersecurity" or "CMMC".'),
      agency: z
        .string()
        .optional()
        .describe('Agency slug or name, e.g. "defense" or "Department of Defense".'),
      document_type: z
        .enum(['RULE', 'PROPOSED_RULE', 'NOTICE'])
        .optional()
        .describe('Filter to a document type. RULE/PROPOSED_RULE carry the strongest demand signal.'),
      days_back: z
        .number()
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe('Look-back window in days (default 90).'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('Max items to return (default 15).'),
    },
  },
  async ({ query, agency, document_type, days_back, limit }) => {
    const result = await getRegulatoryDemand({ query, agency, document_type, days_back, limit });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_award_detail',
  {
    title: 'Get Award Detail (USASpending)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'One federal award as reported to USASpending: obligated→ceiling (the real prize size), the ' +
      'parent IDV/vehicle you must hold to compete, period of performance (recompete timing), recipient and ' +
      'NAICS/PSC. Read from Mindy\'s stored copy, never a live lookup: _meta.as_of dates the row, and a blank field is not reported, never zero. ' +
      'Pass a contract number (PIID) OR a generated_internal_id. A miss means "not in the copy as of <date>": the copy holds contracts nearing their end date, not every award, so never say the award does not exist; ' +
      'do not invent figures. Also returns status (active | expired | ' +
      'not_started | unknown vs today) and days_until_end. Follow-on awards are not searched: successor.state is ' +
      'not_checked, never "none found". parent_award gives compact parent ' +
      'vehicle context (PIID, recipient, NAICS/PSC, description, period) when the award is an order under a vehicle, or ' +
      'status "unknown" if the copy does not hold the parent (null for standalone contracts). record_checks lists which fields ' +
      'Mindy compared (codes vs work, place of performance vs site, placeholder recipients and offer counts), any issues as ' +
      'recorded vs likely, and the fields passed through unverified; no automated conflict does not show codes, place, or ' +
      'dates are right for the work described. When award is null but announced_award is ' +
      'present, the award exists (announced by DoD; not in our copy of the award record): present it as the award ' +
      '(contractor(s), amount, date, buying command, description); the amount is the value announced on the award date ' +
      '(often a maximum or ceiling), not money obligated; a multiple_award shared_ceiling_usd is shared by every listed ' +
      'contractor. When parse_status is "partial", state which fields are not stated rather than asserting them as fact. ' +
      'related_announced_actions are orders or modifications referencing that contract: each amount is that action\'s value, ' +
      'never the award\'s; never present them as the parent award. ' +
      'When one contract number names several awards (task-order PIIDs are reused under different vehicles), award is null and ' +
      'candidates lists them (recipient, parentPiid, agency, dates, generatedId): never present one candidate as the award; ask which ' +
      'one is meant, or call again with parent_piid, recipient, recipient_uei or agency, or the chosen generatedId as id.',
    inputSchema: {
      piid: z.string().optional().describe('Contract number (PIID), e.g. "140F0822D0024".'),
      id: z.string().optional().describe('USASpending generated_internal_id, if already known (skips the resolve).'),
      parent_piid: z.string().optional().describe('Parent vehicle PIID, to pick one award when the contract number is shared.'),
      agency: z.string().optional().describe('Awarding agency or sub-agency (name or acronym), to narrow a shared contract number.'),
      recipient: z.string().optional().describe('Recipient (vendor) name, to narrow a shared contract number.'),
      recipient_uei: z.string().optional().describe('Recipient UEI, to narrow a shared contract number exactly.'),
    },
  },
  async ({ piid, id, parent_piid, agency, recipient, recipient_uei }) => {
    const result = await getAwardDetail({ piid, id, parent_piid, agency, recipient, recipient_uei });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'capability_match',
  {
    title: 'Capability Match — semantic contractor / teaming-partner search',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Find contractors whose federal award history MEANS a capability, in plain words — "wildland ' +
      'firefighting crews", "drone maintenance for the Navy" — regardless of which NAICS/PSC they file ' +
      'under. COMPLEMENTS search_contractors (code-based): use that to find who literally won a code, ' +
      'use this to find the firms you would never have queried for. Pass `uei` instead of `query` for ' +
      'TEAMING mode: returns firms whose capability COMPLEMENTS that company — adjacent enough to team ' +
      'with, deliberately excluding near-identical firms (those are competitors, not partners). ' +
      'Grounded in award history; set-aside fields mean work WON, not certifications held (verify certs ' +
      'in SAM). Returns grounded=false when nothing matches — do not invent firms.',
    inputSchema: {
      query: z.string().optional().describe('Free-text capability, e.g. "cybersecurity and network defense".'),
      uei: z.string().optional().describe('Rollup UEI — returns COMPLEMENTARY teaming partners for that firm instead of a text search.'),
      state: z.string().optional().describe('Optional 2-letter state filter, e.g. "VA".'),
      tier: z.enum(['specialist', 'focused', 'diversified']).optional().describe('Concentration level: specialist (>=80% of dollars in one code), focused (50-80%), diversified.'),
      min_awards: z.number().optional().describe('Require at least this many federal awards.'),
      limit: z.number().optional().describe('Max rows (default 15, max 100).'),
    },
  },
  async ({ query, uei, state, tier, min_awards, limit }) => {
    const { capabilityMatch } = await import('@/mcp/tools/capability-match');
    const result = await capabilityMatch({ query, uei, state, tier, min_awards, limit });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'find_predecessor_award',
  {
    title: 'Find Predecessor / Incumbent Award (USASpending)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The LIKELY incumbent contract behind an open opportunity, inferred as the largest recent award ' +
      'matching the NAICS + agency (+ title). Returns full award detail (incumbent, ceiling, expiry, ' +
      'parent vehicle) plus a match-confidence. Best-match inference, NOT a certified link — present as ' +
      '"likely". Returns grounded=false when no good match exists. Prefer get_solicitation_incumbent when ' +
      'the user only has a solicitation NUMBER.',
    inputSchema: {
      naics_code: z.string().optional().describe('The opportunity NAICS (4-6 digit).'),
      agency_name: z.string().optional().describe('Buying agency, e.g. "Department of Defense". Sharpens the match.'),
      title: z.string().optional().describe('Opportunity title — raises match confidence when present.'),
    },
  },
  async ({ naics_code, agency_name, title }) => {
    const result = await findPredecessor({ naics_code, agency_name, title });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_solicitation_incumbent',
  {
    title: 'Get Solicitation + Prior Award (SAM → USASpending)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'PRIMARY tool when the user pastes a SAM solicitation number (e.g. 140L6226Q0013) or notice UUID ' +
      'and asks who won the prior work / what it cost. Resolves the stored notice (latest version; status ' +
      'derived from active + deadline), then finds the LIKELY ' +
      'prior award. Do NOT call get_award_detail with an RFQ number.',
    inputSchema: {
      solicitation_number: z.string().optional().describe('SAM solicitation number, e.g. "140L6226Q0013".'),
      notice_id: z.string().optional().describe('SAM notice UUID if that is what was pasted.'),
    },
  },
  async ({ solicitation_number, notice_id }) => {
    const { getSolicitationIncumbent } = await import('@/mcp/tools/solicitation-incumbent');
    const result = await getSolicitationIncumbent({ solicitation_number, notice_id });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'lookup_sam_entity',
  {
    title: 'Lookup SAM Entity (SAM.gov)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'SAM.gov registration for a contractor, from Mindy\'s dated copy: UEI/CAGE, legal name, registration status, NAICS, ' +
      'certifications (8(a), HUBZone, …), location. Pass a UEI for an exact entity, or a company name to ' +
      'search. The "is this vendor real, registered, and set-aside eligible?" check. State the as_of date; a miss ' +
      'means "not in the copy as of <date>", never "not registered". Set-aside eligibility depends on the status ' +
      'shown, not past awards.',
    inputSchema: {
      uei: z.string().optional().describe('12-char SAM UEI for an exact lookup.'),
      name: z.string().optional().describe('Company legal name to search (when no UEI given).'),
      state: z.string().optional().describe('Optional 2-letter state filter for name search.'),
      limit: z.number().int().min(1).max(25).optional().describe('Max name-search matches (default 10).'),
    },
  },
  async ({ uei, name, state, limit }) => {
    const result = await lookupSamEntity({ uei, name, state, limit });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'search_contractors',
  {
    title: 'Search Contractors (USASpending / BigQuery)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The competitive landscape for a market: top federal contractors by total obligated dollars for a ' +
      'keyword / NAICS / state, with award count and distinct-agency breadth (broad seller vs. single-buyer ' +
      'dependent). The "size up the competition / find teaming partners" lookup. Dollars are cumulative ' +
      'historical obligations, NOT a bid list. grounded=false when nothing matches — broaden the NAICS prefix.',
    inputSchema: {
      keyword: z.string().optional().describe('Free-text company-name match, e.g. "Booz".'),
      naics: z
        .string()
        .optional()
        .describe('NAICS code(s), comma/space separated; 2-6 digit prefixes allowed, e.g. "541512".'),
      state: z.string().optional().describe('Optional 2-letter state filter, e.g. "VA".'),
      sort_by: z
        .enum(['total_obligated', 'award_count', 'recipient_name'])
        .optional()
        .describe('Ranking (default total_obligated).'),
      limit: z.number().int().min(1).max(100).optional().describe('Max rows (default 15).'),
    },
  },
  async ({ keyword, naics, state, sort_by, limit }) => {
    const result = await searchContractors({ keyword, naics, state, sort_by, limit });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_agency_intel',
  {
    title: 'Get Agency Intel (Hierarchy + USASpending)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Target-research read on a federal agency: resolves it by name / abbreviation / CGAC code, then returns ' +
      'identity + hierarchy, pain points, and priorities (live rows for an agency that has been acquired, ' +
      'otherwise the fixed file — priorityBasis says which). program_keyword lists growing federal-account ' +
      'obligations for that word from budget_programs; an empty table is unavailable, not zero agencies. ' +
      'Also (when available) live USASpending ' +
      'obligations for the fiscal year with top NAICS. The "size up a buyer before I pursue them" lookup. Pain ' +
      'points are curated intel, not an official statement. Also returns `legislation`: the NDAA record Mindy ' +
      'holds for the department — each bill and version with its stage and law status and a congress.gov link. ' +
      'Bill text is not held. For bill or NDAA status not tied to an agency, use get_legislation_status. ' +
      'grounded=false when no agency matches — do not guess.',
    inputSchema: {
      agency: z
        .string()
        .optional()
        .describe('Agency name, abbreviation, or CGAC code, e.g. "VA", "Department of Defense", or "069". Optional when program_keyword is set.'),
      fiscal_year: z
        .number()
        .int()
        .optional()
        .describe('Optional fiscal year for spending (defaults to current federal FY).'),
      program_keyword: z
        .string()
        .optional()
        .describe('Optional. USASpending federal-account obligations whose name matches and whose trend is growing or surging. These are obligations, not agency budgetary resources.'),
    },
  },
  async ({ agency, fiscal_year, program_keyword }) => {
    const result = await getAgencyIntel({ agency, fiscal_year, program_keyword });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'search_grants',
  {
    title: 'Search Grants (Grants.gov)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Federal GRANT opportunities from Grants.gov ($700B+ assistance funding — a different lane than SAM.gov ' +
      'contracts). Search by keyword / agency / funding category. Grants are assistance (different application ' +
      'path than contracts). grounded=false when nothing matches — broaden the keyword.',
    inputSchema: {
      keyword: z.string().optional().describe('Search term, e.g. "broadband".'),
      agency: z.string().optional().describe('Top-level agency code, e.g. "DOD"/"HHS" (client-side prefix filter).'),
      category: z.string().optional().describe('Grants.gov funding category code, e.g. "HL"/"ST".'),
      status: z.enum(['posted', 'forecasted', 'closed', 'archived']).optional().describe('Status. Omit to search posted AND forecasted.'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results (default 25).'),
    },
  },
  async ({ keyword, agency, category, status, limit }) => {
    const result = await grantsSearch({ keyword, agency, category, status, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_agency_forecasts',
  {
    title: 'Get Agency Forecasts',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Upcoming federal procurement FORECASTS — planned buys 6-18 months before a solicitation posts (~33,000 ' +
      'records, ~12 agencies). Filter by NAICS / agency / state / set-aside / fiscal year / keyword. A forecast ' +
      'is a PLAN, not a posted opportunity — dates slip. grounded=false may be a coverage gap, not no demand.',
    inputSchema: {
      naics: z.string().optional().describe('NAICS code(s), comma-separated; ≤4 digits = prefix.'),
      agency: z.string().optional().describe('Source agency, case-insensitive partial.'),
      state: z.string().optional().describe('Place-of-performance state (full name matches best).'),
      set_aside: z.string().optional().describe('Set-aside type, e.g. "8(a)".'),
      fiscal_year: z.string().optional().describe('Fiscal year, "FY2026" or "2026".'),
      keyword: z.string().optional().describe('Free-text over title + description.'),
      limit: z.number().int().min(1).max(200).optional().describe('Max results (default 25).'),
    },
  },
  async ({ naics, agency, state, set_aside, fiscal_year, keyword, limit }) => {
    const result = await agencyForecasts({ naics, agency, state, set_aside, fiscal_year, keyword, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_sbir',
  {
    title: 'Search SBIR/STTR',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'SBIR/STTR small-business R&D from NIH RePORTER (awarded projects — who won what) + a multisite aggregate ' +
      'of open notices. source="nih" = awarded NIH projects; source="multisite"/"all" = open notices. Filter by ' +
      'keyword / agency / phase. grounded=false when nothing matches — try source="all".',
    inputSchema: {
      keyword: z.string().optional().describe('Search term, e.g. "machine learning".'),
      agency: z.string().optional().describe('NIH institute (NCI, NIAID) or broad agency (NSF, DOD).'),
      phase: z.enum(['1', '2', 'all']).optional().describe('SBIR/STTR phase (default all).'),
      source: z.enum(['nih', 'dod', 'multisite', 'all']).optional().describe('Data source: nih=awarded NIH projects; dod=open DoD SBIR/STTR topics; multisite=open notices; all.'),
      limit: z.number().int().min(1).max(50).optional().describe('Max results (default 25).'),
    },
  },
  async ({ keyword, agency, phase, source, limit }) => {
    const result = await sbirSearch({ keyword, agency, phase, source, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'find_opportunities',
  {
    title: 'Find Opportunities (Open · Coming back · Coming soon)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'PRIMARY market FIND across OPEN NOW (SAM), COMING BACK (recompetes), and COMING SOON (forecasts). ' +
      'Use for "find opportunities in …" — customer need not know SAM/recompete/forecast. Each horizon is ' +
      'independent (empty Open ≠ market zero). Prefer this over search_sam_opportunities for market hunts.',
    inputSchema: {
      query: z.string().describe('Plain-English what to find, e.g. "cybersecurity".'),
      location: z.string().optional().describe('State name or code ("Florida" / "FL").'),
      agency: z.string().optional().describe('Buying agency / customer.'),
      set_aside: z.string().optional().describe('Set-aside program, e.g. "8(a)".'),
      timeframe: z
        .object({
          open_closing_days: z.number().optional(),
          recompete_months: z.number().optional(),
          forecast_include_past: z.boolean().optional(),
        })
        .optional(),
      horizons: z
        .object({
          open_now: z.boolean().optional(),
          coming_back: z.boolean().optional(),
          coming_soon: z.boolean().optional(),
        })
        .optional(),
      limit_per_horizon: z.number().int().min(1).max(25).optional(),
      offset_per_horizon: z.number().int().min(0).optional(),
      advanced: z
        .object({
          naics: z.string().optional(),
          psc: z.string().optional(),
          keyword_exact: z.string().optional(),
        })
        .optional(),
      uei: z
        .string()
        .optional()
        .describe('Optional SAM UEI of the searching company. Company-anchored FIND: registered NAICS/PSC widen recall (never a direct match); every item gets eligibility ELIGIBLE | NOT_ELIGIBLE | UNKNOWN. Only when the user already gave it.'),
      states: z
        .array(z.string())
        .optional()
        .describe('Optional region: several states ["GA","AL","TN"] (names or codes), ORed with location. Non-state values are reported unresolved, never widened.'),
      stage: z
        .enum(['MARKET_RESEARCH', 'VEHICLE_SOLICITATIONS', 'NON_FAR'])
        .optional()
        .describe('Optional acquisition stage for Open now only: MARKET_RESEARCH (RFI/sources sought), VEHICLE_SOLICITATIONS (IDIQ/MACC/MATOC/JOC/SABER/BPA), NON_FAR (CSO/OTA/BAA).'),
    },
  },
  async (args) => {
    const result = await findOpportunitiesTool(args);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'lookup_solicitation',
  {
    title: 'Look Up Solicitation (historical · known id)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Look up a specific solicitation by known id OR historical context — closed/archived included. ' +
      'Closed ≠ gone. Closed is not awarded. MATCHED_CANDIDATE is not identity. Not a market FIND.',
    inputSchema: {
      query: z.string().describe('Recall phrase or solicitation number / notice UUID.'),
      confirm_notice_id: z.string().optional().describe('After user confirms a candidate, that notice_id.'),
    },
  },
  async (args) => {
    const result = await lookupSolicitationTool(args);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_current_acquisition_intelligence',
  {
    title: 'Current Acquisition Intelligence (what changed · what to do)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'CURRENT INTELLIGENCE journey slot — what changed about how this buyer buys for a capability, and what to ' +
      'do differently (cited live deltas only). Composes recompete_changes, recompete_opportunities, sam_opportunities, ' +
      'agency_forecasts, sam_events. Exposes pathway gaps honestly; never set-aside-first. Procurement-behavior ' +
      'changes only — not congressional bill or NDAA status (use get_legislation_status).',
    inputSchema: {
      agency: z.string().optional().describe('Buying organization.'),
      office: z.string().optional(),
      dodaac: z.string().optional().describe('6-char DoDAAC when known.'),
      capability: z.string().optional().describe('Capability / market scope.'),
      keywords: z.array(z.string()).optional(),
      naics: z.array(z.string()).optional(),
      psc: z.array(z.string()).optional(),
      notice_ids: z.array(z.string()).optional(),
      contract_ids: z.array(z.string()).optional(),
      piids: z.array(z.string()).optional(),
      window_days: z.number().int().min(7).max(365).optional(),
    },
  },
  async (args) => {
    const result = await currentAcquisitionIntelligenceTool(args);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'match_company_to_pathways',
  {
    title: 'Pathway Fit (doors your company can walk through)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'PATHWAY FIT after CURRENT INTELLIGENCE — match a company’s public UEI record to CAI buyer doors. ' +
      'Two-sided evidence required. no_proven_door is success. Never invents Talent, vehicle portfolios, or NYM doors.',
    inputSchema: {
      uei: z.string().optional().describe('12-char UEI (preferred).'),
      company_name: z.string().optional(),
      cage: z.string().optional(),
      cai: z.record(z.string(), z.unknown()).optional().describe('CAI package / tool result (required).'),
      include_owner_asserted: z.boolean().optional(),
    },
  },
  async (args) => {
    const result = await matchCompanyToPathwaysTool(args as Parameters<typeof matchCompanyToPathwaysTool>[0]);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'understand_customer',
  {
    title: 'Understand This Customer (Opportunity · Agency · Emphasize)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'UNDERSTAND after specific FIND. Three provenance-labeled sections: what we can verify from ' +
      'this opportunity/buyer; what broader Mindy research indicates; what that suggests you emphasize. ' +
      'Never present curated research as what they "actually care about." Ends with a capability/door ask ' +
      '(not set-aside-first). Does not draft emails, capability statements, responses, or meeting briefs.',
    inputSchema: {
      notice_id: z.string().optional().describe('SAM notice UUID from find_opportunities open_now item.'),
      agency: z.string().optional().describe('Buying agency if known.'),
    },
  },
  async ({ notice_id, agency }) => {
    const result = await understandCustomerTool({ notice_id, agency });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_expiring_contracts',
  {
    title: 'Get Expiring Contracts (Recompetes)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Federal contracts EXPIRING soon — recompete targets ("who is about to lose their contract"). Filter by ' +
      'NAICS / agency / state / expiration window (months) / value / recompete-likelihood; soonest-expiring first, starting 3 months out unless months_min is given or months_window is 3 or less (months_min=0 includes contracts ending sooner; their count is in _meta.near_term; a months_window of 3 or less lists them directly, with no _meta.near_term). ' +
      'Task/delivery orders are rolled up into vehicles[] under their parent IDV with its ordering end (null = unknown), ' +
      'not listed as recompetes; parentless orders are listed individually (unresolved_orders). capture_start_date is a ' +
      'suggested capture start (PoP end − 12 months), not a recompete date; estimated_recompete_date is null. grounded=false — widen months_window. ' +
      'For market FIND across three horizons prefer find_opportunities.',
    inputSchema: {
      naics: z.string().optional().describe('NAICS code or comma-separated codes (OR); ≤5 digits = prefix, 6 = exact.'),
      agency: z.string().optional().describe('Agency name, case-insensitive partial.'),
      state: z.string().optional().describe('Place-of-performance state: 2-letter code or name; several comma-separated (OR).'),
      months_window: z.number().int().min(1).max(60).optional().describe('Expiration window in months (default 18).'),
      months_min: z.number().int().min(0).max(60).optional().describe('Skip contracts ending sooner than this many months. Capture window: months_min=6, months_window=18. Omit to start 3 months out (unless months_window is 3 or less); months_min=0 includes the soonest.'),
      min_value: z.number().optional().describe('Minimum obligated dollars.'),
      max_value: z.number().optional().describe('Maximum obligated dollars.'),
      likelihood: z.enum(['high', 'medium', 'low']).optional().describe('Recompete-likelihood filter.'),
      eligible_set_asides: z.array(z.string()).optional().describe(
        'Set-aside codes the bidder may compete for — "8(a)", "SDVOSB", "VOSB", "WOSB", "EDWOSB", "HUBZone", "SB-Total", "Indian-SB", "Full & Open". '
        + 'Narrows results to contracts competed under one of these, PLUS any whose set-aside is unknown (unknown is never treated as ineligible). '
        + 'Use it whenever the user says what they are certified as — a small business should not be shown $90M Full & Open work held by a top-10 prime.'),
      limit: z.number().int().min(1).max(200).optional().describe('Records per page (default 25). Keep the default and page with offset.'),
      offset: z.number().int().min(0).optional().describe('0-based first record (paging). Pass _meta.page.next_offset from the previous call.'),
      max_offers: z.number().int().min(1).max(10).optional().describe('"One or two offers last time": keep only contracts whose recorded offer count is 1..max_offers. Offers not reported are left out and counted, never treated as low.'),
      competition: z.enum(['not_competed']).optional().describe('"Sole source / no competition last time": keep only contracts recorded as not competed. With max_offers, either matches.'),
    },
  },
  async ({ naics, agency, state, months_window, months_min, min_value, max_value, likelihood, eligible_set_asides, limit, offset, max_offers, competition }) => {
    const result = await expiringContracts({ naics, agency, state, months_window, months_min, min_value, max_value, likelihood, eligible_set_asides, limit, offset, max_offers, competition });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_keyword_coverage',
  {
    title: 'Get Keyword Market Coverage',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Market coverage for a PRODUCT/SERVICE keyword (e.g. "drones"). Returns total federal market $, every NAICS ' +
      'that bought it (ranked), the smallest NAICS set covering ~90%, and the top PSCs ("what was bought"). The ' +
      'lesson: a single obvious NAICS is often ~28% of the market — search it alone and you miss the rest. ' +
      'grounded=false when no spending matches.',
    inputSchema: {
      keyword: z.string().describe('Product/service term. Single significant words match best (exact-phrase search).'),
      coverage_target: z.number().min(0.5).max(0.99).optional().describe('Fraction of market to cover (default 0.9).'),
    },
  },
  async ({ keyword, coverage_target }) => {
    const result = await getKeywordCoverage({ keyword, coverage_target });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_idv_contracts',
  {
    title: 'Search IDV Contracts & Task Orders',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Indefinite-Delivery Vehicles (IDIQ/GWAC/BPA) and the task orders flowing through them. search_type:"idv" = ' +
      'base vehicles you must be ON; search_type:"task" = the orders being placed through them. Filter by NAICS / ' +
      'PSC / agency / state / min value / date range. grounded=false when nothing matches. Restrict task orders to a ' +
      'vehicle (e.g. "OASIS+", verified registry only) or an exact parent_id (CONT_IDV_<PIID>_<AGENCY>), optionally ' +
      'with a work subject; status "unresolved" means nothing was searched, never zero orders. Scoped searches apply ' +
      'naics/agency/min_value/state(state_scope:"pop") and refuse psc, dates, search_type:"idv" and recipient-HQ state.',
    inputSchema: {
      naics: z.string().optional().describe('NAICS code.'),
      psc: z.string().optional().describe('Product/Service Code.'),
      agency: z.string().optional().describe('Awarding agency name.'),
      state: z.string().optional().describe('2-letter state.'),
      state_scope: z.enum(['recipient', 'pop', 'both']).optional().describe('Which location the state filters: "recipient" HQ (default), "pop" place of performance, or "both".'),
      min_value: z.number().optional().describe('Minimum award amount (dollars).'),
      date_from: z.string().optional().describe('Action date lower bound (YYYY-MM-DD).'),
      date_to: z.string().optional().describe('Action date upper bound (YYYY-MM-DD).'),
      search_type: z.enum(['idv', 'task']).optional().describe('"idv" = base vehicles (default); "task" = task orders.'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results per page (default 25).'),
      page: z.number().int().min(1).optional().describe('1-based page number.'),
      vehicle: z.string().optional().describe('Task orders only: vehicle name, e.g. "OASIS+". Unknown/ambiguous → status "unresolved".'),
      parent_id: z.string().optional().describe('Task orders only: exact parent id(s) CONT_IDV_<PIID>_<AGENCY>, comma-separated.'),
      work: z.string().optional().describe('With vehicle/parent_id: work subject; every word must appear in the order work text.'),
      lead_months: z.number().int().min(1).max(60).optional().describe('With vehicle/parent_id: orders ending within N months (default 60).'),
    },
  },
  async ({ naics, psc, agency, state, state_scope, min_value, date_from, date_to, search_type, limit, page, vehicle, parent_id, work, lead_months }) => {
    const result = await idvContracts({ naics, psc, agency, state, state_scope, min_value, date_from, date_to, search_type, limit, page, vehicle, parent_id, work, lead_months });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_recipient_annual_obligations',
  {
    title: 'Recipient Annual Obligations by Fiscal Year',
    description:
      "A company's federal prime-contract obligations PER FISCAL YEAR (Oct 1 - Sep 30) - a FLOW you can compare " +
      'year over year and set against a segment disclosure. Rolled up to the PARENT (subsidiaries + acquisitions ' +
      "included). USE THIS INSTEAD OF summing search_past_contracts: that returns each award's LIFETIME total, " +
      'unchanged by its date filter, so summing double-counts. Obligations are NOT recognized revenue, and this ' +
      'is prime-only (subcontract earnings never appear). grounded=false when nothing matches - try the exact ' +
      'legal name or UEI; never report $0 as fact.',
    inputSchema: {
      recipient: z.string().describe("Company name or UEI. Resolved to USASpending's parent recipient record."),
      from_fy: z.number().optional().describe('First fiscal year, inclusive. Defaults to to_fy - 2. Max 10-year span.'),
      to_fy: z.number().optional().describe('Last fiscal year, inclusive. Defaults to the latest COMPLETE fiscal year.'),
      naics: z.string().optional().describe('Optional NAICS to scope the series to one line of business.'),
      agency: z.string().optional().describe('Optional awarding agency (toptier name).'),
    },
  },
  async ({ recipient, from_fy, to_fy, naics, agency }) => {
    const result = await annualObligations({ recipient, from_fy, to_fy, naics, agency });
    // Same structured lag note runMcpTool adds for chat and hosted MCP (#3081).
    annotateLag('get_recipient_annual_obligations', result, { recipient, from_fy, to_fy, naics, agency });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_past_contracts',
  {
    title: 'Search Past Contracts by Location',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Awarded federal prime contracts (past/historical, USASpending) BY LOCATION + NAICS / PSC / agency / recipient / ' +
      'value / date. state_scope: "pop" (place of performance, default), "recipient" (awardee HQ), or "both" (union). ' +
      'Already-awarded contracts — for open solicitations use search_sam_opportunities; for one firm use ' +
      'get_contractor_award_history. grounded=false when nothing matches; do not invent awards. keyword = a phrase from ' +
      'the award description; piid_prefix = contract-number prefix (office DoDAAC, e.g. "W912EQ"). Only pass filters the ' +
      'user asked for. _meta.applied_filters lists what was applied; _meta.lag_note flags a window inside the ~90-day ' +
      'DoD publication delay (say "may not be published yet", not "none"). In that window, when awards is empty, ' +
      'announced_awards lists recent Defense awards (announced by DoD; not yet in the federal award record — contractor(s), ' +
      'amount, date): present them as awards, separately from awards and never add them to awards totals; each amount is ' +
      'the value announced on the award date (often a ceiling), not money obligated. On parse_status: "partial" rows, state ' +
      'which fields are not stated; _meta.announced_awards.complete=false means the fetch cap was reached.',
    inputSchema: {
      state: z.string().optional().describe('State — full name ("Florida") or 2-letter code ("FL").'),
      state_scope: z.enum(['pop', 'recipient', 'both']).optional().describe('Which location to match (default "pop").'),
      congressional_district: z.string().optional().describe('Congressional district, e.g. "MS-02", "AK-AL"; or "02" with state. Same side as state_scope.'),
      district_basis: z.enum(['current', 'original']).optional().describe('"current" (default) = today\'s district lines; "original" = district reported at the time of award.'),
      naics: z.string().optional().describe('NAICS — 6-digit exact or 2-5 digit prefix.'),
      psc: z.string().optional().describe('Product/Service Code.'),
      agency: z.string().optional().describe('Awarding agency name (military departments matched as sub-tier).'),
      recipient: z.string().optional().describe('Recipient company-name keyword.'),
      min_value: z.number().optional().describe('Minimum award amount (dollars).'),
      date_from: z.string().optional().describe('Action-date lower bound (YYYY-MM-DD).'),
      date_to: z.string().optional().describe('Action-date upper bound (YYYY-MM-DD).'),
      include_idv: z.boolean().optional().describe('Also include IDV vehicles (default false).'),
      limit: z.number().int().min(1).max(100).optional().describe('Max awards (default 25).'),
      keyword: z.string().optional().describe('Phrase matched against award description / id / recipient (exact phrase).'),
      piid_prefix: z.string().optional().describe('Contract-number prefix, e.g. office DoDAAC "W912EQ".'),
      include_status: z.boolean().optional().describe('Also return status_checks (active/expired, days to end, end date) for the top 3 matches. Follow-on awards are not searched.'),
    },
  },
  async ({ state, state_scope, congressional_district, district_basis, naics, psc, agency, recipient, min_value, date_from, date_to, include_idv, limit, keyword, piid_prefix, include_status }) => {
    const result = await searchPastContracts({ state, state_scope, congressional_district, district_basis, naics, psc, agency, recipient, min_value, date_from, date_to, include_idv, limit, keyword, piid_prefix, include_status });
    annotateLag('search_past_contracts', result, { state, naics, psc, agency, recipient, date_from, date_to });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'generate_market_report',
  {
    title: 'Generate Market Report (one-shot)',
    // Writes: persists the report to market_reports and mints a shareable /reports/{id}
    // link. Additive only — it creates a new row per call and never updates or deletes,
    // hence destructiveHint:false (which also matters: destructiveHint DEFAULTS to true
    // when readOnlyHint is false, and this doesn't warrant an always-prompt).
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description:
      'ONE-SHOT full market report. Give a keyword (best), NAICS, or agency and get the entire market in one call: ' +
      'total market $ + all buying NAICS + top PSC, top buying agencies, competitive landscape, recompetes, forecasts, ' +
      'and (with an agency) an agency deep-dive + set-aside gap. Returns structured sections PLUS a client-ready ' +
      'Mindy-branded deliverable: deliverable.url (hosted, shareable — send it to a client; read ' +
      'deliverable.expires_at for when the link stops working, null = no expiry recorded) + deliverable.html (inline). Prefer a ' +
      'keyword over one NAICS. grounded=false only when nothing is found.',
    inputSchema: {
      keyword: z.string().optional().describe('What the market is about (e.g. "drones"). Best axis — captures the whole market.'),
      naics: z.string().optional().describe('NAICS code, for a code-anchored report instead of a keyword.'),
      agency: z.string().optional().describe('Agency name — adds an agency deep-dive + set-aside gap.'),
      state: z.string().optional().describe('Limit to a state — full name ("Florida") or code ("FL").'),
      set_aside: z.string().optional().describe('Optional set-aside filter for the forecasts section.'),
      client_name: z.string().optional().describe('Optional label for the report header (the client this is prepared for).'),
    },
  },
  async ({ keyword, naics, agency, state, set_aside, client_name }) => {
    // stdio has no auth — mirror the add_contacts_to_crm dev-identity convention so the
    // report still saves + returns a link locally. The hosted edge uses ctx.userEmail.
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await generateMarketReport({ keyword, naics, agency, state, set_aside, client_name, userEmail });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'add_contacts_to_crm',
  {
    title: 'Add Contacts to CRM (one-shot)',
    // Upserts into the user's GoHighLevel CRM (POST /contacts/upsert), which dedupes
    // by email/phone — so it can OVERWRITE an existing contact's fields, not just add.
    // destructiveHint keeps a per-call confirmation in front of writing to someone's CRM.
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description:
      "Add contacts to the user's OWN connected GoHighLevel CRM in one call (dedupes by email/phone). Pairs with the " +
      'contact-discovery tools. Requires the user to have connected GHL in Mindy MCP settings; if not, returns ' +
      'connected:false and adds nothing. Over stdio there is no signed-in user, so this returns the not-connected path ' +
      'unless MCP_STDIO_USER_EMAIL is set to a connected account.',
    inputSchema: {
      contacts: z
        .array(
          z.object({
            name: z.string().optional(),
            first_name: z.string().optional(),
            last_name: z.string().optional(),
            email: z.string().optional(),
            phone: z.string().optional(),
            company: z.string().optional(),
            title: z.string().optional(),
            tags: z.array(z.string()).optional(),
          }),
        )
        .describe('Contacts to add (max 200). Each needs an email or phone.'),
      tags: z.array(z.string()).optional().describe('Tags applied to every contact in this call.'),
    },
  },
  async ({ contacts, tags }) => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await addContactsToCrm({ userEmail, contacts, tags });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'schedule_market_search',
  {
    title: SCHEDULE_MARKET_SEARCH_TITLE,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description: SCHEDULE_MARKET_SEARCH_DESCRIPTION,
    inputSchema: {
      name: z.string().describe('Display name for this saved search.'),
      filters: z.record(z.string(), z.unknown()).describe('Map filter snapshot — at least one narrowing field required.'),
      mode: z.enum(['open', 'recompete']).optional(),
      alert_frequency: z.enum(['daily', 'weekly', 'paused']).optional(),
      alerts_enabled: z.boolean().optional(),
      bbox: z.object({ w: z.number(), s: z.number(), e: z.number(), n: z.number() }).optional(),
    },
  },
  async (args) => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await scheduleMarketSearch({ userEmail, ...args, filters: args.filters as Record<string, unknown> });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_company_profile',
  {
    title: 'Get Company Profile (your Vault)',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "What Mindy knows about the caller's own company (name, UEI, NAICS, certifications, saved past performance) and what is missing. Every draft is grounded in it.",
    inputSchema: {},
  },
  async () => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await getCompanyProfile({ userEmail });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'save_past_performance',
  {
    title: 'Save Past Performance (to your Vault)',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Save ONE real project (federal, state/local, commercial or subcontract) to the caller's company record so drafts cite it. Never invent or save an example project; confirm_real=true is required.",
    inputSchema: {
      title: z.string(),
      customer: z.string(),
      scope: z.string(),
      role: z.enum(['prime', 'sub', 'jv_partner', 'key_personnel']).optional(),
      outcomes: z.string().optional(),
      period_start: z.string().optional(),
      period_end: z.string().optional(),
      value: z.number().optional(),
      contract_number: z.string().optional(),
      reference_name: z.string().optional(),
      reference_title: z.string().optional(),
      reference_email: z.string().optional(),
      reference_phone: z.string().optional(),
      naics_codes: z.array(z.string()).optional(),
      confirm_real: z.boolean(),
    },
  },
  async (args) => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await savePastPerformance({ ...args, userEmail });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'list_market_schedules',
  {
    title: 'List Market Watches / Schedules',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "List the authenticated user's market watches / scheduled searches. Use when asking what is being monitored.",
    inputSchema: {},
  },
  async () => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await listMarketSchedules({ userEmail });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'update_market_schedule',
  {
    title: 'Update Market Watch / Schedule',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description:
      'Update cadence, pause/resume, or rename a market watch. Cadence presets only: daily | weekly | paused.',
    inputSchema: {
      schedule_id: z.string(),
      name: z.string().optional(),
      alert_frequency: z.enum(['daily', 'weekly', 'paused']).optional(),
      alerts_enabled: z.boolean().optional(),
    },
  },
  async ({ schedule_id, name, alert_frequency, alerts_enabled }) => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await updateMarketSchedule({
      userEmail,
      schedule_id,
      name,
      alert_frequency,
      alerts_enabled,
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'delete_market_schedule',
  {
    title: 'Delete Market Schedule',
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description:
      'Permanently delete an owned saved market schedule. Prefer pausing; confirm must be true.',
    inputSchema: {
      schedule_id: z.string(),
      confirm: z.literal(true).describe('Explicit confirmation required for permanent deletion.'),
    },
  },
  async ({ schedule_id, confirm }) => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await deleteMarketSchedule({ userEmail, schedule_id, confirm });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'get_contractor_award_history',
  {
    title: 'Get Contractor Award History',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "A contractor's federal prime-award history: total obligations, award count, year-over-year trend, top " +
      'agencies, top NAICS, recent awards. Prefer uei when known (shared BigQuery warehouse path with the Map). ' +
      'Name matching is fuzzy — check match.confidence. grounded=false when unresolved.',
    inputSchema: {
      company: z.string().optional().describe('Contractor name (legal business name matches best). Required when uei is omitted.'),
      uei: z
        .string()
        .optional()
        .describe('12-character SAM UEI. Authoritative over company when both are supplied.'),
      award_limit: z.number().int().min(1).max(100).optional().describe('Max recent awards to return.'),
    },
  },
  async ({ company, uei, award_limit }) => {
    const userEmail = process.env.MCP_STDIO_USER_EMAIL || 'stdio@localhost';
    const result = await contractorAwardHistory({ company, uei, award_limit, actor: userEmail });
    annotateLag('get_contractor_award_history', result, { company, uei, award_limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'assess_market_depth',
  {
    title: 'Assess Market Depth (Rule of Two)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Rule-of-Two market-depth determination for a NAICS (+ optional set-aside / state): how many CAPABLE small ' +
      'businesses exist, whether the Rule of Two is met (≥2 → set-aside supportable), a scored/tiered vendor list, ' +
      'and memo-ready caveats. registered_only firms never inflate the count. grounded=false when none are capable.',
    inputSchema: {
      naics: z.string().describe('NAICS code (6-digit).'),
      state: z.string().optional().describe('2-letter state to scope the market geographically.'),
      set_aside: z.string().optional().describe("Normalized: '8(a)','HUBZone','SDVOSB','WOSB','EDWOSB','Small Business'."),
      include_emerging: z.boolean().optional().describe('Include emerging (registered, not-yet-performed) firms (default true).'),
      limit: z.number().int().min(1).max(200).optional().describe('Max businesses to return in the list (up to 15, default 15). Does not shrink the evaluated market sample.'),
    },
  },
  async ({ naics, state, set_aside, include_emerging, limit }) => {
    const result = await assessMarketDepth({ naics, state, set_aside, include_emerging, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_solicitation_documents',
  {
    title: 'Get Solicitation Documents (SOW + attachments)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Full text + downloadable raw files for a SAM solicitation by notice_id — the SOW/PWS, notice body, and every ' +
      'attachment. Returns a WINDOW of extracted_text per document + a short-lived signed download_url (~1h) to the ' +
      'full raw PDF/DOCX. PAGING: page only when the question needs more of a specific document — re-call with ' +
      'next_page (its document_ids, documents AND continuation); next_page=null is the end. For a summary, read the ' +
      'first window of each file instead of paging through everything. scope_document.status (found | not_found | ' +
      'unknown) says whether a statement of work is present. A clause absent from a PARTIAL window is UNKNOWN, not missing. Coverage is in CHARACTERS — never ' +
      'convert it to pages. Cold notices are downloaded + extracted on demand. grounded=false when the notice has ' +
      'no text/attachments.',
    inputSchema: {
      notice_id: z.string().describe('SAM notice id (UUID) or solicitation number — from search_sam_opportunities.'),
      text_limit: z
        .number()
        .optional()
        .describe(
          'Chars of text PER DOCUMENT (default 20000, max 120000 per document). NOT a total response cap — a ' +
            'notice with N attachments can return up to N x this. Use document_ids to bound the total.',
        ),
      text_offset: z.number().optional().describe('Start offset applied to every document.'),
      documents: z
        .array(
          z.object({
            document_id: z.string().optional(),
            offset: z.number().optional(),
            limit: z.number().optional(),
          }),
        )
        .optional()
        .describe('Per-document windows — pass next_page.documents verbatim to continue.'),
      document_ids: z.array(z.string()).optional().describe('Only return these document_ids.'),
      continuation: z.string().optional().describe("Opaque token from the previous response's next_page — pass it back unchanged to read the next window."),
    },
  },
  async ({ notice_id, text_limit, text_offset, documents, document_ids, continuation }) => {
    const result = await solicitationDocuments({
      continuation,
      notice_id,
      text_limit,
      text_offset,
      documents,
      document_ids,
    });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_federal_events',
  {
    title: 'Search Federal Events (industry days, matchmaking)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Upcoming federal-contracting events for an agency — industry days, matchmaking, sources-sought, association ' +
      'conferences. "Where do I show up to win this buyer?" Dated SAM.gov notices (source="sam") + curated conferences ' +
      'dated from the organizer\'s page (source="catalog") + optional web-discovered conferences (source="ai", verify ' +
      'before attending). Attendable events first; event_type="rfi" is a notice, not an event. grounded=false when none match. ' +
      'include_ics also returns a base64 .ics calendar of the dated events.',
    inputSchema: {
      agency: z.string().optional().describe('Agency name, e.g. "Department of Defense", "Navy", "GSA". Optional when state or near is given.'),
      state: z.union([z.string(), z.array(z.string())]).optional().describe('Optional location filter: state code(s)/name(s), e.g. "CT". Matches the notice place of performance, else the buying office state; no-location events are counted, never shown as matches. Adds regional_events (state matchmakers, APEX events).'),
      near: z.string().optional().describe('Optional "City, ST" (e.g. "Hartford, CT").'),
      months_ahead: z.number().int().min(1).max(12).optional().describe('Look-ahead window in months (default 4).'),
      include_ai_discovery: z.boolean().optional().describe('Also web-search for association conferences not in SAM (slower). Default false.'),
      limit: z.number().int().min(1).max(100).optional().describe('Max SAM events (default 25).'),
      include_ics: z
        .boolean()
        .optional()
        .describe('Return `ics`: base64 .ics of the matching events for one-shot calendar import. Dated events only. Default false.'),
    },
  },
  async ({ agency, state, near, months_ahead, include_ai_discovery, limit, include_ics }) => {
    const result = await searchFederalEvents({ agency, state, near, months_ahead, include_ai_discovery, limit, include_ics });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'scan_proposal_compliance',
  {
    title: 'Scan Proposal Compliance (pre-submit DQ check)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Pre-submit disqualification check: given the RFP requirements + a proposal draft, flag what could get the bid ' +
      'THROWN OUT — missed deadline, ineligible set-aside, page-limit overage, missing reps/certs or required plans, ' +
      'unaddressed evaluation factors. Returns findings with severity dq/warning/info + an at_risk flag. ' +
      'Deterministic (no AI). Pair with extract_compliance_matrix for the requirements list.',
    inputSchema: {
      requirements: z
        .array(
          z.object({
            requirement: z.string().describe('The requirement text (a shall-statement).'),
            category: z.string().optional().describe('Category hint (submission/evaluation/technical/…).'),
            section: z.string().optional().describe('RFP section, e.g. "L.3.2", "M.2".'),
            id: z.string().optional(),
          }),
        )
        .describe('RFP requirements to check against (from extract_compliance_matrix or your own read).'),
      draft_text: z.string().describe('The full proposal / response text (all sections concatenated).'),
      sections: z
        .array(z.object({ label: z.string(), text: z.string() }))
        .optional()
        .describe('Optional per-section drafts for finer page/coverage checks.'),
      bidder_set_asides: z.array(z.string()).optional().describe('Set-asides the bidder actually holds (e.g. ["8(a)","WOSB"]).'),
    },
  },
  async ({ requirements, draft_text, sections, bidder_set_asides }) => {
    const result = scanProposalCompliance({ requirements, draft_text, sections, bidder_set_asides });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'evaluate_bid_decision',
  {
    title: 'Evaluate Bid Decision (GovCon bid/no-bid framework)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "GovCon Giants' bid / no-bid framework. ALWAYS returns the framework — the 5 universal eliminator GATES + the " +
      '10-factor scorecard — so you know exactly what to assess. When you also pass gate answers + factor ratings, it ' +
      'SCORES the card: any failed gate = automatic No-Bid; otherwise pursue (≥70) / watch (40–69) / skip (<40). Call ' +
      'once with no args to learn the rubric, then again with your assessment.',
    inputSchema: {
      gates: z.record(z.string(), z.boolean()).optional().describe('gateId → passed? (true/false). A false on any = No-Bid.'),
      ratings: z.record(z.string(), z.number()).optional().describe('factorId → 0-10.'),
    },
  },
  async ({ gates, ratings }) => {
    const result = evaluateBidDecisionTool({ gates, ratings });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_govcon_jobs',
  {
    title: 'Search GovCon Jobs (USAJobs)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Federal contracting job openings from USAJobs (default series 1102 Contracting) posted in the last N days, ' +
      'plus which agencies are hiring buyers. Federal jobs only. grounded=false when nothing matches; ' +
      'degraded=true when USAJobs could not be reached.',
    inputSchema: {
      keyword: z.string().optional().describe('Word in the title or summary.'),
      agency: z.string().optional().describe('Agency or department name contains, e.g. "Air Force".'),
      state: z.string().optional().describe('State name or 2-letter code.'),
      clearance: z.enum(['required', 'none-stated']).optional().describe('Jobs that list a clearance, or list none.'),
      remote_only: z.boolean().optional().describe('Only remote-eligible jobs.'),
      days: z.number().int().min(1).max(60).optional().describe('Posted within the last N days (default 30).'),
      series: z.string().optional().describe('OPM occupational series (default "1102").'),
      limit: z.number().int().min(1).max(100).optional().describe('Max jobs (default 25).'),
    },
  },
  async (args) => {
    const result = await govconJobsSearch(args);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'lookup_federal_osbp',
  {
    title: 'Lookup Federal OSBP / Small Business Office',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The Office of Small Business Programs (OSBP/OSDBU) — the small-business front door — for a federal command ' +
      'or agency. Pass a command/agency name or abbreviation ("NAVFAC", "USACE", "Department of the Navy"). Returns ' +
      'the OSBP office, director (+ director_verified YYYY-MM stamp; names rotate), contact info with email_status ' +
      '(verified|unverified|none — never present an unverified address as confirmed), acquisition office, forecast URL, and key capabilities. A parent-agency input returns all its commands\' ' +
      'offices. grounded=false = not in the curated (DoD/DLA/Navy/Army-weighted) directory — do NOT invent a contact.',
    inputSchema: {
      agency: z
        .string()
        .describe('Command/agency name or abbreviation, e.g. "NAVFAC", "USACE", "DLA Aviation", "Department of the Navy".'),
    },
  },
  async ({ agency }) => {
    const result = lookupFederalOsbp({ agency });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_agency_opps_by_office',
  {
    title: 'Search Agency Opps by Office (office-code anchored)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Open SAM.gov solicitations anchored to a specific BUYING OFFICE, not the whole department. A DoD sub-agency ' +
      '(a USACE district, DARPA, MDA) shares one department label, so a department filter returns the whole-DoD ' +
      'firehose; this anchors on the 6-char office code prefixing the solicitation number: a DoDAAC (W912PL = USACE LA District) ' +
      'or a civilian office code (36C262 = VA, 1240BG = Forest Service) for THAT office\'s open buys. Pass a command/agency name OR a ' +
      '6-char office code, + optional NAICS/state. _meta.anchor="dodaac" = office-precise; "department" = broad civilian preview. ' +
      'An invalid code is not applied and is reported in _meta.ignored_dodaac (an empty result then is not "nothing open"). ' +
      'grounded=false + anchor="dodaac" = genuinely nothing open now.',
    inputSchema: {
      agency: z.string().optional().describe('Command / agency / sub-agency name, e.g. "USACE", "Naval Sea Systems Command".'),
      dodaac: z.string().optional().describe('A known 6-char office code that starts the office\'s solicitation numbers: a DoDAAC (e.g. "W912PL") or a civilian office code (e.g. "36C262", "1240BG"); takes precedence over agency. A code that is not 6 alphanumeric characters with at least one letter and one digit is not applied and is reported in the result.'),
      naics: z.string().optional().describe('NAICS filter; ≤4 digits = prefix, 6 = exact.'),
      state: z.string().optional().describe('2-letter place-of-performance state.'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results (default 25).'),
    },
  },
  async ({ agency, dodaac, naics, state, limit }) => {
    const result = await searchAgencyOppsByOffice({ agency, dodaac, naics, state, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'rank_offices_by_early_signal',
  {
    title: 'Rank Buying Offices by Early Signal',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'WHICH BUYING OFFICES ANNOUNCE WORK BEFORE THEY SOLICIT IT, ranked, for a NAICS set. Answers "where do I ' +
      'spend relationship time?" — a question a flat opportunity list cannot. Department-level numbers actively ' +
      'mislead: DoD overall is ~17% early-stage, but that average is made of offices at 0% (DLA parts desks — ' +
      'everything posts as a short-fuse solicitation) and offices at 75-85% (NAVAIR, NAVFAC Pacific, AFRL — ' +
      'program shops that shape requirements in the open). early = Sources Sought + Presolicitation. Use whenever ' +
      'the user asks where to focus BD/capture, who to build a relationship with, or how to get ahead of an RFP.',
    inputSchema: {
      naics: z.string().optional().describe('Comma-separated NAICS; ≤5 chars = prefix, 6 = exact. Use the user\'s full profile set.'),
      department: z.string().optional().describe('Restrict to a department, e.g. "defense". Omit for government-wide.'),
      min_opportunities: z.number().int().min(1).max(50).optional().describe('Min active opps before an office is ranked (default 3) — keeps 1-of-1 offices out.'),
      limit: z.number().int().min(1).max(50).optional().describe('Max offices (default 15).'),
    },
  },
  async ({ naics, department, min_opportunities, limit }) => {
    const result = await officeEarlySignal({ naics, department, min_opportunities, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_sblo_contact',
  {
    title: 'Get SBLO Contact (prime teaming front door)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The Small Business Liaison Officer (SBLO) at a prime contractor — WHO to call to team on a subcontract. Pass a ' +
      'company name ("AECOM", "Booz Allen Hamilton", "Leidos"). Curated SBLO names first (the 200-company Jun-2026 ' +
      'roster, then the 3,502-prime DB — the hand-verified moat), then a LIVE BigQuery fallback that confirms an ' +
      'out-of-snapshot company is a real federal prime + returns live award context. A blank name/email (including ' +
      'every BigQuery-tier match — BQ has award data, not SBLO contacts) means no public SBLO was found; it surfaces ' +
      'the supplier portal and NEVER invents a contact. When no named SBLO is curated, returns registered_points_of_contact: ' +
      'the people listed on the firm\'s SAM registration (from Mindy\'s stored SAM data), labelled ' +
      '"registered SAM point of contact, not a designated small business liaison". SAM redacts POC email/phone; never ' +
      'invent them. grounded=false = not curated, not a matching prime, and no registered POC held.',
    inputSchema: {
      company: z.string().describe('Prime contractor / company name, e.g. "AECOM", "Leidos".'),
    },
  },
  async ({ company }) => {
    const result = await getSbloContact({ company });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_federal_contacts',
  {
    title: 'Search Federal Contacts (DoDAAC-anchored buying-office roster)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The named PEOPLE at a federal buying office — contracting officers, contract specialists, small-business POCs — ' +
      'anchored on the office\'s 6-char DoDAAC so a DoD sub-agency returns ITS people, not the whole-DoD firehose. Pass ' +
      'an agency/command name OR a 6-char DoDAAC (+ optional office/role/search). The agency\'s OSBP contact is prepended ' +
      'as the front door. _meta.anchor: "dodaac"/"agency-dodaac" = office-precise; "department" = broad civilian preview. ' +
      'Overseas offices filtered out. grounded=false = no matching contacts (never an invented POC). Rows with ' +
      'buyer_type="mo_contractor" ("M&O contractor procurement") are contractor-operated lab purchasing offices, not federal COs.',
    inputSchema: {
      agency: z.string().optional().describe('Agency / command / sub-agency name, e.g. "USACE", "Department of Veterans Affairs".'),
      dodaac: z.string().optional().describe('A known 6-char DoDAAC (e.g. "W912PL") — most precise; anchors on the office.'),
      office: z.string().optional().describe('Office name filter (SAM office column; often null for POCs).'),
      role: z.string().optional().describe('Soft role filter matched against each contact\'s title bucket — one of: contracting officer, contract specialist, small business, program/technical, leadership (or a title substring / acronym like CO, KO, OSBP). If it matches nobody, the filter is dropped and the full roster is still returned.'),
      search: z.string().optional().describe('Free-text match on contact name OR title.'),
      limit: z.number().int().min(1).max(200).optional().describe('Max contacts (default 25).'),
    },
  },
  async ({ agency, dodaac, office, role, search, limit }) => {
    const result = await searchFederalContacts({ agency, dodaac, office, role, search, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'search_podcast_lessons',
  {
    title: 'Search Podcast Lessons (proprietary corpus)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "The proprietary GovCon Giants podcast corpus — real lessons from real contractor/agency guests, matched by topic / " +
      'agency / NAICS / set-aside / guest name. Un-copyable moat content. Returns episode cards with their key_lessons, ' +
      'guest, agencies/NAICS mentioned. grounded=false when nothing matches — do NOT invent a lesson or attribute an ' +
      'invented quote to a guest; every lesson must trace to a returned episode.',
    inputSchema: {
      query: z.string().describe('Free-text: topic, agency, NAICS, set-aside, or a guest name.'),
      limit: z.number().int().min(1).max(12).optional().describe('Max episodes (default 4).'),
    },
  },
  async ({ query, limit }) => {
    const result = await searchPodcastLessons({ query, limit });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_agency_budget_trends',
  {
    title: 'Get Agency Budget Trends (OMB/CBJ)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "An agency's discretionary budget authority + the FY2025→FY2026 trend (growing / cut / stable) — a budget signal " +
      'from budgetary resources. Pass an agency name or abbreviation ("VA", "Department of Defense", "NASA", ' +
      '"EPA"). Returns FY25 (enacted) + FY26 (President\'s request) budget authority, $ + % change, and the trend. ' +
      'DISCRETIONARY budget authority, not the agency\'s whole budget. FY26 on the fixed file is a request, not enacted. Live years are USASpending budgetary resources. grounded=false = ' +
      'agency not in the 47-agency toptier set — do NOT invent a number.',
    inputSchema: {
      agency: z.string().describe('Agency name or abbreviation, e.g. "VA", "Department of Defense", "NASA".'),
    },
  },
  async ({ agency }) => {
    const result = await getAgencyBudgetTrends({ agency });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'derive_company_keywords',
  {
    title: 'Derive Company Keywords (semantic)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "Turn a company's OWN words (what they do + past performance) into the search keywords buyers actually use, ranked " +
      'by MEANING. NAICS is the wrong discovery key; a company\'s real vocabulary finds the market its codes miss. Pass a ' +
      'description and/or past-performance scope descriptions (the richest signal). Returns ranked keywords to feed an ' +
      'opportunity search. Semantic embeddings (no BigQuery); fails soft to lexical order if embeddings are down ' +
      '(_meta.ranked). grounded=false = not enough input text — do NOT invent keywords. City/state names and the ' +
      'company name are never returned as keywords (excluded_terms). Candidates also come from grounded market ' +
      'sources (naics_vocabulary, GSA CALC+ labor-category titles, SAM solicitation text); keyword_sources names the ' +
      'source and count of every keyword.',
    inputSchema: {
      description: z.string().optional().describe('What the company does — one-liner / pitch / capability summary.'),
      past_performance: z.array(z.string()).optional().describe('Past-performance scope descriptions (richest signal).'),
      capabilities: z.array(z.string()).optional().describe('Capability / service descriptions.'),
      code_titles: z.array(z.string()).optional().describe('NAICS/PSC title text the caller already knows (optional).'),
      limit: z.number().int().min(1).max(25).optional().describe('Max keywords (default 12).'),
      brand_exclude: z.array(z.string()).optional().describe("The company's own name / brand / proper nouns to keep out of the keywords. Only brand-distinctive words are removed."),
      naics: z.array(z.string()).optional().describe('Optional 6-digit NAICS codes for the market sources. Inferred when omitted.'),
      include_market_terms: z.boolean().optional().describe('Add grounded market terms (vocabulary, CALC labor categories, solicitation text). Default true.'),
    },
  },
  async ({ description, past_performance, capabilities, code_titles, limit, brand_exclude, naics, include_market_terms }) => {
    const result = await deriveCompanyKeywords({ description, past_performance, capabilities, code_titles, limit, brand_exclude, naics, include_market_terms: include_market_terms ?? true });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_agency_spending_detail',
  {
    title: 'Get Agency Spending Detail (components + set-asides)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      '"Who inside this department buys, and can a small business win here." Complements get_agency_intel with the ' +
      'sub-agency (component) spending breakdown + the set-aside distribution (Small Business / 8(a) / SDVOSB / WOSB / ' +
      'HUBZone shares + overall small-business share) — the small-business easy-entry read. Live USASpending contract ' +
      'obligations (award types A/B/C/D) for a fiscal year. Supports toptier departments, military services, and ' +
      'USASpending awarding sub-agencies (e.g. "U.S. Coast Guard", "FEMA", "FAA", "NIH"). grounded=false = no matching ' +
      'toptier or awarding sub-agency (sub_agency_structure="sub_agency_not_supported" names the parent when USASpending ' +
      'does not report the component separately); degraded=true = USASpending errored (not $0). Contract obligations ' +
      'only, NOT total agency budget.',
    inputSchema: {
      agency: z.string().describe('Agency, military service, or sub-agency name/abbreviation, e.g. "Department of Defense", "VA", "U.S. Coast Guard", "NASA".'),
      fiscal_year: z.number().int().optional().describe('Fiscal year (defaults to the latest complete FY).'),
    },
  },
  async ({ agency, fiscal_year }) => {
    const result = await getAgencySpendingDetailTool({ agency, fiscal_year });
    annotateLag('get_agency_spending_detail', result, { agency, fiscal_year });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'extract_compliance_matrix',
  {
    title: 'Extract Compliance Matrix (RFP requirements)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Extract a SOURCE-VERIFIED compliance matrix from a federal solicitation (obligations, instructions to offerors, ' +
      'evaluation factors). Pass ONE of: notice_id OR rfp_text. requirements[] = rows whose source_quote was found in ' +
      'source_doc; section only when printed in the document. interpretations[] = paraphrases with the real source ' +
      'sentence; withheld[] = unverifiable candidates (never present them as requirements). _meta.extraction_coverage ' +
      'says what was read and what was excluded; extraction_completeness=source_text is the only complete state. ' +
      'grounded=false = nothing verified — do NOT invent requirements.',
    inputSchema: {
      notice_id: z.string().optional().describe('SAM notice id (UUID) or solicitation number — fetches the doc text server-side.'),
      rfp_text: z.string().optional().describe('The solicitation text directly (use when you already have it).'),
    },
  },
  async ({ notice_id, rfp_text }) => {
    const result = await extractComplianceMatrix({ notice_id, rfp_text });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'build_proposal_structure',
  {
    title: 'Build Proposal Structure (outline from compliance matrix)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Turn a compliance matrix into the volume → section outline a federal proposal must follow — the next step after ' +
      'extract_compliance_matrix. Pass its `requirements` array and get back the volumes (Technical, Past Performance, ' +
      'Price, Forms), the sections under each, the critical deadline/cert items to handle first, and the cross-cutting ' +
      'format/admin rules that apply across all volumes. Pure shaping (no AI): it neither invents requirements nor drafts ' +
      'content. grounded=false = no requirements supplied — run extract_compliance_matrix first.',
    inputSchema: {
      requirements: z
        .array(
          z.object({
            requirement: z.string().describe('The obligation text (required).'),
            category: z.string().optional().describe('submission|evaluation|technical|past_performance|pricing|admin|other (coerced if free-form).'),
            section: z.string().optional().describe('The L/M/C clause label, if known (e.g. L.3.2).'),
            id: z.string().optional().describe('Stable id (e.g. REQ-001), if you have one.'),
          }),
        )
        .describe('The compliance matrix — pass the requirements[] from extract_compliance_matrix.'),
    },
  },
  async ({ requirements }) => {
    const result = buildProposalStructureTool({ requirements });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'referee_proposal_compliance',
  {
    title: 'Referee Proposal Compliance (independent draft check)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The closing step of a proposal: run an assembled draft past an INDEPENDENT compliance referee (a fresh model that ' +
      'did not write it) and get a per-requirement verdict — met / partial / missing — with evidence and an overall ' +
      'compliance score. Pass the `requirements` from extract_compliance_matrix plus your `draft` text. Fix every ' +
      'missing/partial item, then re-referee. grounded=false when no requirements OR no draft is supplied.',
    inputSchema: {
      requirements: z
        .array(
          z.object({
            requirement: z.string().describe('The obligation text (required).'),
            category: z.string().optional().describe('submission|evaluation|technical|past_performance|pricing|admin|other (optional).'),
            section: z.string().optional().describe('The L/M/C clause label, e.g. L.3.2 (optional).'),
            id: z.string().optional().describe('Stable id, e.g. REQ-001 (optional).'),
          }),
        )
        .describe('The compliance matrix — pass the requirements[] from extract_compliance_matrix.'),
      draft: z.string().describe('The assembled proposal draft text to evaluate (read up to the first 24,000 chars).'),
    },
  },
  async ({ requirements, draft }) => {
    const result = await refereeProposalCompliance({ requirements, draft });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'match_recompete_sow',
  {
    title: 'Match Recompete SOW (expiring contract → open recompete)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "Given an EXPIRING contract's scope, find the open solicitation that is likely its recompete — by semantic SOW " +
      'similarity over the sam_opportunities corpus. Pass the expiring contract\'s `description` (title/scope/SOW text); ' +
      'optionally `naics` + `agency` to scope. Confidence needs both a high top score AND a gap over the runner-up, so a ' +
      'cluster of similar SOWs returns no_confident_match with candidates to review. Always verify via the SAM link.',
    inputSchema: {
      description: z.string().describe("The expiring contract's title / scope / SOW text to match against the corpus."),
      naics: z.string().optional().describe('Optional NAICS to scope candidates (widens to 2-digit if thin).'),
      agency: z.string().optional().describe('Optional agency/department to scope candidates.'),
      piid: z.string().optional().describe('Optional PIID of the expiring contract (telemetry only).'),
    },
  },
  async ({ description, naics, agency, piid }) => {
    const result = await matchRecompeteSowTool({ description, naics, agency, piid });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'extract_statement_of_work',
  {
    title: 'Extract Statement of Work (SOW / PWS / SOO)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Pull the Statement of Work / PWS / SOO out of a solicitation as clean text to brief subs or seed a technical ' +
      'response. Detects the SOW block by heading boundaries over the combined/inline body (recovers scope buried in a ' +
      'Section C blob) and falls back to a CLIN-derived scope from the pricing schedule. Pass ONE of notice_id or ' +
      'rfp_text. grounded=false = no SOW block detected.',
    inputSchema: {
      notice_id: z.string().optional().describe('SAM notice id (UUID) or solicitation number — fetches the doc text server-side.'),
      rfp_text: z.string().optional().describe('The solicitation text directly (use when you already have it).'),
    },
  },
  async ({ notice_id, rfp_text }) => {
    const result = await extractStatementOfWork({ notice_id, rfp_text });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_federal_event_series',
  {
    title: 'Federal Event Series (recurring calendar)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The curated calendar of RECURRING federal-contracting event series (AFCEA, NDIA, SAME, APEX Accelerators, GSA…) ' +
      'plus major annual conferences. Filter by agency, category (matchmaking / training / conference / industry_day…), ' +
      'or keyword. Complements search_federal_events (dated one-off SAM notices) with the standing series to put on the ' +
      'BD calendar.',
    inputSchema: {
      agency: z.string().optional().describe('Filter to series serving this agency (multi-agency/government-wide always included).'),
      category: z.string().optional().describe('Category filter, e.g. matchmaking, training, conference, industry_day.'),
      query: z.string().optional().describe('Free-text filter over name / notes / audience.'),
    },
  },
  async ({ agency, category, query }) => {
    const result = getFederalEventSeries({ agency, category, query });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_sba_goaling_share',
  {
    title: 'SBA Goaling Share (goals vs. actual set-asides)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'The statutory government-wide small-business goals (SB 23% · WOSB 5% · SDB/8(a) 5% · SDVOSB 3% through FY2024 and 5% from FY2025 per Pub. L. 118-31 §863 · HUBZone 3%) set ' +
      "against an agency's ACTUAL set-aside obligations from USASpending, per category, with the gap and an above/below " +
      'flag. A SET-ASIDE-BASED INDICATOR, not an official SBA goaling scorecard: actuals measure set-aside CODE dollars — ' +
      'a floor on, not identical to, the official SBA Scorecard number.',
    inputSchema: {
      agency: z.string().describe('Agency name or abbreviation, e.g. "Department of Defense", "VA", "NASA".'),
      fiscal_year: z.number().optional().describe('Fiscal year (defaults to the latest complete FY).'),
    },
  },
  async ({ agency, fiscal_year }) => {
    const result = await getSbaGoalingShare({ agency, fiscal_year });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'get_naics_spending_by_year',
  {
    title: 'Industry (NAICS) Spending & Small-Business Wins by Fiscal Year',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      "An industry's (NAICS) federal contract spending PER FISCAL YEAR, with the dollars and % small businesses won " +
      'and the dollars and % through small-business set-asides. Use to size or rank industries over time; call once ' +
      'per NAICS to compare, or pass several codes to combine. 6-digit = exact. Live USASpending, contracts only. ' +
      'Small-business share is NOT the official SBA Scorecard number. Null = source failed, never $0.',
    inputSchema: {
      naics: z.string().describe('One or more NAICS codes, comma-separated (2-6 digits, max 10).'),
      from_fy: z.number().optional().describe('First fiscal year, inclusive. Defaults to to_fy - 4. Max 10-year span.'),
      to_fy: z.number().optional().describe('Last fiscal year, inclusive. Defaults to the latest complete FY.'),
      state: z.string().optional().describe('Optional place-of-performance state.'),
    },
  },
  async ({ naics, from_fy, to_fy, state }) => {
    const result = await naicsSpendingByYear({ naics, from_fy, to_fy, state });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'draft_proposal',
  {
    title: 'Draft Proposal (full multi-section, vault-grounded)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Draft a FULL multi-section federal proposal response from a solicitation — the writing step after ' +
      'extract_compliance_matrix / build_proposal_structure. A two-pass engine (strategic outline → parallel ' +
      'per-section write) grounded in the caller\'s Vault (real past performance, identity, team) + a curated ' +
      'proposal-writing corpus. Auto-picks the section set (RFP: exec summary/technical/management/past ' +
      'performance/pricing; Sources Sought/RFI: the cap-statement set) or pass `sections`. Provide ONE of ' +
      'notice_id (fetches SOW + body + attachment text server-side) OR rfp_text. A DRAFT: every [placeholder] ' +
      'is an unknown to fill with real data. grounded=false = nothing drafted — do NOT fabricate a proposal. ' +
      'Feed the output to export_proposal (.docx) and referee_proposal_compliance before submission.',
    inputSchema: {
      notice_id: z.string().optional().describe('SAM notice id (UUID) or solicitation number — fetches the doc text server-side.'),
      rfp_text: z.string().optional().describe('The solicitation text directly (use when you already have it).'),
      sections: z
        .array(z.string())
        .optional()
        .describe('Which sections to draft (exec_summary, technical, management, past_performance, pricing OR company_overview, cap_past_performance, capabilities, differentiators, poc). Omit to auto-pick.'),
      agency: z.string().optional().describe('The buying agency (skips detection; grounds agency-specific framing).'),
    },
  },
  async ({ notice_id, rfp_text, sections, agency }) => {
    const result = await draftProposal({ notice_id, rfp_text, sections, agency });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'draft_proposal_section',
  {
    title: 'Draft Proposal Section (single section, vault-grounded)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Draft ONE section of a federal proposal, vault+RAG grounded — for iterating on a single volume without ' +
      're-running the whole proposal. Pass section_type (exec_summary | technical | management | past_performance | ' +
      'pricing | company_overview | cap_past_performance | capabilities | differentiators | poc) and ONE of ' +
      'notice_id OR rfp_text. Optionally pass requirements[] (from extract_compliance_matrix) so the section covers ' +
      'its shall-statements one-to-one. A DRAFT: fill every [placeholder]. grounded=false = nothing drafted — do NOT fabricate.',
    inputSchema: {
      section_type: z.string().describe('The section to draft, e.g. "technical", "past_performance", "exec_summary".'),
      notice_id: z.string().optional().describe('SAM notice id (UUID) or solicitation number — fetches the doc text server-side.'),
      rfp_text: z.string().optional().describe('The solicitation text directly (use when you already have it).'),
      agency: z.string().optional().describe('The buying agency (skips detection).'),
      requirements: z
        .array(
          z.object({
            requirement: z.string().describe('The obligation text (required).'),
            category: z.string().optional().describe('submission|evaluation|technical|past_performance|pricing|admin|other (coerced if free-form).'),
            section: z.string().optional().describe('The L/M/C clause label, e.g. L.3.2 (optional).'),
            id: z.string().optional().describe('Stable id, e.g. REQ-001 (optional).'),
          }),
        )
        .optional()
        .describe('Optional compliance matrix — pass requirements[] from extract_compliance_matrix.'),
    },
  },
  async ({ section_type, notice_id, rfp_text, agency, requirements }) => {
    const result = await draftProposalSection({ section_type, notice_id, rfp_text, agency, requirements });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

server.registerTool(
  'export_proposal',
  {
    title: 'Export Proposal (.docx)',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Assemble supplied proposal sections into a downloadable Word (.docx) file — the delivery step after ' +
      'draft_proposal (or your own drafted content). Pass sections[] (each { heading, text }) + an optional title; ' +
      'returns the document as base64 (docx_base64) plus filename, mime, byte_size. Deterministic formatting only — ' +
      'adds NOTHING, invents NOTHING; [placeholders] carry through verbatim. grounded=false when no sections are supplied.',
    inputSchema: {
      title: z.string().optional().describe('Optional document title rendered at the top.'),
      sections: z
        .array(
          z.object({
            heading: z.string().describe('The section heading (rendered as Heading 1).'),
            text: z.string().describe('The section body; blank lines split it into paragraphs.'),
          }),
        )
        .describe('The proposal sections to write into the document, in order.'),
    },
  },
  async ({ title, sections }) => {
    const result = await exportProposal({ title, sections });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result as unknown as Record<string, unknown> };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    '[mindy-mcp] stdio server ready — playbook + pricing-intel + incumbent-financials + regulatory-demand + award-detail + predecessor-award + sam-entity + search-contractors + agency-intel + grants + forecasts + sbir + expiring-contracts + keyword-coverage + idv-contracts + contractor-award-history + market-depth + solicitation-documents + federal-events + scan-compliance + bid-decision + federal-osbp + agency-opps-by-office + office-early-signal + sblo-contact + federal-contacts + podcast-lessons + agency-budget-trends + company-keywords + agency-spending-detail + compliance-matrix + proposal-structure + referee-compliance + recompete-sow + statement-of-work + event-series + sba-goaling + draft-proposal + draft-proposal-section + export-proposal registered',
  );
}

main().catch((err) => {
  console.error('[mindy-mcp] fatal:', err);
  process.exit(1);
});
