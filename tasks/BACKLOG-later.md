# Mindy — Later Backlog (deferred work, save & pick up)

> 📌 **Post-Mindy-Day priorities are consolidated in `tasks/AFTER-MINDY-DAY-TRACKER.md`**
> (the single tracking doc — status per item, headline = RAG video-library ingestion).
> This backlog remains the detailed source; the tracker is the map. Keep both in sync.

> A standalone, prioritized list of everything queued for "later" as of
> **2026-06-05**. Each item links its PRD/research doc. Pick top-down; the
> P0/P1 items are the highest-leverage. Nothing here is in-flight — all current
> session work is shipped & deployed.

---

## ✅ SHIPPED 2026-06-05 (this session — all deployed to getmindy.ai)

**Proposal Assist Manual Drive (v1)** — Auto↔Manual·Sport toggle (top/Start-Here),
`/api/app/proposal/chat` grounded in user's RFP+Vault, ProposalChat.tsx,
Verify-on-SAM link. Loads ALL pursuit PDFs (was 1). PRD-proposal-manual-mode.

**Target-List hub** (PRD-relationships-from-target-list, **v1 + v2 SHIPPED**):
- Decision Makers defaults to **⭐ My Targets** (user's target agencies).
- Relationships: attach to **AGENCY not pursuit**; pursuit-attach optional.
- My Target List row → **🤝 Relationships at this agency →** (pre-scoped).
- **v2:** My Network grouped by agency + relationship **stages** (prospect→warm
  →contacted→met→champion, color chips, persist). Migration
  `20260605_relationships_v2.sql` RUN + verified (7/7 backfilled, writes work).
- Team Access moved **Pipeline → Account**.

**QA bug fixes (from Eric's live walk-through):**
- Today's Intel stat cards/tabs now scroll to results + show filter state.
- Contractor award-history drawer uses BQ (BL Harbert → 11yrs/$11B, was empty).
- Forecasts shows DoD early signals on the default "All agencies" view.
- DoDAAC office names: stripped FPDS code prefixes (W7NC… → real names).
- Decision Makers "Track" shows where it went (→ My Target List).

**Proposal RAG-as-standard + SOW (PRD-proposal-ingestion-rag-standard, v1 partial):**
- Manual Drive chat now retrieves the proposal RAG (winning volumes/templates)
  as the build STANDARD — not just RFP+Vault. Auto already did.
- SOW/PWS → standalone .docx ("📄 SOW for subs") for sub pricing/bids.
- Compliance matrix grouped BY section (L / M / C headers).
- **Remaining v1:** ingestion criteria doc + admin ingest path; full-proposal
  smoke test. **v2:** notes, who/status, draft versions.

**Knowledge Base repository (PRD-knowledge-base-repository — SHIPPED):**
- Searchable repository page over `mindy_rag_documents` (1,310 user-facing docs)
  in Research nav; split-pane reader + doc_type facets. PII/internal excluded.
- Mindy Chat source chips deep-link into it (`?doc=id`) — "show me the source"
  lands on the real page. NOT a separate domain (in-app panel, per architecture).

**Pursuit change/amendment alerts (SHIPPED, scale-ready):**
- Monitors tracked pursuits (notice_id, non-archived) for: deadline moves,
  amendments (SAM last_modified), notice-type changes (incl. cancelled/awarded),
  new documents. Email digest (sendEmail/Resend) + "⚠️ N changes" badge on
  pursuit cards (ack to clear). Owner-attributed (workspace-safe).
- **Scale:** BATCH + RESUMABLE like daily-alerts — `BATCH_SIZE` env
  (`PURSUIT_CHANGES_BATCH_SIZE`, default 100), least-recently-checked cursor,
  45s soft budget, returns `remaining`. On the dispatcher as a window
  (`*/15 13,21 * * *`) that drains remaining. Bounded load at 1000s of pursuits.
- Migrations RUN: `20260605_pursuit_change_alerts.sql` (pursuit_change_log +
  pursuit_monitor_state). 32 baselined. First run snapshots (no false alerts).
- **Manual Drive → Perplexity Spaces layout** (files rail + instructions).

**Growth/virality (earlier today):** Share button restored, share links →
getmindy.ai, dynamic share previews (OG), Meet Mindy strip on public pages.

---

## 🔄 Reviewed & updated 2026-06-26 (demo-prep session)

**Status corrections — these were marked deferred but are already DONE since the Jun 5 snapshot:**
- ✅ **Coach Mode v1 — SHIPPED** (was P0 #1z "designed, never built"). Client
  switcher + per-client pipeline/vault/profile, workspace-scoped reads
  (`src/lib/mindy/coach-access.ts`, `/api/app/coach`, Source Feed/Auto-setup
  scoped to active client). **v2 still deferred:** Slack/Outlook/Drive
  integrations, branding, coach analytics.
- ✅ **Cron Dispatcher Phase 2 — largely done.** Many jobs migrated since Jun 5
  (setup-invite-batch, zero-alert-nudge, snapshot-metrics, pursuit-changes,
  check-data-freshness, refresh-dodaac-directory, backfill-event-offices).
  Remaining: confirm the load-bearing send pipelines are migrated LAST with
  watchdog backstop intact.
- ✅ **dodaac_directory monthly refresh — SHIPPED** (`refresh-dodaac-directory`
  on the dispatcher).
- ✅ **Event office-tagging — SHIPPED this session (PR #28).** Events decode their
  buying office from the solicitation-number DoDAAC (`inferred_office`/
  `inferred_subagency`); backfill drained (~40% of ~1,980 events tagged). **This
  makes P2 "Civilian office decode" the clear next step** — civilian agencies
  (GSA/VA/HHS) have no DoDAAC and still fall back to department-level.

**Newly deferred this session (Jun 26):**

### Ingest the FULL GovCon Giants content library into Mindy RAG (moat) — ⭐ V2 FLAGSHIP
- **IN PROGRESS 2026-06-28 — Phase 1 (Vault + Courses DOCS).** Tooling +
  pipeline proven; **21 high-value teaching docs ingested** & retrievable
  (verified via get_rag_chunks). See "Phase 1 progress" below.
- **When:** **V2 — start AFTER Mindy Day** (demo Jun 27, 2026). Confirmed by Eric
  Jun 26: do the full ingestion post-demo as the headline v2 capability. Not a
  pre-demo task; the demo runs on the current ~1,364-doc slice.

**Phase 1 progress (Vault docs) — 2026-06-28:**
- **Access:** gcloud NOT installed on Eric's machine → use the **claude.ai Google
  Drive MCP** (account `evankoffdev@gmail.com`, which OWNS the Vault). Vault root
  folder `0B5-58IRcecZucWRNeVZJVGJlcTQ` (resourcekey `0-2Yfe9SGWpnazdYgHxmCOew`);
  the curated teaching library is the NESTED "The Vault" folder
  `1uT3iXHaOEZpgzQNE2IeLchufds14B1oD` (~18 topic subfolders).
- **Pipeline:** `scripts/ingest-vault-docs.js` — Drive REST (with `ACCESS_TOKEN`)
  OR `--from-cache=<dir>` (MCP-read → disk `<id>.json`+`.txt` → direct Supabase
  insert, idempotent by `source_path=gdrive:vault/<id>`). Per-doc `docType`
  override so high-value docs get the right boost. Reuses FTS pipeline
  (`mindy_rag_documents`/`_chunks`), NO embeddings/transcription. `.env.local`
  pulled via `vercel env pull --environment=production` (sanitize trailing `\n`).
- **Ingested (17):** cap statements (GovconEDU, Tavares), acquisition-process flow,
  Top-10 subcontractor clauses, teaming-agreement template, OSDBU call checklist,
  15 APEX questions, sources-sought + technical-approach samples, agency-outreach
  email scripts ×2, 8(a) JV checklist + JV agreement example, calling-8(a) phone
  script, how-to-find-an-8(a) guide, consultant-agreement template, DLA DIBBS
  Solicitations deck. Tiers: 7 teaching_handout, 6 vault_doc, 3 proposal_template,
  1 cap_statement.
- **Curation rule:** SKIP (a) PII/admin (corp filings, signed NDAs, CRM/contact
  lists), (b) docs already in the corpus (the big Miami Wiipica / MACC / NAVFAC
  winning proposals ARE already ingested — confirmed by title match), (c) empty
  `.dotx` templates (MCP returns no text), (d) pricing spreadsheets (low text value).
- **PENDING for Eric:** hand-run `supabase/migrations/20260628_rag_vault_doctype.sql`
  (vault_doc → 1.3 boost). Until then vault_doc ranks at the 0.8 ELSE.
- **Courses / Bootcamps folder** (`1Yi0ug2XmtFrf5tslnQzvrnJH7SMGvspc`, inside the
  Vault top level — Eric pointed here for "all our bootcamps"): 16+ course/bootcamp
  subfolders (Proposal Bootcamp, Business Readiness, Surge, 5/30-Day Challenge,
  First Partner Challenge, Accelerator, GovCon Giants Course, Dummies…). Ingested
  the accessible GOLD: **10-week Accelerator syllabus (course_material), Eric's
  6-step proposal system + Proposal Bootcamp outline (proposal_template), 8(a)
  bootcamp curriculum.**
  - **⚠️ KEY LIMITATION:** the bootcamp SLIDE DECKS are almost all Apple Keynote
    (`.key`) — the Drive integration CANNOT extract them (returns empty, like
    `.dotx`). Not a token/tooling gap — Keynote isn't text-extractable without
    conversion. Eric's call (Jun 28): SKIP the `.key` decks (don't hand-export),
    just grab readable PDF/docx/gdoc/pptx. The slide TEACHING comes in via Phase 2
    video transcripts (the recordings of these exact bootcamps).
- **Remaining long-tail (lower value, optional):** DIBBS Quoting deck, JV SOP,
  client questionnaire, SAM/DIBBS screenshot how-tos, Bid Forms, NAVFAC POC list,
  Target Market List, tax-exemption certs, + the rest of the course subfolders
  (mostly `.key`/video/spreadsheet/admin).
- **Phase 2 = the VIDEO library** (Courses' bootcamp/course recordings, Webinars,
  YouTube). **CORRECTION (Eric, Jun 28): the platform does NOT have transcripts** —
  the cheap pull-captions path is OFF. Phase 2 now requires real **Whisper
  transcription** (download mp4 → ffmpeg audio → split <25MB → Whisper → ingest),
  ~$200–400 Whisper + a download/transcode pipeline + a Drive REST token (gcloud not
  installed → OAuth Playground). **Full scope written up:
  `tasks/PLAN-rag-video-transcription-phase2.md`** (pipeline, cost table, phasing,
  pilot = Proposal Bootcamp). This is where the bulk of the moat (~925 lessons) lives.
- **Why:** the knowledge base IS the moat (8 yrs teaching). Mindy's RAG today
  (`mindy_rag_documents` ~1,364 docs / 12,534 chunks) has only a SLICE — ~136
  course_material, 103 slide_deck, 31 webinar_resource, 743 podcast_interview. Two
  big sources are NOT fully ingested (Eric, Jun 26 — "make sure later our Mindy RAG
  has all of this content"):
  1. **Federal Help Center course videos** — MUCH bigger than first noted (Eric
     screenshots Jun 26). VIDEO → transcription (Whisper) → embeddings (same pipeline
     as the 743 podcasts). Scope:
     - **Federal Contract Academy**: Essentials 81 + Comprehensive 108 + Mastery 68
       = 257 lessons; plus a 258-lesson Overview library.
     - **Bootcamp Replays**: years of **Coaching Call Replays 2018→2024** (~137
       lessons) + recent **Surge/Proposal/Business-Readiness Bootcamps 2024→2026**
       (~65 lessons).
     - **First Partner Challenge**: 1st Cohort Recordings (30) + cohorts + Blueprint
       to Consulting Course (13) + Resources/Templates/Scripts (~60 lessons total).
     - **Webinar Replays, Q&A Sessions, Roadmap/Action Plan**.
     - Rough total: **~700–1,000+ video lessons** — a real transcription budget;
       phase it (Academy first, then bootcamps/coaching, then replays).
  2. **GOVCON EDU "The Vault" Google Drive** — document library: Teaming/
     Subcontracting, Target Market List, Supplier Credit, Scripts, SB Certification,
     SAM Bid Sites, Proposal Writing, NAVFAC SB Specialist POCs, Joint Venture Docs,
     Indefinite Delivery Vehicles, FAR, Estimating, + more. DOCS → ingest via the
     existing RAG doc pipeline (pdf-extract + embeddings; Google Drive MCP available).
- **Scope/effort:** transcription cost for ~500+ videos + Drive folder crawl +
  embeddings + doc-type tagging. Strengthens the Data Core "knowledge base" count
  and every grounded surface (Mindy Chat + Proposal Assist's winning-proposal corpus).
- **Guardrail:** filter `has_pii` / internal-only docs (same as Knowledge Base repo).

### Auto-seed My Target List from the profile's chosen target agencies — V2 (Eric, Jun 27)
- ✅ **DONE 2026-06-28 — auto-seed** (`feat/auto-seed-target-list`). On profile
  save / onboarding finish (`/api/app/profile` POST — the single trigger both hit),
  chosen `agencies` are seeded into `user_target_list` ADD-ONLY, Pro-gated,
  non-blocking. HYBRID (`src/lib/app/seed-target-list.ts`): reuses the find-agencies
  NAICS scan to add each chosen agency's matching BUYING OFFICES (enriched
  spend/contacts), else one bare department row so it still shows. Dedup via
  UNIQUE(user_email, office_name)→23505 skip (verified). `added_from=profile_agency`.
- **The gap:** today there are TWO disconnected concepts. The profile's **target
  agencies** (`user_notification_settings.agencies`) drive view filters/defaults
  (e.g. Decision Makers "⭐ My Targets"), but **My Target List** (`user_target_list`)
  only fills when the user clicks **"✨ Set up my Mindy"** — which seeds the top ~8
  *buying* agencies by set-aside spend from the NAICS scan (`/api/app/auto-setup`,
  `MAX_AGENCIES=8`), NOT the agencies the user explicitly picked. Onboarding doesn't
  seed the list at all. So a user who hand-picks target agencies never sees them in
  My Target List automatically — an expectation mismatch (Eric, coffiemiami test).
- **V2 behavior:** on onboarding finish AND on profile save, automatically upsert the
  user's chosen `agencies` into `user_target_list` — enriched the same way auto-setup
  enriches each row (spend, sources-sought, events, contacts). ADD-ONLY (reuse the
  existing 23505 unique-constraint → "skipped", never clobber Sport/hand-added rows).
- **Approach:** reuse `auto-setup`'s add-only insert + the find-agencies/office
  resolution to turn each chosen agency NAME into a proper target row (resolve its
  buying office/spend). Optionally MERGE: chosen target agencies first, then fill to
  N with the top NAICS buyers (so the list = "who I picked" + "who else buys my work").
- **Trigger:** onboarding completion hook + a `save-profile`/notification-settings
  write hook (debounced) so changing target agencies keeps the list in sync (add-only).
- **Guardrail:** never delete user rows on profile change (add-only); a removed target
  agency stays in the list unless the user removes it explicitly.

### Office / agency-name normalization — full pass (POST-DEMO, scope-first per Eric Jun 27)
- **Why:** terse military/civilian office codes read as alphabet soup, and command
  families blur together. PR #69 already added the Army command tokens; this is the
  REST, scoped as ONE deliberate pass instead of piecemeal token adds (Eric: "before
  making sweeping changes scope everything first").
- **Surface (why it's sweeping):** there are THREE parallel normalizers, consumed
  across ~14 files — do NOT extend them independently again:
  - `expandOfficeName` + `OFFICE_ABBREV` + `formatDodaacOffice` (`src/lib/gov-contacts/dodaac.ts`)
  - `cleanOfficeNameForDisplay` + `OFFICE_ABBREV` + `OFFICE_ACRONYMS` (`MyTargetListPanel.tsx`)
  - `enhanceOfficeName` (`src/lib/utils/usaspending-helpers.ts`)
  - Consumers: Alerts, MarketResearch, MyTargetList, Pipeline, Proposals, Recompetes
    panels + find-agencies / find-hit-list / government-contracts / forecasts /
    federal-contacts routes + `useDodaacNames.ts`.
- **Gaps (data-driven from public/contracts-data.js Office field):**
  - **GSA — biggest (~2,300 offices), slash-delimited soup** `GSA/FAS/PSHC/PROF SRVCS
    SCHED-PSS`: FAS→Federal Acquisition Service, PBS→Public Buildings Service,
    ITC→IT Category, PSS→Professional Services Schedule, SCHED→Schedule, ACQ→Acquisition,
    SRVCS/SVCS→Services. **Needs a splitter tweak** — the expander only splits on
    whitespace, so `GSA/FAS/ITC` is one token and never expands today.
  - **Air Force AFLCMC** (Life Cycle Management Center; strip the leading `FA####` DoDAAC,
    leave program codes `LPK/EBHK` as-is), **Navy NSWC** (Naval Surface Warfare Center),
    **VA NAC** (National Acquisition Center), **FWS** (Fish & Wildlife Service).
  - **Leave alone:** DLA (already reads fine), NIH internal codes (`NITAA DITA-DVI`),
    raw DoDAACs (`W6QK`, `36F797` — those should be DECODED/stripped, not expanded),
    generic words (TECH/INFO/HQ/AWARD).
- **Ambiguity to handle (don't blind-expand):** `ACC` = Army Contracting Command
  (`W6QK ACC-PICA`) vs Air Force **Air Combat Command**. Make it **context-aware**:
  expand to Army Contracting Command ONLY when the DoDAAC/PIID starts with `W`.
- **Proposed phases:**
  1. ✅ **DONE 2026-06-28 (phase 2a) — branch `feat/office-name-normalizer-consolidation`.**
     Consolidated the 3 normalizers into ONE shared `normalizeOfficeName(name, {mode})`
     (`src/lib/gov-contacts/office-name.ts`); the three legacy behaviors are ported
     VERBATIM as `mode: 'expand' | 'clean' | 'enhance'` (parity-first, ZERO display
     change). All in-scope consumers swapped + old fns deleted: `expandOfficeName`
     (dodaac.ts → federal-contacts + internal formatDodaacOffice), `enhanceOfficeName`
     + `officeNameEnhancements` (usaspending-helpers → find-hit-list + find-agencies),
     `cleanOfficeNameForDisplay` (MyTargetListPanel).
  2. ✅ **DONE 2026-06-28 (phase 2c) — GSA slash-soup.** `clean` mode gained a
     delimiter-aware path (split on `/ - ,`) + a GSA token set (FAS→Federal
     Acquisition Service, PBS→Public Buildings Service, ITC→IT Category, PSS, SCHED,
     ACQ, SRVCS/SVCS). Gated to strings starting `GSA/` → 22 GSA strings improved in
     My Target List; every non-GSA `clean` + all expand/enhance output stays
     byte-identical. Golden regenerated to bless the diff; parity green (2,379).
     **Scope held:** `clean` mode only (the wired GSA surface — My Target List).
     Wiring GSA normalization into other panels that show raw office (Recompetes
     fallback, etc.) is a 2d/display decision.
  3. **Phase 2d, in flight (approved Jun 28 — build 2d-1→2d-2→2d-3 as separate PRs):**
     - ✅ **2d-1 DONE 2026-06-28** (`feat/office-name-2d1-acc-parens`) — `clean`+`enhance`
       only, NO expand/6-panel change. (a) Strip trailing parenthetical office codes
       (`(36C245)`, digit-gated so `(EGLIN)` kept) — 53 clean + 69 enhance strings.
       (b) Fixed the Army Contracting Command over-collapse in enhance (bare-`W6QK`
       dict entry silently mapped ANAD/RRAD/WVA/APG→one string; now keeps the
       sub-office, known ones → full name). Golden re-blessed; parity green.
     - ❌ **2d-2 DROPPED as redundant (Eric, Jun 28).** Investigation showed `expand`
       is fed by `formatDodaacOffice` → `dodaac_directory`, whose populate script
       (`scripts/populate-dodaac-directory.mjs` `cleanName()`) ALREADY strips the
       leading `FA####`/DoDAAC prefix at write time. So AF-prefix stripping in `expand`
       is a no-op in prod; the raw corpus strings flow through `clean`/`enhance`
       (already handled by 2c/2d-1). The only visible expand-mode lever was Navy
       full-name expansion (NSWC→Naval Surface Warfare Center), a verbosity tradeoff
       against 28-char chart labels — not worth a 6-panel change.
     - ❌ **2d-3 DROPPED as redundant (Eric, Jun 28).** Recompetes renders
       `agency • subAgency • formatDodaacOffice(piid)` — it shows the SUB-AGENCY, not a
       raw GSA `Office` string, so there's no GSA soup to wire there. And the
       `government-contracts.ts` "4th cluster" is genuinely DIFFERENT functionality
       (agency-acronym expansion: USCIS/CISA/abbreviationExpansions + DoDAAC→name map,
       only consumed by `/api/government-contracts/search`) — folding it into the
       office-TOKEN normalizer would re-merge two unlike algorithms for little gain.
       Leave it as its own module.
     - ✅ **Office-name normalization track CLOSED after 2d-1.** Covered surfaces: My
       Target List (`clean`), find-agencies/hit-list (`enhance`), the 6 `expand` panels
       (directory pre-cleans). PRs: #71 (2a/2b/2c), #72 (2d-1).
  4. ✅ **DONE 2026-06-28 (phase 2b) — Golden-file test.** `tests/office-name-parity.test.mts`
     locks `normalizeOfficeName` output against a frozen baseline of 793 REAL office
     strings (`tests/fixtures/office-name-corpus.json` from contracts-data.js) × 3 modes
     = 2,379 checks. Baseline regenerator: `scripts/office-name-golden.mts`. Wired into
     `tests/test-pre-deploy.sh`. When 2c/2d changes behavior, re-run the generator and
     commit the blessed diff.
- **Risks:** broad blast radius (14 files); over-expansion verbosity vs 28-char chart
  truncation (favor recognizable acronyms where space is tight); mislabeling from
  ambiguous tokens (the ACC trap). The golden-file test is the guardrail.
- **Effort:** ~½–1 day for the consolidation + GSA; the rest is incremental token adds
  behind the shared normalizer + test.

### Proposal Assist — Tier 2 multi-pass volumes  → PUSHED TO NEXT PHASE (Eric, Jun 28)
- **Status:** Code MERGED 2026-06-28 (PR #34, commit `6d919b46`) but **gated OFF** via
  `PROPOSAL_MULTIPASS` (unset = zero prod behavior change). **NOT a Phase-1 item** —
  Eric pushed enabling it to the **next phase**. It sits dormant on main until then.
- **What:** batches a section's compliance requirements → drafts each batch in
  parallel as a subsection → assembles 50-100+ page volumes. Tier 1
  (situation-aware single-pass length) already SHIPPED (PR #33).
- **To enable in the next phase:** set `PROPOSAL_MULTIPASS=1` in Vercel (+ optional
  `_THRESHOLD`/`_BATCH`/`_CONCURRENCY`), redeploy, QA one long RFP — a WATCHED step
  (a heavy section fires ~25 LLM calls). Follow-ups in `src/lib/proposal/multi-pass.ts`
  header: context-reuse refactor (load vault/RAG once per section), optional intro+TOC
  pass, per-user LLM budget guardrails.

### Free-user tracking (pricing decision — parked, Eric's call)
- **What:** let FREE users track opportunities (My Pursuits) from Market Research.
  Backend `/api/pipeline` already accepts free posts — it's purely a UI/pricing
  gate (UnifiedSidebar tier list + MarketResearchPanel track button + target-list
  402).
- **Open question:** full-free vs capped (e.g. 10 items) vs keep Pro-only.
  Changes a documented Pro differentiator → Eric decides.

### RFP-page-limit-aware section targets (Tier 1 refinement)
- **What:** Tier 1 (PR #33) scales section length by mapped-requirement count +
  fixed editorial defaults. v2 refinement: read the RFP's ACTUAL Section L page
  limits (the compliance matrix already extracts them) → map to per-section word
  targets (~500 words/page) and show "Target: 10 pages (~5,000 words) — per the
  RFP" instead of a generic number.

---

## 🧹 Tech debt — parked deliberately

### `mi_beta_*` localStorage keys — stale naming, migration-shaped (Eric, 2026-08-16)

**What:** every browser storage key is still prefixed `mi_beta_` from the beta era —
`mi_beta_auth_token`, `mi_beta_2fa_token`, `mi_beta_email`, `mi_beta_team_members`,
`mi_beta_user_settings`, `mi_beta_authenticated_at`, `mi_beta_contacts`,
`mi_beta_workspace_settings`, `mi_beta_market_focuses`, `mi_beta_comments`.
**10+ distinct keys, 32 files, ~180 references, and 28 of those files read the raw
string inline — there is no constants module.**

**Why it was parked, not fixed:** these are LOCALSTORAGE keys, not code identifiers.
Renaming them is a data migration on every user's machine, not a refactor. Rename
`mi_beta_auth_token` and every signed-in user is silently logged out on next load
because their browser still holds the old key. Days before NAPEX and Navy Gold Coast
that is a bad trade for a cosmetic win.

**Blast-radius check already done:** `mi_beta` appears ONLY in storage keys — not in
UI copy, not in any URL, not in a customer-facing string. Nobody sees it unless they
open DevTools. That is what makes it safe to defer.

**The safe sequence when it is time:**
1. **Constants module first** — `src/lib/storage-keys.ts`, one export per key, all 28
   files reading from it. Pure refactor, zero behaviour change. Worth doing ON ITS OWN:
   it is what turns step 2 from a 32-file sweep into a one-line change.
2. **Dual-read migration** — write the new key, read the old as a fallback and migrate
   it on first load. Nobody gets logged out.
3. **Drop the fallback** a few weeks later, once old keys have aged out.

**Do NOT** rename in place and ship. Related: `src/components/app/authHeaders.ts`
holds the stale-token guard that keys off these names.

---

## ⏰ DEADLINE — June 19 (Juneteenth) work

### 0. Proposal Assist — Manual Drive (Perplexity-style proposal LLM)
- **PRD:** `docs/PRD-proposal-manual-mode.md`
- [x] **v1 SHIPPED 2026-06-05** — Auto↔Manual·Sport toggle in Proposal Assist
  (Auto = one-click draft, default; Manual = chat workspace). New
  `/api/app/proposal/chat` reuses the Mindy Chat SSE/Groq engine but grounds in
  the user's OWN docs (uploaded RFP + Vault via loadVaultContext/
  loadBidderProfile), proposal-writer prompt, no fabrication (placeholders when
  a fact is missing). `ProposalChat.tsx` streaming panel (sources, starters,
  copy). Verified live: 742 tokens, sources [RFP+Vault]. All auto sections gated
  to driveMode==='auto'.
- [x] **"Verify on SAM.gov" link SHIPPED** — deep link `sam.gov/opp/{notice_id}
  /view` in the pursuit header + Source Documents (shows when notice_id exists;
  33/58 pursuits have it). Trust-building: cross-check all docs + notice text;
  download/upload as needed.
- [ ] **v2.0 (NOT June 19, per Eric):** per-proposal notes area; compliance-
  matrix who/status assignee tracking; draft version history (v1/v2/v3);
  multi-user on one proposal (ties to Team Access).

---

## 🔴 P0 — Big features with a PRD, ready to build

### 1z. Coach Mode (APEX Accelerators) — ✅ v1 SHIPPED (see 2026-06-26 review above)
- **v1 DONE:** client switcher + per-client pipeline/vault/profile, workspace-scoped.
  Remaining v2: APEX cross-client Tab polish, Slack/Outlook/Drive, branding, analytics.
- **What:** one counselor manages MANY client businesses — client switcher +
  per-client pipeline/vault/profile + an "APEX Tab" (cross-client deadlines/
  alerts/news). Knowledge Base = the APEX "Workbench". From the APEX Illinois
  proposal ("designed, never built").
- **Key insight:** ~80% of the proposal already exists in Mindy (CRM, pipeline,
  market intel, teaming, events, proposal/compliance, Knowledge Base). Net-new =
  multi-client switching + the APEX Tab. **Architecture: reuse WORKSPACES** —
  each client = a workspace the coach belongs to (9+ routes already
  workspace-scoped). Main eng surface = explicit active-workspace plumbing.
- **v1:** client switcher + per-client operation + APEX Tab. **v2:** Slack/
  Outlook/Drive integrations; branding; coach analytics.
- **Risk:** cross-client data isolation must be airtight (workspace membership
  gates every read/write).
- **PRD:** `docs/PRD-coach-mode-apex.md` (open Qs: coach→client link, active-
  workspace mechanism, APEX-news admin, billing model).

### 1a. Relationships driven by Target List — ✅ v1 + v2 SHIPPED
- **Done:** entry from Target List, attach-to-agency, grouped My Network +
  relationship stages (see Shipped section). Migration run + verified.
- **Remaining v2 polish (optional, later):** smarter per-agency partner
  suggestions; tie relationship stages into outreach tracking; a true per-agency
  "who do I know here" rollup count on each Target List row.
- **PRD:** `docs/PRD-relationships-from-target-list.md`

### 1. DoD Forecast Coverage (the real one)
- ⚠️ **VERIFIED 2026-06-29 — "scrapers" framing is a dead end; needs a manual
  file.** Probed the GSA Acquisition Gateway FCO API (the real civilian source):
  all 320 pages / 7,629 rows = 0 DoD (only DOI/USDA/VA/DOT/GSA/DOL/NRC/NSF). DoD
  component pages are .mil behind WAFs (403/TLS) or Tableau; no consolidated DoD
  feed exists. Only real path = manual file → SheetJS importer per component
  (cleanest = Air Force LRAF .xlsx). Build WITH the file in hand, not blind. Full
  finding in PRD decision log. Option-B SAM early signals remain DoD coverage.
- **What:** DoD is the ~$400B largest buyer but we have **0 formal forecasts**.
  Option B (SAM Sources Sought as "early signals") already SHIPPED as the
  interim. This is **Option A** — real component LRAF scrapers.
- **Build:** Army → Navy/NAVFAC → Air Force → DLA scrapers into
  `agency_forecasts`, reusing the civilian forecast pipeline. Phase by spend.
- **PRD:** `docs/PRD-dod-forecast-scrapers.md` (parent: `PRD-dod-forecast-coverage.md`)
- **Effort:** medium per component; do one, verify, next.

### 2. Cron Dispatcher — Phase 2 (send-pipeline cutover DEFERRED; hardening DONE)
- **Decision (Eric, Jun 28): DEFER the send-pipeline cutover, HARDEN instead.**
  Inventory showed `vercel.json` is down to **5 distinct routes / 53 entries**: the
  2 dispatch ticks + the 4 LOAD-BEARING send pipelines (daily-alerts ×21,
  weekly-alerts ×10, send-briefings-fast ×10, send-weekly-fast ×10). Everything
  else is ALREADY on the dispatcher. So Phase 2's only remaining work is the
  dangerous send cutover — and at **53/100 crons there's no cap pressure**, so the
  risk/urgency math says don't touch the send pipelines now.
  - The daily-alerts collapse also has a real wrinkle: it runs every 15 min for
    throughput but the dispatcher only ticks **hourly** → needs a sub-hour tick or
    proof one hourly batch drains everyone. Revisit when cap pressure returns.
- ✅ **HARDENING DONE 2026-06-28 (`feat/dispatcher-watchdog`) — the real Phase-1
  resilience gap.** The dispatcher is a SPOF for ~20 jobs, and the PRD's intended
  backstop (`briefing-watchdog` on NATIVE cron) was itself MIGRATED ONTO the
  dispatcher in Phase 1 (`scripts/migrate-crons-phase1.ts:33`) → if the dispatcher
  died, nothing noticed. Added `GET /api/cron/dispatcher-watchdog` as a NATIVE
  vercel.json cron (`0 */3 * * *`, independent of the dispatcher): liveness (no job
  run in 150 min → dispatcher down → poke `dispatch?tick=hour` + alert), overdue
  (isMissed daily jobs), stuck locks (locked_at > 3× timeout), failing
  (last_status error/timeout). Emails `WATCHDOG_ALERT_EMAIL` (transactional).
  `?dry_run=true` reports without emailing.
- **When cap pressure returns** — do the send cutover incrementally, send pipelines
  LAST, day-guards intact, with the new dispatcher-watchdog now watching.
- **PRD:** `docs/PRD-cron-dispatcher.md` (§4 Phase 2)

---

## 🟠 P1 — Scoped features / meaningful UX

### Interactive product tour (in-app "click here" walkthrough)
- **What:** a guided click-through that runs INSIDE Mindy AFTER profile setup —
  spotlights each tab + has the user DO things (add first pursuit, run first
  proposal, add an agency, fill the Vault, Today's-Intel track/review/share,
  Contractors search/add, Expiring all-vs-yours toggle). NOT the setup wizard.
- **Net-new:** no tour engine installed. Recommend driver.js (~5KB) + data-tour
  anchors; drive nav via onPanelChange; tour_completed flag (localStorage + DB).
  Auto-start once + "Replay tour" in Settings.
- **Risk:** lazy-loaded panels (must poll for target before highlighting); empty
  states; mobile target drift.
- **v1:** ~6 core-workflow tabs. **v2:** rest + interactive checkpoints + analytics.
- **PRD:** `docs/PRD-interactive-product-tour.md`


### 3a. Knowledge Base — searchable repository ✅ SHIPPED 2026-06-05
- **What:** Mindy Chat answers well but getting to the SOURCE docs "gets lost."
  Build a searchable repository page over `mindy_rag_documents` (**1,364 docs**
  already there — templates, cap statements, past perf, training…). Chat
  citation chips deep-link into it.
- **Mostly surfacing, not a rebuild:** reuse the Library split-pane UI +
  `/api/app/rag-doc` viewer. Content + viewer already exist.
- **Naming:** distinct name ("Knowledge Base" — NOT "Vault" = company profile,
  NOT "Library" = user AI outputs). Don't migrate vault.govcongiants.org.
- **Guardrail:** filter `has_pii`/`usage_rights` — no internal/host docs leak.
- **PRD:** `docs/PRD-knowledge-base-repository.md`

### 3. Light / Dark mode (themeable Mindy)
- **What:** Mindy is dark-only. A real light mode is a **themeable-tokens
  refactor** (~29 components hard-code dark colors), not a toggle. Default stays
  dark; light is opt-in.
- **PRD:** `docs/PRD-light-mode.md` (phased: tokens → convert → toggle+setting)
- **Priority:** exploratory/nice-to-have (Eric, 2026-06-05).

### 4. Newcomer clarity — finish it
- ✅ **OG images DONE 2026-06-29** — per-entity dynamic opengraph-image.tsx for
  `/contractors/[slug]`, `/agencies/[slug]`, `/awards/[id]` (mirrors the shared/opp
  template: Mindy gradient card + the entity name + key stat + CTA). Shared links /
  SERP cards now show the firm name + $obligated / agency $spend / contract # + amount
  instead of the generic site card. Reuses each page's resolver; try/catch fallback.
- **Done:** MeetMindyStrip shipped on /shared/opp + contractors/agencies/awards;
  dynamic share preview live.
- **Remaining:** specific OG previews on public pages that still lack them
  (agencies, awards, agency); the "card" strip variant lower on long pages.
- **PRD:** `docs/PRD-newcomer-clarity.md`

### 5. Real gov-contact roles (CO / PM / engineer / end-user)
- **What:** Decision Makers can't show real roles — SAM POC `title` is NULL at
  source, FPDS has no CO name. Needs **commercial enrichment** (HigherGov/
  LinkedIn-grade) — a BUY decision, not a build. Gate on the tab proving demand.
- **Research:** `docs/RESEARCH-gov-decision-maker-roles.md`

---

## 🟡 P2 — Follow-ups & polish (smaller, incremental)

### Decision Makers / DoDAAC
- ✅ **Civilian office decode DONE 2026-06-29** (PR pending) — DoDAAC decode is
  DoD-only, but SAM already reports a real buying `office`+`sub_tier` for civilian
  notices (GSA/VA/HHS). New `resolveEventOffice()` falls back to those (normalized
  via `clean` mode) when no DoDAAC decodes — wired into extract-sam-events (live)
  + backfill-event-offices. `?retag=1` one-time drain re-tags already-attempted
  civilian rows (also rescues DoD notices whose DoDAAC did not decode). No new
  table/source; reuses existing SAM columns.
- [ ] **5-role gov contacts** — Decision Makers shows only contracting POCs;
  PM/engineer/end-user need the enrichment source (P1 #5 above).
- ✅ **Office → contact join DONE 2026-06-29** (PR pending) — the office-roster
  facet (#16) joined POC contacts → office via the solicitation DoDAAC for DoD
  only; civilian rows decoded to nothing and were skipped ("preview only").
  Civilian agencies (GSA/VA/HHS) now group by SAM's own `office` column (cleaned
  via cleanRawOffice), and the civilian roster query requires `office` not a
  DoDAAC sol number. Decision Makers "📇 Full contact rosters by buying office"
  now populates for civilian, not just DoD/DLA/Navy. Pairs with the civilian
  office-decode (PR #81).

### Contractors
- [ ] **NAICS + state combo** — state filter is name-search only (the NAICS
  rollup has no location). A location-aware NAICS path would be costlier.

### Opportunity Map
- [ ] **"Recommended" sort — add profile NAICS/agency fit (fast-follow)** (Eric, 2026-07-28) — the
  Companies `recommendedScore` (`src/app/api/app/contacts-map/route.ts`) now blends log-\$ won +
  recency + agency breadth + set-aside relevance (row-based, SHIPPED). The fullest Zillow "Homes
  for You" relevance also weights whether the firm works the USER's profile NAICS + target
  agencies — the biggest lever, currently missing because (a) the cheap map path carries only a
  NAICS *count* per firm, not the code list, and (b) the endpoint doesn't load the user's profile.
  To add: thread the user's `user_notification_settings` (naics_codes/agencies) into contacts-map,
  fetch each candidate firm's worked-NAICS set (heavier query or a precomputed rollup), add a
  `fitTerm` to `recommendedScore` with the top weight. Keep it grounded — no fabricated fit.
- [ ] **Expandable full-chart drill-down** (Eric, 2026-07-28) — the drawer charts
  now show a compact, fixed **5-calendar-year** annual window ($0 years shown as a
  dotted tick) — the SaaS-standard "at-a-glance" default (Stripe/QuickBooks/GA
  pattern). NEXT: an opt-in expand affordance ("View full history →") that opens a
  larger chart view where the user can toggle **years ⇄ quarters** and see the FULL
  award span, not just the last 5 years. Default stays the calm 5-year card; the
  drill-down is for the user who wants to dig. Reuse `bucketedChart` (it already
  takes `fixedWindow`; add a `granularity`/`window:'all'` mode rather than a second
  chart fn). Applies to all 4 drawer charts (award, task-order, M-Estimate,
  pricing) so the expand behavior is uniform — the Zillow-styling unification
  (#560) already gave them one look; this gives them one interaction.

### CRM / Target List
- [ ] **dodaac_directory refresh** is now automated via the dispatcher
  (monthly). Verify the first scheduled run lands (next: 6th of the month).

### Mindy product (longer-horizon, pre-existing PRDs)
- [ ] **Deal-flow board** — `docs/PRD-deal-flow-board.md`
- [ ] **SaaS landing page** — `docs/PRD-saas-landing-page.md`
- [ ] **Cal-AI simplification** sweep — `docs/PRD-mi-beta-cal-ai-simplification.md`

---

## ⚙️ Infra / ops notes (not tasks — things to remember)

- **mi.govcongiants.com → getmindy.ai final cutover** — runbook ready:
  `tasks/mi-to-getmindy-cutover-runbook.md`. `NEXT_PUBLIC_APP_URL` is ALREADY
  flipped to getmindy.ai (done for the share/viral loop), so part of the cutover
  is done. Run the rest on demand. ~139 hardcoded `mi.govcongiants.com` refs /
  61 files remain (re-grep before executing).
- **This DB has no in-app DDL** — every migration is hand-run in the Supabase
  SQL editor. After CREATE TABLE, run `NOTIFY pgrst, 'reload schema';` or writes
  fail with "table not in schema cache."
- **Always commit + push, then open a PR.** Production deploys only from `main` through Vercel Git. `vercel --prod` is forbidden.
- **Re-run periodically:** `node scripts/populate-dodaac-directory.mjs` is now
  cron'd — no manual run needed unless verifying.

---

## How to use this
Pick a P0 or P1, open its PRD, and go. The PRDs have phasing + risks + success
criteria already worked out. P2 items are quick wins you can slot between
bigger work. Delete items as you finish them.

---

## v2.0 — Email-in to Mindy (TripIt-for-opportunities)

**Status:** v2.0, deferred (Eric, June 2026 — "save this for v2.0 not now").

**The need:** Mindy only knows SAM.gov today. Users get opportunities from sources
we don't scrape — NIH/DARPA/NSF labs, AF/Army open solicitations, agency portals,
NECO, GSA eBuy. They want to **forward any opportunity email into Mindy and have it
tracked + managed like a native pursuit** (the TripIt model: forward to
plans@tripit.com → it appears in your account).

**Decided shape (June 2026):**
- A forwarded email → **a tracked Pursuit** (extract title/agency/deadline/link →
  `user_pipeline` row). Then it gets the same change-alerts + Proposal Assist as a
  SAM opp.
- Ingest via a **per-user forwarding address** (e.g. `track+<userid>@getmindy.ai`
  or `<id>@in.getmindy.ai`) so mail maps to the right account automatically.

**Reuse (already in the codebase — don't rebuild):**
- `user_pipeline` table already has `source`, `external_url`, `title`, `agency`,
  `response_deadline`, `notes`, `notice_id` — a non-SAM `source='email-in'` slots
  right in.
- **Resend is already our email provider** → **Resend Inbound** is the natural
  inbound choice (no new vendor). Alternatives: SendGrid Inbound Parse, Postmark,
  Cloudflare Email Workers.
- Doc extraction exists: `src/lib/sam/pdf-extract.ts` (`extractPdf/Docx/Txt`) for
  forwarded attachments → Vault.
- `buildProfileFromText` / LLM extraction for parsing the email body into
  title/agency/deadline.

**Net-new infra to design in the PRD:** MX record + inbound webhook route
(`/api/webhooks/inbound-email`), per-user address mapping, **spoofing/security**
(verify the forwarding sender owns the account; DKIM/SPF on inbound), dedup
(forwarded twice), attachment size limits. Both-mode option: also save attachments
to Vault linked to the pursuit.

**Why deferred:** net-new inbound-email plumbing (provider + MX + webhook +
security) — not a small wiring change. Write the PRD when v2.0 starts.

---

## RELIABILITY · `api/admin/platform-health` is 373MB against a 250MB cap

**Found:** 2026-08-23, on PR #1262. The Vercel deploy FAILED with:

> The Vercel Function "api/admin/platform-health" is 373.21mb uncompressed which
> exceeds the maximum uncompressed size limit of 250mb.

The build itself succeeded — TypeScript passed, every route compiled. The failure came at
`Deploying outputs...`, after two minutes of successful build, which is why it reads as an
unrelated red X on a PR that never touched that file.

**It passed on retry after a rebase onto current main.** That is the dangerous part: it looks
like flake, gets waved through as "stale build state," and disappears. It is not flake — the
function is **49% over** the hard limit, and whether a given deploy survives depends on what
else got traced into the bundle that day.

**Why it matters:** this fails at the DEPLOY step, so a normal green local build gives no
warning. It will surface as a mystery failed deploy on an unrelated PR, most likely during a
week when something is being shipped under time pressure.

**To diagnose:** set `VERCEL_ANALYZE_BUILD_OUTPUT=1` and redeploy for the per-dependency
report. The usual cause is a route pulling a heavy transitive dep into the serverless bundle —
a health-check endpoint importing the whole app surface to test it.

**Likely fix shape:** narrow what `platform-health` imports (dynamic `import()` for the heavy
checks, or split the endpoint), rather than raising limits.

**Why deferred:** not blocking today, and it should not interrupt a thread mid-flight. But it
is a recurring deploy hazard, not a one-off, and "it passed on retry" is exactly how it gets
forgotten until it bites during a demo week.

---

## INVARIANT: NAICS matching has one definition. All consumers call it.

**Context:** 2026-08-23, PR #1262 fixed the count bug. On the way it found that
`map-filters.ts` used `length <= 4` for prefix-widening while `map-data.ts` used
`length >= 6` for exact — so **5-digit codes fell between the two rules** and did an `eq`
against 6-digit stored values, matching nothing. Measured: `33361` returned **0** SAM rows
against **252** real open records.

**Fixed in #1262** — all three SEARCH paths now use the same `< 6` threshold:

| File | Line | Status |
|---|---|---|
| `src/lib/opportunities/map-filters.ts` | 147 | ✅ `< 6` |
| `src/lib/opportunities/map-data.ts` | 495 | ✅ `< 6` |
| `src/app/api/app/recompete-map/route.ts` | 221 | ✅ `< 6` |

### ✅ CLOSED 2026-09-08 — superseded by #1289. Do not re-open.

The three surfaces listed here as "still on the old rule" were fixed in **`0ace96a2` (#1289)**,
which also extracted the canonical matcher. Re-verified against live production before closing:

| File | Rule today | Verified |
|---|---|---|
| `src/lib/opportunities/by-office.ts:145` | `n.length < 6` | ✅ |
| `src/lib/opportunities/map-filters.ts:140` | `naicsMatchConds` — THE definition | ✅ |
| `src/lib/opportunities/map-data.ts:496,512` | delegates to `naicsMatchConds` | ✅ |

**The canonical matcher exists and every live consumer calls it:** `naicsMatchConds()`
(`map-filters.ts:140`). Consumers: `map-filters` ×3, `map-data` ×2, `recompete-map`. Nothing
in the Map/alert stack restates the rule.

**Contract fixtures exist and pass** — `naics-one-rule.unit.test.ts`, 8/8, covering 2/3/4/5/6-digit
plus multi-select and blank-dropping. It also asserts the inline copies are gone
(`expect(src).not.toContain('n.length <= 4')`).

**Ground truth measured on live `sam_opportunities` (active), 2026-09-08** — the 5-digit fixture
that defines the bug:

| code | correct rule | old `<= 4` rule |
|---|---|---|
| `33` | 21,251 | 21,251 |
| `333` | 3,023 | 3,023 |
| `3336` | 769 | 769 |
| **`33361`** | **769** | **0** ← the bug shape |
| `333611` | 64 (exact) | 64 |

The failure mode is real and reproducible; the current code does not produce it.

**Customer-data check:** across 69 saved searches (36 with NAICS, 6 profile-scoped) and 26 users'
profile codes, the stored codes are only 3-, 4- and 6-digit. **Zero 5-digit codes exist in customer
data**, so no customer alert was ever silently emptied by this — the saved-search alert cron uses
the shared `parseMapFilters` → `applyMapFilters` with no separate NAICS rule.

**Two related sites, deliberately NOT changed** (duplication risk ≠ live defect):
- `src/app/api/app/market-dossier/route.ts:100` — restates the `< 6` rule inline. **Correct today.**
  A future consolidation candidate; not a bug, so not touched under BUG-FIX MODE.
- `src/app/api/app/opportunity-detail/route.ts:337` — `slice(0, 3)` for "similar opportunities."
  **Intentional** similarity behavior, not the filtering invariant. Leave alone.

### The invariant

> **NAICS matching has one definition. All consumers call it.**

Stated as an invariant rather than a cleanup on purpose: "consolidate the duplicates" is a task
that can be done halfway and still leave the bug reachable. An invariant either holds or it
does not.

### What the helper must define

One exported `naicsMatchExpr(codes)`, with explicit behaviour for every shape that reaches it
— not just the two that happen to be common:

| Input | Meaning | Expected |
|---|---|---|
| `33` (2-digit) | sector | prefix |
| `333` (3-digit) | subsector | prefix |
| `3336` (4-digit) | industry group | prefix |
| `33361` (5-digit) | industry | **prefix** — the case that was broken |
| `333612` (6-digit) | national industry | **exact** |
| `333612,541512` | multi-select | exact OR of each |
| empty / whitespace | no filter | no-op, never `eq ''` |

**Contract fixtures:** `33361` (the 5-digit gap — must return >0), `333612` (must NOT widen to
the 333 family — that was the count bug), `541512` (highest-volume code; regression canary).

### Migration rule

Once every consumer calls the helper, **delete the local interpretations** — do not leave
wrappers. A wrapper is a place the rule can drift again, which is the whole failure mode this
invariant exists to close.

### The pattern this belongs to

Two separate incidents now point at the same principle:

- **The PSC catalog problem** — duplicated reference data.
- **`333612`** (2026-08-22 demo) — duplicated counting and filter semantics.

> **When the UI disagrees with reality, do not patch the displayed symptom until you have
> enumerated every place the underlying rule is defined.**

Both resolve to: **one source of truth for reference data; one implementation of matching
semantics.** The `333612` investigation found the count lying by 342%, and the fix was three
lines — but only after enumerating six definitions of what a NAICS match means. Patching the
first one found would have left the other five.

**Why deferred:** the reported bug is closed and these are separate surfaces. Do not fold this
into the count fix — a broadened scope is how a verified fix becomes an unverified one. Kept
as its own ticket per Eric, 2026-08-23.

---

## BUILD · Saved-search tier gate — decided policy, no enforcement

**Policy (Eric, established prior to 2026-08-23):** free users get a limited number of alerts;
**paid users get unlimited saved searches.**

**Current state, verified 2026-08-23:** `POST /api/app/saved-searches` inserts with **no tier
check and no cap**. A free user can create unlimited saved searches right now.

The two constants that look like this limit are neither of them:

| Constant | Actually governs |
|---|---|
| `ALERT_CONVERSION_MAX_ALERTS = 25` | a conversion-email flow |
| `MAX_ALERT_OPPORTUNITIES = 25` | opportunities *inside* one alert email |

**Why it matters beyond the feature:** this came out of the 8/22 demo (Q7, *"Is there a limit
to how many alerts we can set up?"*). Whoever answers that question is stating a policy the
product does not implement. Announcing a free-tier cap that isn't enforced teaches a prospect
that our limits are theatre — and invites someone to check.

**Needs a number.** "Limited" is not implementable. Pick N for free, then:

1. Gate the POST on tier (`resolveAccess`), returning a clear over-limit message, not a 500.
2. Decide the **existing-user** rule — free accounts already over N. Do not silently delete
   their searches; either grandfather or disable-with-prompt. This is the part that generates
   support tickets if it is decided casually.
3. Surface the count *before* the wall ("3 of 5 saved searches"), per the paywall lesson from
   #1262: the moment a user hits a limit is the highest-intent moment in the product, and a
   bare rejection sells nothing.
4. Say "unlimited saved searches" on the paid tier — an uncapped competitor benefit is only
   worth something if it is stated.

**Until it ships,** the approved demo answer is *"unlimited on paid"* and nothing about a free
cap. See `docs/DEMO-EVIDENCE-SYSTEM.md` → Q7.

---

## UI · Autocomplete inventory counts do not render (non-blocking)

**Split from the NAICS chip-discovery fix (2026-08-23) so a decoration would not hold a
user-facing defect.** Hector's actual harm — type `324`, get nothing, conclude Mindy has no fuel
contracts — is fixed and shipped. This is the enhancement that did not land with it.

**Intent:** the autocomplete row should read
`324110 — Petroleum Refineries · 10 open · 58 recompetes · 17 forecasts`, turning a code list
into a discovery surface. A contractor can then see whether the market has anything in it
*before* committing the chip.

**What is known — do not re-derive:**
- `/api/app/naics-search` **returns the counts**. Verified in the browser's own network response:
  `{"code":"324110","title":"Petroleum Refineries","level":6,"open":10,"recompetes":58,"forecasts":17}`
- The **served page contains the render logic** — `curl` of `/opportunity-map` matches
  `bits.push(r.open` exactly once, same as the source.
- The DOM shows **zero `.k` spans**. Rendered row is
  `<button><span class="c">324110</span><span class="n">Petroleum Refineries</span></button>`.
- NAICS is wired through `wireChipCodes` (not `wireCodeAc`, which serves PSC) — confirmed at
  `route.ts:3958`. So the edited `drawAc` IS the live path.

**Not diagnosed.** Several guesses were made and none confirmed; the cause is somewhere between
the `.map()` that normalises rows and `drawAc` rendering them. **Instrument the function
directly** — log what `rows` actually contains inside `drawAc` — rather than inferring from the
output. Guessing burned several cycles already.

**Severity: LOW, and the reason matters.** The dropdown OMITS the counts; it does not state a
wrong one. Incomplete, not misleading. Per the harm hierarchy, a missing number ranks far below
a false zero — if this ever renders `0 open` for a code with inventory, it becomes critical
immediately, because that is the exact lie the whole NAICS thread was about.
