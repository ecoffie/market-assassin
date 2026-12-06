# Mindy MCP — Capabilities Changelog

A living reference of the Mindy MCP server's tools, credits, data sources, and the
non-obvious findings behind them. **Ingest target for Mindy Chat v2** — the goal is that
Mindy Chat can answer any "what does the MCP do / cost / where's the data from" question
accurately from this file.

Authoritative counts (never trust a grep — tools register via two paths: explicit
`*_TOOL_DEF` consts in `src/lib/mcp/tool-registry.ts` AND the TIER1/TIER2 chat defs):
- **Internal registry, `listMcpTools()` = 68.** Mindy Chat and tool-to-tool composition use it.
- **Public catalog, `listPublicMcpTools()` = 55.** What the hosted HTTP edge lists and accepts.
  The difference is the hidden set in `src/lib/mcp/public-catalog-config.ts`.

---

## December 2026 — get_balance names the signed-in account; balance is number | "unknown"

**`get_balance`** (free) now returns `account` (the verified caller, never an argument) and a reconnect
`account_hint`, so a wrong-account connection can be told apart from a low balance. **`balance` is now
`number | "unknown"`**: when the balance read fails it is `"unknown"` (never 0, #1975), the account is still
returned, and the result is marked degraded (`_meta.degraded=true`, `result_state='unavailable'`), so metering
logs an outage, not a success. Clients doing arithmetic on `balance` must check its type.

## December 2026 — get_naics_spending_by_year (public 54 → 55, internal 67 → 68)

**`get_naics_spending_by_year`** (5 credits) — an industry's (NAICS) federal contract spending PER
FISCAL YEAR, with the dollars and % small businesses won and the dollars and % that went through
small-business set-asides (SB, 8(a), SDVOSB, WOSB/EDWOSB, HUBZone). Fills the gap where hosts could
only give small-business share per agency, so "rank these industries by spending and small-business
wins by year" came back as rough, directional numbers. Live USASpending `spending_over_time`
(contracts A/B/C/D), 6-digit NAICS exact, optional place-of-performance state, default last 5
complete FYs (max 10), 12h cache. A failed series is null with `degraded=true`, never $0.
Small-business share is the closest public proxy to SBA goaling, not the official Scorecard figure.

### Docs kept in sync

- Capabilities artifact (`31ec6de1-1dcf-4a04-aa43-30289bfc6c7c`) — 55 tools (republish at merge).

## December 2026 — Company profile tools (public 52 → 54, internal 65 → 67)

Research (`docs/research/2026-11-22-contractor-problems-and-industries.md`) ranked "no past
performance" and "proposal workload" among the top three contractor problems. Every draft tool
already reads the Vault, but an MCP user could neither see nor fill it.

- **`get_company_profile`** (free, read-only): the caller's own company record. It shows name, UEI,
  NAICS, certifications, saved past performance, counts of capabilities and key personnel, and
  `missing` (what to add next). When no past performance is saved, it adds guidance on what counts.
  A section whose read failed is in `unavailable` with a null count, never 0.
- **`save_past_performance`** (free, additive): adds ONE real project (federal, state/local,
  commercial or subcontract) to the caller's Vault. It writes the same row the app's Vault page
  writes (`source='mcp'`), then embeds it for requirement matching. `confirm_real=true` is required.
  It writes ONLY to the verified caller's own record: never a coach's client workspace, never an
  email from args.

### Docs kept in sync

- Capabilities artifact (`31ec6de1-1dcf-4a04-aa43-30289bfc6c7c`) — 55 tools.

---

## December 2026 — `find_opportunities` respond early + purchase-type labels (presentation only: no recall, ranking or price change)

- **Respond early:** Open items whose structured SAM notice type is Sources Sought, Request for
  Information or Presolicitation carry `respond_early` (what it means, what to do).
  `summary.respond_early` counts them among RETURNED items only, and a host rule (added only when
  there are any) tells the host to flag them clearly (a label, never a reorder). Title keywords never trigger it.
- **Purchase type:** Open and Coming back items carry `purchase_type` (`product` when the PSC starts
  with a digit, `service` when it starts with a letter); a product row's `why_this_matched` says so.

---

## November 2026 — get_winning_playbook unlisted (public 53 → 52, internal 65)

**`get_winning_playbook`** is no longer in the public catalog (Eric, 2026-11-27: unused, and built partly
from podcast content). Same pattern as search_podcast_lessons below: hidden as `hide`, still registered,
not in tools/list; a host that names it gets "tool not found" (nothing runs, nothing charged); a saved
paywall attempt is refused by `/api/mcp/continue`. Ask Mindy already blocked it. It was the one
Pro-gated MCP tool; its `pro` entry in `entitlements.ts` stays for the internal registry.

### Docs kept in sync

- Capabilities artifact (`31ec6de1-1dcf-4a04-aa43-30289bfc6c7c`) — 55 tools (republish pending).

---

## November 2026 — search_podcast_lessons unlisted (public 54 → 53, internal 65)

**`search_podcast_lessons`** is no longer in the public catalog (Eric, 2026-11-27: the podcast corpus is
removed from every customer-facing surface). It stays registered (hidden as `hide` in
`public-catalog-config.ts`), so it is not in tools/list and an external host that still names it gets
the transport's "tool not found": nothing runs and nothing is charged. A saved paywall attempt for it is
refused by `/api/mcp/continue` (410 `not_available`, no charge). Ask Mindy already blocked it
(`chat-tool-policy.ts`, since 2026-08-02).

### Docs kept in sync

- Capabilities artifact (`31ec6de1-1dcf-4a04-aa43-30289bfc6c7c`) — 55 tools (republish pending).

---

## November 2026 — find_opportunities: honest evidence scope + full-result groups (no tool or credit change)

**`find_opportunities` `horizons.open_now`** gains two additive fields; `evidence_counts` is unchanged. Both ship behind
`OPEN_EVIDENCE_GROUPS` (only the literal `'true'` turns them on); while it is off the output is byte-identical to before.
- **`evidence_counts_scope`** says what `evidence_counts` covers: `{ unit: 'rows', rows_classified, window_limit: 500,
  order: 'response_deadline', classes: ['DIRECT_MATCH','RELATED_MARKET_CANDIDATE'], covers_full_result }`. Before this,
  an agent could read `evidence_counts` (classified over the 500-row deadline-ordered window, "other" never counted) as
  totals beside `matched_count` (the exact full count): one tested search had `matched_count` 1,279 and evidence counts
  269 + 38.
- **`evidence_totals`** gives full-result groups in rows: `direct` (DIRECT_MATCH), `related` (RELATED_MARKET_CANDIDATE),
  `other` (everything else), with `direct + related + other === total`, ONLY when the classified window is the whole
  result (exact `matched_count` known, equal to the rows classified, not a company-anchored union). Otherwise the groups
  are `null` with `reason` = `not_computed_over_window` | `total_unknown` | `company_union`; unknown is never 0.
  Computed from rows already classified: no extra query, no added latency.

Evidence rules are Agent 1's released `labelOpenRow`, unmodified; retrieval and ranking are unchanged. Credits unchanged
(no tool added, removed or repriced, so the catalog counts are unchanged).

**Slice 2 renderer (December 2026, same flag).** `summary.open_now` gains `evidence_totals` (the same object), and
`summary.headline` names what Open's split covers: complete totals read `N open now (D direct · R related-market ·
O other)`; otherwise the window split is labelled `N open now (first 500 by deadline: D direct · R related-market)` (an
unknown total reads `unknown number of open now (…)`). Before, the headline printed the full total next to the window
split (`1,279 open now (269 direct · 38 related-market)`). Flag off: summary and headline byte-identical.

## November 2026 — search_govcon_jobs (public 53 → 54, internal 64 → 65)

**`search_govcon_jobs`** (5 credits) — federal contracting job openings from USAJobs (default OPM
series 1102 Contracting) posted in the last N days, filterable by keyword, agency, state, clearance
and remote. Returns each job (title, agency, location, pay, clearance, posted/closing dates, apply
link) plus `agencies_hiring`: the offices adding buyers, a signal they plan to buy more. Federal
jobs only; private-sector contractor jobs are not included. Live USAJobs read, 6h response cache.
`degraded=true` when USAJobs cannot be reached, never an empty "nobody is hiring". Same source as
getmindy.ai/jobs.

### Docs kept in sync

- Capabilities artifact (`31ec6de1-1dcf-4a04-aa43-30289bfc6c7c`) — 55 tools.

---

## October 2026 — public catalog allowlist + outcome telemetry (public 64 → 53, internal stays 64)

**Public catalog.** External MCP hosts now see a fail-closed allowlist (`PUBLIC_MCP_TOOLS`), not
the whole registry. 11 tools are hidden from external hosts, with their implementations kept, still
registered for Mindy Chat and still composed inside other tools: `verify_m_scale` (QA oracle),
`add_contacts_to_crm` and `one_click_proposal` + `get_proposal_job` (hidden until proven end to end),
`search_sbir` (coverage 1 of ~11 agencies), `get_agency_budget_trends` (ratio reported as a percent),
`export_proposal` and `build_proposal_structure` (pipeline steps), `extract_statement_of_work`
(subset of `get_solicitation_documents`), `get_regulatory_demand` (hidden, to be reconsidered with
telemetry) and `get_incumbent_financials` (composed inside `build_pursuit_dossier`).
`match_company_to_pathways` stays public: it is the CAI → Pathway Fit step of the Potato journey.

**Outcome telemetry.** Every `mcp_call_log` row now records what the call produced: `outcome`
(grounded / no_result / degraded / refused / error / blocked / unclassified) plus `grounded`,
`degraded`, `billing_outcome`, `error_code`, read only from structured result fields.

**Billing.** A measured search that honestly finds nothing is still billed (a paid answer). A call
that does no work is not: refused input, an account not set up (e.g. no CRM connected), a failure on
Mindy's side, or a call stopped before it runs.

Source: `tasks/mcp-tool-portfolio-audit-2026-10-02.md` (Phase 0 + Phase 1).

### Docs kept in sync

- Capabilities artifact (`31ec6de1-1dcf-4a04-aa43-30289bfc6c7c`) — 55 tools.

---

## September 2026 — get_legislation_status (catalog 63 → 64)

**New tool:** `get_legislation_status` (5 credits, scan-class). Status + document metadata for the
NDAA bills Mindy stores (`institute_sources`, weekly Congress collector, read through the shared
legislative reader from #1699). One input, `query` ("FY2027 NDAA", "H.R. 8800", "PL 119-60",
"S. Rept. 119-127"), resolved deterministically — no title similarity. Stages come only from stored
version codes: reported is not passed, passed is not law, only a public-law record is law; House and
Senate bills are never merged; committee reports and errata stay separate records. "Latest stored
action", never history (no action history or votes are collected). Absence follows coverage:
complete → `NOT_FOUND_IN_COVERED_CORPUS` with scope; partial / unknown / another Congress →
`NOT_ESTABLISHED`. Content questions return status + `content_status: NOT_HELD` — Mindy holds no
bill text.

**Why it exists:** a fresh claude.ai host with Mindy on answered "What is the status of the FY2027
NDAA?" from web search. So the fix also adds a LEGISLATION routing line inside the first ~1,500 chars
of the served connector instructions, and hand-off clauses on `get_regulatory_demand`,
`get_agency_intel` and `get_current_acquisition_intelligence`.

---

## September 2026 — get_keyword_coverage BigQuery measurement (identity decoupled)

**Changed tool:** `get_keyword_coverage` (still 5 credits). Deterministic source is BigQuery `usaspending.awards`, latest complete FY, description match, `SUM(obligation_amount)` at transaction grain. Warehouse failure is `NOT_ESTABLISHED` (not $0). Ranked NAICS/PSC shares are a **measured distribution**, not the user's market identity — downstream ranking no longer collapses a keyword to its lead NAICS because the share crossed 40%. Senses v2 (interpretation) is not in this change.

**Consumer neutralization (same pass):** `profile-from-text` keeps company `naics: []` and surfaces `coverageCandidates` for display/confirm; `market-overview` routes forecast/recompete/set-aside via corroborated `?naics=` or keyword language (never `coverageCodes` alone); beginner `/try` relevance treats coverage sector as a signal, not a peak-sector exclusion gate. `pickLeadNaicsFromCoverage` removed. Capability Market Match still requires SAM/award overlap (`resolveLeadNaicsWithEvidence(..., null)`).

---

## September 2026 — lookup_solicitation (catalog 62 → 63)

**New tool:** `lookup_solicitation` (5 credits, scan-class, local `sam_opportunities` — no web, no sow_text). Historical / known-id solicitation lookup. Closed ≠ gone. Short-circuits Potato P2 FIND-first. `MATCHED_CANDIDATE` is not identity. Amendments collapse at query time via #1557. Does not modify `find_opportunities`.

## September 2026 — match_company_to_pathways (catalog 61 → 62)

**New tool:** `match_company_to_pathways` (8 credits). PATHWAY FIT after CURRENT INTELLIGENCE:
two-sided match of CAI buyer doors to a company’s stranger-verifiable public record (UEI awards +
SAM certs with provenance). Determinations: SUPPORTED_FIT / POSSIBLE_FIT / NOT_ESTABLISHED /
NOT_APPLICABLE. `no_proven_door` is success. Never invents Talent, vehicle portfolios, or CAI
NOT_YET_MEASURABLE doors. Never set-aside-first. CAI `_next.tool` now points here.

## September 2026 — get_current_acquisition_intelligence (catalog 60 → 61)

**New tool:** `get_current_acquisition_intelligence` (8 credits). CURRENT INTELLIGENCE journey
slot after FIND: what CHANGED about how a buyer is buying for a capability, and what to do
differently — cited OBSERVED_CHANGE + CURRENT_STATE from LIVE compose only
(`recompete_changes`, `recompete_opportunities`, `sam_opportunities`, `agency_forecasts`,
`sam_events`). Killer rule: no `do_differently` without `caused_by`. Pathway gaps stay in
`not_yet_measurable` (no CSO/OT/consortium/rapid/PAE invention).


## September 2026 — understand_customer (catalog 59 → 60)

**New tool:** `understand_customer` (5 credits). First Customer Journey UNDERSTAND transition after
specific `find_opportunities`: grounded package with **The opportunity says** · **Broader agency
research shows** · **What that suggests you emphasize**. FIND `_next` for specific shape now points
here (not bare `get_agency_intel`). Capability statement / Response / Meeting brief intentionally
not included yet. Seam A (FIND) remains complete via #1535; PR #1526 stays frozen pending reconcile.

## September 2026 — find_opportunities (catalog 58 → 59)

**New tool:** `find_opportunities` (10 credits). Customer-facing Opportunity Map FIND —
Open now + Coming back + Coming soon in one compose. Independent horizon envelopes
(empty Open ≠ market zero). `search_sam_opportunities` remains advanced/Open-only.
Watch coverage honesty: Open + Coming soon until recompete alerts ship.

---

## September 2026 — Schedule discovery without saying "alerts"

**Problem.** Connected agents only reached `schedule_market_search` when users said
"alerts." Phrases like "monitor this market," "schedule this," "create a watch," or
"email me new opportunities" did not discover the tool.

**Fix.** Shared discovery copy (`src/lib/mcp/schedule-discovery.ts`): tool title +
description + MCP `instructions` on both hosted and stdio transports. Cadence honesty
(daily/weekly/paused only — explain clock times before saving). Unsupported filter keys
and strategy strands are **rejected** (never silently dropped into a broader watch).

---

## August 2026 — Saved-search schedule parity (catalog 54 → 58)

**New tools:** `schedule_market_search` (0 cr), `list_market_schedules` (0), `update_market_schedule` (0), `delete_market_schedule` (0). Scheduling is configuration — it does not retrieve new intelligence. MCP agents can create the same `saved_searches` rows the Opportunity Map uses. `delivery_ready` requires an enabled daily `saved-search-alerts` registration plus a recent successful 2xx run with no newer failure; table/config existence alone is not delivery evidence. One daily invocation pages every due schedule until drained or a 240s/400-row ceiling; leftover backlog self-reports `partial`/`error`, never success. Recompete requests are rejected until that cron supports the corpus. Gold master: `src/lib/saved-searches/service.ts`.

---

## July 2026 — verify_m_scale (catalog 52 → 53)

**New tool:** `verify_m_scale` (0 credits, read-only, QA/meta). Independently re-verifies
Mindy's three branded numbers against their authoritative oracle and returns PASS/FAIL per
check — so a third-party tester can PROVE the numbers are grounded, not take them on faith:
- **M-Estimate™** — the `opp_value_range` RPC's low/median/high must equal the 25th/50th/75th
  percentiles re-derived from the raw award table (`recompete_opportunities`) for that NAICS.
  A NAICS with no comparables → an honest "No estimate", never a fabricated band.
- **M-Win** — a fixed profile+opp must produce the exact documented factor total (98).
- **M-Scale™** — the size tier flips exactly on fixed $ bands.

Reuses the SAME shared oracle lib (`src/lib/qa/m-scale-oracle.ts`) that `npm run verify:m-scale`
and the predeploy gate call — one source of truth, so the CLI, the gate, and the tool can never
disagree.

---

## July 2026 — Proposal pipeline, recompete, roadmap close-out, SBLO BigQuery

### New tools (catalog 34 → 41)

| Tool | Credits | What it does | Data source | PR |
|---|---|---|---|---|
| `extract_compliance_matrix` | 3 | Harvest every shall/must + Section L/M/C requirement into a structured matrix | LLM (Groq) over SAM doc text | #206 |
| `build_proposal_structure` | 1 | Compliance matrix → volume/section outline (Technical, Past Performance, Price, Forms) + critical/cross-cutting items | Pure shaping (no LLM/IO) | #208 |
| `referee_proposal_compliance` | 4 | An **independent** model scores an assembled draft vs. the matrix — met / partial / missing + evidence + score | Claude (no-training / sensitive) | #210 |
| `match_recompete_sow` | 2 | Given an expiring contract's scope, find the open solicitation that is likely its recompete, by **semantic SOW similarity** | `sam_opportunities` SOW embeddings (BQ vectors) | #211 |
| `extract_statement_of_work` | 2 | Pull the SOW/PWS/SOO out as clean text — recovers scope buried in a Section C blob + CLIN-scope fallback | Heading-boundary detection (no LLM) | #212 |
| `get_federal_event_series` | 1 | The recurring event calendar (AFCEA, NDIA, SAME, APEX + 12 annual conferences), filterable by agency/category | Static curated catalog (42 series) | #212 |
| `get_sba_goaling_share` | 2 | Statutory SB goals (23/5/5/3/3) vs. an agency's actual set-aside obligations, per category, with gap + meets flag | USASpending aggregates | #212 |
| `get_sblo_contact` **(upgraded)** | 1 → **2** | Added a live BigQuery fallback tier (see below) | curated roster/prime DB → **BigQuery** | #216 |

**Proposal pipeline (complete loop):**
`extract_compliance_matrix → build_proposal_structure → (the agent drafts) → referee_proposal_compliance`.
The actual **drafting** stays inside Mindy's authenticated Vault (private past-performance
evidence-weave) — the MCP hands over inputs, structure, and independent judgment; the
customer's own agent writes. That boundary keeps private data private.

**Recompete loop:** `get_expiring_contracts → match_recompete_sow` (pairs with
`find_predecessor_award` for "who holds it now").

### Corrected facts / findings (teach these to Mindy Chat)

- **`get_sblo_contact` is curated-first, BigQuery-fallback.** Tier 1 = 200-company
  hand-verified roster; Tier 2 = 3,502-prime DB (curated SBLO names + award context);
  Tier 3 (new) = live BigQuery recipients (~317K). **CRITICAL: BigQuery has award/recipient
  data, NOT SBLO contacts.** The BQ tier confirms a company is a real federal prime and
  returns live award context with `sblo_name: null` — it NEVER fabricates a contact. Do not
  "just switch SBLO to BigQuery"; that would delete the curated moat. Fails open on a BQ error.
- **Bug fixed in the same PR:** the 3,502-prime tier had been **silently returning zero
  rows** — the JSON is shaped `{ primes: [...] }` but the code did `Array.isArray(primeDb)`
  (always false), so only the 200-roster ever matched. Now reads `.primes`.
- **`search_federal_contacts` = ~167K government POCs (166,574 rows), ~85K with a direct
  email** — NOT the old "112K" figure (a stale internal-doc snapshot). DoDAAC-anchored so a
  DoD sub-agency returns ITS people, not the whole-DoD firehose. Role designation is sparse
  (~700 rows carry an explicit "Contracting Officer" role), so it leans on office/DoDAAC
  anchoring + title text.
- **`get_sba_goaling_share` is honest by construction:** it uses the STATUTORY
  government-wide goals (fixed law), not invented agency-negotiated goals, and labels the
  actuals as set-aside-CODE dollars — a floor on, NOT identical to, the official SBA
  Scorecard achievement (small firms also win full-and-open). It is not the Scorecard number.
- **`extract_statement_of_work` vs `get_solicitation_documents`:** the latter returns a
  classified `sow_text` when a standalone SOW doc exists; the former recovers the SOW from a
  combined/inline Section C body by heading boundaries, with a CLIN-scope fallback.

### Pricing model (current)

- **Free 100 credits on first connect** (one-time, can't be farmed).
- **Debit-on-success only**, atomic at the Postgres layer; a failed/empty call costs 0.
- Refill via **Plus / Scale credit plans** (monthly or annual); **Pro subscribers get a
  monthly credit allowance**. One-time packs are de-emphasized (the $5 Starter was retired).
- Credit tiers now span **1 / 2 / 3 / 4 / 5 / 25** (the 4-credit tier is the referee; 25 is
  the `find_capable_contractors` full BQ scan).
- Connect: keyless OAuth 2.1 at `getmindy.ai/mcp` (default) or an API key for headless/CI.
  Endpoint: `getmindy.ai/mcp/mcp`.

### Roadmap decisions (do NOT re-propose)

- **`score_win_probability` — KILLED** (2026-07-15). Deliberately cut: low signal for the
  credit cost. Not on the build list.
- **`get_agency_component_rules` — PARKED.** Genuinely new; needs a curated
  agency-supplement + command-instruction rules DB before any wrap. A minimal first cut =
  DoD (DFARS + a few commands) + VA (VAAR). Not scoped.

### Build/architecture pattern (every MCP tool)

Pure engine in a shared `src/lib/**` (existing route refactored to use it,
behavior-preserving) → thin wrapper in `src/mcp/tools/*` → registered on BOTH paths
(`tool-registry.ts`: def + dispatch + `isMcpTool` + `TOOL_CREDITS`; `server.ts`: zod
`registerTool`) → smoke block in `scripts/mcp-smoke.mjs`. All calls bill through
`runMeteredTool` (the billing seam — raw `runMcpTool` = free, never dispatch there).
`_meta { grounded, degraded, … }` always ships; `_ai_hint` is OFF by default;
`grounded=false` means "nothing found," never a fabricated answer.

### Docs kept in sync

- Capabilities artifact — 61 tools.
- `docs/marketing/MCP-WHITEPAPER.md` (source of truth) + `Mindy-MCP-Whitepaper.docx`
  (regenerate with `npm run build:whitepaper` — no pandoc needed).

**PRs:** #206, #208, #210, #211, #212, #213, #215, #216, #218 (all merged to `main`).
