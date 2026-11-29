# Capability Statement Rebuild v1: design record

**Status:** design for review (Agent 4). Nothing built yet. No migration and no flag/env change proposed without asking.
**Owner:** Agent 2 (Mindy App). Step 2 of Eric's Applied Compute plan; step 1 is the Outcome Loop (#2682).
**Goal:** turn "the capability statement rebuild Eric does by hand" into a named, versioned recipe a customer runs inside the product, with a defensible result for someone who is not Eric. It is not a PDF to read and not a methodology doc.

## 1. What exists today (reuse, don't rebuild)

| Piece | Where | What it gives us | Gap for v1 |
|---|---|---|---|
| Recipe contract "Capability Statement v1" | `src/lib/ask-mindy/recipes.ts` (`CAPABILITY_STATEMENT`) | Name and version, inputs (UEI / NAICS / target agency), tool steps (lookup_sam_entity → get_contractor_award_history, derive_company_keywords, get_agency_intel), `wontDo` text | A contract only: not wired into chat or the app; no geography, PSC or upload input |
| Structure grader | `recipes.ts` `gradeCapabilityStatement()` + `recipe-capability-statement.unit.test.ts` | Exact sections, limits, Agency \| Work \| Value table, cited Company Data, no dates, tailored-to-agency check | Checks SHAPE, not facts: a model could still write an invented line in the right shape |
| One-page layout | `src/lib/documents/capability-statement.ts` (+ render-html/render-docx, visual baselines) | Header band, Competencies / Past Performance / Differentiators, shaded Company Data box, PoC; unsourced Company Data and "unverified" items are left off the face; no em dashes, no dates | None; reused as is |
| create_document rules | `src/lib/chat/generate-document-tool.ts` (CAPABILITY STATEMENT section) | Today the MODEL writes the statement from whatever is in the conversation | The LLM supplies the facts. v1 inverts this |
| Upload parsing | `src/app/api/app/vault/documents/parse/route.ts` (`PARSE_PROMPT`) | Structures an uploaded capability statement into overview / identity / past performance / capabilities, extracted only (never invented) | Reused as the "before" side and as customer-claim input |
| SAM entity | `src/mcp/tools/sam-entity.ts` (`lookupSamEntity`, cache-first) | Legal name, UEI, CAGE, NAICS (primary), business types, `certificationStatus` notes, POCs | Reused |
| Award history | `src/mcp/tools/contractor-award-history.ts` (`contractorAwardHistory`) | The firm's awards from the warehouse: agency, description, amounts, period | Reused (amount labels as in MRR §9: obligated / current / ceiling) |
| Agency buying | `src/mcp/tools/agency-intel.ts` (+ get_agency_spending_detail) | What the target agency buys, in which NAICS/PSC, set-aside use | Reused, scoped to the firm's NAICS/PSC |
| Certification wording | MRR §11 work (#2672): "listed in SAM; SBA certification not confirmed here" / "SBA-certified, record valid through …" | One wording | Reused |

## 2. Inputs (fields on a form; the same fields from Ask Mindy)

| Field | Required | When missing |
|---|---|---|
| UEI | **Yes** | The recipe does not run. A company-name lookup may suggest a UEI, but the customer confirms it (never inferred). |
| NAICS / PSC override | No | Use the SAM registration (primary NAICS first) plus the NAICS/PSC of the firm's actual awards. Said in the output: "Codes from your SAM registration and award history." |
| Geography (state or region) | No | Agency buying is national. Said in the output. |
| Target agency (one) | No | A **general** statement: differentiators come from the firm's own record only, and the output says "Not tailored to an agency. Add one to tailor the differentiators." |
| Current statement (upload, or a My Documents pick) | No | No "before" column; competencies come from data only. The output says "No current statement provided." |

## 3. Output structure (the quality bar IS the structure)

The output is a **typed fact sheet** built from data, and then the one-page statement rendered from it.

1. **Fact sheet (deterministic, no LLM):** every fact has `id`, `value`, `source` (`sam_entity` | `award:<generated id>` | `agency_buying:<query>` | `upload:<document id>`) and a link.
2. **LLM writes, never supplies facts:** it gets the fact sheet and returns prose fields only: the value statement, competency phrasing, and differentiator phrasing. **Each sentence cites the fact ids it uses.**
3. **Validator (deterministic) before rendering:**
   - every sentence cites at least one fact id;
   - every number, agency, contract number and code in a sentence appears in a cited fact;
   - no "self-certified", and no "SBA-certified" without a current dated record;
   - no em dashes, no dates;
   - no generic filler (a swap-test phrase list plus "the sentence must name a fact").
   
   A failing sentence is dropped (and logged), never "fixed" with a guess.
4. **Rendered with the existing one-page layout** (`kind: 'capability_statement'`), with sources in the stored model.

| Section | Facts allowed (and nothing else) |
|---|---|
| Value statement (subtitle) | What the firm does (award NAICS/PSC + SAM), for whom (top award agencies), its strongest proof (largest or most relevant cited award) |
| Core Competencies (≤ 8) | Award NAICS/PSC descriptions and award work descriptions; SAM NAICS; the customer's own competencies from the upload (cited as the upload) |
| Past Performance (≤ 4, Agency \| Work \| Value) | **Real awards only** (warehouse), ranked by fit to target agency, then NAICS/PSC, then recency. Value carries its label (obligated / current / ceiling). Period shown as the award's own period. An order prints with its parent contract number. From the upload only if the upload states the agency and value (cited as the upload). |
| Differentiators (≤ 5) | **Tied to the target agency's actual buying:** the agency's spend in the firm's codes, the set-asides it uses there, the firm's own awards with that agency or its parent, and incumbents the firm already competes with. Without a target agency, the firm's own record only, labelled general. |
| Company Data | SAM only: UEI, CAGE, NAICS (primary first), PSC, certifications in the one wording, contract vehicles held (from awards with an IDV parent). |
| Point of Contact | The upload first; else the SAM public POC (cited). |

**Thin history is marked, not padded:**
- fewer than 3 awards in the firm's codes reads "Thin federal award history (N awards found)";
- 0 awards keeps the existing placeholder row "[Add a completed project …]";
- unknown (the history lookup failed) is never zero: it reads "Award history could not be checked".

## 4. "What this won't do" (in the output)

The statement download stays one clean page (the existing layout rule; **no page 2**, Agent 4/Eric 2026-11-29). The run returns, next to it, a **Rebuild notes** card in the app plus a separate **"Download rebuild notes"** file, with:
- the before/after comparison;
- every fact's source;
- what was dropped and why;
- what it will not do:
  - it doesn't verify SBA certifications ("Listed in SAM as <type>; SBA certification not confirmed here");
  - it doesn't invent or estimate past performance, values or customers;
  - it marks thin award history as thin;
  - it doesn't claim eligibility or set-aside fit;
  - it doesn't predict wins;
  - with no target agency, it isn't tailored.

## 5. Before / after (acceptance)

- **Before:** the customer's current statement (upload parsed by the existing `PARSE_PROMPT`), or "none provided".
- **After:** the rebuilt statement.
- The Rebuild notes show them side by side per section, with "added (source)", "kept", and "removed (no source / unverifiable)".
- **Acceptance (requirement 4):** run on **3 real UEIs** (picked by Agent 4/Eric; with and without a target agency, one with thin history). Show before/after side by side; grade each with the extended grader (structure) plus the fact validator (every sentence traced); zero invented facts. This needs live SAM and warehouse data, so the run is Claude Local's (read-only) and the outputs are pasted in the PR.

## 6. Where it runs

- **App:**
  - a "Capability Statement Rebuild" form in My Documents, next to the uploaded current statement ("Rebuild this statement"), plus an entry in the Tools menu;
  - `POST /api/app/recipes/capability-statement-rebuild` (owner-scoped, workspace-aware, one run per request, rate-limited);
  - the result is saved to the Vault like any Mindy document (new version on re-run).
- **Ask Mindy:** "rebuild my capability statement" maps to the same server function (the recipe id stays `capability_statement`, version 1 to "Capability Statement Rebuild v1"). Ask Mindy calls it rather than writing the statement itself.
- **MCP:** not in v1. If added later, it goes through the tool catalog gate (one fix = every surface).

## 7. Non-goals (v1)

- No new data sources, migrations, flags or env changes. It reads SAM, warehouse awards, agency buying and the Vault.
- No SBA DSBS / certification verification (the declared tool:null step stays declared).
- No bid-specific pitch, no dates, no win predictions.
- No auto-send or sharing; the customer downloads or keeps the statement in the Vault.
- No design change to the one-page layout.

## 8. Build plan (draft PRs, each with CI verify green)

1. **Fact sheet + validator** (pure, unit-tested on fixtures modelled on real SAM and award shapes): `src/lib/capstat-rebuild/facts.ts`, `src/lib/capstat-rebuild/validate.ts`. The grader hook (`validateFacts()`) lands with the run function in PR2.
2. **The run function and server route:** fetch facts, LLM writes against the fact ids, validate, render, save to the Vault, return Rebuild notes.
3. **App form and Rebuild notes card** (before/after) in My Documents plus Tools, and the separate "Download rebuild notes" file. Ask Mindy routing comes later, with the verify-ask-mindy check.
4. **Acceptance PR:** a script Claude Local runs with UEIs passed as arguments (one rich, 50+ awards; one thin, 1 to 3; and demo@getmindy.ai with an uploaded non-customer sample statement). No customer UEIs in the repo. Credits: existing metering only.

## 9. Open questions for Agent 4 / Eric

1. ~~Second page for the Rebuild notes?~~ Answered 2026-11-29: no page 2. The notes go in the in-app card plus a separate "Download rebuild notes" file.
2. Which 3 UEIs for acceptance? Suggest one with a rich history, one thin, and one with a current statement uploaded.
3. Entry point: My Documents ("Rebuild this statement") plus Tools, as proposed?
4. Rate and credit cost for a run? Proposal: the same as create_document plus the tool calls it makes.
