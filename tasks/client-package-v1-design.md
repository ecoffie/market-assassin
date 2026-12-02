# Client Package v1: design note (no build yet)

**Status:** design approved by Eric (2026-11-29, "go with your recommendations"; answers in §8). Nothing is built yet. Build starts after the outcome-loop oracle and the capstat PRs land.
**Why:** Eric's survey (2026-11-29). His largest time sink is building client packages by hand: about 6 in one week. A package is a market report, action plan, capability statement, "How They Buy Now", prime list, SBA Small Business Search profile and PAE section. Then come the questions "where is client X's file?" and "which client was that for?".
**Goal:** one UEI in, the standard sections out. Each section is a named, versioned recipe. The package files itself into that client's coach workspace, so finding a client's files is a lookup.

## 1. What a package is

- **Input:** the client's UEI. Optional: target agency, NAICS/PSC override, the client's current capability statement (a Vault upload), and a requirement file for the MRR.
- **Output:** one file per section, saved through `create_document`'s save path into the **client's** Vault, plus a package index (a short document listing every section, its recipe version and its source).
- **Each section is a recipe** with a stable id and a version, e.g. `capability_statement@1`, `mrr@1`, `htbn@1`. The version is stamped in the saved document's `doc_model.meta` (`recipe_id`, `recipe_version`, `package_id`, `client_workspace_id`, `uei`), so a re-run says which recipe version produced what.
- **One run per section, all independent:** one section failing does not block the others. The index marks a failed section "not built" with the reason, never a blank or a guessed file.
- **Acceptance per recipe:** every recipe ships with a deterministic grader and a scripted acceptance run, as capstat (#2703) and MRR (#2710) now do. The package run grades each section before it is filed and lists failures in the index.

## 2. Which sections exist as code today

| Section | In code today | Where | Gap to a package recipe |
|---|---|---|---|
| Capability statement | **Yes** (v1 in review) | `src/lib/capstat-rebuild/*`, `POST /api/app/recipes/capability-statement-rebuild` (#2696, #2701, #2703) | None beyond merging; it is the first recipe. |
| Market Research Report (MRR, requirement-specific; only with a requirement, decision 3) | **Yes** | `src/lib/mrr/run-phase1.ts`, `scripts/mrr-run.mts`, micc MRR panel; acceptance #2710 | Needs a requirement input, so it runs only when the coach supplies one. It runs from a CLI and the micc panel, not yet from a server function a package can call per client. |
| Market report (company/market, not requirement-specific; always in, decision 3) | **Yes** | MCP `generate_market_report` (`src/mcp/tools/market-report.ts`); Ask Mindy `create_document` reports | Model-written via `create_document` under the HTBN rules. No deterministic grader yet beyond `htbnHeadingMissing` and the report ship checks. |
| How They Buy Now | **Partly**: a rule set, not a generator | `src/lib/ask-mindy/how-they-buy-now.ts` (rules, `HTBN_HEADING`, `htbnHeadingMissing`) | A section inside the market report today. As its own recipe it needs a fact source and a grader. |
| Action plan | **Partly**: a prompt contract | The `create_document` tool description defines the action-plan sections. There is no recipe id: `RecipeId` in `src/lib/ask-mindy/recipes.ts` has `event_plan`, `buyer_brief`, `outreach_draft` and others, but no `action_plan`. | Needs a recipe id, a structure grader (sections in order, contacts cite a record, no inferred emails), and acceptance. |
| Prime list | **Partly**: tools, no document | MCP `find_capable_contractors`, `search_contractors`, `get_agency_intel` (top contractors), recipient rollups (`src/lib/bigquery/recipients.ts`, net totals per #2618) | Needs a deterministic document: who holds the work in the client's codes at the target buyers, with net obligated and record links. Same award-integrity rules as capstat (contracts only, net, deduped). |
| SBA Small Business Search (DSBS) profile | **Partly**: a self-assessment scorer | `src/lib/dsbs-scoring.ts` (8 sections, weighted, deterministic recommendations) | The scorer takes yes/no answers. A recipe would prefill them from SAM and the Vault, then write the recommended profile text (keywords, capabilities narrative) from facts only. It does not edit the client's DSBS profile; that stays a manual step for the client. |
| PAE (Portfolio Acquisition Executive) section | **No**: knowledge text only | Mentions in `src/lib/knowledge/rules-kb.ts`, `src/lib/chat/ask-mindy-rules.ts`, `src/lib/ask-mindy/research-mode.ts` | CLAUDE.md says "PAE later. Do not start." So this section stays a **non-goal for v1** until Eric reopens it. The index lists it as "not part of v1". |

Still only Eric's documents: the action-plan layout as he delivers it, the prime-list format, the DSBS profile write-up, and the PAE section. I need copies of his latest client-ready examples (with client details removed) to write the graders. They must not go in this public repo: they would be read on Claude Local's machine or from Eric's private proposals repo.

## 3. Filing into the client's coach workspace

What exists (verified in code):
- Coach Mode: a coach acting for a client sends `x-active-workspace`. `resolveActiveWorkspace` authorizes it: `org_clients` row active, plus caller is `org_admin` or the assigned coach. Otherwise it is ignored, so there is no cross-client leak.
- `resolveChatActingScope` turns that into `{ kind: 'client', vaultEmail: <workspace>@clients.getmindy.ai }`. `create_document` already saves into that Vault. The capstat route already uses it.
- `org_clients` has `workspace_id` and `business_name` but **no UEI column**.

Design:
- A package run is **always in client scope**. Without an authorized client workspace it refuses: 409, the same as `WORKSPACE_UNCONFIRMED_NOTE` today. It never falls back to the coach's own Vault.
- **"Find client X's files" without a migration:** every saved section carries `doc_model.meta.package_id` / `client_workspace_id` / `recipe_id`. The coach's client list (`org_clients.business_name`) links to that client's Vault, which already lists Generated documents. The package index document is the first file there.
- **Later, with Eric's OK (migration, Agent 4 review):** a `client_packages` table (package_id, org_id, client_workspace_id, uei, created_by, created_at, sections jsonb with recipe id, version, document id and grade). It is server-only with RLS on, the same pattern as `pursuit_outcomes`. That makes "which client was that for" a single query and gives an audit trail. Possibly also an optional `org_clients.uei`. Not in v1.

## 4. Alerts: optional, with an explicit "end engagement"

**Conflict found:** Coach Mode client alerts are emailed to the client's real inbox (`alert_recipient_email` = the coach-supplied `primary_email`; see `src/app/api/admin/backfill-client-alert-recipients/route.ts`). A package that silently created alerts would therefore **contact the customer**, which the brief rules out (no customer contact without Eric's explicit instruction).

Design:
- Alerts are **off by default**. The package can **draft** the client's saved searches from the profile (NAICS/PSC, target agencies, keywords) and show them to the coach. Nothing is created until the coach clicks "Create alerts".
- Created alerts are routed to the **coach**. Routing to the client's inbox is an explicit per-client choice **by Eric** (decision 2), and the card says plainly that the client will start receiving Mindy emails. Until Eric confirms it for that client, client delivery stays off.
- Every saved search the package creates is tagged with `package_id` (in its existing metadata/notes field; no migration).
- **"End engagement"** is one explicit, confirmed action. It disables (does not delete) exactly the saved searches tagged with that package, and stops any client-routed delivery it set up. It leaves the client's own searches and the filed documents untouched. The confirm dialog lists what will be disabled. It is reversible, by re-enabling, until the coach deletes them.

## 5. Flow

1. The coach opens a client (Coach Mode), then chooses "Build client package".
2. The form takes the UEI (prefilled from the client's Vault identity), the optional target agency and requirement file, and the sections to build. The default is every v1 section; PAE is not offered.
3. The server runs each recipe in client scope (cache-first SAM, warehouse, Vault), grades each section, and files the passing ones.
4. It shows the package index: one row per section with status, recipe version and grade, plus links. Failures show the reason, and nothing is filed for a failed section.
5. Optional: draft alerts, then the coach confirms (§4).
6. Later: "End engagement" (§4).

Credits: existing metering only (`create_document` is non-billable in the app; tool calls as made). No new price.

## 6. Non-goals (v1)

- **No customer contact.** No emails to the client, and no alerts routed to the client unless Eric has confirmed client routing for that specific client (decision 2). A coach's choice alone is not enough.
- **Nothing client-specific in the public repo:** no client names, UEIs, requirement files or Eric's example documents. Acceptance inputs are arguments or files kept outside the repo, as in #2703 and #2710.
- **No new pricing**, no new plan gate.
- No PAE section (frozen per CLAUDE.md).
- No DSBS profile edits on SBA's site. No auto-submission or sharing of any file.
- No migration in v1. The `client_packages` table is a later step needing approval.

## 7. Build order (each a draft PR with acceptance, after approval)

1. **Recipe registry:** `recipe_id@version`, run signature, grader. Wrap capstat and the requirement MRR as the first two recipes, with server functions callable in client scope.
2. **Package run + index document + Coach Mode entry point.** Client scope only; refuse otherwise.
3. **Prime list recipe:** deterministic, contracts-only, net and deduped totals, with record links and a grader.
4. **DSBS profile recipe:** prefill the scorer from SAM and the Vault, write profile text from facts, grader.
5. **Action plan recipe** and **HTBN recipe**: graders from Eric's examples.
6. **Alerts draft + "End engagement".**
7. (With approval) the `client_packages` table and the coach's "Packages" list.

## 8. Decisions (Eric, 2026-11-29)

1. **Examples:** Eric's linked Claude will export de-identified templates for the action plan, the prime list and the DSBS write-up. Agent 4 passes them on. Until they arrive, recipes build against placeholders, and their graders check structure only. The templates never go in this public repo.
2. **Client alerts:** they default to the **coach**. Client routing is an explicit per-client choice **by Eric**, and alerts stay off until that is confirmed. A coach's own choice is not enough (§4 and §6 say the same).
3. **Market report: both.** The company market report is always in. The requirement MRR is built only when a specific requirement is supplied.
4. **Re-runs:** every run is a **new version**, never an overwrite. The package index points to the latest version of each section and keeps the history. This uses create_document's existing versioning (`revises_document_id`).
