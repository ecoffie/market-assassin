# Mindy MCP Tool Portfolio Audit — 2026-10-02

**Status:** Approved by Eric 2026-10-02: GO on Phase 0 + Phase 1. Implementation in progress on branch `feat/mcp-outcome-telemetry-public-allowlist` (not merged).

> **Correction, 2026-10-02 (after approval): the immediate hide set is 11, not 12.**
> This audit classified `match_company_to_pathways` as INTERNAL / HIDE because it appeared unable to stand alone. Implementation traced the dependency the audit had only flagged (§19, risk 3), and it is stronger than stated: the tool is the designed CAI → Pathway Fit → Talent Thin step of the live Potato journey. The host instructions (`potato-journey.ts` step 4, `schedule-discovery.ts`) route to it, and the `get_current_acquisition_intelligence` result itself tells the host to call it next (`CAI_NEXT.tool`). Hiding it would have changed product behavior, which Phase 1 must not do.
> **Reclassified: SUPPORTING / JOURNEY-REQUIRED / KEEP FOR NOW.** Zero usage is not evidence for removal: it shipped 2026-09-22, the journey routes to it, and it enables Pathway Fit and Talent Thin. The Potato journey is not altered by the catalog cleanup. Re-evaluate from outcome telemetry: whether hosts actually traverse CAI → Pathway Fit, and what the Pathway Fit calls return.

**Scope:** `origin/main@d19f40bd`, the live `getmindy.ai/api/mcp/catalog`, and production `mcp_call_log`. Subagent claims that a recommendation depends on were re-checked against the database or the code directly. Where two subagent reports disagreed (GHL, one_click, schedules, proof labels), the data decided.

**Identity classes** (customer emails are redacted from this file because the repo is public):
- **Internal:** `@govcongiants.com`, `@govconedu.com`, Eric's personal address, plus the internal team/builder addresses on the comp list.
- **Test:** `@getmindy.ai` synthetic accounts.
- **Comp:** the advocate and comp lists in `campaign-exclusions.ts`.
- **Customer:** everyone else. One possibly family-related address stays in this class because nothing establishes otherwise.

---

## Read this first: what the telemetry cannot tell you

- **`mcp_call_log` has never recorded a `failed` row** across 9,289 calls. Tools catch their own errors, so `success` only means the tool didn't throw.
- **No grounded or degraded fields are logged.** The real success, error and grounded rates per tool can't be measured honestly. What is measurable is ran vs. rejected vs. uncharged. Fixing this is remediation item #1.
- **Hiding a tool is not a one-line change.** `listMcpTools()` also feeds Mindy Chat (`api/app/chat/route.ts`), `/mcp/tools` (`tool-groups.ts`), `/mcp/about`, `/api/mcp/catalog` and `/api/mcp/account`. Taking a tool out of the list would remove it from Chat too. "Hide from public MCP" needs a public-listing allowlist. Any change also trips the tool-catalog drift gate, which requires `mcp-tool-catalog.json`, the whitepaper and the Tool Map artifact to move together.

---

## 1. Measured production tool count

**64**, from the live catalog; the `docs/mcp-tool-catalog.json` mirror also says 64. No retired tool names appear in the call log.

## 2. Usage concentration (last 90 days)

| Class | Calls | Users | Credits |
|---|---|---|---|
| Customer | 4,893 | 136 | 34,583 |
| Internal | 3,555 | 4 | 51,400 |
| Comp | 616 | 7 | 4,534 |
| Test | 225 | 9 | 8,696 |

- **Internal accounts are 38% of all calls.**
- **By tool, customer calls:**
  - `search_sam_opportunities` alone is 32% (1,573).
  - The top 5 tools are 52%. The top 10 are 70%.
  - 26 tools have 10 or fewer customer calls in 90 days.
- **By user:** the top customer is 13.5% of customer volume, and the top 10 users are 50%.
- **Routing is not working.** Over the last 14 days hosts called `search_sam_opportunities` 552 times and `find_opportunities` 133 times, although the host instructions say to use FIND first.

## 3. Zero real-customer usage, all time (13)

- `one_click_proposal` and `get_proposal_job`: never called by anyone.
- `draft_proposal`, `export_proposal`, `build_proposal_structure`, `scan_proposal_compliance`, `referee_proposal_compliance`.
- `extract_statement_of_work`, `search_podcast_lessons`, `update_market_schedule`, `delete_market_schedule`.
- `match_company_to_pathways`, `get_legislation_status`.

Too new to judge: `get_legislation_status` (since 09-26) and `match_company_to_pathways` (09-22). Nearly zero, 1 customer call each: `draft_proposal_section`, `get_incumbent_financials`, `understand_customer`.

## 4. Never proven end-to-end (17 UNPROVEN)

`search_federal_events`, `get_federal_event_series`, `get_regulatory_demand`, `match_recompete_sow`, `extract_statement_of_work`, `search_agency_opps_by_office`, `get_current_acquisition_intelligence`, `get_market_vocabulary`, `get_sba_goaling_share`, `get_sblo_contact`, `find_capable_contractors` (proven at lib level, not via the tool), `get_award_detail` (same), `get_proposal_job`, `build_proposal_structure`, `search_podcast_lessons`, `update_market_schedule`, `delete_market_schedule`.

## 5. Broken (4, each verified)

| Tool | Defect | How it was verified |
|---|---|---|
| `add_contacts_to_crm` | Never completed for any customer, and charges for a no-op (see §6) | DB |
| `one_click_proposal` | Charges 200 credits and returns `grounded:true` when the job is queued. The async job drops the caller's identity, so the draft is written without their Vault. It has no refund path. | Code: `enqueueProposalJob` `jobInput` leaves out `userEmail` |
| `get_agency_budget_trends` | `change_percent` is actually a ratio: USDA's −18.3% is returned as `0.81685`. The data is the FY26 request; FY27 has started. | Data file. Other consumers already correct it with `(p-1)*100`, so the fix is confined to the tool. |
| `search_sbir` | Covers 1 of about 11 agencies; the feed is parked | CLAUDE.md, parked decision |

**Partial with a live defect:**
- **`get_pricing_intel`:** when CALC rate-limits every request, it reports "no rates" instead of degraded.
- **`search_contractors`:** the title promises "top contractors for a keyword", but `keyword` actually matches company names (verified).
- **`get_sba_goaling_share`:** the `meets_goal` flag is biased toward "below goal".
- **`saved-search-alerts` (behind `schedule_market_search`):** the cron errored in 3 of its last 10 runs (`email_send_rejected=3`, 10-02).
- **Watch creation loop:** one external user created about 27 watches in 5 minutes, which looks like a host loop.

## 6. GHL verdict: BROKEN for customers. Proven once, by staff, three months ago.

| Hop | Finding |
|---|---|
| Tool, auth, API | Correct on paper. `POST /contacts/upsert` with the current `Version` header; the token is AES-GCM-encrypted in `user_crm_connections` |
| Connections | **1 row total, `demo@getmindy.ai`. 0 customers have ever connected.** |
| Proven push | **Only one:** 2026-07-17, reviewer account, `added:1`, 878 ms (`tasks/mcp-directory-submission-readiness-2026-07-17.md` lines 31 and 158) |
| Every other call (5) | Took 124–339 ms, i.e. the not-connected branch, **each charged 2–10 credits.** That includes the only customer "success" (09-28, charged 10 credits for nothing) |
| Demand signal | Another customer tried 5 times on 09-30 to 10-01 and was rejected for lack of credits |
| Gaps | Connect only checks read access. A database or decryption failure is reported as "not connected". No push audit log exists. No CRM test exists. The demo token was pasted into a transcript and flagged for rotation. Upsert can silently overwrite a customer's CRM fields. |

**Eric's "never worked" holds for every customer.**

## 7. Internal tools exposed publicly

| Tool | Verdict |
|---|---|
| `verify_m_scale` | A QA oracle wrapped as a tool. **Hide.** |
| `get_balance` | Keep. Hosts do select it: 204 calls from 55 customers. |
| `get_proposal_job` | A polling helper. Hide together with `one_click_proposal`. |
| `export_proposal`, `build_proposal_structure` | Pipeline steps. Hide; keep the implementation. |
| `extract_statement_of_work` | A step behind `get_solicitation_documents`. Hide. |
| `get_incumbent_financials` | A step inside the dossier. Hide. |
| ~~`match_company_to_pathways`~~ | **Corrected:** not internal. It is the journey-required Pathway Fit step (see the correction at the top). Keep public. |

## 8. Deprecated or legacy

- **`get_regulatory_demand`:** 0 customer calls in 30 days, and the "6–18 months before SAM" claim has no source.
- **`search_sbir`:** parked feed.
- **`get_federal_event_series`:** a static 42-record JSON file from 2026-04-05.
- **`search_sam_opportunities`:** its own description says "ADVANCED / prefer find_opportunities", but it is still the de-facto default.
- **The July proposal tools:** superseded in intent by `one_click_proposal`, which is itself broken.

## 9. Overlap families

| Family | Primary door | Supporting | Redundant door |
|---|---|---|---|
| Open opportunities | `find_opportunities` | `get_expiring_contracts`, `get_agency_forecasts` | `search_sam_opportunities`, `search_agency_opps_by_office` (both become modes of FIND) |
| One solicitation | `lookup_solicitation` | `get_solicitation_documents`, `get_solicitation_incumbent` | `find_predecessor_award` (same lib), `extract_statement_of_work` |
| Buyer | `get_agency_intel` | `get_current_acquisition_intelligence`, `get_agency_spending_detail` | `understand_customer`, `get_agency_budget_trends`, `get_sba_goaling_share` |
| Contacts | `search_federal_contacts` | `lookup_federal_osbp`, `get_sblo_contact` (distinct jobs) | — |
| Competitors | `find_capable_contractors` (who competes); `get_contractor_profile` (one firm) | `lookup_sam_entity`, `get_contractor_award_history` | `search_contractors`, `get_recipient_annual_obligations` |
| Market | `capability_market_match` (seller); `assess_market_depth` (buyer); `get_keyword_coverage` (size) | `generate_market_report` (shareable link), `derive_company_keywords` | `get_market_vocabulary`, `match_company_to_pathways` |
| Proposal | `one_click_proposal` (after fix) | `extract_compliance_matrix`, `draft_proposal_section`, `referee_proposal_compliance` | `draft_proposal`, `scan_proposal_compliance`, `build_proposal_structure`, `export_proposal` |
| Knowledge | `get_winning_playbook` | — | `search_podcast_lessons` (reads the same table with no Pro gate, which leaks around the playbook's paywall) |
| Watches | `schedule_market_search` | `list_market_schedules`, `delete_market_schedule` | `update_market_schedule` (fold in as an upsert) |
| Events | `search_federal_events` | — | `get_federal_event_series` |

## 10. Primary tool for each customer job

| Customer job | Tool |
|---|---|
| "Find federal work I can pursue" | `find_opportunities` |
| "Find this specific or past solicitation" | `lookup_solicitation` |
| "Give me the RFP" | `get_solicitation_documents` |
| "Who has it now?" | `get_solicitation_incumbent` |
| "What's coming up for recompete?" | `get_expiring_contracts` |
| "Understand this buyer" | `get_agency_intel` |
| "Who do I call?" | `search_federal_contacts` |
| "Who competes here?" | `find_capable_contractors` |
| "Tell me about this company" | `get_contractor_profile` / `lookup_sam_entity` |
| "How big is my market really?" | `get_keyword_coverage` |
| "Where do I fit?" | `capability_market_match` |
| "Can this be set aside?" | `assess_market_depth` |
| "Should I pursue this?" | `build_pursuit_dossier` |
| "Shred the RFP" | `extract_compliance_matrix` |
| "Write my proposal" | `one_click_proposal` (after fix) |
| "How do winners do it?" | `get_winning_playbook` |
| "Watch this market for me" | `schedule_market_search` |

## 11. Moat tools

- **Discovery and recompetes:** `find_opportunities` (3-source join), `get_expiring_contracts` (129K real contracts plus a change log no one can backfill), `get_solicitation_incumbent`.
- **Market measurement:** `get_keyword_coverage`, `assess_market_depth` (Competition Health / Rule of Two), `capability_market_match`.
- **Joined intelligence:** `build_pursuit_dossier` (joins), `get_agency_intel`, `search_federal_contacts` (DoDAAC rosters).
- **Curated and proprietary data:** `lookup_federal_osbp`, `get_sblo_contact`, `get_winning_playbook`, `get_legislation_status` (legislation corpus).
- **Moat by design but unproven:** `get_current_acquisition_intelligence`, `understand_customer`, `match_company_to_pathways`.

## 12. Commodity tools

`search_sbir`, `search_grants`, `get_agency_budget_trends`, `get_sba_goaling_share`, `get_agency_spending_detail`, `lookup_sam_entity`, `get_incumbent_financials`, `get_pricing_intel`, `get_federal_event_series`, `get_regulatory_demand`, `export_proposal`, `build_proposal_structure`, `get_recipient_annual_obligations`, `get_award_detail`, `search_past_contracts`, `search_contractors`.

Commodity data still earns its place when it is a primary door. `lookup_sam_entity` is the #2 tool by usage.

## 13. Complete 64-tool classification matrix

"Cust 90d" means customer calls / unique customers.

| # | Tool | Cr | Cust 90d | Proof | Distinct | Class | Exposure |
|---|---|---|---|---|---|---|---|
| 1 | find_opportunities | 10 | 107/33 | PARTIAL | MOAT | CORE | KEEP (fix Phase-0 copy) |
| 2 | search_sam_opportunities | 5 | 1573/108 | PARTIAL | ENH | OVERLAP | KEEP → MERGE INTO find_opportunities (open-only mode) |
| 3 | get_expiring_contracts | 5 | 186/42 | PROVEN (counts) | MOAT | CORE | KEEP |
| 4 | get_agency_forecasts | 5 | 218/33 | PARTIAL | ENH | SUPPORTING | KEEP |
| 5 | search_agency_opps_by_office | 5 | 85/15 | UNPROVEN | ENH | SUPPORTING | KEEP → MERGE INTO find_opportunities (office param) |
| 6 | search_grants | 5 | 30/12 | PARTIAL | COMM | SUPPORTING | KEEP |
| 7 | search_sbir | 5 | 17/7 | BROKEN | COMM | BROKEN | HIDE |
| 8 | match_recompete_sow | 20 | 9/5 | UNPROVEN | ENH | SUPPORTING | KEEP (prove it) |
| 9 | lookup_solicitation | 5 | 57/18 | PARTIAL | ENH | CORE | KEEP (fix contamination) |
| 10 | get_solicitation_documents | 10 | 212/44 | PROVEN | ENH | CORE | KEEP |
| 11 | get_solicitation_incumbent | 20 | 96/24 | PROVEN | MOAT | CORE | KEEP |
| 12 | find_predecessor_award | 20 | 28/16 | PROVEN | ENH | OVERLAP | MERGE INTO get_solicitation_incumbent |
| 13 | extract_statement_of_work | 15 | 0 | UNPROVEN | ENH | OVERLAP | HIDE |
| 14 | search_federal_events | 5 | 33/12 | UNPROVEN | ENH | SUPPORTING | KEEP (prove it) |
| 15 | get_federal_event_series | 5 | 25/12 | UNPROVEN | COMM | OVERLAP | MERGE INTO search_federal_events |
| 16 | get_legislation_status | 5 | 0 | PARTIAL | MOAT | SUPPORTING | KEEP |
| 17 | get_regulatory_demand | 5 | 7/2 | UNPROVEN | COMM | DEPRECATED | RETIRE (MCP listing) |
| 18 | get_current_acquisition_intelligence | 8 | 6/4 | UNPROVEN | MOAT | SUPPORTING | KEEP (too new) |
| 19 | match_company_to_pathways | 8 | 0 | PARTIAL | MOAT | SUPPORTING (JOURNEY-REQUIRED) | KEEP FOR NOW *(corrected from INTERNAL/HIDE)* |
| 20 | get_keyword_coverage | 5 | 74/14 | PARTIAL | MOAT | CORE | KEEP |
| 21 | get_market_vocabulary | 5 | 11/8 | UNPROVEN | ENH | OVERLAP | MERGE INTO get_keyword_coverage |
| 22 | derive_company_keywords | 5 | 21/18 | PARTIAL | ENH | SUPPORTING | KEEP |
| 23 | get_agency_intel | 5 | 26/12 | PROVEN | MOAT | CORE | KEEP |
| 24 | understand_customer | 5 | 1/1 | PARTIAL | MOAT | OVERLAP | MERGE INTO get_agency_intel (notice mode) |
| 25 | get_agency_budget_trends | 5 | 5/3 | BROKEN | COMM | BROKEN | HIDE; fold into agency_intel |
| 26 | get_agency_spending_detail | 10 | 18/7 | PROVEN | COMM | SUPPORTING | KEEP |
| 27 | get_sba_goaling_share | 10 | 33/8 | UNPROVEN | COMM | OVERLAP | MERGE INTO spending_detail (fix bias) |
| 28 | lookup_federal_osbp | 5 | 84/15 | PROVEN | MOAT | SUPPORTING | KEEP |
| 29 | get_sblo_contact | 20 | 79/16 | UNPROVEN | MOAT | SUPPORTING | KEEP (refresh/prove) |
| 30 | search_federal_contacts | 15 | 160/25 | PROVEN | MOAT | CORE | KEEP |
| 31 | lookup_sam_entity | 5 | 313/65 | PROVEN | COMM | CORE | KEEP |
| 32 | get_contractor_profile | 10 | 132/29 | PROVEN | COMM | CORE | KEEP |
| 33 | get_contractor_award_history | 10 | 155/35 | PARTIAL | COMM | SUPPORTING | KEEP (fix Booz gap) |
| 34 | get_recipient_annual_obligations | 10 | 10/6 | PARTIAL | COMM | OVERLAP | MERGE INTO contractor_profile |
| 35 | search_contractors | 10 | 53/18 | PARTIAL | COMM | OVERLAP | MERGE INTO find_capable_contractors |
| 36 | find_capable_contractors | 20 | 52/25 | UNPROVEN (MCP) | COMM | CORE | KEEP (merge target) |
| 37 | get_incumbent_financials | 10 | 1/1 | PARTIAL | COMM | INTERNAL | HIDE |
| 38 | assess_market_depth | 10 | 42/14 | PROVEN | MOAT | CORE | KEEP |
| 39 | get_pricing_intel | 5 | 54/14 | PARTIAL | COMM | SUPPORTING | KEEP (fix 429 = degraded) |
| 40 | search_past_contracts | 5 | 241/59 | PARTIAL | COMM | CORE | KEEP |
| 41 | get_award_detail | 10 | 163/29 | UNPROVEN (MCP) | COMM | SUPPORTING | KEEP |
| 42 | search_idv_contracts | 5 | 49/13 | PARTIAL | ENH | SUPPORTING | KEEP |
| 43 | capability_market_match | 50 | 43/30 | PARTIAL | MOAT | CORE | KEEP |
| 44 | generate_market_report | 100 | 10/9 | PARTIAL | ENH | SUPPORTING | KEEP (shareable deliverable) |
| 45 | build_pursuit_dossier | 100 | 44/17 | PARTIAL | MOAT | CORE | KEEP (reprice: no LLM, costs the whole signup grant) |
| 46 | evaluate_bid_decision | 5 | 11/8 | PROVEN | ENH | SUPPORTING | KEEP |
| 47 | one_click_proposal | 200 | 0 | BROKEN | MOAT | BROKEN | FIX BEFORE RE-EXPOSING (hide now) |
| 48 | get_proposal_job | 0 | 0 | UNPROVEN | — | SUPPORTING | Hide with #47 |
| 49 | draft_proposal | 40 | 0 | PARTIAL | MOAT | OVERLAP | KEEP until #47 fixed, then MERGE INTO it |
| 50 | draft_proposal_section | 20 | 1/1 | PARTIAL | MOAT | SUPPORTING | KEEP |
| 51 | export_proposal | 10 | 0 | PARTIAL | COMM | INTERNAL | HIDE |
| 52 | extract_compliance_matrix | 20 | 33/8 | PARTIAL+ | ENH | CORE | KEEP |
| 53 | build_proposal_structure | 10 | 0 | UNPROVEN | COMM | INTERNAL | HIDE |
| 54 | scan_proposal_compliance | 10 | 0 | PARTIAL | ENH | OVERLAP | MERGE INTO referee |
| 55 | referee_proposal_compliance | 15 | 0 | PARTIAL | ENH | SUPPORTING | KEEP (single review door) |
| 56 | get_winning_playbook | 20 | 7/7 | PARTIAL | MOAT | CORE | KEEP (needs host routing) |
| 57 | search_podcast_lessons | 5 | 0 | UNPROVEN | MOAT | OVERLAP | MERGE INTO playbook (closes gate leak) |
| 58 | schedule_market_search | 0 | 54/7 | PARTIAL (delivers; cron erroring) | ENH | CORE | KEEP (fix loop + send errors) |
| 59 | list_market_schedules | 0 | 9/7 | PARTIAL | — | SUPPORTING | KEEP |
| 60 | update_market_schedule | 0 | 0 | UNPROVEN | — | OVERLAP | MERGE INTO schedule (upsert) |
| 61 | delete_market_schedule | 0 | 0 | UNPROVEN | — | SUPPORTING | KEEP |
| 62 | add_contacts_to_crm | 10 | 6/2 | BROKEN | ENH | BROKEN | FIX BEFORE RE-EXPOSING (hide now) |
| 63 | get_balance | 0 | 204/55 | PROVEN | — | SUPPORTING | KEEP |
| 64 | verify_m_scale | 0 | 5/3 | PROVEN (as oracle) | — | INTERNAL | HIDE |

**Totals:**

| Class | Count | Proof | Count |
|---|---|---|---|
| CORE | 18 | PROVEN | 14 |
| SUPPORTING | 24 | PARTIAL | 29 |
| OVERLAP | 13 | UNPROVEN | 17 |
| INTERNAL | 4 | BROKEN | 4 |
| BROKEN | 4 | | |
| DEPRECATED | 1 | | |

## 14. Proposed ideal public catalog: 42 tools, 10 families

The 42 is derived from customer jobs, not chosen as a target. It is 22 fewer than today.

| Family | Tools |
|---|---|
| **Find work** (6) | find_opportunities (+open-only & office modes), get_expiring_contracts, get_agency_forecasts, search_grants, search_federal_events, get_legislation_status |
| **Work a solicitation** (4) | lookup_solicitation, get_solicitation_documents, get_solicitation_incumbent, match_recompete_sow |
| **Understand buyers** (5) | get_agency_intel (+notice mode), get_current_acquisition_intelligence, get_agency_spending_detail (+goaling), search_federal_contacts, lookup_federal_osbp |
| **Understand competition** (7) | find_capable_contractors, lookup_sam_entity, get_contractor_profile, get_contractor_award_history, get_sblo_contact, assess_market_depth, get_pricing_intel |
| **Size the market** (7) | search_past_contracts, get_award_detail, search_idv_contracts, get_keyword_coverage, derive_company_keywords, capability_market_match, generate_market_report |
| **Track** (3) | schedule_market_search, list_market_schedules, delete_market_schedule |
| **Pursue** (3) | build_pursuit_dossier, evaluate_bid_decision, get_winning_playbook |
| **Propose** (5) | one_click_proposal, get_proposal_job, extract_compliance_matrix, draft_proposal_section, referee_proposal_compliance |
| **Act** (1) | add_contacts_to_crm (after the fix) |
| **Account** (1) | get_balance |

## 15. Hide immediately (11, corrected from 12)

Combined customer impact is 37 calls in 90 days. `match_company_to_pathways` was removed from this list (see the correction at the top). Measured at implementation: **0 customer calls to any of the 11 came through an API key** in 90 days, so no dispatch aliases are needed.

| Tool | Customer calls (90d) |
|---|---|
| `verify_m_scale` | 5 |
| `add_contacts_to_crm` | 6 |
| `one_click_proposal` | 0 |
| `get_proposal_job` | 0 |
| `search_sbir` | 17 |
| `get_agency_budget_trends` | 5 |
| `export_proposal` | 0 |
| `build_proposal_structure` | 0 |
| `extract_statement_of_work` | 0 |
| `get_regulatory_demand` | 7 |
| `get_incumbent_financials` | 1 |

## 16. Needs remediation, in priority order

1. **Telemetry:** log the billing outcome (grounded/degraded) and a `failed` status for non-thrown errors. Without this, no future audit can measure success rate.
2. **No-op charges:** the GHL not-connected path. Also check every "configure first" path in other tools for the same pattern.
3. **one_click_proposal:** carry the caller's identity through the async job, and charge on completion rather than on enqueue.
4. **Host routing:** FIND still loses to search_sam 4:1. The host instructions name only about 10 of the 64 tools.
5. **ChatGPT Phase 0 trio:** lookup_solicitation pursuit contamination, FIND's hardcoded cyber/SOCOM copy, recompete duplicate orders.
6. **get_pricing_intel:** treat a CALC 429 as degraded.
7. **search_contractors:** fix the title/keyword mismatch.
8. **Watch alerts:** the `saved-search-alerts` send errors, and the watch-creation loop.
9. **build_pursuit_dossier price:** 100 credits for a tool with no LLM calls is the entire signup grant.
10. **Award history:** the Booz/UEI gap.
11. **Doc drift:** the whitepaper is missing roughly 7 tools, including `find_opportunities`.

## 17. Safe to retire (MCP listing only)

- **`get_regulatory_demand`:** retire the listing.
- **`verify_m_scale`:** hide permanently. The `npm run verify:m-scale` script stays.

Everything else on the hide list is hide-and-keep, not retire.

## 18. Internal functions that must remain

- **find-predecessor lib:** drives bid/no-bid, M-Estimate and the incumbent card.
- **EDGAR financials:** the dossier composes them via `canEnrichIncumbentFinancials`.
- **Proposal pipeline steps:** `extract_statement_of_work`, `build_proposal_structure`, `export_proposal` and the `scan_proposal_compliance` engine. one_click_proposal and the in-app Proposal Assist share them.
- **CAI and pathways composition:** the understand_customer journey uses it.
- **SBIR panel:** uses `/api/sbir`, not the MCP tool.
- **Budget data JSON:** feeds budget-intel, Content Reaper, reports and proposal agency-context.
- **`run-proposal-jobs` cron:** runs every minute and is harmless.

## 19. Removal dependency risks

1. **Chat coupling (biggest):** see "Read this first". Hiding needs a separate public-listing allowlist.
2. **Drift gate:** every hide has to update the four catalog surfaces in the same pass, or the push is blocked.
3. **Host instructions** name `match_company_to_pathways` and `understand_customer`. Edit the instructions in the same change.
4. **Anthropic directory review:** the readiness doc presents the reviewer account's GHL write as proven. Check what the directory listing advertises before hiding `add_contacts_to_crm`.
5. **Saved automations:** MCP has no deprecation channel, so a merged tool name disappears without warning. Keep old names as unlisted dispatch aliases for about 30 days. The real exposure is find_predecessor_award (16 users), get_federal_event_series (12), search_contractors (18) and get_sba_goaling_share (8).
6. **search_sam_opportunities** cannot be merged until FIND proves it covers open-only searches: 108 users depend on it.
7. **Pricing pages and catalog copy** list per-tool credit prices, and `/mcp/tools` groups.

## 20. Impact on the ChatGPT 15-tool subset (Path A unchanged; recommendations only)

**Still sound (13):**
- **Holding up:** get_solicitation_incumbent, get_contractor_profile, lookup_sam_entity and get_agency_intel are proven. find_opportunities and get_keyword_coverage are partial with no blocking defect.
- **Fine, with Phase-0 fixes already planned:** lookup_solicitation, get_expiring_contracts.
- **Usable with caveats:** search_past_contracts (lifetime totals double-count if summed), search_grants, get_award_detail, get_legislation_status (0 customer use, but a clean narrow door).
- **capability_market_match:** right tool, but its 22s average latency is a ChatGPT timeout risk.

**Questionable (2):**
- **search_contractors** is the redundant competitor tool, and its "keyword" is a company-name match. Best fix: swap in **find_capable_contractors**, or correct the description before submission.
- **search_federal_events** is UNPROVEN on prod and needs an acceptance run.

**Better tools missing:**
- **get_solicitation_documents:** PROVEN, #5 by usage, read-only.
- **assess_market_depth:** PROVEN moat.

Under "do not expand", these would be swap candidates only, at Eric's call.

None of the 11 hide candidates is in Path A, so this cleanup does not touch ChatGPT.

## 21. Phased cleanup

- **Phase 0, no risk:** fix telemetry (#16.1) and stop the no-op charges. It's measurement and billing hygiene that every later step relies on.
- **Phase 1:** build the public-listing allowlist without changing the list, so it doesn't affect Chat. Hide the 11 tools in §15 and update the host instructions and drift surfaces in the same PR.
- **Phase 2:** fix the broken tools: one_click_proposal, GHL (scope check, audit log, sandbox proof), pricing 429, the search_contractors description, budget-percent projection. Re-expose one_click_proposal and the CRM tool only with live proof.
- **Phase 3:** the 11 merges, with aliases (all except search_sam_opportunities). Gate each on the merge target being proven.
- **Phase 4:** fix routing, then fold search_sam_opportunities and search_agency_opps_by_office into FIND once FIND wins the usage split. Measure with the telemetry from Phase 0.

## 22. Recommendation

- **GO** on Phase 0 and Phase 1. That covers telemetry, billing hygiene, the allowlist and hiding 11 tools (corrected from 12), all at near-zero customer impact.
- **NO-GO** on any merge, and on re-exposing one_click_proposal or the GHL tool, until each has live proof. Every number in this audit about whether tools *work* stops at "didn't throw" until Phase 0 lands.

**Stopped for product approval.**
