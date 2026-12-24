### Ask forces packaged market research without the word “report” — 2026-11-21

**What shipped.** `isMarketResearchRequest` now matches “comprehensive/full market research …” and “comprehensive MR …” even when the customer omits “report”. That turns on `forceMarketReport` → `generate_market_report` on the first turn.

**Why it matters.** Map Ask acceptance (“comprehensive MR for Koamana Build”) answered in chat until the user insisted on a document — the force gate never fired because the signal required the word “report”.

**Proof.** Unit table in `current-find.unit.test.ts` (`comprehensive market research for Koamana Build`, `comprehensive MR for Koamana Build`, `full market research on roofing` → true; bare “do you offer market research?” → false).


### Ask FMP drops boat-pier / gymnasium forecasts for highway firms — 2026-11-21

**What shipped.** Civil forecast pathway filter no longer treats pier “deck replacement” as highway civil (bare `deck` removed; waterfront titles like Boat Forces Piers are excluded). Clara Barton / GWMP forecasts still qualify. `pathwayNaicsFit` also zeros pier/wharf/boat-forces titles for 2373xx primaries (same class as dredging).

**Why it matters.** A 237310 highway profile was ranking DHS boat-pier forecasts beside Inspection MATOC — wrong market for the speaking/demo story.

**Proof.** Unit: `keeps Clara Barton forecasts and drops gymnasium / boat-pier forecasts for a 237310 firm`; `pathwayNaicsFit` zeros Boat Forces pier titles for 237310.


### Ask report Export in the open pane (Claude/ChatGPT pattern) — 2026-11-21

**What shipped.** Map Ask “Open report” cards no longer show PDF/Word/Excel/CSV chips under the answer. Formats live behind one **Export** control in the open report pane (map) and in the /app report preview header. Host rewrite strips vault `/api/app/vault/documents/download` paths and fake download hosts from the chat text instead of appending them as bullets.

**Why it matters.** Customers expect Claude/ChatGPT: open the document, then choose how to download — not four format buttons in the stream.

**Proof.** Units: `ask-report-pane`, `generated-download-chips`, `chat-report-preview`, `rewriteFmpAnswerDownloadLinks`. Live after deploy: create_document → card has Open report only; pane/header Export → PDF/Word; answer text has no vault download URLs.


### Ask FMP closer to Claude gold (named pathway lookups) — 2026-11-20

**What shipped.** Pathways phase host-injects named SAM lookups (Inspection MATOC, Capitol Perimeter, JBAB MACC) plus GWMP/parkway forecasts alongside the civil FIND. Ranking is vehicle → sources sought → forecasts → at most one open RFQ. Bare MACC titles that name JBAB/Andrews in the body render as “JBAB and Andrews 8(a) MACC.”

**Why it matters.** Report placement over the map was right; content still lagged Claude — open bridge RFQs filled the six pathways while JBAB, Capitol Perimeter, and GWMP forecasts never entered the tool results on a short name-only ask.

**Proof.** Units: `fmp-writeup-grounding` + `current-find` supplemental pathway calls. Live after deploy: name-only RBA Ask → pathway #1 Inspection MATOC; pathways include Capitol and/or JBAB when active; not a HUMBOLT-led open-bid list.


### Map Ask Mindy blank start (same rule as /app chat) — 2026-11-20

**What shipped.** Opportunity Map Ask drawer opens blank (no starter chips). Follow-up chips only after a report/files outcome or a finished answer. Attach line says “Saved privately” (not “to your Vault”).

**Why it matters.** The map sidebar was still coaching prompts and Vault language after /app chat went blank.

**Proof.** `ask-input-prefill` + `card-chat-drawer` unit 23/23. Live: open Ask on the map → empty body, `amk-blank`; no “Who buys 541512” chips.


### Ask Mindy blank start + pathway fit (no prompt ideas, no dredging false leads) — 2026-11-20

**What shipped.** New Ask chats open blank (no starter prompt chips / how-to). Follow-up chips only after a real outcome (files, report, citations, or a finished answer). FMP pathway ranking zeros marine dredging/jetty for highway/bridge firms (237310) and prefers award-buyer affinity over sibling-NAICS noise.

**Why it matters.** Customers asked for a blank screen and for Ask to pick the same kind of pathways Claude does (Eastern Federal Lands / inspection vehicles), not the first open 237990 dredging notices.

**Proof.** Unit `fmp-writeup-grounding` 43/43 including dredging demotion. Live verify after deploy: empty Ask has `ask-mindy-blank`; cold RBA profile pathways must not lead with dredging/jetty.


### Ask Mindy Federal Market Profile content parity (Claude gold) — 2026-11-20

**What shipped.** Host-built FMP DocModels now assemble The read, metrics, multi-pathway detail, awards table, PAE, buyer pain, named contacts, and readiness from tool JSON — and Ask keeps a rich planner DocModel when it clears the FMP gate instead of always forcing the thin rescue shell. Agency names like Internal Revenue Service can no longer appear as person contacts.

**Why it matters.** The Claude+MCP RBA profile bar is usable from Ask/Vault downloads, not a cover page with a one-paragraph pathways section.

**Proof.** Unit 40/40 `fmp-writeup-grounding`. Live getmindy.ai Ask 2026-11-20 after `d418f4c95` / `dpl_…p8hkhllff`: Vault docx `37dc3e28-8ce2-49da-b10b-47a53d9f0ddb` + PDF `166673d9-87e6-4c77-8a1f-12c6414e59f9` — 6 pages / ~8.4k chars; sections The read → pathways → proven → PAE → pain → who-to-talk → readiness+DSBS; no IRS/DLA/set-aside-as-person; no tax-software/security bridge-contract pathways; NAICS 237310 + $42.5M grounded. Prior blank Ask PDF was 4 pages / ~2.5k chars.


### Ask Mindy Federal Market Profile write-up (host-grounded Vault DocModel) — 2026-11-20

**What shipped.** Company-first FMP phase machine ends in a host-built DocModel (`create_document`) that must pass structure + grounding (237310 / market $ / vehicle / DSBS / Navy PAE) and saves Word/PDF/xlsx/csv to Vault. Invented chat download URLs are stripped (Export lives in the open report pane — see 2026-11-21 Export entry), not pasted as vault path bullets.

**Why it matters.** The Claude+MCP RBA Federal Market Profile quality bar is now an Ask Mindy deliverable customers can open from Vault, not a chat-only summary that drifts.

**Proof.** Prod `dpl_9T32zZRwGGcz5oBkKrVftqLtFRPM` on getmindy.ai; cold Ask session `cafa394a-0d45-4971-aed8-5e241379dee5`; Vault doc `2050d353-cd4e-4cf3-afc5-c8694a0f1e60`; grade `.claude-tmp-rba-fmp-doc-grade-FINAL.json` pass=true; notices `fmp_create_document:host_doc_model_forced` + `answer_download_links_rewritten`.

# Mindy — Marketing & Content Literature (June 2026 Feature Release)

> **For the content/SEO team.** Every feature below is LIVE on getmindy.ai. Each
> entry has: the plain-English value, the SEO angle, content hooks, and the proof
> point. Mindy's core differentiator throughout: **every number is grounded in
> real federal data (USASpending, SAM, SBA, GAO) — never an AI guess.**

---

## MCP watch alerts tell the truth about delivery (Nov 2026)

**What:** When Claude (or any MCP host) creates a weekly/daily watch via
`schedule_market_search`, Mindy no longer reports the whole alert system as
"degraded" just because a few recipients are on a bounce/complaint suppression
list. Those are action items for those addresses — the job itself is healthy.
A single bad saved search still shows as a partial issue, not "alerts are down
since September."

**Why it matters:** A customer using Mindy inside Claude was told not to trust
their new glazing watch because "last success was September 29." The watches
were evaluating; the status was lying.

**Proof:** Saved-search alert cron + MCP schedule delivery meta
(`delivery_ready` / `saved_search_alerts_job_status`).

---

## The one-line positioning

**Mindy is the AI BD analyst for federal small businesses — she reads the
solicitation, knows the incumbent's real contract, finds who's buying, and drafts
the response. Grounded in real government data, not generic AI.**

SEO primary keywords: *government contracting software, GovCon AI, federal proposal
writing software, recompete intelligence, SAM.gov alternative, USASpending search
tool, federal market research.*

---

## Ask Mindy packaged market research (Nov 2026)

**What:** On the Opportunity Map, Ask Mindy builds a comprehensive federal market
research report with the **same one-shot packaged research engine** MCP agents use
(`generate_market_report`) — Mindy IP, not a Claude-style ad-hoc tool chain. The
report opens in the in-chat reading pane; Map filters no longer scope the chat.

**Why:** Same federal data under MCP and Map Ask used to produce different quality
because Ask assembled scraps into a document. Closing the orchestration gap is how
Ask stays at (or above) Claude+MCP quality for market research.

**SEO / content hooks:** AI federal market research report · GovCon market research
in chat · SAM + USASpending market report · client-ready federal market brief.

**Proof:** live `https://getmindy.ai/opportunity-map` serves `placeholder="Ask Mindy…"`,
empty `ctxPreamble`, `market_report` SSE handler, and "Packaged research" pane copy
(verified 2026-11-19 after deploy `dpl_3QqhR41H4VUStynt69N9uA2F211Y`). Policy unlock +
forced `generate_market_report` on market-research asks in
`src/lib/chat/chat-tool-policy.ts` / `tool-selection.ts` / `src/app/api/app/chat/route.ts`.

---

## Shared team credits for multi-seat subscriptions (Sep 2026) — (coming: built, not yet sold publicly)

**What:** A company buys one subscription, names its users, and every member's Mindy usage
draws from one shared, company-owned credit pool. The owner invites people by email (only
the invited address can accept), sees each member's 30-day usage, and removes people in one
click. The pool refills to its monthly allowance each month, including on annual plans, and
never stacks or refills what was already spent. Any plan can be set up with more than one
seat, not just Team.

**Why:** Buyers asked for one invoice and one allowance for a BD team. Until now credits
lived on one person's account, so a two-person company had no product to buy and a
proposal could not truthfully say "shared across your team".

**SEO / content hooks:** GovCon software for BD teams · shared AI credits for proposal
teams · multi-user federal market intelligence · per-seat GovCon subscription.

**Proof:** billing rules in `src/lib/mcp/payer.ts` and `src/lib/mcp/team-pools.ts`;
database rules in `supabase/migrations/20260929_pooled_team_credits.sql`, proven by a
PGlite test over the real migration chain. Measured need: 0 shared pools existed in
production and the one Team subscription's allowance went only to its buyer
(`mcp_credit_pool`, `mcp_credit_ledger`, 2026-09-29). **Do not market until the rollout
in `tasks/PRD-pooled-team-credits.md` §11 is complete and seat pricing is approved.**

---

## Owned evidence Phase 0–1 — market window honesty + CAI compose contract (Sep 2026)

**What:** Market coverage totals are labeled as one-FY description-match
distribution — never interchangeable with 3-FY Relevant spending. Current
Acquisition Intelligence compose contract is locked in code against owned living
corpora only (no FR/pain as “what changed”).

**Why:** Twin market definitions and ungrounded “policy change” claims destroy
trust in bid decisions.

**SEO / content hooks:** GovCon market research honesty · acquisition
intelligence provenance · SAM recompete change detection.

**Proof:** `MARKET_SPEND_WINDOW_LABEL` vs `keywordCoverageWindowLabel`;
`src/lib/cai/compose-contract.ts` killer rule + routing tests.

---

**What:** Past-contract rows no longer pretend a NAICS filter is award source data. Place-of-performance state is labeled separately from recipient HQ. Pursuit dossiers name omitted competition firms and truncated document text. When the Combined Synopsis lives on PIEE, SOW/document tools say so — “no SOW heading” is not “no SOW exists.” Solicitation number and UUID both resolve the same notice body (on-demand noticedesc when the cache column is empty).

**Why:** Agents were treating filter-stamped NAICS and empty document lists as evidence. That changes bid decisions.

**SEO / content hooks:** GovCon MCP honesty · SAM PIEE attachments · USASpending field provenance · pursuit dossier size.

**Proof:** Exact inputs `search_past_contracts` naics `336612`; `extract_statement_of_work` / `build_pursuit_dossier` `N00024-26-R-2200`; `get_solicitation_documents` `N00024-26-R-4160` + UUID `85a62e9a3f4f4f54b0ade7aa855fcc89`. Tracker: `docs/issue-log-14-tracker.md`.

---

## 1. Market Research "Sport Mode" — research ANY federal market on demand

**What it does (plain English):** Type what you do in plain words ("drones",
"janitorial", "medical supplies") and Mindy finds the right NAICS/PSC codes from
**real award data** — then builds a full market map: who's buying, how much they
spend, who holds the work now, and which offices to target. No codes to memorize.

**Why it's different:** Other tools make you already know your NAICS code. Mindy
suggests codes backed by **actual federal spending** under your keyword — so you
can verify they make sense before you commit.

**🎯 THE DRONE PROOF POINT (the headline stat — real FY2025 USASpending data):**
"Drones" isn't ONE NAICS code — it's a *capability* that **70+ different NAICS
codes buy** ($245M in FY2025 alone). The obvious code, 336411 Aircraft
Manufacturing, is only **28% of the drone market.** The other **72% is hidden in
non-obvious codes** — Search & Detection (334511), R&D (541715), Computer
Programming (541511), even Air Transport (481211) and Fabricated Metal (332999).

> **If you set your alerts on the one obvious code, you miss 72% of the
> opportunities — three out of every four drone dollars.**

That's the difference between a tool that makes you *guess* your code and Mindy,
which shows you **every code where the money actually flows** — so one missed code
doesn't cost you a $50M opportunity.

**It's not a drone fluke — the pattern holds across every market (real FY2025
data):**

| What you sell | Buying NAICS codes | Total market | Obvious code = | You'd miss |
|---------------|--------------------|--------------|----------------|------------|
| **Drones**          | 70+ | $245M  | 28% | **72%** |
| **Cybersecurity**   | 72+ | $2.07B | 26% | **74%** |
| **Medical supplies**| 48+ | $25M   | 26% | **74%** |

Every product tells the same story: **the obvious NAICS code is only ~1/4 of the
market, and ~3/4 of the money hides in codes you'd never think to search.**
Cybersecurity sellers who only watch 541512 (Computer Systems Design) miss $1.5B
flowing through Engineering Services, R&D, and a dozen other codes. This is the
single most expensive mistake in federal BD — and Mindy fixes it in one screen.

**🎓 THE NAICS-vs-PSC LESSON (a GovCon-pro insight, in the product):** When you
research by keyword, Mindy shows a **Market Coverage** panel that teaches *why*
this works — **NAICS describes WHO the seller is; PSC describes WHAT was bought.**
For drones, the top NAICS is "Aircraft Manufacturing" (a vendor catch-all that
includes jets and helicopters), but the top PSC is **"1550 Unmanned Aircraft"** —
the literal product. That's why pros search by what's *bought*, not by the
vendor's industry bucket. Mindy turns that hard-won insight into a one-glance
lesson every user sees: "drones = $243M across 70+ NAICS / 59 PSC codes; the
obvious code is only 28%."

**SEO angles / blog titles:**
- "Drones don't have ONE NAICS code — they have 70+. Here's why that matters."
- "NAICS vs PSC: why pros search by what's BOUGHT, not who the seller is"
- "The hidden 72%: why one NAICS code costs you most of your market"
- "How to find your NAICS code (without knowing your NAICS code)"
- "What is my NAICS code for [industry]? A faster way"
- "Federal market research in 60 seconds: who buys what you sell"

**Proof point:** Codes come from USASpending's live award data, FY-labeled, with
the dollar amount as proof. Verified: "drones" FY2025 → 70+ buying NAICS, $245M,
28% in the obvious code / 72% scattered across the rest.

---

## 2. Office-level buyer intelligence — drill past the agency to the real office

**What it does:** See WHO buys your services down to the **contracting office**
(U.S. Army Corps of Engineers, NAVFAC, GSA Public Buildings Service) — with the
real per-office spend, contract count, distinct vendors, and the small-business
office (OSBP) contact.

**Why it's different:** "The Army spends $X" is useless. "Omaha District of USACE
spends $2B on your NAICS and here's their small-business specialist" is a BD
target. Mindy shows the office, not just the department.

**SEO angles:**
- "Who actually buys [your service] in the federal government?"
- "Federal contracting offices explained: where the money is really spent"
- "How to find the right contracting office for your business"

**Proof point:** Per-office spend from USASpending awards; OSBP contacts from the
170-command federal directory.

---

## 3. Subcontracting & teaming intelligence — find who to partner with

**What it does:** See the **primes winning task orders in your area** — your
subcontracting targets — plus tribal/8(a) and Tier-2 firms to team with. Each
shows the project, location, "in your area" match, and the company to approach.

**Why it's different:** Most BD tools point you at the giant primes (Lockheed,
Booz Allen) you'll never reach. Mindy surfaces **realistic teaming partners** —
tribal sole-source firms (the fastest path) and mid-size Tier-2 subs — grounded
in who actually wins this work.

**SEO angles:**
- "How to find subcontracting opportunities in federal contracting"
- "Teaming partners for government contracts: who to actually call"
- "8(a) and tribal sole-source: the small-business fast lane"

**Proof point:** Primes from real USASpending awards by agency/NAICS; tribal and
Tier-2 from a scraped database built off SBA/DoD/DHS official directories.

---

## 4. Award drill-down — the full Contract Summary on any award

**What it does:** Click any award and see the **real Contract Summary**: how much
has been spent vs. the **ceiling** (the real prize size), the **parent contract
vehicle** you'd need to compete, the **period of performance** (when it expires),
and the **incumbent's location**.

**Why it's different:** This is the data that tells you whether an opportunity is a
$200K job or a $63M job — and whether you're even eligible to bid (you may need to
be on a specific vehicle). Mindy puts USASpending's deep detail inline, pointed at
YOUR market.

**SEO angles:**
- "How to research a federal contract before you bid"
- "What is a contract ceiling and why it matters for your bid"
- "IDIQ vs task order: how federal contract vehicles work"

**Proof point:** Live from USASpending's award API — obligated→ceiling, parent
IDV, period of performance, recipient detail.

---

## 5. Recompete intelligence in Proposal Assist — bid against the REAL incumbent

**What it does:** When you open a proposal, Mindy finds the **likely incumbent
contract** and grounds the bid/no-bid decision in it: "Likely incumbent: Jones
Lang LaSalle; ceiling $55.9M; expires 2033; under vehicle 47PF0022A0012 (must hold
to compete)."

**Why it's different:** ~80% of federal opportunities are recompetes — you're
taking work from someone. Knowing their real contract size, timing, and vehicle is
the difference between bidding blind and bidding to win. Mindy hands you that
automatically.

**SEO angles:**
- "What is a recompete in government contracting? (and how to win one)"
- "How to research the incumbent on a federal bid"
- "Bid/no-bid decision: the data that should drive it"

**Proof point:** Incumbent inferred from USASpending (largest recent matching
award), full Contract Summary pulled live, confidence-labeled.

---

## 6. Proposal Assist — Mindy reads the whole solicitation and drafts the response

**What it does:** Pick a pursuit (or upload the docs). Mindy reads the entire
solicitation, runs a **bid/no-bid gate** (real go/no-go eliminators, not noise),
builds a **compliance matrix** (every shall/must/required), and drafts **grounded
sections** that pull from YOUR real company profile — UEI, CAGE, past performance,
contact person — so it fills real facts instead of [placeholders]. Exports clean,
formatted Word docs (tables and headings preserved).

**Why it's different:** ChatGPT doesn't know your company or your bid. Mindy
grounds every draft in your Vault + the actual solicitation. It's called Proposal
**Assist** for a reason — it's a first-pass partner that's honest about edge cases,
not a magic button.

**SEO angles:**
- "AI proposal writing for government contracts: what works, what doesn't"
- "Federal compliance matrix: how to never miss a 'shall'"
- "Capability statement vs. proposal: how to ground both in real data"

**Proof point:** Drafts pull from your Vault (real UEI/CAGE/past performance) +
the extracted solicitation; compliance matrix extracts every requirement;
formatted .docx export.

---

## 7. Decision-maker & contact intelligence — the right people, the right roles

**What it does:** Find the federal buyers and small-business specialists for your
target agencies — with their **real role** badged (Contracting Officer, Small
Business Specialist, Program Manager), cryptic military codes decoded into plain
English (NAVSUP → Naval Supply Systems Command), and overseas offices filtered out
(you won't bid Japan/Europe). Save anyone to your agency's contact list with one
click.

**Why it's different:** Raw SAM contact dumps are full of noise — POC labels, base
codes, foreign offices. Mindy cleans it, decodes it, and tells you **which role to
call for what** (and which roles to seek when the data doesn't name them).

**SEO angles:**
- "How to find the contracting officer for a federal opportunity"
- "Who is the OSBP and why they matter for small business"
- "Federal contracting org structure: KO vs COR vs program manager"

**Proof point:** SAM.gov POCs + the 170-command OSBP directory; roles classified,
codes decoded, overseas filtered.

---

## 8. "Who holds this now?" — instant incumbent intel on any opportunity

**What it does:** On any opportunity — in your pipeline or today's feed — one click
shows the **likely incumbent**: the company that holds the work now, their contract
**ceiling** (the real prize size), when it **expires**, and the **contract vehicle**
you'd need to compete on. Pulled live from real federal award data.

**Why it's different:** Most opportunities are recompetes — someone already has the
work. Knowing who, how big, when it ends, and what vehicle it's under is the
difference between bidding blind and bidding to win. Mindy answers "is this worth
pursuing?" the moment you look at the opportunity, not after weeks of research.

**SEO angles:**
- "How to find the incumbent on a government contract"
- "Is this opportunity worth pursuing? The 4 things to check first"
- "Recompete research: who holds the contract now?"

**Proof point:** Likely incumbent inferred from USASpending (best match by NAICS +
agency + title), full contract detail pulled live, confidence-labeled, with a
"verify on USASpending" link. Honest when no clear incumbent exists.

---

## 9. Full contact rosters by buying office — the complete list, not a sample

**What it does:** Drill past the agency to a **specific contracting office** (DLA
Aviation, NAVSUP Weapon Systems Support, NAVFAC Mid-Atlantic) and see the
**complete contact roster** — every person who buys at that location, with their
role and contact info — not a department-wide sample.

**Why it's different:** "Here are some Department of Defense contacts" is a sample
of a giant agency. "Here are all 42 people at DLA Aviation" is a real BD target
list. Mindy resolves contacts down to the actual buying office and shows the whole
roster.

**SEO angles:**
- "How to find every buyer at a federal contracting office"
- "DLA, NAVSUP, NAVFAC: who actually buys and how to reach them"
- "Federal contracting office contact lists for small business"

**Proof point:** Built from SAM POCs decoded to the contracting office via DoDAAC,
overseas-filtered. Honest scope: complete for DoD/DLA/Navy commands where the data
supports it; agency preview elsewhere.

---

## 10. A pipeline that tells you what to do next

**What it does:** Your pursuit pipeline shows a **clear next action** on every
opportunity — "Review fit → pursue or pass", "Open in Proposal Assist → draft",
"Finalize + submit — due in 5 days" — driven by the stage and deadline. No blank
columns, no guessing what to do.

**Why it's different:** Most pipeline trackers are just lists. Mindy's pipeline is a
**next-step engine** — it always knows where each pursuit is and what moves it
forward. Plus a searchable picker that surfaces the few you're actively bidding,
not everything you've ever saved.

**SEO angles:**
- "How to manage a government contracting pipeline"
- "Bid pipeline stages: from tracking to award"
- "Federal proposal workflow: what to do at each stage"

**Proof point:** Next action computed from stage + deadline + draft status;
duplicates auto-deduped; picker defaults to active/bidding pursuits.

---

## 11. Keyword-first market research — stop guessing NAICS codes

**What it does:** Type what you do in plain words — "drones," "medical supplies,"
"cybersecurity." Mindy finds the **entire federal market** for it and shows you the
truth: a keyword like "drones" is **$243M spread across 70+ NAICS codes**, and the
single "obvious" code is only **~28%** of the market — so searching that one code
**misses 72%** of the work. Mindy auto-derives the full code set behind the scenes;
you never manage 70 codes.

**Why it's different:** Every other tool makes you pick NAICS codes first — and most
people pick the wrong one or just one, silently missing three-quarters of their
market. Mindy flips it: **keyword is how you discover; codes are derived for you.**
It even teaches you the coverage ratio so you understand *why* one code isn't the
market.

**SEO angles:**
- "Why one NAICS code misses 72% of your federal market"
- "NAICS vs PSC vs keyword: how to actually find government opportunities"
- "The hidden codes: where your real federal market lives"

**Proof point:** Coverage computed live from USASpending; the 90%-coverage code set
is derived and applied automatically. Verified: drones 72% hidden, cybersecurity
74%, medical supplies 74%.

---

## 12. Auto-setup — paste what you do, get fully configured in 30 seconds

**What it does:** Instead of a multi-step setup wizard, paste your **capability
statement or one sentence** ("commercial janitorial in Florida, SDVOSB") and Mindy
reads it like an expert: it identifies your real **industry**, grounds your **NAICS
+ PSC codes** in actual spending, detects your **location** and **set-aside certs
(SDVOSB / 8(a) / WOSB / HUBZone)**, and pre-loads the **agencies that buy your work**.
Then it shows you everything to confirm before anything saves — with one-click edits.

**Why it's different:** New contractors don't know GovCon jargon, and the wrong
setup quietly breaks every alert they'll ever get. Mindy is the expert that does the
hard part for them — and it's honest: it shows the real code breakdown and lets them
fix it, rather than guessing silently. (Consultants get the same engine to onboard
each client in seconds.)

**SEO angles:**
- "Set up your federal contracting profile from your capability statement"
- "What NAICS and PSC codes should I use? Let the data decide"
- "The fastest way to start finding government contracts"

**Proof point:** Industry identified by AI, every fact (codes, market size, buyers)
grounded in real USASpending data — never an AI guess. Honest "we couldn't tell" on
unclear input instead of a fabricated profile.

---

## 13. Procurement-vehicle search — find the buys NAICS can't see

**What it does:** The government is shifting spend to **OTAs, CSOs, BAAs, and IDIQs**
(commercial, R&D, and enterprise vehicles). One-click chips on the ALL SAM dashboard
surface these — including the **40% that have no NAICS code at all** (filed as Special
Notices) and are invisible to any code-based search. The Army's MICC is buying
**construction via Other Transaction Authority**; Mindy finds it.

**Why it's different:** A NAICS or PSC filter literally cannot see a vehicle that
crosses codes or has none. As federal buying moves to these flexible vehicles, a
code-only tool goes blind to a growing slice of the market. Mindy searches the way
the work is actually described.

**SEO angles:**
- "OTAs, CSOs, BAAs: the federal vehicles small businesses miss"
- "Why your NAICS search can't find Other Transaction opportunities"
- "How the government is buying now (and how to find it)"

**Proof point:** Real active counts in-cache (IDIQ 195, CSO 40, BPA 29, BAA 19,
Other Transaction 11), terms chosen by verified result quality (no abbreviation
noise).

---

## 14. Multi-client mode — run BD for every business you manage

**What it does:** Consultants and counselors managing several companies get a
**separate, isolated Mindy workspace per client** — own pipeline, vault, proposals,
target list, and alerts — switchable in one click. Add a client by pasting their
capability statement and Mindy seeds their whole profile (codes, location, certs,
buying agencies) in seconds.

**Why it's different:** Most tools are single-business. A consultant juggling ten
staffing or services clients would need ten accounts. Mindy makes each client a
clean workspace and onboards them from a one-pager — so managing ten is as easy as
one.

**SEO angles:**
- "BD tools for government contracting consultants"
- "Manage multiple federal contractors in one place"
- "How APEX counselors track every client's pipeline"

**Proof point:** Each client = an isolated workspace; profile seeded from pasted text
via the same grounded engine, alerts flowing from day one.

---

## 15. "Has SOW/PWS" filter — only the opportunities you can actually evaluate

**What it does:** Filter the opportunity feed to opps that include a real **Statement
of Work** or **Performance Work Statement** — the serious ones with a scope document
you can read, evaluate, and write a proposal against. Each card badges the doc type
(📄 PWS / SOW / Combined) so you spot them at a glance.

**Why it's different:** Most opportunity lists are a wall of titles, many of which are
stubs with no detail. Mindy reads the attached documents, identifies the scope docs,
and lets you cut straight to the bid-ready opportunities — instead of clicking into
each one to find out if there's anything to evaluate.

**SEO angles:**
- "How to find government opportunities that actually have a Statement of Work"
- "SOW vs PWS: what a scope document tells you before you bid"
- "Filter out the noise: only real, evaluable federal opportunities"

**Proof point:** Built by fetching and reading the real attached documents, detecting
the scope doc by filename and content; honest about which opps have one.

---

## 16. Finding work hidden under "funny names" (coming) — match meaning, not words

**What it does:** Government contracts often bundle scopes under names you'd never
search — a "building envelope" contract that's actually **leasing + cybersecurity +
construction**. A realtor searching "leasing" misses it; a cyber person searching
"cybersecurity" misses it. Mindy (on the roadmap) will match on **meaning, not
keywords** — reading the full scope document so a cybersecurity contractor surfaces
that building-envelope opportunity even though it never says "cybersecurity" the way
they'd phrase it.

**Why it's different:** Every search tool — including keyword, NAICS, and PSC — assumes
the opportunity describes itself in terms you'd think to search. The most valuable
work hides under names you don't know. Semantic matching on the real scope text is
the only way to find it. (Honest scope: this works where a real scope document
exists — active solicitations; recompetes and forecasts gain coverage the moment
their solicitation posts.)

**SEO angles:**
- "The opportunities you'll never find by keyword (and how to)"
- "Why government contracts hide under names you don't know"
- "Semantic search for federal opportunities: find work like yours"

**Proof point:** Built on a catalog of real Statement-of-Work / Performance-Work-
Statement documents; matches meaning against your capability. Honest about the data:
no fabricated scope where none exists.

---

## 17. Recompete SOW recovery (coming) — the incumbent's actual scope, 6-18 months early

**What it does:** Every expiring federal contract **was a solicitation once**, with a
real Statement of Work. Mindy (on the roadmap) recovers that original SOW — even from
SAM's archive after it expired — and hands it to you: the **actual scope the incumbent
is performing**, before the recompete re-posts. You see the requirements, deliverables,
and structure 6-18 months early, and Mindy semantically flags "this recompete is your
kind of work" even when it's only searchable by NAICS today.

**Why it's different:** This is the single most valuable artifact in BD — the document
people pay consultants thousands to dig up. Most tools show you an expiring contract as
a one-line payment record ("IT HELP DESK SUPPORT SERVICES"). Mindy shows you the **whole
scope of work** the incumbent is delivering, so you can build your solution and pricing
while competitors are still blind. **Nobody else hands a small business the incumbent's
real SOW on a recompete.**

**SEO angles:**
- "How to get the incumbent's Statement of Work before a recompete"
- "Win the recompete: read the scope 18 months before the RFP"
- "The expiring-contract intel every BD team wishes they had"

**Proof point:** Expiring contracts sourced from USASpending (PIID + end date); the
original SOW linked via solicitation number and recovered from SAM's archive
(`archived=true`); embedded into the same scope-document catalog. Honest scope:
starts with the high-value IDV/IDIQ vehicles and soon-expiring contracts.

---

<!-- NOTE: Government Market Research (the CO/buyer-side MRR tool) is intentionally
NOT in this doc. This literature is SELLER-facing (our contractor users). The
buyer-side product serves a DIFFERENT audience (contracting officers) and does not
benefit our sellers — it needs its own buyer-facing GTM/copy, kept separate. See
docs/ROADMAP.md "🏛️ Buyer-side products". -->

## 18. Email any opportunity into Mindy (coming) — track it from ANY source

**What it does:** Mindy tracks SAM.gov today — but you find opportunities
*everywhere*: NIH/DARPA/NSF labs, Air Force and Army open solicitations, NECO, GSA
eBuy, agency portals. Like forwarding a trip to TripIt, you'll (on the roadmap)
forward any opportunity email to your personal Mindy address, and it becomes a
**tracked pursuit** — same deadline alerts, amendment watching, and Proposal Assist
as a native SAM opportunity. Attachments and all.

**Why it's different:** Every other tool boxes you into one source. Real BD doesn't
work that way — the work comes from a dozen portals. Mindy becomes the **single
place you manage every pursuit, no matter where it came from.** Forward it, and
it's tracked.

**SEO angles:**
- "Track government opportunities from labs, AF, Army — not just SAM.gov"
- "One place to manage every federal pursuit, wherever it came from"
- "Forward an opportunity to Mindy and never lose track of it"

**Proof point:** Each forwarded email becomes a real pursuit record (title, agency,
deadline, link, attachments extracted); secured against spoofing (verified sender /
pending-review); deduped. Any source → one managed pipeline.

---

## The data-sources story (the trust / acquisition angle)

Every Mindy feature is grounded in **real, documented, continuously-maintained
federal data:**

**The numbers (real, live):**
- **317,106 award-winning federal contractors** — searchable by NAICS, agency,
  spend, contract count (BigQuery, the full USASpending recipients universe — not
  a sample)
- **125,000+ federal contacts** — contracting officers, specialists, small-
  business POCs, refreshed daily
- **88,000+ live SAM.gov opportunities** — solicitations, sources sought, OTAs/
  CSOs, updated daily
- **7,700+ agency forecasts** across 11+ agencies, **$94B+** coverage
- **170 DoD commands** with OSBP small-business contacts

| Source | Powers |
|---|---|
| **USASpending.gov (BigQuery)** | **317K contractors**, market spend, codes, office drill-down, IDV/task orders, award detail, incumbent intel |
| **SAM.gov** | 88K+ live opportunities + 125K+ contracting POCs |
| **Grants.gov** | Federal grants |
| **SBA / DoD CSP / DHS OSDBU directories** | Curated SBLO + small-business contact intelligence |
| **GAO high-risk reports + NDAA** | Agency pain points & priorities |
| **Federal command directory** | 170 commands with OSBP contacts |

> Note: the **317K contractor search** is the full BigQuery recipients universe.
> (A separate hand-curated set powers the public `/contractors` SEO pages — that's
> a marketing-page count, not the searchable database. Always cite **317K** for
> the contractor database.)

**The message:** "Mindy never guesses. Every code, every dollar, every contact
traces to a real government source — and we refresh them on a schedule." This is
the trust differentiator vs. generic AI tools (and the due-diligence story for
investors/acquirers).

**SEO angles:**
- "Where does federal contracting data come from? (and why most tools get it
  wrong)"
- "USASpending vs SAM.gov vs FPDS: the federal data sources explained"
- "Why AI hallucinations are dangerous in government contracting"

---

## Suggested content calendar (pillar → cluster)

**Pillar 1 — "Find your federal market"** (Market Research, codes, office intel)
→ NAICS finder, market research how-to, contracting-office explainer.

**Pillar 2 — "Win the recompete"** (award detail, incumbent intel, bid/no-bid,
"who holds this now")
→ recompete guide, contract-ceiling explainer, incumbent-research how-to,
"is this opportunity worth pursuing?" checklist, contract-vehicle explainer.

**Pillar 3 — "Write the winning proposal"** (Proposal Assist, compliance, Vault)
→ AI proposal-writing guide, compliance-matrix how-to, capability-statement guide.

**Pillar 4 — "Know who to call"** (contacts, OSBP, teaming)
→ contracting-officer guide, OSBP explainer, teaming-partner how-to.

**Pillar 5 — "Trust the data"** (data sources, no hallucinations)
→ federal-data-sources explainer, AI-grounding guide.

---

*All features live on getmindy.ai as of June 2026. Tone: plain language, no jargon
(say "Target Market Research" not "ABM/ICP"; "BD outreach" not "sales"). Federal
acronyms (NAICS, PSC, OSBP, IDIQ) are fine — define them once per piece.*

---

## 19. Free → Trial → Pro: try the whole thing, then choose (coming)

**What:** Mindy now has a clean access ladder under the hood — paying members keep
full Mindy permanently, and everyone else can be given a **time-boxed full-access
trial** that we open or close with a single switch. When a trial ends, you don't get
locked out — you drop cleanly to **free Mindy** (daily alerts + a taste of research),
never a broken screen.

**Why:** The best way to understand what Mindy does for your BD is to *use* the whole
thing — full market research, briefings, pipeline, proposal assist — not read a
feature list. The trial lets a new contractor experience the full product, then
decide. And the "drop to free, never broken" rule means leaving a trial is graceful,
not punishing.

**SEO/positioning:** "free federal contracting tool," "try GovCon market intelligence
free," "BD software trial for government contractors."

**Proof:** Real entitlement, grounded in real payment data — the paid set comes from
Stripe + the access gate, not a guess. Access resolves in one place (`resolveAccess`):
paid → trial → free, and it fails *open* to free so alerts always keep flowing.

---

## Market Research: invalid-NAICS recovery (no more "No matching agencies" dead end)

**What:** When a saved profile holds a bad or half-replaced NAICS code, Market Research
used to auto-run on page load, get zero agencies back, and show a generic "No matching
agencies found for this NAICS" — with no way forward, and an empty Target List behind it.
Now the panel tells you the code is invalid and shows real replacement codes (e.g.
"512110 · Motion Picture and Video Production") so you can fix it in one glance. The
agency search is also debounced and skips half-typed codes, so editing a NAICS no longer
flashes a spurious error.

**Why:** Email-only/beta users often arrive with a profile that was edited mid-onboarding,
leaving a stale code. The market is fine — the *code* was bad — but the old message blamed
the market and hid the fix. Honest, actionable errors beat dead ends, especially at launch
when hundreds of profileless users hit this path.

**SEO:** "no matching agencies," "NAICS code not working," "market research no results,"
"fix federal market research."

**Proof:** Grounded in the real validator — find-agencies' `validateNaicsCode` is the
single source of truth for whether a sector exists, and the suggested codes it returns are
the ones surfaced to the user (not an LLM guess). An admin scrub (`POST
/api/admin/debug-profile`) removes invalid codes from every profile table so the fix sticks.

---

## Keyword-first profiles: capture your words, end onboarding at the Vault

**What:** Onboarding now KEEPS the keywords it extracts from how you describe your
business (it used to show them on the confirm screen, then throw them away — leaving
NAICS-only profiles). Research by keyword in Market Research Sport mode and those
words are saved to your profile too. And onboarding now hands you off to the **Vault**
at the end — enter your UEI and your company identity, NAICS, and certifications
auto-fill from SAM.gov — so you finish with a COMPLETE profile, not a half-built one.

**Why:** Keywords are the strongest search signal — they match the actual contract
text, catching opportunities a NAICS code misses (the "drones live across 70+ codes"
problem). A profile that's NAICS-only quietly under-matches. Ending at the Vault means
new and beta users don't stop at codes and wonder why their alerts feel thin.

**SEO:** "set up government contracting profile," "keyword alerts federal contracts,"
"SAM UEI auto-fill profile," "find opportunities by keyword not just NAICS."

**Proof:** Keywords are a real, live matching signal in the daily-alerts pipeline
(`fetchSamOpportunitiesFromCache` searches them). The Vault auto-fill is grounded in
the SAM.gov Entity API for the user's real UEI — not guessed. Existing keyword-empty
profiles are backfilled from their NAICS (`/api/admin/backfill-keywords`), and new
captures never clobber a user's tuned keywords (additive merge only).

---

## 20. Free alert emails: loss-framed keyword setup + Mindy v1.0 + bootcamp

**What:** Daily/weekly alert emails push incomplete profiles to fix their **free
alert filters** with **fear-of-loss framing** from the market-coverage story (§1, §11):
"One NAICS code ≈ 28% of your market — you're missing the other **72%**." Copy cites
real FY2025 USASpending proof (drones 70+ buying codes, cybersecurity/medical up to
74% hidden). CTAs link to `/alerts/preferences` keyword setup, not a generic dashboard.
Every email also promotes **Mindy v1.0 is now live** (positioning + platform CTA) and
the **June 27 Mindy Day** unveil (§29; renamed from "Bootcamp").

**Why:** Gain framing ("get better matches") converts weaker than loss framing
("you're missing three-quarters of contracts that match your business"). Literature
angle: *"the wrong setup quietly breaks every alert they'll ever get"* (§12). Users
with incomplete profiles see the red miss banner until keywords + NAICS are set.

**SEO/positioning:** "free federal contract alerts," "why one NAICS code misses 72%
of your market," "keyword alerts federal contracts," "Mindy v1.0 government contracting
AI."

**Proof:** Copy in `src/lib/alerts/email-promo.ts` (`ALERT_MARKETING`, `MINDY_V1`,
`ALERT_BOOTCAMP`). Profile gate: `userNeedsMindySetup()` in `profile-setup.ts`. Wired
in `daily-alerts/route.ts` and `weekly-alerts/route.ts`. Admin fixture test:
`GET /api/cron/daily-alerts?password=...&email=...&fixture=true`.

---

## 21. Opportunity detail CTAs: profile setup before Pro upsell

**What:** When a free user expands an opportunity in Daily Alerts or Market Dashboard
(`/app/market-intel`), incomplete profiles see **"Set up your keywords"** (links to
`/app/onboarding`) instead of a generic "Upgrade to Mindy Pro." Complete profiles
see Pro upsells ("Get bid/no-bid analysis," "Unlock Pipeline").

**Why:** Cold visitors and email-only users need a profile before Pro features matter.
Showing a paywall to someone with no keywords is a dead end; onboarding is the right
next step.

**SEO:** "set up federal contracting alerts," "keyword-based SAM.gov matching."

**Proof:** `AlertsPanel.tsx`, `market-intel/page.tsx`, `DashboardPanel.tsx`;
`userNeedsMindySetup()` from `profile-setup.ts`. Cold visitors on setup-request get
signup flow via `isKnownAccount()` — not a fake "check your inbox" message.

---

## 22. SAM attachment real filenames (RFP, amendment — not "Document 1")

**What:** Opportunity attachment links in Market Dashboard, Daily Alerts, and the
legacy dashboard now show **real filenames** (e.g. `RFP_Attachment_3.pdf`) instead of
generic "Document 1 / Document 2." Names resolve lazily via
`GET /api/sam-attachment/metadata?url=` (HEAD + Content-Disposition). Nightly
`sync-sam-opportunities` no longer wipes stored attachment metadata when the list API
omits `resourceLinks`.

**Why:** Contractors need to know which file is the RFP vs. an amendment before they
click. SAM's bare `/download` URLs carry no filename in the path — the UI must fetch
it or read cached metadata from the backfill cron.

**SEO:** "SAM.gov RFP attachments," "federal solicitation documents download."

**Proof:** `src/lib/sam/attachment-metadata.ts`, `SamAttachmentLinks.tsx`,
`GET /api/sam-attachment/metadata`. SAM returns 403 on HEAD; ranged GET
(`bytes=0-0`) reads `Content-Disposition` for the real filename.
`backfill-sam-attachments` cron. DB rows with stale "Document N" names can be refreshed
with `?retry-names=1` on the backfill endpoint.

---

## 23. Recompete SOW match — find the incumbent's scope before it re-posts

**What:** On an expiring contract in Expiring Contracts, click **Find incumbent SOW**.
Mindy searches ~7,600 recovered SOW/PWS documents (from the catalog backfill) and
returns a **likely scope match by semantic similarity** — pre-filtered to the same
agency and NAICS sector, ranked by meaning not keywords.

**Why:** PIIDs (award IDs) never join to solicitation numbers — measured 0% exact match.
The only honest link is semantic: "this expiring IT services contract at Army MEDCOM
probably matches this recovered PWS from a prior Army health IT sol." Confidence
requires both a high score AND a clear gap to the runner-up — a wrong SOW is worse
than none.

**SEO:** "incumbent statement of work recompete," "find predecessor SOW federal contract,"
"recompete capture intelligence."

**Proof:** Corpus grounded in real recovered docs (`has_sow_doc=true`, `sow_text` from
SAM attachments). Match via OpenAI `text-embedding-3-small` + in-app cosine over
agency/NAICS-sliced candidates (~50–300 rows). API: `GET /api/app/recompete-sow`.
UI: `RecompeteSowMatch` in Expiring Contracts — labeled "likely SOW match by semantic
similarity," never "the incumbent's SOW."

**Tuning (June 2026):** Thresholds calibrated to real award-title vs SOW-body scores
(~0.52 confident, ~0.42 possible). Interior/DOI agency filter fixed (comma-safe SAM
`department` patterns). UI shows amber "possible match" cards for review when score is
42–51%; below 42% nothing is shown to avoid wrong links. Corpus: 7,491 embedded SOWs in
`sam_opportunities`.

## 24. Search the BODY of solicitations, not just the titles — across the whole archive

**What:** Mindy's Market Dashboard search now reads the **full text of every notice** —
the title, the SAM description body, AND the extracted SOW/PWS scope document — not just
the title. So a term like **"M7"** buried in a Statement of Work surfaces even when the
title says "Soldier Virtual Trainer" and the NAICS says "ordnance." Plus an
**Active / Inactive / All** toggle to search the full archive (90,000+ closed
solicitations), not just what's biddable today.

**Why:** The #1 reason contractors miss work: the title lies. Federal solicitation titles
rarely match what's actually being bought — the real requirement is in the body and the
scope document. SAM.gov only searches titles + metadata; it can't see inside the notice
body or the attachments. Mindy can. And an active search now **escapes your profile
NAICS** — the whole point of keyword search is to find work *outside* the codes you'd
expect.

**SEO:** "search inside SAM solicitations," "find federal opportunities by keyword not
title," "search SAM.gov full text," "federal contract archive search," "search expired
solicitations recompete."

**Proof:** 4-corpus search (title + SAM description + sow_text + department) over the
local cache. Description bodies captured from SAM's per-notice text endpoint (the SAM
list API returns only a link, never the body — Mindy resolves it). Word-boundary
matching so "M7" matches the token, not "M776." 91,830-notice corpus (active + archive).
Verified: searching scope-document language ("quality assurance surveillance plan")
returns 625 notices whose titles never mention it.

## 25. Look up any contract, company, or UEI from one search bar

**What:** A global lookup bar in the Mindy header. Paste a **contract number** → the full
award detail (ceiling vs obligated, the parent vehicle, period of performance, recipient,
NAICS/PSC, funding account). Type a **company name** or a **UEI** → that contractor's
full profile (5-year federal sales, top agencies, NAICS mix, recent awards). One bar,
any identifier, instant answer.

**Why:** When you already *have* an identifier — a contract number off a press release, a
competitor's name, a UEI from a teaming partner — you shouldn't have to hunt for the
"right section." Every serious intelligence platform (Bloomberg, GovWin) works this way:
type the thing, land on its page. Mindy brings that to federal market data.

**SEO:** "look up federal contract number," "research a government contract by PIID,"
"federal contractor lookup by UEI," "search USASpending contract number," "who won
contract number."

**Proof:** Reuses the USASpending award-detail spine (`/api/app/award-detail`, resolves a
raw PIID server-side) + the 317K-recipient BigQuery contractor profiles. Verified live:
SAIC $2.09B, L3Harris $1.83B, Oracle Health $1.50B contracts resolve by number; Boeing
resolves by both name and UEI. Misses fall back to a USASpending link, never a dead end.

## 26. Mindy reads your past work and writes your keywords (coming)

**What:** When you import your company by UEI, Mindy already pulls your NAICS, PSC, and
identity from SAM. Now it also **reads your past-performance descriptions and writes the
keywords buyers actually use for your work** — then teaches you why they matter: *"Your
NAICS codes say who you are. Keywords say what you sell — and catch work your codes alone
miss."*

**Why:** NAICS codes are who you're *registered* as; they're a blunt instrument that
misses most of your real opportunities (the title/keyword gap). Most contractors have no
idea their alerts are NAICS-only and quietly under-matching. Deriving keywords from what
they've *actually done* — by meaning, not guesswork — closes that gap automatically, the
moment they import their UEI.

**SEO:** "federal contractor keyword research," "find opportunities beyond my NAICS code,"
"government contract keywords from past performance," "SAM UEI profile auto-setup."

**Proof:** Keywords derived semantically (OpenAI `text-embedding-3-small` + cosine,
ranked to the company-meaning vector) from the contractor's own past-performance scope
descriptions + capabilities + NAICS titles. Seeded additively into alert matching (never
clobbers tuned keywords). The keyword gap is the same root cause behind under-matched
profiles documented across Mindy's alert quality work.

## 27. Works everywhere, signs in once — the reliability story

**What:** Mindy works the same on your phone as on your desktop. One sign-in (no
redundant second login screen), a clear account menu you can reach from any device —
sign out, switch accounts, jump to settings — and your data right where you expect it.
Sign in on the homepage and you go straight to your dashboard, not a second sign-in.

**Why:** Federal BD doesn't happen only at a desk. You check a deadline from your phone
between meetings, look up a competitor on the drive, forward an opportunity from the
field. A tool that strands mobile users — no way to sign out, a login that bounces you to
another login — quietly tells people it isn't built for how they actually work. Mindy is.
Trust in a new product is won in these small, boring details as much as in the features.

**SEO:** "federal contracting app mobile," "GovCon tools on phone," "market intelligence
mobile app," "Mindy mobile."

**Proof:** One sign-in surface (the redundant landing-page login was removed). A
bottom-of-sidebar account menu (the Slack/Linear/Vercel convention) reachable on every
device, including mobile drawers. Show-password on the real sign-in. Account actions —
Settings, Switch account, Sign out — consolidated in one expected place that shows who's
logged in. Polished against real mobile-viewport bugs (the menu was cut off behind the
phone browser toolbar — fixed with dynamic-viewport sizing).

## 28. Type a market like "drones" — get the whole map, no NAICS knowledge needed

**What:** The global lookup bar in the Mindy app now accepts plain-English market
terms, not just contract numbers and companies. Type "drones" or "medical supplies"
and Mindy drops you into Market Research in Sport mode and auto-builds the full
market map: total market size, every buying NAICS code, the coverage %, the top PSC
(what's actually bought), and the search keywords to add to your alerts. You never
have to know a single NAICS code.

**Why:** A product like "drones" sprawls across **42 buying NAICS codes** — the one
"obvious" code (336411 Aircraft Mfg) is only **28%** of the market. Search that code
alone and you miss **72% of the money**. NAICS is the wrong starting point for
discovery; the plain-English term is. Mindy auto-derives the ~90%-coverage code set
invisibly, so the user works in their own language and still catches the whole market.

**SEO:** "how to find all NAICS codes for drones", "what NAICS code for medical
supplies federal contracts", "federal market research by keyword", "find government
buyers for a product".

**Proof (live, USASpending FY2025):**
- "drones" → **$242.7M** market, **42 NAICS** codes (Mindy tracks 91% across 9),
  obvious code = 28%, top PSC **1550 Unmanned Aircraft**, 152 buying agencies.
- "medical supplies" → **$25.2M**, **35 NAICS** codes (91% across 7), obvious code =
  25%, top PSC **6515 Medical & Surgical Instruments/Equipment/Supplies**.

## 29. Mindy Day — the live product unveil (renamed from "Bootcamp", June 27)

**What:** A top announcement bar across the Mindy homepage promotes **Mindy Day** — the
free live product unveil (June 27) — and links to the GovCon Giants registration page
(govcongiants.com/mindy-launch). Pinned above the hero. Reframed from "Mindy Bootcamp"
to "Mindy Day" as part of the training→tools brand shift: the event opens cold on a live
demo (Mindy finding a real expiring contract in 30s), features a real customer, and
unveils one new capability — not a how-to class. (See `docs/strategy/MINDY-DAY-JUN27-RUNBOOK.md`.)

**Why:** "Bootcamp" is a *training* word; Mindy is a *tool*. The unveil format — watch
the machine do the work, live — converts a curious visitor faster than a class, and
positions Eric as the GovCon-tech founder, not the trainer. The recording becomes the
proof reel that earns the major-stage keynotes (see `docs/strategy/MINDY-STAGE-STRATEGY.md`).

**SEO:** "win government contracts with AI", "federal contract software demo", "Mindy
Day", "AI for GovCon", "find federal contracts automatically". (Dropped "bootcamp/
training" terms — off-brand for the tools positioning.)

**Proof:** Registration page — "Meet Mindy — The AI BD Analyst for Federal Small
Business | Mindy Day, June 27 | GovCon Giants". Announcement bar copy: "Mindy Day —
watch it find you federal contracts, live."

**NOTE for content team:** the 8,803-lead "bootcamp" attribution tag stays as-is (it's
the real source label, not the event) — only user-facing EVENT copy renamed.

## 30. Agency pages, now backed by the real databases (10 pain points, budget, contacts)

**What:** The public agency intelligence pages (govcongiants.com/data/agencies/[slug])
were rendering thin hand-written content — 5 pain points, 5 priorities, no contacts.
They now pull from the real GovCon Giants databases: **10 pain points + 10 priorities
per agency** (257 agencies covered, up from 35), **real FY2026 budget authority + YoY
trend**, and a **count of subcontracting contacts** per agency (e.g. 599 primes with
sub-plans serve the Navy). Two real pain points show unblurred as proof; the full set
+ the actual contact names/emails are gated to Mindy Pro.

**Why:** The depth IS the product. A page that names a real pain point ("Shipyard
modernization and maintenance backlogs") and quantifies the opportunity ("599
subcontracting contacts") earns trust and a signup far better than 5 blurred bars.
Contacts are surfaced as a count + teaser, never PII — the 125K live gov POCs stay a
paid asset, which is exactly why the upgrade CTA converts.

**SEO:** "[agency] pain points", "sell to [agency]", "[agency] subcontracting
opportunities", "[agency] small business contacts", "how to win [agency] contracts".

**Proof (live):** Navy → 10 pain points, 10 priorities, 599 subcontracting contacts.
Army/Air Force/VA each render their own real pain points (Soldier modernization,
Aircraft sustainment, EHR modernization). Data exported from market-assassin's
agency-pain-points.json (307 agencies), agency-budget-data.json (47), and the 2,768-row
SBLO contractor file — regenerated via `scripts/export-agency-enrichment.js`.

## 31. Forecasts page goes live — real upcoming procurements, BQ-free

**What:** The public forecasts page (govcongiants.com/data/forecasts) used to show
100% fake placeholder rows ("████ Cloud Migration ████"). It now pulls REAL data
from a new public, Supabase-only preview API (zero BigQuery): 7,824 real forecasts
across 15 agencies, with real sample procurements shown as proof — DOT "Recapitalize
10 Roll-on/Roll-off Ships" ($5B), DOL "Medical Provider Network" ($5B). First two
shown unblurred; the full searchable pipeline gated to Mindy Pro.

**Why:** Fake placeholder rows erode trust the moment a visitor recognizes them. Real,
named, dollar-quantified forecasts prove the database is real and worth the upgrade —
and the data refreshes automatically (ISR daily) without a redeploy. Built BQ-free per
the cost constraint: the preview endpoint reads only Supabase, never BigQuery.

**SEO:** "federal contract forecasts", "upcoming government contracts", "acquisition
forecast [agency]", "pre-solicitation opportunities", "DOD forecast".

**Proof (live):** govcongiants.com/data/forecasts shows 7,824 / 15 agencies + real
titles. Endpoint: getmindy.ai/api/forecasts-preview (public, Supabase-only, edge-cached).

## 32. Upgrade modal — turn the "locked feature" click into a sale

**What:** When a free Mindy user clicks a Pro-locked feature in the sidebar (Today's
Intel, Forecasts, Pricing Intel, Proposal Assist, etc.), Mindy now opens a clean
upgrade modal that NAMES the feature they reached for, shows what Pro unlocks, and
sends them straight to checkout — instead of the old silent disabled button that did
nothing. Locked items now look clickable (purple hover), not dead.

**Why:** A free user clicking a paid feature is the single highest-intent upgrade
signal there is — they're literally reaching for the thing they'd pay for. Wasting
that click on an inert button left money on the table. This is the first piece of the
free→paid conversion engine toward the $100K/mo goal: convert intent at the exact
moment it spikes, with a feature-specific pitch and a one-click $149 checkout
(attribution-tracked).

**SEO:** n/a (in-app conversion surface, members only).

**Proof:** Live in the /app sidebar. CTA routes to /checkout/mindy-pro-monthly (307 →
Stripe, attribution captured). Feature-named pitches for all 12 Pro-locked panels.

## 33. Partner referral links — tagged signups for channel partners (NCMBC)

**What:** Dedicated partner landing page and referral code so every signup from a
channel partner (starting with NCMBC) is tagged in `user_notification_settings`
(`invitation_source` / `trial_source` = `partner_ncmbc`). Referred contractors get a
30-day Mindy Pro trial. Share link: getmindy.ai/ncmbc or code NCMBC on any signup URL.

**Why:** You can't manage, reward, or build a case study from referrals you can't
attribute. Tagged cohorts become APEX Q3 proof — signup count, NAICS fill rate, trial
activation. Clean partner offer: extended Pro trial for their base + free training
webinar for NCMBC (no improvised rev-share on live calls).

**SEO:** "NCMBC federal contracting", "minority business federal opportunities",
partner-branded landing only — not a broad SEO page.

**Proof:** Landing at getmindy.ai/ncmbc. Admin cohort:
`/api/admin/partner-referrals?password=...&code=NCMBC`. Trial tagged via
`trial_source=partner_ncmbc` on `user_notification_settings`. In-app Pro unlocks via
`trial_ends_at` + `resolveAccess()` in `/api/access/check` (30 days, not permanent KV).

## 34. 30% recurring affiliate — partner compensation on Mindy Pro revenue

**What:** Partners and influencers (starting with NCMBC at 30%) earn recurring
commission on Mindy Pro checkout and subscription renewals. Attribution flows from
`?ref=CODE` / `getmindy.ai/ncmbc` cookie through `/checkout` into Stripe payments;
commissions ledger in KV; payout totals on Launch Command Center.

**Why:** Launch Strategy T2–T4 calls for 20–30% recurring affiliate — you can't
compensate creators long-term without tying payouts to attributed revenue. NCMBC
gets the same 30% model as future Kash/Usama/Muneeba influencer codes.

**SEO:** n/a (internal ops + partner-facing links).

**Proof:** Default `DEFAULT_AFFILIATE_PERCENT = 30` in `partner-referrals.ts`.
Per $149/mo Pro sub: affiliate $44.70, you keep $104.30. Command Center Partner
& Affiliate Programs panel + `/api/admin/partner-referrals`.

## 35. MDEAT partner affiliate — Miami-Dade Economic Advocacy Trust

**What:** Second channel partner program alongside NCMBC: dedicated landing at
`getmindy.ai/mdeat`, code `MDEAT`, 30-day Pro trial for referred Miami-Dade
contractors, 30% recurring affiliate on attributed Pro revenue.

**Why:** MDEAT supports Black-owned and minority enterprises in Miami-Dade County;
tagged referrals let us measure cohort outcomes and compensate the trust on
conversions from their contractor base.

**SEO:** Partner-branded landing only — not a broad SEO page.

**Proof:** Registry entry `partner_mdeat` in `partner-referrals.ts`. Landing:
getmindy.ai/mdeat. Cohort: `/api/admin/partner-referrals?password=...&code=MDEAT`.
Partner trial Pro unlocks via `trial_ends_at` + `resolveAccess()` in `/api/access/check`
(30 days, expires to free — not permanent KV).

## 36. Magic-link sign-in — one-click access without password setup loops

**What:** Primary sign-in on getmindy.ai/app is now Canva-style: enter email →
receive a secure magic link → click to open Mindy. Password sign-in remains as a
secondary option. Setup-account and forgot-password routes send the same magic link
(not separate setup/reset flows).

**Why:** Advocate onboarding (e.g. NCMBC) exposed a dead-end loop for less technical
users — expired setup/reset links, three competing paths, and wrong-password errors
routing to "set up account." One email → one link → in the app removes that friction.

**SEO:** n/a (authenticated app surface).

**Proof:** `POST /api/auth/mindy-magic-link/request` uses Supabase `generateLink`
type `magiclink` with redirect to getmindy.ai/app. Shared lib:
`src/lib/mindy/magic-link-signin.ts`. Sue Kranes cohort uses the same path as NCMBC
referrals.


**What:** A 4-email nurture sequence for free Mindy users on days 1/3/7/14 after
signup. Each email teaches ONE real GovCon lesson — the 72%-hidden NAICS coverage
trap, the $430B of expiring contracts, why opportunity titles lie (body search), and
the bid/no-bid discipline that separates winners — with homework. Mindy Pro shows up
only as the quiet enabler in the P.S. ("doing this by hand takes hours; Mindy does it
in seconds").

**Why:** The in-app upgrade modal only catches free users who are already in the app.
The drip reaches the thousands who aren't logging in daily — especially the bootcamp
leads. Value-first (not feature-tour) is how GovCon Giants email converts: lead with a
lesson, earn the click, let the product be the payoff. It's the volume engine for the
free→paid funnel toward $100K.

**SEO:** n/a (lifecycle email).

**Proof:** Live cron (dispatcher `upgrade-drip`, daily 15:00 UTC). 9,164 free users in
the pipeline; deduped per (email,emailType); respects the global daily cap. Drip-send
count surfaces on the command center's $100K goal panel.

## 37. Sport keyword search — full market coverage, not the same 96 agencies

**What:** In Market Research Sport mode, typing a keyword (e.g. "tires", "drones")
now drives agency results from the **full ~90% coverage NAICS set** derived from
real USASpending award data — not just the top 8 suggest-code chips. Agency rows
rank by sub-agency total spend (matching FPDS leaderboards), and DoD parent filters
include all service branches.

**Why:** Pinning suggest chips into the form made every keyword return the same
~96 agencies — the market lesson was right but the buyer list wasn't keyword-specific.
Contractors need the agencies that actually buy *their* product, ranked by real spend.

**SEO:** *federal market research by keyword, NAICS coverage government contracting,
who buys [product] federal*

**Proof:** `/api/app/target-market-research` — `keywordCoverage()` from USASpending
`spending_by_category`; Sport mode passes `keyword` from `MarketResearchPanel` →
`AgencyTable`. Example: "drones" = 70+ buying NAICS codes, top obvious code = 28%
of $245M FY2025 market (see Sport Mode proof point §1).

## 38. Keyword-first agency discovery — union keyword awards + 90% NAICS coverage

**What:** Market Research now discovers agencies in two passes merged together:
(1) **keyword-filtered** USAspending award samples using the user's term plus
data-derived signals (top PSC product name, NAICS title keywords), and (2) the
existing **90% NAICS coverage** set for set-aside/eligibility. Auto mode also
feeds saved profile keywords into the union. Top Total $ rankings use keyword-
filtered sub-agency totals when a Sport keyword is present.

**Why:** NAICS alone misses how agencies actually title contracts; keywords alone
miss set-aside eligibility. Unioning both gives keyword-specific buyer lists
("cybersecurity" ≠ "demolition") while keeping the 90% market definition honest.

**SEO:** *find federal buyers by keyword, government contracting agency research,
who buys cybersecurity federal*

**Proof:** `/api/usaspending/find-agencies` accepts `searchKeywords[]` and unions
keyword `spending_by_award` passes with NAICS sampling; `/api/app/target-market-research`
builds terms via `buildSearchKeywords()` from `keywordCoverage()` + profile keywords.
USASpending `spending_by_category` keyword filter for `metric_top_total` when Sport
keyword present.

## 39. Market Map chart ↔ agency table alignment (Sport keyword)

**What:** Spending-by-Agency chart and the agency table now share the same TMR row
set and `metric_top_total` spend field. Sport keyword builds start TMR in parallel
with generate-all (no more stale 7-row profile buyers in the chart while DOE loads
in the table).

**Why:** Users saw Army commands in the chart and DOE in the table for the same
keyword search — two different data pipelines. One market, one source of truth.

**SEO:** n/a (UX/data accuracy).

**Proof:** `MarketResearchPanel` — `sportBuildActive` parallel TMR fetch; chart uses
`tmrRows[].metric_top_total`; Sport mode blocks legacy `governmentBuyers` fallback.
Verified: `excel` keyword TMR returns 141 agencies with DOE-scale totals via
`/api/app/target-market-research`.

## 40. Keyword spend rankings grounded in USAspending (no NAICS sample inflation)

**What:** Sport keyword searches now rank agencies using **keyword-filtered**
`spending_by_category` totals only — not inflated per-office NAICS sample dollars.
Set-Aside $ lens uses the same grounded totals. Chart rolls up one bar per agency.

**Why:** "excel" showed DOE $2B / NASA $6B on Set-Aside while real USAspending
keyword data has HHS #1, DoD #2 (~$380M), DOE ~$20M. Broad 90%-NAICS sampling
was bleeding into sort metrics.

**Proof:** USASpending `spending_by_category` + `keywords:["excel"]` — Department
level: HHS $520M, DoD $380M, DOE $20M (Jun 2026). TMR `keywordGrounded` flag
blocks sample fallback on `metric_top_total` / `metric_top_spending`.

---

## PSC/Keyword-First Agency Rankings (June 2026)

**What:** Market Research Sport mode now ranks agencies by **what was bought**
(keyword + optional top PSC), not vendor NAICS. `buildMarketFilter()` is the
single source of truth for discovery, `metric_top_total`, FPDS leaderboards, and
the coverage banner teaching moment.

**Why:** NAICS classifies who the **seller** is — too broad and incomplete for
"who buys drones." PSC classifies the **product**; keywords match award titles.
Ranking by NAICS put DOE/NASA at the top for "excel"; keyword ranking correctly
surfaces HHS #1, DoD #2.

**SEO:** federal procurement PSC codes, keyword agency rankings, NAICS vs PSC
government contracting, who buys [keyword] federal contracts

**Proof:** USASpending `spending_by_category` FY24–today: `excel` keyword → HHS
$516M, DoD $377M; `demolition` → keyword+PSC P500 → DoD $1.7B, DOE $1.1B;
`drones` → keyword mode (PSC 1550 too generic at 40% threshold) → DoD $267M;
`cybersecurity` → keyword → DoD $2.6B. `buildMarketFilter()` adds PSC only when
`topPscPct >= 40%` and PSC name is product-specific (demolition P500), not
generic services (R425 engineering support). PSC tightening also requires a
literal keyword↔PSC name match so related categories (1550 Unmanned Aircraft
for "drones") do not over-restrict rankings.

---

## Company vs Market Lookup Disambiguation (June 2026)

**What:** Global search bar no longer auto-routes single words like "Excel" to
Market Research. Ambiguous queries show a picker: product vendor (Microsoft for
Excel), matching contractors from BigQuery (317K), or federal market keyword search.

**Why:** "Excel" as a market keyword hits healthcare managed-care awards — users
typing a company or product name got the wrong experience.

**SEO:** federal contractor lookup, company search govcon, Excel Microsoft federal contracts

**Proof:** `/api/contractors/search-bq?search=Excel` returns EXCELLA LLC ($275M),
EXCEL GARMENT ($257M); `search=Microsoft` returns MICROSOFT CORPORATION ($4.7B).
`PRODUCT_VENDOR_HINTS` maps excel→Microsoft for product-name queries.

---

## 33. Upgrade clickers call list + Slack push (June 2026)

**What:** Command Center now surfaces free users who clicked **Go Pro** in the in-app
upgrade modal (hot) or opened the modal only (warm). Each row shows email, feature
they tried to unlock, click count, profile status, and a recommended call script.
One-click CSV export and Slack push to `#sales-mindy` for same-day sales follow-up.

**Why:** A Go Pro click is the highest-intent free→paid signal in the product — hotter
than email opens or profile nudges. Sales was flying blind because events lived in
`user_engagement` while the dashboard queried a non-existent `app_events` table.

**SEO:** N/A (internal ops / conversion tooling)

**Proof:** Events from `user_engagement` where `event_type=link_click`,
`event_source=sidebar`, `metadata.action` = `upgrade_modal_cta_click` or
`upgrade_modal_shown`. API: `/api/admin/upgrade-intent`. Slack:
`/api/admin/push-upgrade-intent-slack` → channel `C08DMRLNCCF`.

---

## 34. Activation Candidate segment definition (June 2026)

**What:** Tightened Activation Candidate to **incomplete profile only** (still on default
NAICS). Users with custom NAICS + briefings now route to Audience Only or MI Pro Upgrade
instead of a 148-person false-positive activation list.

**Why:** Case-sensitive signal-string matching misclassified 121 briefing recipients
as "activation." Annelle/Sikander need a precise setup-nudge list, not everyone with
briefings.

**SEO:** N/A (internal segmentation)

**Proof:** `src/lib/mindy/customer-segments.ts` — `determineSegment()` uses real flags
(`profileComplete`, `hasEngagement`, `hasPurchase`). Activation count drops from ~148 to
paid+incomplete-profile only (~4).

---

## 35. Alert CTA preferences quick-setup (June 2026)

**What:** Email CTA landers (`/alerts/preferences` with token or `utm_campaign=daily_alert`)
see a focused **Fix My Alert Filters** flow: red 72% banner, keywords first, one-click save.
`userNeedsMindySetup()` no longer blocks on business description — keywords + non-default
NAICS only. Server auto-derives description from keywords when the textarea is skipped.

**Why:** 22 CTA clicks in 2 days, 0 profile saves — clickers had keywords/NAICS but bounced
on hidden description field. Gate now matches email promise ("add keywords").

**SEO:** N/A (conversion / alert onboarding)

**Proof:** `user_engagement` Jun 12–13: 8 unique `alert_keyword_setup` clickers, 1 partial
keyword save (`[email removed]`). Gate change clears users like
`[email removed]` (15 keywords, no description) from repeat red-banner CTAs.


---

## 36. Proposal Assist drafts from the notice body (Sources Sought fix, June 2026)

**What:** "Draft my response" in Proposal Assist now works for Sources Sought / RFI
pursuits that have **no downloadable attachments**. When a SAM notice ships its
requirement in the notice BODY (not a PDF), Mindy now loads that body text
(`sam_opportunities.sow_text` / `description`, resolving the noticedesc link when
needed) as the source so the one-click draft always has something to work from.

**Why:** A Sources Sought notice usually has no attached files — the requirement is
the notice text itself. Previously the "Draft my response" card appeared (template
mode) but the button did **nothing** on click, because the draft handler required an
uploaded/attached document. Now the body text auto-loads, and if it genuinely can't,
the button gives an honest message ("paste or upload the notice") instead of dead-
clicking.

**SEO:** N/A (in-app drafting reliability)

**Proof:** `src/app/api/app/proposal/pursuit-docs/route.ts` — notice-body fallback
synthesizes a document from `sam_opportunities` when no attachment has extractable
text. Verified body text exists for live notices (e.g. notice `ba697ef3…`, 11,247
chars). Client (`ProposalsPanel.tsx`) surfaces draft errors in the hero card and no
longer returns silently on missing source.

---

## 37. Coach operating model realignment (June 2026)

**What:** Coaches (Ryan, Zach, Randie, Tavin) now own **partner BD + signal capture**
in the Command Center — APEX/SBDC/Chamber outreach, proof stories, enterprise referrals.
Profile nudges and activation rescue stay with **Annelle / Sikander** (customer validation).
New `internal_coach_activity` table + `/api/admin/coach-activity` + Coach Signal Loop UI
on the launch command center.

**Why:** The old model assigned Tavin to profile-completion nudges — same work as
customer validation, at $22–34/hr effective rate on weekly FHC trainings. Per
`COACH-ENTERPRISE-BD-PLAN`, coaches should drive org partnerships → bulk free-alert
signups → paid conversion, not duplicate activation queues.

**SEO:** N/A (internal ops)

**Proof:** `mi-growth-brief` profileNudge owner corrected from Tavin → Annelle/Sikander.
Coach queue types: `partner_bd`, `proof_story`, `white_glove_referral` per PRD §6.3.
Weekly target: 20 outreach calls/coach (`COACH_WEEKLY_TARGETS` in `coach-operating-model.ts`).

---

## 38. My Clients workspace switcher UX (June 2026)

**What:** Clicking a client in **My Clients** switches the whole app to their workspace.
A green **Working as client** banner shows their seeded profile (NAICS/keywords) with
one-click jumps to **Pipeline**, **Target agencies**, and **Market research**.
New clients auto-switch after add. Target-list API scopes by `workspace_id` in coach mode.

**Why:** Users added "Drone Monster" but had no visible path to the client's profile,
agencies, or pipeline — the switch was invisible.

**SEO:** N/A (in-app coach/consultant mode)

**Proof:** `ClientWorkspaceBanner.tsx` + enriched `/api/app/coach` client profile stats.
`target-list` GET/POST uses `resolveActiveWorkspace` + `clientNotificationEmail`.

---

## 39. My Clients tier gating — Teams+ only (June 2026)

**What:** **My Clients** (Coach mode) is gated to **Mindy Teams** ($499/mo) and **Enterprise**.
Solopreneur ($149/mo) manages one business only. Sidebar shows lock + Teams upgrade modal;
`/api/app/coach` blocks new org auto-provision on Pro. Staff and existing org members
(e.g. solo consultants who already added clients) are grandfathered with a 10-client cap.

**Why:** Public tier ladder (PRD-public-tier-naming): Teams = Solopreneur + multi-user +
multi-client. Prevents Pro self-serve from undercutting the Teams SKU.

**SEO:** Position on pricing page — "Consultants & agencies: Teams includes My Clients
(up to 10 client workspaces per seat)."

**Proof:** `src/lib/mindy/coach-access.ts` + `docs/PRD-my-clients-access-pricing.md`.
`/api/access/check` returns `coachMode.allowed`. Teams tier from `MI-SAAS-PRICING-STRATEGY.md`
($499/mo, 5 seats).


---

## Proposal Assist: Real Contracting-Officer POC + Deterministic Anti-Fabrication Guard (June 13, 2026)

**What:** When Proposal Assist drafts a Sources Sought / RFI / LOI response, the
Point of Contact section now addresses the **real government contracting officer
by name** — "Submitted to Righthero Phillips, righthero.phillips@ssp.navy.mil" —
pulled straight from the SAM notice, not invented. Backing it: a deterministic
**fact-guard** that scans every generated draft for numbers, dollars, percentages,
emails, phones, and contract references, and neutralizes any that don't trace back
to the bidder's vault or the source notice — so a hallucinated "95% satisfaction"
or fake POC can never reach the user as if it were real.

**Why:** Our offline eval (drafting against real SAM notices + a real vault) showed
the Point of Contact section scoring worst — generic and unanchored — because the
draft never saw the government's actual POC. SAM stores it structured
(`raw_data.pointOfContact`), but it rarely appears in the notice body text the model
read. Surfacing it lifts the section and, more importantly, lets a response be
correctly addressed to the person who will read it.

**SEO:** federal proposal point of contact, who to address a sources sought response
to, contracting officer SAM.gov, AI proposal writing no hallucination, RFI response
contact block.

**Proof:** `src/lib/proposal/notice-poc.ts` (POC extraction) +
`src/lib/proposal/fact-guard.ts` (deterministic grounding check, shared with the
offline scorer `scripts/proposal-eval/score.ts`). Live eval, 4 Sources Sought / RFI
cases: every POC section addressed the real CO (Righthero Phillips / Mariah Gambino /
Miranda V. Smith / Chris Ryssa Nix), **0 fabrications**, worst-case score 65→75.

---

## Proposal Assist: Evidence-Aware LOI / Why-Us Sections (June 13, 2026)

**What:** The "Why Us" and "Letter of Intent Opening" sections of a Sources Sought /
RFI response now (1) actually load the bidder's real past-performance contracts so
they can cite them, and (2) recognize unfilled template rows ("[Contract Title]",
"📝 Fill in...") as NOT real evidence — so Mindy never tries to pass a blank
placeholder off as a credential. When the vault has no real proof for a claim, the
draft honestly brackets it ("[relevant contract — title, agency, value]") for the
user to complete instead of writing hollow "proven track record" prose.

**Why:** Our offline eval flagged these two sections as the lowest-scoring — generic,
unanchored. Two root causes: the Why-Us / LOI sections never even loaded the bidder's
contracts (only capabilities), and a vault seeded with onboarding template stubs
*looked* populated while being empty (the 94-char-stub trap). The result was confident
but unbacked language. Now the sections cite real contracts when present and fail
honestly when not — which is the whole point of an ASSIST tool.

**SEO:** federal proposal past performance section, how to write a sources sought
response, letter of intent capability statement, AI proposal no fabrication, what to
put in a Why Us section government RFP.

**Proof:** `src/lib/proposal/loaders.ts` — `needsPastPerf` now includes the
differentiators (Why Us) + company_overview (LOI Opening) sections;
`isStubValue`/`isStubRow`/`filterRealRows` strip placeholder rows;
`formatEvidenceGapsForPrompt` emits a "bracket, don't bluff" instruction. Verified:
the eval vault's 6 past-performance rows are all template stubs → correctly counted as
0 real records, filtered from the prompt, and the bracket instruction fires.

---

## Proposal Assist: Copy-Paste-Ready LOI Template (June 13, 2026)

**What:** The Letter of Intent / Sources Sought response now renders as a DETERMINISTIC
copy-paste replica of the proven GovCon Giants LOI format — letterhead, the
"(a)(b)(c)(d)" intent block, Responsible Office / Contact Person, and a RELEVANT
EXPERIENCE appendix with each reference project in the exact labeled layout
(Role / Scope of Work / Contract Value / Point of Contact / General Contractor /
Telephone / Timeliness). Real bidder + notice data fills automatically (CO name from
the SAM notice, company identity + real past performance from the vault); everything
unknown becomes a clearly-labeled [placeholder] the user pastes over and submits.

**Why:** Formatting — not prose — is what contractors can't do. Before AI, the GovCon
Giants playbook was: copy the proven LOI template, swap your name / past performance /
reference projects against the solicitation, submit. We measured this directly: an
LLM-judged "persuasion" score held flat at 78/100 whether or not the prose improved,
because persuasion was never the gap. The gap is the FORMAT and knowing what goes
where. A deterministic template (no LLM in the render) guarantees exact format fidelity
and puts the fill-in slots in the right places — driven toward compliance, not clever
wording.

**SEO:** federal letter of intent template, sources sought response format, how to
write an LOI for a government solicitation, 8(a) capability response template, proposal
formatting copy paste.

**Proof:** `src/lib/proposal/loi-template.ts` (`assembleLoiTemplate`) renders the format
transcribed from a real winning LOI (Tavares LLC, USCG New London #70Z0G118SPFA02700).
Verified against a real client vault: fills real CO (Joyce M. Overton), solicitation #,
8(a) cert, $15M bonding, and reference projects ($5.3M South Street Landing abatement
with its real POC) — bracketing only what the vault genuinely lacks. Supporting fixes
in the same change: vault loader now selects office / reference contacts (were invisible
to every consumer); currency renders as "$15,000,000" not raw integers; the fact-guard
accepts abbreviated currency ("$15 million") so real values stop being neutralized; and
the drafting prompt now handles an out-of-scope bid as an HONEST STRETCH (lead with real
transferable past performance, bracket the gap) instead of inventing a credential.

---

## Proposal Corpus: Surfacing the Real QCP / Safety / CMP Examples (June 13, 2026)

**What:** Mindy's proposal corpus now correctly classifies the format-critical
sub-documents of a federal technical proposal — Quality Control Plan (QCP), Site
Safety / Accident Prevention Plan (APP), and Contract Management Plan (CMP) — as a
dedicated `proposal_subdoc` type, plus the Volume IV solicitation/contract forms as
`contract_forms`. These real winning examples were previously buried as "misc" and
were invisible to the AI when drafting a Technical volume; they are now retrieved
as style references so a generated section mirrors the proven format.

**Why:** Formatting a full IDIQ/MACC technical volume — knowing it splits into
Bonding / Safety / QCP / CMP per the solicitation's evaluation subfactors, and what
each of those documents looks like — is exactly what small contractors can't do.
The proven examples already lived in the GovCon Giants vault; they just weren't
findable. Fixing the classification turns a dormant corpus into a usable one.

**SEO:** federal quality control plan template, construction QCP example, accident
prevention plan government contract, MACC technical volume format, IDIQ proposal
structure.

**Proof:** `scripts/ingest-mindy-rag.js` (classifyDocType) + `scripts/reclassify-
proposal-docs.ts` reclassified 14 docs (306 `proposal_subdoc` chunks: real QCP,
Miami Wiipica Safety Plan, Poff VBA Accident Prevention Plan, CMPv2/v3; 100
`contract_forms` chunks). `template-corpus.ts` now lists `proposal_subdoc` in the
doc types retrieved for Technical/Management sections. First step of the deterministic
IDIQ/MACC proposal-template build.

---

## Proposal Assist: Full 4-Volume IDIQ/MACC Proposal Skeleton (June 13, 2026)

**What:** Mindy now generates the complete structure of a federal IDIQ / MACC
construction proposal as a downloadable Word document — Volume I (Technical, broken
into the Bonding / Safety / QCP / CMP subfactors with their full numbered
sub-structure), Volume II (Past Performance), Volume III (Pricing), and Volume IV
(Solicitation, Offer & Award / SF1442 / reps & certs). The skeleton is driven by
the solicitation's own compliance matrix, pre-filled from the user's vault where we
have real facts, and everywhere else carries an instructive labeled placeholder
telling the user exactly what to write there.

**Why:** Formatting a full multi-volume proposal — knowing it splits into volumes,
that Volume I follows the RFP's evaluation subfactors, what a QCP or Accident
Prevention Plan contains — is the single hardest thing for a small contractor, and
exactly what the GovCon Giants database always provided: the proven format to copy,
swap your specifics into, and submit. This brings that to a one-click export, with
the structure derived from THIS solicitation rather than a generic template.

**SEO:** IDIQ proposal template, MACC proposal format, 4-volume government proposal,
how to structure a federal construction proposal, technical volume subfactors
template, SF1442 reps and certs.

**Proof:** `src/lib/proposal/proposal-package.ts` (`assembleProposalPackage`)
assembles the four volumes from the compliance matrix + vault, reusing the Volume I
technical template (`volume1-technical.ts`) and the LOI reference-project block for
Volume II. Wired into `/api/app/proposal/export` as packageType `idiq_proposal`,
rendered to .docx with per-volume page breaks. Verified: a real 4-volume Word
document packs with the real bonding value ($15,000,000) filled and every subfactor
present. Completes the deterministic IDIQ/MACC build (corpus → structure → Volume I
→ full package).

---

## Mindy Founders Lifetime — $4,997 (June 13, 2026)

**What:** Replaced the fragmented Ultimate Giant Bundle + $2,997 lifetime plan with a
1-1-1-aligned lifetime ladder: **Bootcamp Lifetime $1,497** (time-boxed) and **Founders
Lifetime $4,997** (100 seats). Same product — full Mindy Pro forever (`briefings_lifetime`).
Sales page at `/lifetime`, checkout via `/checkout/founders-lifetime` and
`/checkout/bootcamp-lifetime` with purchase attribution.

**Why:** Ultimate Giant Bundle violated 1-1-1 (sold dead legacy tools as a bundle). Course
lifetime historically sold at $4,997 — proven WTP. $2,997 undervalued Mindy vs ongoing AI
costs and break-even (~20 months). Founders cap preserves scarcity and SaaS narrative.

**SEO:** Mindy lifetime access, federal contracting software lifetime, GovCon AI lifetime
deal, founders lifetime Mindy.

**Proof:** `src/lib/mindy/lifetime-pricing.ts` (FOUNDERS_LIFETIME_PRICE=4997,
BOOTCAMP_LIFETIME_PRICE=1497, cap=100). Stripe webhook grants `briefings_lifetime` on
$1,497/$4,997 amounts + lifetime description match. Bootcamp email uses
`getmindy.ai/checkout/bootcamp-lifetime` (not shop Ultimate URL). Pending: Eric creates
$4,997 Stripe payment link (plink live Jun 13 — `buy.stripe.com/28E00k6IC5V0fRH5WMfnO0G`,
metadata `tier=briefings_lifetime`).

---

## Proposal Assist: Pre-Submission Compliance Scanner — "Will This Get Thrown Out?" (June 13, 2026)

**What:** A one-click check that scans your drafted proposal against the
solicitation and flags the mistakes that get a proposal DISQUALIFIED before you
submit — a missing required plan (QCP / safety) the RFP demanded, a page-limit
overrun, an evaluation factor your response never addresses, and reminders on the
real killers: submission deadline, submission method/portal, set-aside eligibility,
and active SAM registration. Findings are ranked DQ → warning → note.

**Why:** Most proposals don't lose on writing quality — they lose on a compliance
mistake. We analyzed hundreds of real solicitations in our database to rank what
actually disqualifies offers (deadline 44%, wrong submission method 36%, set-aside
eligibility 26%, missing reps/certs/SAM 20%) and built the scanner to catch exactly
those, BEFORE submission. It works on any response — one Mindy drafted or one you
wrote yourself.

**SEO:** federal proposal compliance check, why proposals get rejected, RFP
disqualification reasons, pre-submission proposal review, government proposal
compliance matrix checker.

**Proof:** `src/lib/proposal/compliance-scanner.ts` (deterministic checks) +
`POST /api/app/proposal/scan`. Grounded in `docs/RFP-FORMAT-ANALYSIS.md` (488 real
RFPs). Reuses the compliance-extraction engine's structured requirements (deadlines,
page limits, required plans) rather than guessing. Verified: a weak draft missing a
required Safety Plan and bidding a set-aside it doesn't hold is correctly flagged as
"at risk" with the specific DQ reasons.

## 36. DoD Critical Tech Area filters — NAPEX wedge (June 2026)

**What:** Multi-select filter for all 14 DoD Critical Technology Areas on Source Feed
(`/app` → Source Feed). Rules-based tagging (NAICS anchors + keyword phrases) on cached
`sam_opportunities`; filter via `?cta=trusted_ai,microelectronics` on `/api/app/opportunities`.
Per-card CTA badges with confidence styling (high/medium/low).

**Why:** DoD's 35% CTA mandate is the #1 reporting pain for APEX center directors. No
competitor at NAPEX 2026 ships a CTA-aligned SAM filter — booth demo hook.

**SEO:** n/a (counselor/enterprise feature, not public SEO page).

**Proof:** 14 rows in `cta_codes` (`supabase/migrations/20260613_cta_filters.sql`).
Tagger: `src/lib/cta/tagger.ts` + `/api/cron/tag-cta`. QA:
`/api/admin/cta-tagging?password=...`. UI: `AlertsPanel.tsx` collapsed CTA chip section.

---

## Proposal Assist: Spectrum-Aware RFP Response Template (June 13, 2026)

**What:** A one-click RFP response skeleton sized to THIS solicitation. Mindy
detects the RFP's weight: a focused single-document commercial response by default
(cover/offer → technical approach to the SOW → past performance if asked → price/
quote → compliance confirmations), or the full Section L/M volume structure when the
RFP actually carries it. Pre-filled from your vault; instructive placeholders for the
rest; tells you which shape it chose and why.

**Why:** We analyzed 488 real solicitations and found only ~1% are full UCF (Section
L AND M) — the vast majority are commercial / simplified buys that should NOT be
answered with a heavy multi-volume proposal. So the template doesn't over-build: it
matches the response to what the solicitation actually is. This is the "in-between"
between the LOI (simplest) and the IDIQ/MACC 4-volume package (hardest).

**SEO:** RFP response template, commercial proposal format, FAR 12 quote response,
single-award proposal structure, how to respond to a government RFP.

**Proof:** `src/lib/proposal/rfp-response.ts` (`assembleRfpResponse`, spectrum
detection + light/UCF rendering, reusing buildProposalStructure for the heavy case
and the LOI reference block for past performance). Wired into `/api/app/proposal/
export` as packageType `rfp_response`. Grounded in `docs/RFP-FORMAT-ANALYSIS.md`.
Verified: a commercial buy renders the light 4-section response with real past
performance; an L/M RFP escalates to the volume structure.

---

## Content Reaper: KV Login Profile Restore (June 13, 2026)

**What:** Content Reaper (LinkedIn post generator) now restores your saved company
profile, NAICS, and content library after KV email login — even without a Supabase
browser session (the fix that stopped the auth redirect loop).

**Why:** The flash-loop fix switched to KV-only auth (`gcg_access_email`), which
cleared Supabase sessions. Profile load still read `SupabaseAuth.profile` from a
session token that no longer exists — so returning users saw an empty form.

**SEO:** Content Reaper login, GovCon LinkedIn content generator, restore saved profile.

**Proof:** `GET/POST /api/content-generator/profile?email=` loads and saves
`user_profiles` by email after KV access check. `loadCompanyProfile()` calls
`loadUserProfile()` on boot. Library saves use `POST /api/content-generator/library`
when no session. Verified against `user_profiles` rows keyed by purchaser email.

---

---

## Proposal Assist: Drafts Now Write to the Compliance Matrix (June 14, 2026)

**What:** When Mindy drafts a proposal section, it now knows exactly which
solicitation requirements that section has to satisfy. The compliance matrix feeds
each section its own "shalls" — the Technical section gets the technical
requirements, Past Performance gets the past-performance asks, and cross-cutting
rules (deadlines, evaluation factors) reach the sections that need them. The draft
is instructed to make each requirement traceable, critical ones first.

**Why:** Previously the draft and the compliance matrix were two islands — Mindy
wrote sections without knowing what the RFP actually demanded, so the burden of
checking coverage fell entirely on the user (or the post-draft scanner). Wiring the
matrix INTO the drafting means the response is built to cover the requirements from
the start, not patched afterward.

**SEO:** compliance-driven proposal drafting, RFP requirement coverage, government
proposal shall statements, requirements traceability proposal, write to Section M.

**Proof:** `src/lib/proposal/v2.ts` (`formatSectionRequirements` + `alignMatrix`
per-section bucketing, category labels normalized) threaded through
`generateV2Draft` / `generateAllSections` and the `/draft` + `/draft-all` routes;
the panel sends the matrix with every draft request. Verified: the Technical section
receives the technical + cross-cutting requirements, Past Performance receives the PP
requirements. Closes Gap D in docs/PROPOSAL-UX-MAP.md.

## Proposal Assist: Team Check-Off on the Compliance Matrix (June 14, 2026)

**What:** The compliance matrix is now a real shared worklist. Assign each
requirement to a teammate (the assignee field suggests your actual workspace
members), mark progress (open / in progress / done / N/A), filter to "My items" to
see just your assignments, and watch a live progress roll-up — % complete, a
completion bar, and a nudge when requirements are still unassigned so nothing falls
through the cracks.

**Why:** A proposal is a team sport — the compliance matrix is where the work gets
divided and tracked. Building on the persistence we just shipped (owner/status now
save and are workspace-shared), this turns the matrix from a static list into the
team's coordination surface: who owns what, what's done, what's still open.

**SEO:** proposal team collaboration software, compliance matrix assignments,
RFP requirement owner tracking, government proposal task management, who is
responsible for each requirement.

**Proof:** `src/components/app/panels/ProposalsPanel.tsx` — assignee datalist from
`GET /api/app/workspace` members, "My items" filter, and a progress roll-up
(done/in-progress/open, % complete, unassigned count). Persists via the
compliance-state route shipped with the persistent matrix. Build + roll-up math
verified. Second of the proposal-UX fixes in docs/PROPOSAL-UX-MAP.md.

## Proposal Assist: Persistent, Team-Shared Compliance Matrix (June 14, 2026)

**What:** The compliance matrix now SAVES. It used to live only in the browser —
re-running and resetting on every reload, with per-requirement owner/status edits
saved nowhere. Now the matrix persists to the pursuit: it loads automatically when
you reopen, your assignments and progress (who owns each requirement, open / in
progress / done) survive reload, and teammates on the same workspace pursuit see the
same shared state. Re-extracting the matrix is non-destructive — it preserves the
ownership and check-off the team already did.

**Why:** The compliance matrix is the collaborative heart of a proposal — the list
of every "shall / must" the team has to cover and divide up. Having it evaporate on
reload (and be invisible to teammates) was the biggest gap in the proposal workflow.
This makes it a real shared worklist.

**SEO:** proposal compliance matrix software, shared compliance matrix, government
proposal team collaboration, RFP requirement tracking, who owns which requirement.

**Proof:** `supabase/migrations/20260614_pursuit_compliance.sql` (one row per
requirement, pursuit-scoped, workspace-shared) + `/api/app/proposal/compliance-state`
(GET load / POST save-preserving-owner-status / PATCH check-off). Verified
end-to-end: a check-off (owner + status) persists across reload and survives a
re-extraction of the matrix. First of the proposal-UX fixes mapped in
docs/PROPOSAL-UX-MAP.md.

---

## Proposal Assist: Recorded Bid/No-Bid Decision + Matrix Pagination (June 14, 2026)

**What (bid decision):** The bid/no-bid call now sticks. After the fit scorecard you
can "Record No-Bid" or proceed to build the matrix — either way the decision (pursue /
watch / skip + the fit score, who, when) is saved to the pursuit and visible to your
workspace. A No-Bid also moves the pursuit to the No-Bid stage so it stops cluttering
the active pipeline. Previously the decision evaporated the moment you clicked
through.

**What (pagination):** The compliance matrix now paginates (50 per page) so a big
200+ requirement RFP is fast and scannable instead of one endless scroll, with a
clean prev/next pager and row range. Filters and "My items" reset to page one.

**Why:** Two finishing touches on the proposal workflow — a recorded decision gives
the team a trail of what was chosen and why (and keeps the pipeline clean), and
pagination makes large solicitations usable.

**SEO:** bid no-bid decision tracking, government proposal go/no-go, RFP pipeline
stage, large compliance matrix, proposal requirements pagination.

**Proof:** `supabase/migrations/20260614_bid_decision.sql` (bid_decision / bid_score
/ bid_decided_at/by on user_pipeline) + `POST /api/app/proposal/bid-gates` (saves the
decision, skip → stage=no_bid, workspace-authorized) + `BidDecisionGate` records on
proceed/No-Bid. Pagination in `ProposalsPanel` (50/page, pager, page-reset on filter).
Verified: decision persists + No-Bid sets the stage; build clean. Closes the last two
gaps in docs/PROPOSAL-UX-MAP.md.

---

## Bootcamp alumni pricing — anchor discipline (June 13, 2026)

**What:** Public lifetime anchor restored to **Founders $4,997** on `/lifetime` and govcongiants.com.
Bootcamp alumni **$2,997** stays in the post-bootcamp email only — framed as an earned rate
against the public $4,997 price, not "Mindy costs $2,997."

**Why:** Leading with $2,997 on public pages trains the market to treat Mindy as a low-tier
~$3K product. MI pricing strategy: serious Deltek alternative, not a cheap knockoff.

**SEO:** Mindy Founders Lifetime, federal contracting AI platform lifetime access.

**Proof:** `FOUNDERS_LIFETIME_PRICE=4997` heroes `/lifetime`; `BOOTCAMP_LIFETIME_PRICE=2997`
only in `bootcamp-lifetime-offer.ts` email copy. Live Stripe Founders link:
`buy.stripe.com/28E00k6IC5V0fRH5WMfnO0G`.

---

## Proposal Assist: One Unified Proposal Flow (June 14, 2026)

**What:** Proposal Assist is now a single, coherent path from bid decision →
compliance matrix → drafting → scan → export. We removed an orphaned older "wizard"
flow (1,636 lines of unreachable code) that ran in parallel to the main workbench
but was never wired into the app — so there is exactly one place the work happens,
and one place the state lives.

**Why:** The duplicate path wasn't just clutter — it was the root cause of the
compliance matrix "resetting every time" (state was split across two systems). With
it gone, the matrix that persists, the team check-off that's shared, the bid decision
that's recorded, and the drafting that reads the requirements all live on one path
with no seams. Fewer moving parts, no contradictory state, nothing dead to trip over.

**SEO:** federal proposal software workflow, compliance matrix that saves,
end-to-end proposal assistant, government RFP response tool.

**Proof:** Removed `/api/app/proposal/wizard` + the unrendered
`components/app/proposal-wizard/*` (confirmed zero callers via codebase trace).
Kept the `proposal_wizard_*` archive type defs + LibraryPanel badges so historical
archived items still display. The live flow is `ProposalsPanel` end-to-end, verified
by a full bid→matrix→draft→scan→export walkthrough on real data. Closes the
"two paths" issue noted in docs/PROPOSAL-UX-MAP.md.

---

## Mindy: Guided "Getting Started" Journeys for New Users (June 14, 2026)

**What:** New free users now land on a Getting Started home instead of a blank form.
It walks them through three task-based journeys — Set up your Market Profile, Find
your customers, Create your first bid — each with a short walkthrough video, the
steps, and a "Do it now" button that drops them into the real tool. Progress saves;
a completion bar shows how far they are. It's the default landing for the first 14
days (or until all three are done), then stays available in the sidebar.

**Why:** The biggest gap in the free experience was "I signed up, then what?" — users
handed over their NAICS and got a silent setup form with no payoff. These journeys
turn signup into momentum: each one ends with something real (a complete profile,
a target list, a submission-ready bid), and naturally reveals where Mindy Pro removes
the ceiling (AI briefings, unlimited research, full pipeline). Free teaches; paid does
it at scale.

**SEO:** how to use Mindy, government contracting getting started, win your first
federal contract, GovCon onboarding, set up a market profile.

**Proof:** `src/lib/journeys/definitions.ts` (3 journeys as data) +
`/api/app/journeys` (progress persistence) + `GettingStartedPanel` (the UI, sidebar
item + value-first completion) + landing logic in `briefings/page.tsx`
(shouldForceJourneyLanding: 14 days or all-3-done). Phase 1 of the guided-journeys
plan (docs/PLAN-mindy-guided-journeys.md). Walkthrough videos: record in Loom →
upload to Vimeo → paste the URL.

---

## Mindy: Honest, Fact-Checkable Market Numbers in Onboarding (June 15, 2026)

**What:** The onboarding "wow" banner that shows new users their full NAICS coverage
now reports the REAL market size. Previously it searched the LLM's exact industry
phrase (e.g. "Demolition Services") against USASpending — which is exact-phrase — and
matched only the handful of contracts where that literal bigram appears, reporting a
$8M market across 6 codes. It now resolves to the core capability term ("demolition")
when that surfaces a materially larger market, reporting the true **$1.4B across 61
NAICS** with the correct top product code (PSC P500). The headline number is the
~6-code set that covers 90% of the market (what Mindy actually tracks for you); the
lesson cites the full market and total code count.

**Why:** A new contractor's first impression of Mindy is this number — and federal
buyers/sellers fact-check. If they search "demolition" on USASpending.gov and see
$1.4B but Mindy said $8M, trust is gone. Grounding every figure so it reconciles
against the public source the user can check themselves is the whole point: the LLM
labels and frames, the dollars come from real award data. The fix also makes the
"single-code crowd misses 90% of the money" lesson land with a billion-dollar number
instead of a misleadingly tiny one.

**SEO:** federal market size by NAICS, how big is the demolition contract market,
USASpending market research, government contracting total addressable market, NAICS
coverage.

**Proof:** `src/lib/market/keyword-coverage.ts` (candidate loop prefers the broader
term when it captures ≥3× the market — verified live: "Demolition Services" $8M →
"demolition" $1.4B/61 NAICS/PSC P500) + `src/app/app/onboarding/page.tsx` (banner
headline = 90%-coverage subset, lesson = full market with billions-aware formatting).
Every number reconciles with a USASpending keyword search on the core term.

---

## Market Research Report (MRR) generator — code-anchored §5 market size (June 15, 2026)

**What:** The Army Market Research Report generator (matches the official MAY-2026
template) now computes the §5 "Federal market size" figure from the **exact PSC/NAICS
the contracting officer enters**, not from a broadening keyword search. New
`codeMarketSize({psc, naics})` queries USASpending filtered on the literal code and
reports the precise market for that requirement, with PSC preferred (what was bought)
over NAICS (the vendor industry). The on-screen panel now shows the §5 figure too, so
the live preview and the exported .docx report the same number. Also corrected the §12
set-aside rationale to say "at least N of the top suppliers shown" instead of implying
the displayed-page count was the market-wide total.

**Why:** An MRR goes in the contract file and a KO fact-checks it. The keyword path is
built for vague discovery and deliberately over-broadens — for "Non-Nuclear Ship
Repair" it returned **$84.2B "Combat Ships and Landing Vessels"** (the entire naval
*shipbuilding* market) instead of the ship-*repair* market. A KO researching ship
repair would instantly distrust the tool. Anchored to PSC J998 it now reports the
correct **$2.03B for the ship-repair market** with the right top product code. The CO
already supplies the exact code in an MRR, so the precise number is always available —
the LLM frames, the dollars come from real award data that reconciles against
USASpending.

**SEO:** Army market research report template, MRR generator, FAR Part 19 rule of two,
PSC market size, federal market research by product service code, set-aside
determination market research, USASpending procurement history.

**Proof:** `src/lib/market/keyword-coverage.ts` (`codeMarketSize` — exact-code
USASpending query, verified live: PSC J998 → $2.03B ship-repair market vs. the keyword
path's $84.2B "Combat Ships") + `src/lib/micc/mrr.ts` (§5 prefers the code-anchored
figure, keyword as fallback) + `src/app/api/app/micc/mrr/route.ts` (.docx §5 line) +
`src/components/app/panels/MiccMrrPanel.tsx` (on-screen §5 banner matches the doc).
Demo verified end-to-end: §9 procurement history (BAE Systems $4.0B, FFP) and §11
suppliers (4,681 capable, real UEIs) render in a valid .docx with the CO's judgment
sections honestly bracketed.

---

## Mindy: Find & Reset Your Codes/Keywords + Honest NAICS Save (June 15, 2026)

**What:** Two fixes to the post-signup experience. (1) Your targeting — NAICS codes
and keywords — is now shown on the dashboard the moment you log in, as a "Your
targeting" card with a one-click "Edit codes & keywords" button, plus a persistent
Settings button pinned in the sidebar footer. Previously the editor lived only in a
Settings panel buried below a long nav scroll / behind a click-to-open account menu,
and new users couldn't find how to see or change them. (2) When onboarding saves your
NAICS, it now persists the exact ~6-code coverage set it showed you, instead of
silently blowing each code out to its entire NAICS family (a demolition profile was
saving 30+ codes the user never saw — including unrelated metal-manufacturing and
homebuilding codes — which polluted alert matching).

**Why:** Two of the most common new-user frustrations: "I set this up, where did my
keywords go?" and "why am I getting irrelevant alerts?" The targeting card makes the
profile legible and editable from the home surface (vertical-SaaS convention: your
working context is visible, not hidden in account admin), and loudly flags an empty
keywords state — the #1 sign of a half-finished profile. The NAICS-save fix keeps the
profile as precise as what the onboarding promised, so alerts match the work you
actually do. Keyword search still does the broadening, which is its job now.

**SEO:** edit NAICS codes, reset keywords government contracting, set up federal
opportunity alerts, manage GovCon profile, why am I getting irrelevant contract
alerts.

**Proof:** `src/components/app/panels/TargetingCard.tsx` (dashboard card, reads
/api/app/workspace, flags empty keywords) + `DashboardPanel` wiring +
`UnifiedSidebar` footer Settings button + `expandNAICSCodes(codes, expandFullCodes=false)`
in `src/lib/utils/naics-expansion.ts` so `/api/app/profile` persists precise 6-digit
codes exactly (verified: demolition saved 6 codes, not 74). Diagnosed against the real
stored profile via /api/admin/debug-profile.

---

## 14 Critical Technology Areas filter — honest CTA tagging at 100% coverage (June 15, 2026)

**What:** Every active SAM opportunity (31,281) is now tagged to the DoD's 14 Critical
Technology Areas, up from ~5% coverage. The rules-based tagger was rebuilt to stop false
positives: a match on a broad 3-4 digit NAICS prefix alone (e.g. 332 = all fabricated
metal) no longer confidently labels an opportunity — it must be corroborated by a real
capability keyword, or anchor on a specific 5-6 digit industry code. Uncorroborated
broad-NAICS matches are kept as low-confidence (for "why matched" transparency) but never
surface in the CTA filter.

**Why:** The old tagger labeled a "5.56 Rifle and Accessories" contract (NAICS 332994,
Small Arms Ammunition) as "Advanced Materials" with high confidence — because 332994 starts
with the 332 anchor. An audit found 5,445 active opportunities falsely tagged "Advanced
Materials" while only ~13 actually involved composites or nanomaterials (~99.8% false). For
a buyer or a DoD evaluator scanning a Critical Tech Area, a rifle under "Advanced Materials"
destroys trust instantly. The fix makes every shown tag defensible: it's either a specific
industry-code match or backed by the actual capability language in the opportunity.

**SEO:** DoD 14 critical technology areas, critical tech area contract opportunities, find
SBIR opportunities by technology area, hypersonics directed energy microelectronics
contracts, defense industrial base technology areas, federal opportunities by capability.

**Proof:** `src/lib/cta/definitions.ts` (`tagOpportunityForCta` — broad anchors require
keyword corroboration for high/medium; specific anchors keep high) +
`src/lib/cta/opportunity-tags.ts` (`getNoticeIdsForCtaFilter` surfaces only high/medium) +
`scripts/drain-cta-tags.ts` (bulk local drain, rule #7). Verified live: 31,281 active opps
100% processed; advanced_materials 5,444 suppressed vs 55 shown; all 14 CTAs populated
(directed_energy 164, microelectronics 129, network_systems 124, …). Audit:
the CTA tagger audit (kept in the private repo).

---

## Mindy: Market Coverage + "What's Actually Bought" on the Targeting Card (June 15, 2026)

**What:** The dashboard "Your targeting" card now shows the market context behind your
codes, derived live from your primary keyword: "Your 6 codes cover 91% of a $1.4B
market across 61 codes" — plus a "What's actually bought" list of the top product
(PSC) codes with real dollars. For a demolition contractor that reads: Demolition of
Structures $491M, Demolition Materials $184M, Environmental $174M, Demolition of
Buildings $161M, Construction of Ammunition Facilities $66M. Every number reconciles
with a USASpending keyword search on the same term — the card says so ("Verify: search
'demolition' on USASpending").

**Why:** Two things users asked for. (1) "Does it tell me the coverage area?" — now yes,
on the home surface, not just once in onboarding. (2) The deeper insight: a single
keyword spans DIFFERENT businesses that NAICS lumps together but PSC separates cleanly.
"Demolition" covers building-demolition work (PSC P400/P500, ~$650M) AND ordnance-
facility work (PSC Y1EA Ammunition Facilities, $66M → the 325920/332993 NAICS). Showing
"what was actually bought" lets a contractor see which sub-market is theirs and prune
the codes that aren't ("Not all of these are your work? Edit your codes →"). This is the
PSC-over-NAICS lesson made concrete: PSC = the literal product bought; NAICS = the vendor
industry. The product teaches the distinction with the user's own real numbers.

**SEO:** federal market size by keyword, what product service codes does the government
buy, PSC vs NAICS, demolition contract spending, distinguish building vs ordnance
contracts, USASpending market research.

**Proof:** `GET /api/app/keyword-coverage?keyword=` (lightweight coverage + top-5 PSC
buckets, public USASpending aggregates) + `keywordCoverage().topPscList` (new field,
top PSCs with dollars/pct) + `TargetingCard` coverage block. Verified live: demolition =
$1.4B / 6 codes / 91% / PSC P500 top, Y1EA ordnance sliver visible at $66M.

---

## Mindy: "Do I Have Full Coverage?" — Gap Detection vs USASpending (June 16, 2026)

**What:** The "Your targeting" card now answers the question directly: it compares your
saved NAICS codes against the full ~90%-coverage set USASpending shows for your keyword
and tells you the truth — "✓ Full coverage" or "⚠ Missing 1 code with real spend:
562211 Hazardous Waste ($172M) — add it in Settings." It shows the % of the market your
CURRENT codes actually capture (not just the theoretical max), plus the PSC breakdown.
The card now lives on the Market Dashboard and in Settings (next to where you edit
codes), not just Today's Intel — so it's where you actually manage your targeting.

**Why:** A contractor's #1 fear is missing money they qualify for. "I track demolition —
am I seeing ALL of it?" Before, you'd have to manually cross-check USASpending. Now Mindy
does the comparison and flags the exact codes you're missing, with real dollars, so you
can confirm full coverage in one glance and close the gap in one click. Every number
reconciles with a USASpending keyword search — the card says so. This is the keyword-
first coverage model turned into a self-service audit.

**SEO:** am I missing federal contracts, full NAICS coverage, what codes should I track,
demolition contract coverage, verify market coverage USASpending, find contracts I qualify for.

**Proof:** `/api/app/keyword-coverage?keyword=&have=` now returns heldPct (what the user's
codes capture), coverageCodes (the ~90% set, each marked have/missing + $), and missing
(ranked by spend). `TargetingCard` renders the full/gap status + missing-code list.
Placed on `/app/market-intel` + `UnifiedSettingsPanel`. Verified live: demolition with
the 6 saved codes = 91% / full coverage; drop 562211 → 79% / flags $172M gap.

---

## Mindy: One Source of Truth for Your Targeting (June 16, 2026)

**What:** Consolidated where your NAICS codes + keywords live so the whole app reads
and writes the same place. Your targeting now always reflects what you set: the
Settings form shows your real codes/keywords (it was reading an empty secondary
table), saving them lands where alerts actually look, and the Sample-Opportunities
calibration wizard now seeds your alert profile directly (it used to store
selections in an analytics table that never drove alerts).

**Why:** A profile audit found the same logical data — your NAICS, keywords,
agencies — scattered across five tables with no single source of truth. Different
screens read different tables, so you could set up your profile and still see "No
codes" in Settings, get alerts for the wrong industry, or calibrate via the wizard
and receive nothing. user_notification_settings is the one table alerts, briefings,
and the Source Feed read; everything that shows or edits targeting now points there.
Fewer surprises, no more "I set this but it didn't take."

**SEO:** my settings show no codes, alerts not matching my profile, set up federal
opportunity alerts, why am I getting irrelevant alerts, manage NAICS keywords.

**Proof:** UnifiedSettingsPanel reads profile.notification (user_notification_settings)
for naics/keywords and writes them via /api/alerts/preferences (the table alerts
read); sample-opportunities extract action mirrors NAICS+keywords into
user_notification_settings with a no-clobber guard; TargetingCard reads the same
source. Audited via three parallel readers mapping every read/write of profile data.
Scope this pass: repoint reads + mirror wizard (kept tables; dead-table cleanup +
sync-route removal deferred).

---

## Mindy: Complete the Semantic Search Corpus + Hidden-Match Readiness (June 16, 2026)

**What:** Three fixes to the semantic-search pipeline that powers "find work like
mine" / hidden matches. (1) A new cron embeds the extracted SOW/PWS scope text into
vectors — previously the text was extracted but never embedded, so the corpus stalled
at 91% and semantic matching ran on an incomplete library. (2) The CTR readout that
compares hidden-match clicks vs regular-opp clicks is live on the engagement dashboard,
so we can prove hidden matches earn their place before turning them on broadly. (3) The
SAM description backfill now stops cleanly when SAM's daily quota is hit instead of
falsely marking those notices "done" with empty text.

**Why:** Semantic search only works if the whole library of real statements of work is
embedded — a 91% corpus quietly misses the other 9% of opportunities. And before we
surface "hidden match" opportunities (work matched to your capabilities, not your NAICS
codes) to everyone, we want data that they get clicked as much as normal matches —
honest measurement before a confident rollout. The 429 fix protects data integrity:
rate-limited notices stay queued for retry instead of being burned with blank text.

**SEO:** semantic contract search, find federal opportunities by capability, statement
of work matching, hidden government contract opportunities, NAICS-free opportunity matching.

**Proof:** /api/cron/embed-sow-corpus (drains sam_opportunities where sow_text present +
sow_embedding null, batched/resumable, text-embedding-3-small); engagement-metrics now
returns hiddenMatchCtr {hidden, regular, verdict} computed from alert_log impressions +
link_text click tags; backfill-descriptions detects SAM 429, halts the run, and leaves
rate-limited rows null for retry after the midnight-UTC quota reset (no longer burns
them with ''). Measured live: SOW corpus 91%→draining to 100%; active descriptions
already 100%.

---

## Mindy: Hidden Matches for Every UEI User — Capability Vector from Award History (June 16, 2026)

**What:** "Hidden match" alerts (opportunities matched to your capabilities, not your
NAICS codes) now work for any user who's entered their UEI — not just the few who
hand-filled a full Vault. Mindy builds your capability fingerprint from your REAL
USASpending award history (the contracts you've actually won), pulled live by UEI, so
the semantic match has something real to compare against automatically.

**Why:** Hidden-match needs a "capability vector" on the user's side — previously only
built from hand-written Vault capabilities/past-performance, which most users never
fill in. So the feature was effectively dark for everyone but power users. But the UEI
a user already gave us unlocks their entire federal award history for free. Using those
real contract scopes as the capability signal means a Pro member (or anyone with a UEI)
gets grounded hidden matches the moment they're set up — low effort for them, real data
for the match. Non-UEI users still rely on the Vault for now.

**SEO:** find federal opportunities by past performance, capability-based contract
matching, UEI award history, hidden government contracts, opportunities like my past work.

**Proof:** fetchUSASpendingAwardsByUei extracted to @/lib/usaspending/awards-by-uei
(shared by vault/prefill + the vector builder); buildCapabilityProfile now falls back to
UEI award scopes when saved Vault content is thin (only fetches when needed); admin
reembed-uei-capabilities re-queues already-stamped UEI users so the cron re-embeds them
from award history. Pool side already fixed (SOW corpus 100% embedded). Marketing
literature updated (rule #8).

---

## Mindy: UEI-First Onboarding — Best Setup Made the Default Invitation (June 16, 2026)

**What:** New users now see "Set up from my SAM.gov UEI" as the first, recommended
option when they sign up — paste your 12-character UEI and Mindy instantly pulls your
legal name, NAICS codes, certifications, and your real federal award history from
SAM.gov + USASpending, then you confirm. "Describe my business" and "Manual setup"
remain for anyone without a UEI. It's always skippable — never blocks signup.

**Why:** The UEI is the single highest-value thing a contractor can give us: 12
characters unlocks verified identity, real codes, certs, AND the award history that
powers capability-matched ("hidden match") opportunities. But it used to be an
afterthought — a post-signup Vault step almost nobody completed (only 5 users had
entered one). Moving it to the front of onboarding, framed as the most accurate path,
turns the best data source from an afterthought into the default first impression — and
every UEI user automatically gets grounded capability matching with zero extra effort.

**SEO:** SAM.gov UEI setup, federal contractor onboarding, set up from UEI, import SAM
registration, government contracting profile from UEI.

**Proof:** onboarding/page.tsx adds a 'uei' mode + UEI input screen as the first door;
runUeiExtract calls /api/app/vault/prefill (SAM entity + USASpending awards), maps the
result into the existing confirm screen, and confirmAuto writes the UEI + identity +
past performance into the Vault so the capability-vector engine grounds hidden matches
on real award history. Optional/skippable; falls through to describe-your-business.
Marketing literature updated (rule #8).

---

## Mindy: Edit Your PSC Codes — the Precise "What's Bought" Targeting Axis (June 16, 2026)

**What:** Settings now has an editable PSC Codes field alongside NAICS and keywords. PSC
(Product/Service Codes) describe what the government actually buys — more precise than
NAICS, which describes the vendor's industry. Your targeting card already shows the top
PSC codes in your market ("what's actually bought"); now you can add those codes to your
profile so your alerts hone in on them. The Keywords field also got a clearer placeholder
so a saved value is obviously yours, not a sample.

**Why:** PSC is the GovCon-pro's sharper instrument — "P500 Demolition of Structures" vs
the broad NAICS "Remediation Services." Mindy's daily alerts already matched on PSC codes
under the hood, but there was no way for a user to set them — a half-finished feature.
Closing that loop lets contractors target the exact product/service the government issues
contracts for, cutting noise from NAICS-only matching. Pairs with the card's PSC insight:
see what's bought, then tell Mindy to watch those codes.

**SEO:** edit PSC codes, product service codes federal contracting, PSC vs NAICS targeting,
what does the government buy, precise opportunity matching.

**Proof:** psc_codes column (20260612 migration) now surfaced in /api/app/workspace
profile.notification; /api/alerts/preferences accepts + writes pscCodes (uppercased,
deduped); UnifiedSettingsPanel has a PSC Codes field that loads + saves them; daily-alerts
already consumed user.psc_codes for matching (the consuming half existed; this adds the
editing half). Marketing literature updated (rule #8).

---

## Mindy: Proactive Code Suggestions at Setup (June 17, 2026)

**What:** During onboarding, after Mindy derives your NAICS codes from your business,
it now proactively suggests high-value codes IN YOUR LINE OF WORK that you don't have
yet — shown as one-tap "+ add" chips on the confirm screen. It only suggests codes in
your own sector (a building contractor never gets "ship building" suggested), so the
profile is complete from day one instead of leaving money on the table.

**Why:** Eric's principle — "catch everything for me." A contractor shouldn't have to
know every NAICS code under their trade; Mindy should surface the ones they qualify for.
The suggestions reuse the same same-sector coverage logic as the targeting card, so
they're grounded in real USASpending spend and never recommend adjacent industries that
aren't the user's work. Prefix-based profiles (e.g. 236/237/238) already cover their
whole sector and correctly get no suggestions; specific-code profiles get their sibling
codes surfaced.

**SEO:** complete NAICS profile, suggest NAICS codes for my business, federal
contracting setup, codes I qualify for, full market coverage onboarding.

**Proof:** onboarding confirm screen fetches /api/app/keyword-coverage with the derived
codes; renders `missing` (same-sector-gated) as one-tap add chips (addSuggestedNaics);
re-evaluates as the user edits. Reuses the card's coverage engine — one source of logic.
Marketing literature updated (rule #8).

---

## Mindy: "Start Here" New-User Checklist + PSC Suggestions (June 17, 2026)

**What:** (1) A "🏅 First time? Start here" medallion card at the top of Today's Intel
walks brand-new users through 5 concrete steps — set up profile, add PSC codes, build
your target list, save your first pursuit, draft your first response. Each step
auto-checks from real data (no manual marking), links straight to the action, shows a
progress bar, is dismissible, and auto-hides once all 5 are done. (2) The Settings PSC
field now suggests the top product codes for your market as one-tap "add" chips, so you
never have to guess the right PSC.

**Why:** People new to software don't know where to start — a blank powerful app is
intimidating. The walkthrough videos help, but a plain "do these 5 things first"
checklist is what a first-timer actually needs to get to value today. And "how do I know
I have the right PSC code?" was unanswered — PSC was a free-text box; now Mindy surfaces
the real top codes for your keyword so picking is a tap, not a research project.

**SEO:** government contracting getting started, what to do first GovCon software,
onboarding checklist, how to find my PSC code, federal product service codes for my business.

**Proof:** StartHereCard (5 steps auto-checked from /api/app/workspace, target-list,
pipeline, library; dismissible; auto-hides at 5/5) on DashboardPanel above the fold;
PSC suggestion chips in UnifiedSettingsPanel fed by /api/app/keyword-coverage topPsc
(tap to add, ✓ when added). Also fixed: "Agencies selected" setup-progress now counts
My Target List (was checking the wrong table). Marketing literature updated (rule #8).

---

## Mindy: Hidden-Match Alerts — opportunities your NAICS codes miss (June 18, 2026)

**What:** Mindy now surfaces opportunities that match what your company can actually
DO — even when they're filed under a NAICS code you don't track. Most tools only show
you opportunities tagged with your exact codes, so anything an agency mis-coded, or
filed under a neighboring code, is invisible to you. Hidden-Match reads the actual scope
of work (the SOW/PWS text) of live opportunities and compares it to your real
capabilities, then flags the ones a code-only search would never have shown you —
marked with a 💡 so you know why it surfaced.

**Why:** Federal opportunities are notoriously mis-coded — a job that's really "IT help
desk" gets filed under a facilities code; a SOW that's clearly your wheelhouse sits
under a NAICS you've never bid. Searching by code alone means you only ever see the
opportunities the government happened to label correctly. The money you're missing isn't
in the opportunities you can see — it's in the ones the code filter hides. Mindy matches
on MEANING, not labels, so the contractor who can do the work finds the work.

**SEO:** find federal contracts not in my NAICS code, mis-coded government opportunities,
capability-based opportunity matching, opportunities I'm missing, SOW matching federal
contracts, contracts that match what my company does.

**Proof:** Live opportunity scopes of work are embedded (OpenAI text-embedding-3-small,
real SOW/PWS text — 8,500+ active opportunities embedded) and cosine-matched against
each user's capability vector derived from their real profile and past performance.
Conservative similarity threshold so only genuine matches surface; everything the user
already saw via normal search is excluded, so a Hidden-Match is always something new.
Grounded in real federal scope text — never an AI guess about what the opportunity is.
Marketing literature updated (rule #8).

---

## Mindy: Every Number on the Market Dashboard Ties to USASpending (June 18, 2026)

**What:** The Market Research dashboard now shows market sizing you can fact-check
against the government's own data — and the filters actually work. Search a NAICS code
and the "Relevant spending" you see is the real federal obligation for that exact code,
over a stated window (FY2023–2025), not an inflated sector-wide guess. Filter by state
and the numbers narrow to that state's place-of-performance. Pick a set-aside (8(a),
SDVOSB, WOSB, HUBZone, Small Business) and you see the real set-aside dollars. Search a
keyword like "drones" and it sizes the actual drone market, not the whole federal
budget. Top agencies, top vendors, and the leaderboards all derive from the same window
and the same source, so the figures reconcile instead of contradicting each other.

**Why:** Market intelligence is only worth anything if you can trust the number. A BD
lead who pitches "this is a $95M market in our NAICS" to their boss needs that figure to
hold up — and to match what their boss finds if they check USASpending themselves. Tools
that quietly broaden a 6-digit code to its whole sector, or show one headline figure next
to a contradictory one, get caught the moment a sharp prospect does the math. Mindy is
built so every dollar on the screen is the real federal number, scoped to exactly what
you searched, traceable to the source. No inflation, no guesses — the kind of number you
can put in a capabilities deck and defend.

**SEO:** federal market size by NAICS, how much does the government spend on my NAICS,
set-aside spending by agency, 8(a) SDVOSB HUBZone contract dollars, USASpending market
research, drone federal market size, verify federal spending data, place of performance
state contract spend.

**Proof:** All spend figures pull live from USASpending's spending_by_category /
spending_by_award APIs over one canonical 3-fiscal-year window shared across the headline
card, the spending-by-agency chart, the FPDS leaderboards, and the agency table — so they
reconcile (the all-departments total is always ≥ the top-10 subset, to the dollar on the
top buyer). 6-digit NAICS codes stay exact (no subsector sweep); keyword searches apply a
real filter; set-aside codes are every one verified to return real spend against live
USASpending; the state filter scopes by place-of-performance and honors the exact states
chosen. Backed by an automated truth-check that re-derives each number from USASpending on
every deploy and fails the build if a filter ever stops constraining results. Marketing
literature updated (rule #8).

---

## Programmatic SEO Phase 1 — public opportunity pages (June 19, 2026)

**What:** Every active SAM opportunity (~34,000) now has a public, indexable landing page at
`getmindy.ai/opportunity/[slug]` — title, agency, NAICS/PSC, set-aside, deadline, full
description, a "Track this in Mindy" CTA, and a **"Similar Active Opportunities"** block that
cross-links to other opportunities in the same NAICS. Pages carry GovernmentService +
BreadcrumbList JSON-LD and are emitted in the sitemap. ISR-cached; thin opportunities (no real
body) are 404'd and kept out of the sitemap so Google never sees a low-value page.

**Why:** The biggest competitor in GovCon market intelligence wins organic search by owning the
index — a public page for every opportunity, NAICS, and agency, densely cross-linked. Every
"<title> government contract" or "NAICS X opportunity" search lands on their page. Mindy already
had the contractor/agency/NAICS page layer and the data (88K SAM opportunities); this adds the
single biggest missing surface — the per-opportunity page — turning the opportunity database into
~34,000 indexable top-of-funnel pages. It's the organic-acquisition engine that pairs with the
free-alerts → Pro funnel: a contractor searching a specific solicitation finds Mindy, not just
SAM.gov.

**SEO:** federal contract opportunity, [solicitation number], sam.gov opportunity, NAICS [code]
opportunity, [agency] contract opportunity, government contract [title], who is bidding on.

**Proof:** `src/app/opportunity/[slug]/page.tsx` (the page) + `src/lib/seo/opportunities.ts`
(slug ↔ row resolution, indexable-gate, NAICS-matched similar set) + `src/app/sitemap.ts`
(opportunity block, capped, thin-gated). Verified live: a real CBP/DHS opportunity (NAICS 334220)
resolves by slug and returns 6 NAICS-matched similar opportunities; production build emits the
route as SSG/ISR. Every field is from sam_opportunities (SAM.gov) — no fabricated content.

---

## Programmatic SEO Phase 2 — faceted opportunity pages (June 19, 2026)

**What:** Three new families of faceted, indexable pages: NAICS×state
(`/naics/[code]/[state]` — "NAICS 541512 opportunities in Florida"), PSC
(`/psc/[code]` — the product-service-code axis we previously lacked), and
set-aside×NAICS (`/set-aside/8a/[naics]` — "8(a) opportunities in NAICS X"). Each
lists the matching active SAM opportunities, cross-links to the per-opportunity pages
and the parent NAICS page, and carries a free-alerts CTA. ~900 facet pages emitted to
the sitemap today, growing as opportunities post.

**Why:** This is the Yelp/Zillow faceting pattern — capture the long-tail "what + where"
and "what + who-qualifies" searches a contractor actually types ("8(a) construction
contracts in Texas," "PSC R425 opportunities"). Every intersection of code × geography ×
set-aside is its own indexable page, multiplying the surface beyond the per-opportunity
pages from Phase 1. PSC pages also close a real gap vs. competitors (HigherGov indexes
PSC; we didn't). Shipped fast and indexed broadly — the pages that earn impressions get
enriched with award-data and AI analysis in later phases (ship → measure → enrich).

**SEO:** naics [code] [state], 8(a) contracts in [state], hubzone opportunities naics
[code], psc [code] federal contracts, [set-aside] set aside [naics], product service
code [code], small business set aside [naics].

**Proof:** `src/lib/seo/facets.ts` (3 facet queries + sitemap slug generator),
`src/components/seo/FacetPage.tsx` (shared layout), routes
`src/app/naics/[code]/[state]/page.tsx`, `src/app/psc/[code]/page.tsx`,
`src/app/set-aside/[type]/[naics]/page.tsx`, sitemap wired in `src/app/sitemap.ts`.
Verified live: 906 facet pages (325 NAICS×state + 356 PSC + 225 set-aside×NAICS) from
real sam_opportunities data; production build emits all three as SSG/ISR. Real data only.

---

## Programmatic SEO Phase 3a — competitor "alternative" pages (June 19, 2026)

**What:** A data-driven `/compare/[competitor]` system plus a `/compare` hub. New
honest-comparison pages for **HigherGov, GovTribe, and Bloomberg Government** (joining the
existing bespoke GovWin and SAM.gov pages), each targeting "[competitor] alternative" search
intent with a comparison table, a "when to choose them instead" credibility section, an FAQ,
and SoftwareApplication + FAQPage + Breadcrumb JSON-LD for rich results. Adding a new
competitor is now ~40 lines of data, not a 590-line bespoke page.

**Why:** "[competitor] alternative" is the highest commercial-intent keyword in the category —
someone searching it is actively shopping. The timing is ideal: HigherGov and GovTribe were
both acquired in 2026, so "highergov alternative" / "govtribe alternative" intent is rising and
the incumbents are distracted by integration. Mindy's wedge is consistent and honest across all
pages: answers + drafting + a permanent free tier vs. databases you interpret yourself at
enterprise prices. The "when to choose them instead" sections are deliberate — Google rewards
comparison pages that admit tradeoffs, and prospects trust them.

**SEO:** highergov alternative, govtribe alternative, bloomberg government alternative, bgov
alternative, cheaper than highergov, govcon software comparison, best federal contracting
software, mindy vs.

**Proof:** `src/data/competitors.ts` (competitor data + honest comparison rows/FAQs),
`src/app/compare/[competitor]/page.tsx` (data-driven route, JSON-LD), `src/app/compare/page.tsx`
(hub), sitemap wired in `src/app/sitemap.ts`. Verified: production build prerenders
/compare/highergov, /compare/govtribe, /compare/bloomberg-government as SSG; the bespoke
/compare/govwin + /compare/sam-gov routes are NOT shadowed by the dynamic segment.

---

## Programmatic SEO Phase 4 — AI-enriched opportunity pages (June 19, 2026)

**What:** Every public opportunity page now carries a unique, AI-written "What this
opportunity is" analysis paragraph — what the government is buying, who it suits, and a
practical note (e.g. "Sources Sought means review and give feedback, not bid yet").
Generated in bulk by a cheap-model pipeline, cached to the database, and rendered
statically — never an LLM call at request time. This is what makes ~34,000 otherwise-
similar pages genuinely useful and unique to Google, and it lets pages with thin source
descriptions still earn a place in the index.

**Why:** The 2026 AI-SEO play, and the one Mindy is uniquely built for — we have both the
real government data and the LLM to ground analysis in it. Doorway pages (mass pages with
no unique value) get penalized; pages that genuinely answer the query rank. A contractor
who searches a specific solicitation lands on a Mindy page that actually explains it —
grounded in the SAM.gov notice, with the practical "track vs bid" guidance a small
business needs — not a stub. Every summary is generated from the opportunity's real
fields only; the prompt forbids inventing agencies, dollars, dates, or codes.

**SEO:** what is [solicitation], [opportunity title] explained, is [opportunity] a bid or
sources sought, who buys [naics], government contract [title] analysis.

**Proof:** `src/lib/seo/enrich.ts` (grounded generation, job:'extraction' cheap models,
NUL-safe), `src/app/api/cron/enrich-opportunity-seo/route.ts` (steady-state cron, cron_jobs
row), `scripts/drain-seo-enrich.ts` (one-time backlog drain, concurrency pool, rule #7),
`supabase/migrations/20260619_seo_opportunity_enrichment.sql` (seo_summary + seo_enriched_at
+ partial index). Page renders the cached summary in `src/app/opportunity/[slug]/page.tsx`.
Verified live on 3 real opportunities (CBP/DHS LMR, FDA HPLC maintenance, DoD steam trap):
accurate, grounded, correctly interprets notice types — zero hallucination.

---

## Programmatic SEO Phase 5 — indexation engineering (June 19, 2026)

**What:** The plumbing that gets the full page set actually crawled and indexed.
(1) A **sitemap index** (`/sitemap-index.xml`) that splits the ~38K-URL single sitemap
into child sitemaps (`/sitemap.xml` for everything + `/sitemap-opportunities.xml` for the
~34K opportunity pages) so we never hit Google's 50K-URL-per-sitemap hard limit as pages
grow. (2) **IndexNow** — instant ping to Bing/Yandex (and read by Google) when pages
publish, so new opportunity pages get indexed in minutes instead of waiting for an organic
crawl. robots.txt now points at the sitemap index.

**Why:** A programmatic SEO machine is only worth as much as gets crawled. The single
sitemap was at 38,734 URLs and climbing toward the 50K cap — past it, Google silently drops
the overflow. Splitting into a sitemap index removes that ceiling entirely. IndexNow closes
the time-to-index gap: a fresh federal opportunity posts, the page is generated, and the URL
is submitted for indexing the same day — critical when opportunities have short response
windows and the search traffic is time-sensitive.

**SEO:** (infrastructure — supports all opportunity/facet/competitor page indexing.)

**Proof:** `src/app/sitemap-index.xml/route.ts` (the index), `src/app/sitemap-opportunities.xml/route.ts`
(child sitemap, ≤45K cap), `src/app/sitemap.ts` (opportunity block moved out to stay under
cap), `src/lib/seo/indexnow.ts` (ping helper), `src/app/api/cron/indexnow-submit/route.ts`
(steady-state URL submission), `public/<key>.txt` (IndexNow ownership verification),
`src/app/robots.ts` (points at the index). Verified: production build emits all routes.

---

## Demand Heatmap — collaboration & social-proof signal (Phase 1, June 19 2026)

**What:** A new admin command-center panel (and API) that aggregates which opportunities Mindy's
users are collectively tracking — ranked by tracker count, segmented by socioeconomic status (women-
owned, 8(a), SDVOSB, HUBZone…), with Sources Sought flagged. When an opportunity crosses a tracker
threshold, it previews a "respond together" collaboration alert (e.g. "6 women-owned businesses are
researching this Sources Sought — respond together"). Phase 1 is admin-visible with manual trigger;
the user-facing live "X others are tracking this" social-proof badge and auto-triggered collab alerts
follow once adoption proves the signal.

**Why:** This is the aha feature and a network-effect moat no competitor can copy — it's built entirely
from Mindy's own aggregated user-intent data (who's tracking what), which only exists because of the
free-tier user base. It turns solo opportunity research into collective action: airline/hotel-style
social proof ("you're not the only one looking") drives FOMO and engagement, and the socioeconomic
segmentation enables real teaming on Sources Sought — multiple small businesses discovering each
other around the same requirement and responding together. It's a free-tier viral driver that
reinforces the mass-adoption moat: more users → richer signal → more collaboration → more users.

**SEO/Growth:** collaboration is the product mechanic, not a search play — it drives retention,
word-of-mouth, and free-tier growth.

**Proof:** `src/lib/admin/demand-heatmap.ts` (aggregation engine: user_pipeline tracker counts +
socioeconomic segmentation from set_aside_certifications + threshold-gated collab preview, anonymous
aggregate counts only — never identities), `src/app/api/admin/demand-heatmap/route.ts` (admin API),
panel in `src/app/admin/launch-command-center/page.tsx`. Verified live: 140 tracked opportunities
ranked, Sources Sought correctly flagged, threshold gate suppresses weak signals (won't fire below 3
trackers). Built on real user-tracking data, privacy-safe (no names).

---

## Mindy Chat — ask the 8-year GovCon knowledge base, privacy-safe (Pro, June 19 2026)

**What:** Ask Mindy anything about federal contracting — set-asides, certifications, SAM.gov,
capability statements, teaming, proposals — and get a straight, cited answer drawn from an
8-year teaching corpus and 743 podcast interviews. Every answer surfaces the documents it
drew from as clickable source chips, so you can read the original. Mindy Chat is a Pro
feature; free users see what it does and a one-click path to upgrade.

**Why:** Most "AI chat" bolt-ons hallucinate federal programs, agency names, and contract
values — exactly the things you can't afford to get wrong on a bid. Mindy Chat is different
in two ways that matter. First, it's *grounded*: every answer is built from real teaching
material and cited, not invented, so you can verify it instead of trusting it blindly.
Second, it's *privacy-safe*: the knowledge base is built from years of real coaching calls
and interviews, which means real contact details live in those documents — so before any of
that text reaches the model, Mindy strips out emails, phone numbers, and other personal
contact info. The chat answers your contracting questions; it will never leak a real
person's email or phone from the corpus. If you need a buying-office contact, that lives in
Decision Makers (sourced from SAM), not chat.

**SEO:** ask AI about federal contracting, GovCon AI assistant, how to respond to sources
sought, 8(a) vs HUBZone, capability statement help, federal contracting chatbot, government
contracting Q&A, cited AI answers for contractors.

**Proof:** Retrieval-augmented over the real corpus (`mindy_rag_chunks`, 12,534 indexed
chunks of teaching material + 743 podcast interviews); answers cite the actual source
documents and decline ("I don't have that in my knowledge base") rather than invent. Pro
access is enforced server-side, not just hidden in the UI. The PII guard is a data-layer
scrub (`src/lib/rag/scrub-pii.ts`, wired into RAG retrieval): a live audit found ~2.4K
emails and ~6.3K phone numbers embedded in the corpus — all redacted before reaching the
model, verified to preserve real GovCon identifiers (contract numbers, NAICS, PSC, UEI,
dollar values) while removing only contact PII. Grounded in real documents, never an AI
guess. Marketing literature updated (rule #8).

---

## Collaboration signal — in-app "X others are tracking this" badge (Phase 2a, June 19 2026)

**What:** Inside the Mindy app, every opportunity in the Alerts panel now shows a live, anonymous
collaboration badge when 2+ other users are tracking it — e.g. "👥 4 others researching this Sources
Sought — respond together." It's the airline/hotel social-proof moment ("you're not the only one
looking"), surfaced passively when a user views their opportunities. Counts are anonymous (no names),
exclude the viewer ("X OTHERS"), and only appear at 2+ so a lone "1" never undercuts the effect.

**Why:** This turns solo opportunity research into collective momentum and is a free-tier viral driver.
A contractor who sees "5 others are researching this Sources Sought" feels urgency AND opportunity —
respond before it closes, or team up to respond together. It's a network-effect moat no competitor can
copy: it's powered entirely by Mindy's own aggregated user-tracking data, which only exists because of
the user base. Phase 2a is the passive badge (no sending, lowest risk, proves the UX); active
"respond together" alerts and socioeconomic segmentation follow once adoption proves the signal.

**Growth:** collaboration/FOMO is a retention + word-of-mouth + free-tier growth mechanic.

**Proof:** `src/app/api/app/opportunity-interest/route.ts` (user-authed, anonymous counts per notice_id
from user_pipeline, excludes the requester, gated to >=2 via COLLAB_BADGE_MIN) + the badge in
`src/components/app/panels/AlertsPanel.tsx` (best-effort fetch, never blocks the panel). Pairs with the
admin Demand Heatmap (the same signal, monitored). Built on real user-tracking data; privacy-safe.

---

## Collaboration signal — "🔥 Hot right now" dashboard hero (Phase 2b, June 19 2026)

**What:** The dashboard home now shows a "🔥 Hot right now" spotlight card above the Mindy Insight
card — surfacing the SINGLE most-tracked, collab-ready opportunity across Mindy ("8 contractors are
researching this Sources Sought — respond together") with a one-click "Respond together →" CTA that
drops the user into their Alerts to act. It's the big-SaaS spotlight pattern (LinkedIn "12 connections
work here", Booking "3 others looking right now"), paired with the ambient per-opp badge already in the
Alerts list — ambient FOMO everywhere + one focal moment at the top.

**Why:** The inline badge builds passive awareness; the hero creates the "whoa, people are mobilizing on
THIS" moment that drives action and word-of-mouth. Two surfaces, two jobs — exactly how mature SaaS
deploys social proof (never a popup, which trains users to dismiss). Both are powered by the same
aggregated user-intent data — the uncopyable network-effect moat. Dismissible per session, renders only
when an opp clears the collaboration threshold, never blocks the dashboard.

**Growth:** spotlight social proof = the demo-able aha moment + a free-tier viral/retention driver.

**Proof:** `src/components/app/CollabHotCard.tsx` (real interactive card, clickable CTA, navy→purple
Mindy palette) + `GET /api/app/hot-opportunity` (user-authed, reuses the Demand Heatmap engine, picks
the hottest collab-ready opp preferring Sources Sought, anonymous count, gated on COLLAB_THRESHOLD).
Mounted above MindyInsightCard in DashboardPanel. Built on real user-tracking data; anonymous + safe.

---

## Collaboration signal — free-tier access + one-tap "Interested" (Phase 2c, June 20 2026)

**What:** Two changes that put the collaboration aha moment in front of the people it converts — free /
alerts-only users. (1) The "🔥 Hot right now" hero card now renders for FREE users too, above the
upgrade wall (it was Pro-gated). (2) Every alert now has a one-tap "➕ Interested" button for free
users — it writes a lightweight tracking row (no Pro pipeline) so flagging interest is frictionless.

**Why:** The social-proof signal IS the conversion driver, so hiding it behind the paywall was backwards
— free users are exactly who we want to feel "others are mobilizing on this, I should respond / upgrade."
And the badge only fires when 2+ people track the same opp, so the real lever is getting more people to
track. The Pro "Save to Pipeline" was the only way to track — useless for free users. "➕ Interested"
removes that barrier: any user can flag interest in one tap, which generates the tracking volume that
lights up everyone else's "X others tracking this" badge. That's the network effect — more trackers →
stronger badges → more responding/upgrading → more trackers.

**Growth:** free-tier social proof + frictionless tracking = the viral loop's ignition.

**Proof:** `DashboardPanel.tsx` renders `<CollabHotCard>` inside the free-tier branch above the upgrade
wall. `AlertsPanel.tsx` `markInterested()` writes `user_pipeline` (source: 'interest_signal', stage:
tracking) via the auth-only (no tier gate) `/api/pipeline` POST, with an optimistic button flip (rolled
back on failure). The "X others" count is NOT bumped optimistically — that metric excludes the requester,
so it climbs on the next 15s poll from the server (the source of truth). Counted by the same
`/api/app/opportunity-interest` + `/api/app/hot-opportunity` engines.

---

## Collaboration signal — YT-Live demo safety net (June 20 2026, internal)

**What:** Env-driven force-display for the collaboration card during a live demo. With COLLAB_DEMO_TITLE
set, /api/app/hot-opportunity returns a synthetic "🔥 Hot right now" opp (configurable title, agency,
count, deadline) so the hero card is GUARANTEED on screen regardless of real tracking data. With
COLLAB_DEMO_NOTICE_ID set, /api/app/opportunity-interest force-counts that notice so the inline "X others
tracking" badge fires on a chosen alert. Per-request override: ?demo=1 / ?demo=0. Turn OFF by unsetting
the envs — real signal resumes automatically.

**Why:** Live demos can't depend on real-time tracking volume being high enough at showtime. This makes
the aha moment deterministic for a YT Live while keeping production behavior unchanged when the envs are
absent. Internal/demo only — not a user feature.

**Proof:** `src/app/api/app/hot-opportunity/route.ts` (demo branch before the heatmap query) +
`src/app/api/app/opportunity-interest/route.ts` (demo count merge before the response). Envs:
COLLAB_DEMO_TITLE, COLLAB_DEMO_COUNT (default 7), COLLAB_DEMO_AGENCY, COLLAB_DEMO_NOTICE_ID,
COLLAB_DEMO_DEADLINE.

---

## Prototype demo tabs — allowlist gating (June 22 2026, internal)

**What:** The case-study prototype tabs — *Vehicle Expiry Watch* (DISA), *SMB Market Research*
(Navy OSBP), *Market Research Report* (ACC-Orlando MRR) — are gated behind an explicit email
allowlist, **`MINDY_PROTOTYPE_EMAILS`** (comma-separated), instead of the broad staff flag. Unset
= the tabs are hidden for EVERY account, including `@govcongiants.com` / `@getmindy.ai` staff and
demo accounts. Add an email to the env (and redeploy) only to surface those tabs for that account
during a prototype demo.

**Why:** Staff-domain gating meant every company/demo login saw the prototypes (clutter), and made
it impossible to show the clean Pro-member view on a `@govcongiants.com` or `@getmindy.ai` account.
Decoupling onto an allowlist keeps everyone on the customer view by default while still letting a
specific demo account show a prototype on demand. Also recognizes `getmindy.ai` as a staff/company
domain in `getStaffRole()`.

**Proof:** `src/lib/api-auth.ts` (`getStaffRole` + `canSeePrototypeSurfaces`), `/api/access/check`
(`canSeePrototypes`), `src/components/app/UnifiedSidebar.tsx` (`prototypeOnly` gated on
`canSeePrototypes`). Env: `MINDY_PROTOTYPE_EMAILS`.

---

## Collaboration signal — live auto-update (June 20 2026)

**What:** The "X others tracking" badge (Alerts list) and the "🔥 Hot right now" hero card (dashboard)
now re-poll every 15s, so the count climbs ON SCREEN as other users tap "Interested" — no page refresh.
Counts merge with MAX, so a refetch never drops a user's own just-tapped optimistic count.

**Why:** Makes the collaboration network effect feel alive — and makes the demo trivial: 3-4 accounts
chase the same Sources Sought and everyone watches the number rise in real time. No env toggles, no
staging — the real feature working live IS the demo.

**Proof:** `AlertsPanel.tsx` badge effect (poll() + setInterval 15s, MAX merge) +
`CollabHotCard.tsx` (poll() + setInterval 15s). Both best-effort; never block the panel.
Note: the badge counts OTHERS (excludes viewer) and fires at >=2 others — so 3 trackers shows
"2 others" to each, 4 trackers shows "3 others".

---

## Content Reaper — now provider-resilient (Groq → Claude → OpenAI → Grok)

**What it does (plain English):** Content Reaper generates GovCon LinkedIn posts.
It now runs on a multi-provider AI fallback chain instead of a single model API.
If the primary model is rate-limited or out of credits, generation automatically
falls through to the next provider — so the tool keeps working instead of erroring out.

**Why it's different:** Single-provider AI tools go dark the moment that one vendor
has an outage or a billing hiccup. Content Reaper leads with Groq for quality and
falls back through Claude, OpenAI, and Grok — no single provider can take it down.

**SEO angle:** *reliable AI content generator, GovCon LinkedIn post generator,
no-downtime AI tool, multi-model AI fallback.*

**Content hooks:**
- "Your AI tool shouldn't break because one vendor ran out of credits."
- "Groq-first for quality, three fallbacks for uptime."

**Proof:** `src/app/api/content-generator/generate/route.ts` now calls
`callLLM({ job: 'drafting' })` (chain: Groq → Claude → OpenAI → Grok). Verified
live locally: HTTP 200 in ~4.7s generating a real post via Groq after the prior
Grok-only path was failing with a 403 "out of credits" (surfacing as a 401 to users).

---

## Content Reaper — full provider-resilience (all generation routes)

**What it does (plain English):** Every Content Reaper generation endpoint —
posts, quote cards, carousels, and highlight graphics — now runs on the same
multi-provider AI fallback chain. If one model is rate-limited or out of credits,
generation rolls over to the next provider automatically.

**Why it matters:** The earlier fix covered the main post generator; this extends
the same resilience to the quote, carousel, and graphic tools, which were still
single-provider (Grok-only) and would have failed the same way.

**SEO angle:** *reliable AI content generator, no-downtime GovCon tools,
multi-model AI fallback.*

**Proof:** `generate`, `generate-quote`, `convert-post-to-carousel`, and
`generate-graphic` routes all call `callLLM({ job: 'drafting' })` (chain:
Groq → Claude → OpenAI → Grok). Verified live locally: all three secondary routes
returned HTTP 200 with real output (quote, 3-slide carousel, highlight graphic) in
1–3s via Groq.

---

## Member Access — in Command Center (internal ops, not customer-facing)

**What it does (plain English):** The team can grant or revoke Pro / Team access
to any user straight from the Command Center (getmindy.ai/command-center → "Member
Access" section) — no SQL, no Stripe, no shared password handoff. Look up an email,
see their current tier, click Grant or Revoke. A manual grant behaves identically
to a real purchase (access flags + KV gate + team workspace + optional welcome
email) and every action is audited.

**Why it matters:** Coaches, comp/testimonial accounts, partner advocates, and
white-glove buyers all need manual access provisioning. This puts it where the team
already works (Command Center) instead of a standalone page, and matches the
dashboard's look so it isn't a bolt-on. The standalone /admin/members page still
works as a password-free fallback for staff (staff-session auth).

**SEO angle:** none — internal admin tooling.

**Proof:** `MemberAccessSection` shared between Command Center
(admin-password auth) and /admin/members (staff-session auth); members API accepts
either auth path; grants mirror the Stripe webhook via `applyMemberGrant`
(`src/lib/admin/member-grants.ts`); audited to `mi_admin_grants`. Typecheck + full
`npm run build` pass.

---

## Coach Mode — profile setup is the first step (UX fix)

**What it does (plain English):** When a coach manages a client, two things now
behave correctly: (1) the personal "First time? Start here" getting-started
checklist no longer appears in client mode — a coach with clients isn't a
first-timer, and the client was already set up when created; (2) setting up the
client's market profile (NAICS + keywords) is now the FIRST thing you do. Adding a
client without a capability statement drops you straight into Settings to set up
their codes, and the client banner's "no profile yet" hint is a one-click button
to that same editor instead of a dead-end message.

**Why it matters:** Coaches were being nagged to "set up your profile" inside a
client workspace with no obvious way to do it — the only path was redoing client
creation. This makes profile setup the deliberate first step and reachable any
time from the banner.

**SEO angle:** *GovCon consultant tools, manage multiple clients, coach mode.*

**Proof:** `StartHereCard` hides when `getActiveWorkspace()` is set (client mode);
`ClientWorkspaceBanner` renders an actionable "set up their codes & keywords →"
button → Settings when the client profile is empty; `CoachPanel.addClient` routes
to `/app?panel=settings` unless the pasted capability statement actually produced
NAICS/keywords (`seeded` with real codes). Typecheck + full build pass.

---

## Coach Mode — name-only clients always get a profile row (guard)

**What it does (plain English):** When a coach adds a client without pasting a
capability statement (or the text produced no codes), Mindy now writes a minimal,
empty profile row for that client immediately. The client always exists in the
single source-of-truth table, so reads never come back blank-by-accident and the
"set up their profile" flow has a real row to fill in. Alerts stay off until the
coach actually adds codes, so nobody gets emailed an empty profile.

**Why it matters:** Previously a name-only client had NO profile row at all — the
client view looked broken, and (combined with a header bug) a save could even land
on the coach's own account. This guard closes that gap at the source.

**SEO angle:** none — internal reliability fix.

**Proof:** `ensureClientProfileRow()` in `src/app/api/app/coach/route.ts` upserts an
empty-targeting row (`alerts_enabled:false`, `ignoreDuplicates:true`) whenever
`add_client` doesn't produce real NAICS/keywords. Typecheck + full build pass.

---

## Member Access v2 — verify-before-grant (off-link purchases)

**What it does (plain English):** Rebuilt the Command Center's Member Access into
a real member directory with a verify-before-grant flow, built for purchases made
OUTSIDE the Stripe checkout link (manual sales, invoices, wires, in-person
bootcamp, comps, bundles). Tier tabs with live counts (All / Pro / Team / Free), a
browsable member list, and on lookup it shows the person's current Mindy access
NEXT TO their real Stripe record (amount paid, active subs, refunds) plus a
plain-English verdict — ✅ paid, safe to grant · ⚠️ no Stripe payment, pick a
source · 🚫 has a refund, confirm. Granting without a clean Stripe payment requires
choosing how it was verified (Invoice / Wire / Bootcamp / Comp / Bundle / Other) +
a note, captured in the audit.

**Why it matters:** The old version was a blind email box with no context — you
couldn't see who had what, and you flipped access without knowing if the person
actually paid. Enterprise SaaS provisions manual access by reconciling against the
payment source of truth and leaving an audit trail; this does exactly that.

**SEO angle:** none — internal admin tooling.

**Proof:** `member-grants.ts` adds `getTierCounts`, `listMembers`,
`getStripeVerification` (server-side Stripe), and `computeVerdict`. Verified on live
data: 1,082 members (23 Pro / 4 Team / 1,055 Free); a known comp account
(advocate, no Stripe payment) correctly returns verdict=warn, requiresReason=true.
Audit row extended with grant_source + note (idempotent column add). Typecheck +
full build pass.

---

## Member Access — comp/advocate/partner auto-labels (verdict enhancement)

**What it does (plain English):** When you look up a known non-customer account in
Member Access — a comp/testimonial demo, an advocate (creator with complimentary
Pro), or a partner contact — it now shows a clean violet "complimentary Pro" label
and a green verdict instead of the scary "⚠️ no Stripe payment" warning. The grant
source pre-fills to "comp" with the account's class as the note, so the operator
doesn't have to classify a known account. Regular off-link accounts still get the
warning + required source.

**Why it matters:** These accounts intentionally have no Stripe payment (they're
complimentary by design). Flagging them as "unverified" was noise; now the tool
recognizes them and explains why no payment is expected. A refund still overrides
to the block verdict — known status never hides a real problem.

**SEO angle:** none — internal admin tooling.

**Proof:** `classifySpecialAccount()` reads the existing comp/advocate/partner
registries (campaign-exclusions, advocate-accounts, partner-referrals);
`computeVerdict()` short-circuits to an ok-level label for them (unless refunded).
Verified live: customer B → "Advocate — (name removed) — complimentary Pro" (no
reason required); [email removed] → "Comp / testimonial"; a random email still
warns + requires a source. Typecheck + full build pass.

---

## Command Center — live "Refresh purchases" + fixed Stripe sync timeout

**What it does (plain English):** The $100K-goal MRR widget reads a Stripe cache
that's refreshed nightly, so a new purchase used to lag up to a day — and worse,
the nightly sync was timing out, so it was even staler. Two fixes: (1) a "↻ Refresh
purchases" button on the Command Center goal card pulls the latest Stripe data on
demand and re-reads the number, so the team sees a new sale immediately; (2) the
nightly sync no longer times out.

**Why it matters:** The team runs launch off this dashboard; a purchase number
that's a day behind (or stuck) erodes trust in every other number on the page.

**SEO angle:** none — internal ops.

**Proof:** The sync was timing out at the dispatcher's 290s budget because it
walked all ~800 customers with a 1s sleep per page before subscriptions. New
`subscriptions-fast` path syncs subscriptions only, self-heals the customer FK
inline, and BULK-upserts — measured end-to-end at **6.4s, 0 errors** (was 290s+
timeout). `?full=1` keeps the deep customers sync for periodic runs. Cache verified
current (90 active subs). Typecheck + full build pass.

---

## "Set up my Mindy" — Auto-setup populates your real surfaces (My Market → receipt)

**What it does (plain English):** Instead of a separate "My Market" page that
re-aggregated everything in one place, Mindy now has a one-click "✨ Set up my
Mindy" that puts what it found into the surfaces you actually work in. v1 fills My
Target List with the agencies buying in your market — each carrying its sources
sought, events, and contacts in context. Then it shows a short receipt ("added N
agencies → Open My Target List"). It's ADD-ONLY: it never overwrites anything you
set by hand, so the customize ("Sport") path always survives. Power users who want
to build it all themselves still can.

**Why it matters:** This is the standard-setup-vs-customize pattern every good SaaS
offers on first open. It SIMPLIFIES Mindy — "My Market" is removed from the sidebar
(one less destination to manage), data stays in context next to the agency it
describes, and a new user goes from empty to a working Target List in one click.

**SEO angle:** *automatic GovCon market setup, done-for-you federal target list.*

**Proof:** `/api/app/auto-setup` reuses the existing target-market-research scan +
the existing user_target_list write (no new tables/columns); add-only via the
table's unique constraint (23505 → skipped). Sidebar `my-market` item removed; the
Dossier panel becomes the receipt with a deep link. Typecheck + full build pass.

---

## Settings — one "describe what you do" box (no more NAICS-vs-PSC guessing)

**What it does (plain English):** Settings used to show three separate boxes —
NAICS, PSC, and Keywords — and users didn't know which to use or which codes to
pick. Now there's ONE box at the top: "Not sure of the codes? Describe what you
do." Type "drone repair" → Mindy returns the matching NAICS *and* PSC codes
together (grounded in real USASpending awards), each as a tap-to-add chip. The
individual code fields collapse under a "Fine-tune codes manually" expander for
power users.

**Why it matters:** It's the same pattern that already works in Market Research,
brought to Settings where the confusing three-box layout lived. Most users never
touch a code field again — they describe their work in plain words and tap the
suggestions. Simplifies the highest-friction screen in onboarding.

**SEO angle:** *easy NAICS code finder, describe your business get codes, GovCon
profile setup.*

**Proof:** Reuses POST /api/suggest-codes (returns naicsSuggestions +
pscSuggestions from USASpending). Verified: "drones" → 336411 Aircraft Mfg
($68.9M), 334511 Navigation/Guidance ($41.6M) + PSC 1550 Unmanned Aircraft.
Manual NAICS/PSC/Keyword fields collapse by default. Typecheck + full build pass.

---

## SMS alerts when your tracked pursuit changes (amendments / deadline moves)

**What it does (plain English):** When you're tracking a federal opportunity and
the agency changes it — moves the response deadline, posts an amendment, cancels
it, or awards it — Mindy can now **text you**, not just email you. Turn on SMS in
your notification settings, add your phone, and the moment Mindy detects a change
on a pursuit you're tracking/pursuing/bidding, you get a short text:
*"Mindy: 2 updates on your tracked pursuits. [Title]: Deadline moved May 12 → May
19 | [Title]: Amendment posted. getmindy.ai/app"*

**Why it matters:** Amendment and deadline changes are time-sensitive — a moved
deadline you find out about a day late can cost you the bid. Email is easy to miss;
a text isn't. This is the "don't lose a bid to a change you didn't see" channel.
Built on the existing pursuit-change detection (it already emails a digest) — the
SMS is the same owner-attributed, deduped alert delivered where you'll actually
see it. Opt-in; the full digest still comes by email.

**SEO angle:** *federal contract amendment SMS alert, RFP deadline change text
notification, SAM.gov pursuit change alert, never miss a solicitation amendment.*

**Proof:** `src/app/api/cron/pursuit-changes/route.ts` sends an SMS alongside the
email digest when the owner has `sms_enabled` + `phone_number` in
`user_notification_settings`. New reusable primitive
`sendRawSMS(phone, body)` in `src/lib/briefings/delivery/sender.ts` (reuses the
Twilio client + E.164 normalization + messaging-service logic from briefing SMS).
Owner-attributed + deduped via the existing `changesByUser` map; response reports
`smsSent`. Fires via the dispatcher (`pursuit-changes` cron_jobs row, `*/15`) —
zero new vercel.json crons (Cron Dispatcher Phase 2). Typecheck: 0 errors.

---

## SMS opt-in now in Settings (turn on pursuit-change texts)

**What it does (plain English):** The SMS amendment alerts now have a switch.
Settings → notifications has a "Text me when a tracked pursuit changes" toggle;
flip it on, enter your phone, hit save. From then on, when Mindy spots an
amendment / deadline move / cancellation on a pursuit you're tracking, you get a
text — no more digging through email for the change that decides your bid.

**Why it matters:** The backend shipped first; this is the surface that makes it
reachable. Opt-in and self-contained — the SMS toggle saves on its own, so a phone
typo never blocks saving your NAICS/keywords (and vice-versa). Phone numbers are
validated + normalized to E.164 server-side before any text is sent.

**SEO angle:** *enable SMS contract alerts, GovCon text notifications setup, phone
alerts for federal opportunity changes.*

**Proof:** `UnifiedSettingsPanel.tsx` renders the toggle + phone field under Email
Frequency; loads current state from GET /api/briefings/preferences; saves via POST
(server validates/normalizes the phone, clears it on disable). Reaches the
pursuit-changes SMS path shipped in the prior commit. Typecheck 0 errors; full
production build passes.

---

## SMS pursuit-change alerts — compliant double opt-in (verify + consent)

**What it does (plain English):** Settings now has a proper "Text me when a tracked
pursuit changes" opt-in. You enter your phone, tap **Send code**, get a 6-digit
code by text, enter it, and only THEN do SMS alerts turn on — with a green
**✓ VERIFIED** badge. The form shows the required consent language (msg & data
rates, reply STOP/HELP, consent not a condition of purchase) with links to Terms
and Privacy. Turn it off anytime; re-enabling requires a fresh verify.

**Why it matters:** This is how real SaaS ships SMS. It proves the number is real,
reachable, and consented BEFORE anything is sent — no texting a typo'd or
unconsented number. It's also a compliance requirement: TCPA/CTIA + carrier A2P
10DLC rules mandate documented consent. Texts route through GoHighLevel, where our
A2P 10DLC brand + verified sending numbers already live (not a raw unregistered
number that carriers would filter).

**SEO angle:** *verified SMS alerts, opt-in text notifications GovCon, secure phone
verification, TCPA-compliant contract alerts.*

**Proof:** `UnifiedSettingsPanel.tsx` double opt-in flow → `POST /api/app/sms/verify/send`
(6-digit code via crypto.randomInt, 10-min expiry, rate-limited 5/hr, texted through
GHL with consent+STOP/HELP language) → `POST /api/app/sms/verify/check` (validates
code, activates sms_enabled+phone_verified). `src/lib/ghl/sms.ts` sends via GHL
Conversations API (verified live: real code delivered to a test phone). pursuit-changes
gates on phone_verified=true AND sms_opted_out=false. Typecheck 0 errors; production
build passes.

---

## DIBBS — DLA small-buy RFQs, now searchable inside Mindy

**What it does (plain English):** A new **DIBBS** tab in the sidebar lets you search
the DLA Internet Bid Board — the ~3.3M small-buy solicitations (NSN/parts RFQs) the
Defense Logistics Agency posts on its OWN board, which never show up on SAM.gov.
Search by keyword, National Stock Number (NSN), or Federal Supply Classification
(FSC); results sort soonest-deadline-first and hide already-closed RFQs by default.
Each result shows the description, NSN/FSC, quantity, bid deadline, and a direct link
to the RFQ page and solicitation PDF.

**Why it matters:** SAM.gov shows maybe 20% of what the government actually buys.
DLA's high-volume commodity purchases live on DIBBS behind a login/EULA wall that
blocks normal search — so most small businesses never see them. For a supplier,
manufacturer, or distributor, that's the entire addressable market hidden from view.
Mindy now brings that board inside the same app where you already track SAM
opportunities, so you can find part/commodity work without logging into a separate
government portal. This is the kind of feed the up-market intelligence platforms
(e.g. HigherGov) treat as a paid first-class source; Mindy makes it a native tab.

**SEO angle:** *DLA DIBBS search, NSN opportunity search, FSC solicitations, DLA
small-buy RFQs, federal parts contracts, DIBBS bid board, defense supplier
opportunities.*

**Proof:** Sourced via a maintained third-party scraper (Apify
`parseforge/dibbs-rfq-scraper`, US residential proxy — the documented way past the
DIBBS WAF) into the `dibbs_rfqs` table (solicitation #, NSN, FSC, description,
quantity, deadline, PDF). `GET /api/app/dibbs` searches it (authed via
requireMIAuthSession; keyword/NSN/FSC filters, soonest-deadline sort, expired hidden,
paginated); `DibbsPanel.tsx` renders it in the sidebar (Pro tier). Steady-state refresh
runs daily via the `sync-dibbs` dispatcher cron. **Verified live on production:**
`sync-dibbs` returned `{"success":true,"fetched":5,"upserted":1}`, and real DLA Troop
Support RFQs (e.g. SPE1C1-26-Q-0325, NSN 8415-01-534-8411, helmet liner) confirmed in
the table. Ingest dedupes by solicitation_number (idempotent). Typecheck 0 errors.

---

## Vault: Capability Statement → Structured Sections (July 2, 2026)

**What:** When you upload a capability statement to your Vault, Mindy now reads it
and pulls it apart into the Vault's structured sections — your **Overview**, your
**Past Performance** contracts, and your **Capabilities** — and shows them to you in a
review screen. You check off what's right (uncheck anything wrong) and save it all to
your Vault in one click. No retyping your whole cap statement into forms.

**Why:** Every contractor already has a capability statement — it's the one document
they've polished. But that value was trapped as a flat PDF. Retyping it into
Overview/Past-Perf/Capability forms is exactly the friction that leaves a Vault empty,
and an empty Vault means generic proposal drafts. Turning the cap statement into
structured, editable Vault data means Mindy writes proposals grounded in your real
past performance and capabilities — not placeholders. Same parse→review→save pattern
as the Key Personnel resume upload: fast intake, human confirms, nothing auto-committed.

**Honesty note:** The old "parse into editable sections" copy on this upload card
promised structured section-splitting the code didn't actually do (it only extracted
flat text). This feature makes the promise true rather than rewriting the copy to be
smaller — the cap statement now genuinely powers the structured Vault.

**SEO angle:** *capability statement parser, capability statement to proposal, import
capability statement, GovCon Vault, federal past performance library, auto-fill
proposal from cap statement.*

**Proof:** `POST /api/app/vault/documents/parse` (authed via `verifyUserOwnsEmail`)
loads the already-extracted text of an uploaded `cap_stmt` doc and runs
`callLLM({ job:'reasoning' })` (gpt-4o-mini-first cost chain) with a strict schema +
a hard "use ONLY text present in the document, NEVER invent a contract/agency/value"
rule (grounds every fact in the source, per the #1 quality principle). It returns
suggested Overview / Past Performance[] / Capabilities[] — and writes NOTHING. The
`ParsedDocReview` modal in `VaultPanel.tsx` lets the user select which items to keep;
each accepted item POSTs to the existing structured routes (`vault/identity`,
`vault/past-performance`, `vault/capabilities`), reusing them with zero new tables.
A "Pull into sections" button also re-parses any already-uploaded cap statement.
Typecheck 0 errors, lint clean.

---

## Vault Cap-Statement Parser v2 — Identity fields + gpt-4o (July 2, 2026)

**What:** The capability-statement parser now also pulls your **company front-matter**
into the Vault's Identity tab — UEI, CAGE, DUNS, year founded, socioeconomic
certifications (8(a), SDB, MBE, WOSB, HUBZone…), NAICS codes, headquarters, primary
point of contact, website, office address, and bonding capacity — in addition to the
Overview, Past Performance, and Capabilities it already extracted. One upload now
populates the *whole* Vault, and the review screen shows every field so you confirm
before saving.

**Why:** A cap statement's top block IS the Identity tab — the exact facts proposals
need to fill "Responsible Office / Contact Person," registration numbers, and set-aside
eligibility. Leaving them as a flat PDF meant the user still hand-typed their UEI/CAGE/
NAICS. Now the single most-reused document fills the single most-referenced Vault
section. Bonus: extracted NAICS additively seed the user's daily-alert filter (never
overwriting tuned picks), so uploading a cap statement can start matching opportunities.

**Model:** This one user-triggered, high-value parse opts UP from gpt-4o-mini to full
**gpt-4o** (via a new per-call `openaiModel` override on `callLLM` — the global default
is unchanged, so every other call keeps cost discipline). On a real 2-page tribal-8(a)
cap statement gpt-4o pulled 4 certifications where mini caught 2, plus all 8 NAICS,
CAGE, DUNS, contact, and bonding — verified against the source.

**Grounding guard:** gpt-4o-mini tended to CONSTRUCT a website URL from the contact's
email domain. The route now only keeps a `website` whose host string literally appears
in the extracted document text — an invented URL is dropped, a real printed one is kept.
(Tested: the real `https://wiipica.mn-e.com` printed in the doc passes; a fabricated one
would not.)

**SEO angle:** *capability statement to SAM profile, extract UEI CAGE from cap statement,
auto-fill company identity GovCon, NAICS from capability statement, federal contractor
profile builder.*

**Proof:** `/api/app/vault/documents/parse` schema extended with an `identity` object
(18 fields mapping 1:1 to the Identity route's WRITABLE_FIELDS); code-level validators
keep only 6-digit NAICS and grounded websites. The `ParsedDocReview` modal renders a
"Company Info → Identity" block; on save, Overview + Identity merge into ONE
`vault/identity` PUT (upsert preserves untouched columns). Verified end-to-end against a
real cap statement: Identity 18-field extract accurate, 9 past-perf, 9-10 capabilities,
no fabrication. Typecheck 0 errors, lint clean.

---

## Vault: transactional cap-statement commit endpoint (July 2, 2026)

**What:** The "Save to Vault" step of the capability-statement import is now a single
server call instead of ~30 separate ones. When you confirm the reviewed sections,
Mindy sends them once to a commit endpoint that validates + normalizes every value
server-side, writes all rows in a batch, and returns an honest summary of exactly what
saved and what was skipped (with reasons).

**Why (the long-term fix, not another patch):** Every earlier import bug was the same
shape — the browser hand-assembled dozens of POSTs, each re-deriving how to map parser
output to database columns, and any mismatch (a currency string hitting a numeric
column, a "2022-2025" period vs two date columns, a subcontract row missing an agency)
failed silently and partially, dropping rows with no error the user could see.
Centralizing the write in one transactional endpoint kills that whole class: coercion
lives once next to the columns (and is reused by the manual Vault forms), one call
returns one authoritative result, and a batch insert means one bad row can't strand the
rest. Verified end-to-end on a real 2-page cap statement: 15 past-performance rows (with
dollar values AND full scope paragraphs) + 10 capabilities, 0 dropped.

**SEO angle:** *capability statement import, bulk past performance upload, GovCon Vault
data import, federal past performance database, cap statement to proposal library.*

**Proof:** `POST /api/app/vault/documents/commit` (authed via `verifyUserOwnsEmail`)
takes the kept selections + document_id, runs `src/lib/vault/normalize.ts`
(`parseCurrency`, `splitPeriod`, `normalizePastPerf/Capability/Identity` — currency
strings → numeric, period string → start/end dates, missing agency → visible
placeholder not a 400, bullet-list competency with no sentence → still saved, website
kept only if its host is in the doc), batch-inserts past-performance + capabilities
(per-row fallback if the batch errors), upserts identity (with additive NAICS→alerts
sync), and returns `{ saved, skipped:[{item,reason}] }`. The review modal now makes ONE
call and shows the server's summary; a partial/failed save raises an explicit alert
listing each skipped item. The old client-side field mapping (30 POSTs) is gone.
Verified against the real Tavares doc: 15 PP + 10 caps, 0 skipped. Typecheck 0, lint clean.

---

## Free-tier "data behind glass" previews (2026-07-02)

**What:** Free users clicking a Pro-locked panel no longer hit a blank upgrade wall. They now see the feature — either their OWN data read-only, or a real match count + blurred sample rows — with one clear upgrade action. Shipped across My Pursuits, Expiring Contracts, Upcoming Buys, Contractors, and Decision Makers. A reusable `LockedPreview` shell + `PipelinePreviewFree` (their tracked pursuits, read-only) + `CatalogTeaserFree` (count + blurred rows).

**Why:** Mature enterprise SaaS never walls a user off from their own data (HubSpot/Salesforce) or hides a valuable catalog behind a modal (Apollo/ZoomInfo "N results found, blurred"). Seeing the data — or the volume of matches — is the highest-converting free→paid moment. A blank "upgrade to unlock" modal converts far worse than "2,341 expiring contracts match you → unlock."

**SEO / positioning:** Reinforces "Mindy shows you the market" — even free users feel the depth (real counts from 88K SAM opps, 317K contractors, 7,800+ forecasts, federal contact directory) before paying.

**Proof:** Real counts pulled live from the same endpoints the paid panels use — verified on getmindy.ai: recompete NAICS 236220 → 440 expiring contracts; contractors NAICS 236220 → real totalCount + real company names (e.g. "BL HARBERT INTERNATIONAL LLC"). No fabricated numbers or rows — blurred rows are real records obscured with CSS, never invented (rule #1). Endpoints are auth-gated (not tier-gated), so a logged-in free user gets a genuine profile-scoped count.

---

## Proposal Assist: semantic requirement→evidence weave (2026-07-02)

**What:** When Mindy drafts a proposal or Sources Sought response, it now connects
the RFP's actual requirements to YOUR real past performance — semantically, by
meaning, not keyword overlap. For each requirement in the compliance matrix, Mindy
finds the specific contracts / capabilities in your Vault that support it and tells
the draft to cite THAT contract for THAT requirement, one-to-one. Where your Vault
has nothing to support a requirement, Mindy flags it as an honest gap to fill in —
it never manufactures experience you don't have. The result: drafts that read like
"our $5.3M abatement scope on South Street Landing demonstrates the hazardous-material
handling this notice requires," not a generic "proven track record."

**Why:** A federal evaluator scores you requirement-by-requirement. A draft that
dumps your whole past-performance list and hopes the reader connects the dots loses
to one that maps each shall to a named, relevant project. Top proposal shops do this
by hand (the Shipley "requirement → response → proof" thread); Mindy does it
automatically from your Vault. It's also the honest version: it brackets what you
can't prove instead of bluffing, which is what keeps a response from getting tossed
for an unsupportable claim.

**How it works (the enterprise pattern):** Every Vault item (past performance,
capabilities, key personnel) is embedded into native Postgres pgvector. For each
requirement, Mindy runs a hybrid search — semantic vector recall (catches meaning:
"asbestos abatement" ↔ "hazardous material remediation" with no shared words) fused
with exact keyword/code recall (catches the precise NAICS, PSC, "8(a)", clearance) —
then an AI reranker picks the best 3–5 and writes the one-line "why this fits." Every
citation is a real Vault row; a fabrication guard + an automated eval gate (blocks any
deploy where the matcher cites evidence not in the Vault) enforce rule #1.

**SEO angle:** *AI proposal writing federal, RFP requirement compliance matrix,
past performance matching, Shipley proposal method AI, government proposal automation,
capability to requirement mapping, federal proposal evidence.*

**Proof:** `src/lib/proposal/evidence-match.ts` (hybrid vector+lexical retrieval,
RRF fusion, LLM rerank) + the `match_vault_evidence` pgvector RPC, woven into the v2
drafter (`src/lib/proposal/v2.ts`). Verified live against a real construction/abatement
Vault: the asbestos requirement mapped to the three real asbestos-abatement contracts
(South Street Landing, Longmeadow HS, Easton Building), historic-rehab → Boott Cotton
Mills historic windows, general renovation → Poff Federal Building — each with a cited
rationale — while a FedRAMP cloud-hosting requirement was correctly returned as an
honest gap (no cloud evidence in a construction Vault). Automated grounding eval
(`npm run eval:evidence-match`) gates predeploy: 4 requirements, 3 grounded matches,
1 honest gap, 0 fabrications. Typecheck 0.

## Stay-up-during-an-outage: last-good data on the market feeds (2026-07-03)

**What:** When the underlying data service has a hiccup, Mindy's Expiring Contracts
and Market Dashboard no longer go blank or throw an error. They keep showing your
most recent results with an honest, timestamped notice — *"Showing saved data from
2:14 PM today. Live updates are catching up."* — and a Retry button. The moment the
service recovers, the next load quietly returns to live data and the notice clears.
You're never staring at a spinner or a broken panel wondering if it's you or us.

**Why:** BD work doesn't stop because a database provider is having a rough hour. A
counselor mid-demo, or a contractor checking recompetes before a deadline, needs to
keep moving — and they need to KNOW whether what they're looking at is live or a few
minutes old, not guess. The mature-SaaS answer is "data behind glass, honestly
labeled," never a blank wall: show the last good view, tell the truth about its age,
and recover automatically. The alternative — a 500 error or an empty list — reads as
"the product is broken" even when the fix is entirely on the infrastructure side.

**How it works:** Every successful load of a market feed is cached as a "last-good"
snapshot in a store that lives OUTSIDE the primary database (so it survives the exact
outage it's meant to cover), keyed per filter and per user so no one ever sees another
account's view. If a later request can't reach the database, the route serves that
snapshot at a normal 200 with the real capture time attached; the panel renders it and
shows the timestamped banner. First-ever outage for a brand-new filter (nothing cached
yet) still fails honestly with a "temporarily unavailable, try again" — no fake data,
ever. It's the same "be honest about state" discipline as the rest of Mindy.

**SEO angle:** *government contracting software reliability, federal opportunity
dashboard uptime, GovCon tool outage resilience, always-on contract intelligence.*

**Proof:** `src/lib/resilience/last-good.ts` (Vercel KV + in-memory snapshot, KV
failures degrade to null and never break the route), wired into `/api/recompete` and
`/api/mi-dashboard` with a shared `StaleDataBanner` on the Expiring Contracts panel and
the Market Dashboard. 9 unit tests lock the save/read round-trip, memory→KV fallback
order, KV-failure-never-throws, and the honest-timestamp envelope; full suite 126/126
green, typecheck 0. Built in direct response to the 2026-06-30 Supabase multi-region
compute incident, which had been turning data-backed routes into 500s / 25s timeouts.

## Indexed keyword search on the opportunity feed — faster alerts, lighter load (2026-07-03)

**What:** The keyword half of opportunity matching — how Mindy catches an opp that
mentions "drone" or "environmental remediation" even when it's filed under a NAICS
you don't track — now runs on a proper full-text search index instead of scanning
every row. Same matches, far less work: the database finds keyword hits by index
lookup rather than reading all ~88,000 cached opportunities top to bottom on every
search. Users don't see a new button; they see alerts and dashboard searches that
stay fast and reliable even when thousands of profiles refresh the same morning.

**Why:** The old approach used a "contains this text anywhere" filter (a leading-
wildcard match) that no database index can accelerate — so each keyword search read
the entire opportunity table. Run once per user across daily alerts and the nightly
snapshot jobs, that's thousands of full-table scans stacked on the same hours, which
is exactly what saturates a database's disk-I/O budget and causes the slow-downs and
timeouts we saw on 2026-06-30. Moving to an indexed full-text match is the structural
fix: it collapses each scan into a targeted lookup, cutting both steady-state and
spike load so the platform stays responsive as the user base grows.

**SEO angle:** *federal opportunity keyword search, government contract full-text
search, SAM.gov opportunity matching speed, scalable GovCon alert engine.*

**Proof:** migration `20260703_sam_opportunities_fts.sql` adds a generated `search_tsv`
tsvector column (title + description) + a GIN index to `sam_opportunities`;
`applySamCacheFilters` in `src/lib/briefings/pipelines/sam-gov.ts` swaps the
`title.ilike.%kw%` / `description.ilike.%kw%` pair for an indexed `search_tsv.fts`
match, preserving the NAICS-OR-keyword semantics (the "drone problem" fix). Gated
behind `SAM_FTS_KEYWORDS` (default off → identical ILIKE behavior) so it can ship
before the migration runs and flip on the moment the column exists — a reversible,
no-redeploy switch. Root cause surfaced by a cron DB-load audit; typecheck 0.

## Never lose a free-alert signup to an outage — capture-and-complete (2026-07-03)

**What:** If someone signs up for Mindy's free alerts during a rare data-service
outage, they no longer hit a broken form or a 30-second hang. Their email is
captured instantly, they see an honest "You're on the list — we'll email your
setup link shortly," and Mindy finishes creating the account automatically the
moment service is restored. Zero lost signups, no "try again later" dead end.

**Why:** A stale dashboard is an inconvenience; a broken signup is a customer you
never get. Account creation genuinely needs the database (it mints an auth user +
setup link), so during an outage it can't complete in real time — but the one thing
you must not do is drop the prospect. The mature-SaaS pattern is capture-then-
complete: take the email into a store that survives the outage, tell the person the
truth, and finish the job on recovery. It turns the single most costly outage moment
(a new user bouncing forever) into a short, honest delay.

**SEO angle:** *reliable signup during outage, resilient SaaS onboarding, free
federal contract alerts signup, no-lost-leads architecture.*

**Proof:** `src/lib/resilience/signup-queue.ts` (Vercel KV buffer that survives a
Supabase outage), wired into `src/app/api/auth/mi-signup/route.ts`: the
`supabase.auth.admin.generateLink` call is bounded to 6s (was hanging 30s), and on
failure the email is queued + a friendly "you're on the list" (`queued:true`) is
returned instead of an error; the signup success screen renders honest "saved your
spot" copy for queued signups. `src/app/api/admin/drain-signup-queue/route.ts`
replays the queue through the real signup path on recovery (GET=preview count,
POST=drain, re-queues on transient failure). 9 unit tests (enqueue→drain FIFO, cap,
KV-failure-never-throws, bad-entry drop); full suite 135/135, typecheck 0.

---

## Infrastructure Resilience — Graceful Degradation + Early Warning (2026-07-05)

**What:** When Mindy's database has a slow moment or an outage, the app now keeps
working instead of showing a dead page. The eight busiest read screens (forecasts,
your daily-intel dashboard card, market scanner, SBIR, grants, recompetes, market
intel, pursuit-change alerts) serve their most recent good data with an honest
"as of {time}" note, and a new database health-watch alerts the team the moment the
DB starts to degrade — not hours later.

**Why:** Reliability is a buying signal for a paid workflow tool. GovCon BD doesn't
stop because a vendor's database hiccuped, and neither should Mindy. A June–July 2026
platform incident showed the value: the signup-capture layer saved 17 real prospects
mid-outage, and this work extends that same "never lose the user, never show a dead
screen" principle across the app's core reads.

**SEO / positioning:** "reliable federal contracting platform", "government
contracting software uptime" — durability as a differentiator vs. brittle single-tool
scrapers. Ports cleanly to AWS GovCloud (ElastiCache/RDS) for the FedRAMP path.

**Proof:** 8 read routes serve last-good on an upstream outage (only infra failures
are masked — real bugs still surface, locked by unit tests); an hourly db-health-watch
cron alerts on any healthy→degraded→down transition (rate-limited, KV-backed so it
survives the outage it watches). 153/153 unit tests pass, 0 type errors. Pattern
mirrors how GovWin/HigherGov-class players run: separate data planes + a monitored DB.


---

## Data Trust: Vault Export + Delete (Phase 1.1/1.2) — 2026-07-05

**What:** You can now export your entire Mindy vault as a single file, and
permanently delete it — yourself, anytime. Every company, contract, capability,
team member, and uploaded document you've stored is yours to take or remove, with
one click, no support ticket.

**Why:** Your vault holds your most sensitive information — EINs, CAGE codes,
security clearances, real contract references, pricing. Customers asked, plainly,
"is my data safe, and can I get it back out?" Ownership you can act on is the
answer. It's also table-stakes for enterprise and a real fix: account deletion
previously left vault data behind — now it's fully removed, files included.

**SEO / positioning:** "export my data", "delete my data", "data ownership" —
trust as a feature. Your data, your control; we're the application layer that
protects it, not a place it gets stuck.

**Proof:** GET /api/app/vault/export returns your complete vault as JSON (owner-
scoped by authenticated identity). DELETE /api/app/vault?confirm=DELETE hard-
deletes every vault row + private Storage file you own. One shared canonical
definition (src/lib/vault/vault-data.ts) backs export, self-serve delete, AND
admin account-deletion — so the "we delete everything" promise can't drift out of
sync again. 9 unit tests lock owner-scoping (never an unscoped wipe) + completeness
+ resilience. 162/162 suite, 0 type errors.

---

## Data Trust: Database-Level Vault Isolation (Phase 1.3) — 2026-07-05

**What:** Your vault data is now isolated at the database level, not just in
application code. A row-level security backstop means the tables holding your
EINs, CAGE codes, security clearances, and contract references can only ever be
read by Mindy's own authenticated server — never by any public or client-side
key, even if application code had a bug.

**Why:** Defense in depth. Application-code checks are the front door; database
RLS is the vault door behind it. Enterprise buyers and regulated teams expect
both. This closes the last of three data-trust gaps identified in a July 2026
self-audit, so every claim on the trust page maps to an enforced control.

**SEO / positioning:** "database-level data isolation", "row-level security",
"your data can't leak across accounts" — provable isolation, not a promise.

**Proof:** RLS enabled + FORCE'd on all 5 vault tables with a service-role-only
policy (`20260705_vault_rls_backstop.sql`). Verified before/after: the public
key could read the vault pre-migration; post-migration it is BLOCKED on 5/5
tables while the app reads all 210 rows normally. Isolation is now enforced by
Postgres itself, the same defense-in-depth pattern used by GovWin/HigherGov-class
platforms.

---

## Data Trust: "Your Data Is Yours" Page + Vault Trust Cues (Phase 2) — 2026-07-05

**What:** A plain-language trust page (/app/trust) that tells customers exactly
how Mindy protects their vault — and a lock cue right inside the vault ("Only you
can see your vault · Export · How your data is protected") where the reassurance
matters most. Every claim maps to a control we actually shipped: database-level
isolation, no model training, permission-filtered AI retrieval, private files,
one-click export, one-click delete.

**Why:** Customers asked, in their words, "is my data safe in here?" A trust page
that overclaims is a liability; this one only says what's enforced. Trust you can
verify is a buying signal — and, for a company built to sell, provable data
protection is direct valuation upside.

**SEO / positioning:** "is my data safe", "data ownership", "export my data",
"we don't train on your data" — trust as a feature, stated where the customer
feels the risk (at upload), not buried in a legal policy.

**Proof:** /app/trust lists six promises, each paired with its mechanism (RLS,
no-training tiers, owner-scoped retrieval, private storage, export, delete) plus
an honest "what we're still building" note (org workspaces, in-boundary gov
deployment). The vault header links straight to a working export. Backed by the
Phase 1 enforcement (delete gap closed, export shipped, RLS backstop proven,
strong-auth on all vault routes). 162/162 tests, 0 type errors, 0 lint.

---

## Data Trust: No-Training Provider Guarantee (Phase 3.1) — 2026-07-05

**What:** Any AI request that carries your vault data is now locked, in code, to
a vetted allow-list of providers that don't train on it — and it can't fall back
to an unvetted one, even under heavy load. We can tell you exactly which AI
providers ever see your data, because it's no longer "whoever answers first."

**Why:** Customers asked whether their data could end up training someone else's
AI. The honest answer needs to be specific: not just "we use no-training tiers,"
but "your data is restricted to this named list, enforced, with no leak path."
That specificity is the difference between a promise and a guarantee.

**SEO / positioning:** "we don't train on your data", "no-training AI",
"AI data governance" — a concrete, enforced control, not a policy paragraph.

**Proof:** callLLM gained a dataClass: 'sensitive' flag; sensitive calls are
intersected with SENSITIVE_LLM_PROVIDERS (default OpenAI/Anthropic/Groq — grok
excluded) and ignore the LLM_CHAIN override. Applied to all six vault-PII call
sites (evidence match, cap-statement + resume parse, proposal drafter, referee,
chat). 5 unit tests prove a hostile env override can't route PII to an unvetted
provider and that it throws rather than silently falling back. 167/167 tests, 0
type errors.

---

## Data Trust: Vault File Backup (2026-07-05)

**What:** Every file a customer uploads to their vault — resumes, capability
statements, pricing documents — is now backed up daily to a separate, private
location. This closes the one gap in an otherwise fully-backed-up system.

**Why:** Managed database backups (which Mindy has, daily) explicitly do NOT
include uploaded files — only the records that point to them. So the files
themselves had no backup. For documents a customer can't easily recreate, that's
the gap worth closing. Now the database AND the files are both protected.

**SEO / positioning:** "your documents are backed up", "data durability" —
complete backup coverage, database plus files.

**Proof:** A daily cron copies new/changed objects from vault-assets into a
separate private vault-assets-backup bucket — incremental (only new/changed
files each run), copy-only (never deletes from the live bucket), resumable. 6
unit tests lock the safety properties (never deletes live, recurses per-user
folders, skips unchanged, one failure doesn't abort). Pairs with Supabase's
managed daily database backups + hourly DB health monitoring. 173/173 tests, 0
type errors.

---

## SAM Attachment Backfill — Coverage Filter Fix (July 6, 2026)

**What:** Fixed a filter bug in the SAM attachment backfill cron that had silently
stopped it covering ~59% of active opportunities. The nightly sync inserts
`attachments = NULL`, but the backfill filtered only on the older `'[]'` default —
so it reported "no rows left" while 16,976 active opportunities sat with their
attachments never resolved.

**Why it matters:** Attachments (RFPs, SOWs, Q&A) are what turn an alert into an
actionable pursuit. A backfill that thinks it's done while 3 in 5 opportunities are
uncovered is a silent coverage gap — exactly the kind that erodes trust when a user
opens an opportunity expecting the documents.

**Proof:** Verified live against production — the old filter returned `processed: 0`
("No rows left to fetch") despite a measured 16,976 NULL rows; the corrected filter
(`attachments IS NULL OR attachments = '[]'`) now surfaces them. Notice-type
breakdown of the gap: 89% solicitation-family (Combined Synopsis, Solicitation,
Sources Sought) — opportunities that genuinely carry attachments.

**Honest scope:** This fix restores the cron's *visibility* of uncovered rows. A
separate, deeper SAM-API retrieval issue (single-notice re-fetch returning empty) is
tracked for a follow-up — labeled here so we don't overclaim the pipeline as fully
resolved.

---

## SAM Attachment Fetch — Rebuilt on the Working Endpoint (July 6, 2026)

**What:** Rebuilt how Mindy discovers a solicitation's attachments. The old path asked
SAM's search endpoint to re-find each notice's files — but that endpoint returns nothing
for most individual notices, so ~59% of active opportunities had their attachments left
unresolved. The new path calls SAM's per-notice resources endpoint directly and resolves
them reliably, with real filenames (e.g. "Solicitation - N6264926Q0430.pdf").

**Why it matters:** The attachments ARE the opportunity — the RFP, SOW, pricing sheet,
Q&A. A buyer who opens a pursuit and sees the actual documents can act; one who sees an
empty list bounces. Getting attachment coverage right is what makes Mindy's Proposal
Assist and pursuit tracking feel like a real workspace instead of a headline.

**Proof:** Verified live in production — the fixed cron processed 15 opportunities and
resolved 13 with named attachments, 2 genuinely none, 0 failures. The same notices that
returned nothing under the old approach now return their full document set. Three distinct
bugs were found and fixed along the way (a coverage filter, the wrong SAM endpoint, and a
content-negotiation header that silently 406'd every request).

**Honest scope:** The mechanism is fixed and live; the historical backlog (~16,900
opportunities) drains on the daily cron. The Pursuit → Proposal Assist auto-ingest path
uses the same discovery and is queued to move onto the working endpoint next.

---

## Market Dashboard — Deadline Sort Toggle (July 6, 2026)

**What:** Added a sort control to the Market Dashboard so users can order opportunities
by response deadline in either direction — "Due soonest first" (the default bid-now view)
or "Due furthest first" (the plan-ahead / long-lead view). It sits next to the urgency
filter and re-queries the full result set, so it sorts across all matches, not just the
current page.

**Why it matters:** Not every buyer works the same clock. A team scrambling this week
wants what's closing next; a team building a capture pipeline wants the opportunities
posted 6–18 months out — the recompetes and multi-year vehicles they can actually shape.
Locking the list to "soonest first" hid the long-lead work that's often the most winnable.
Giving both directions turns one list into two workflows: react vs. plan.

**Proof:** Verified live in production — "soonest" returns deadlines closing today
(2026-07-06); "furthest" surfaces multi-year opportunities dated out to 2031 (e.g. "Next
Generation Undersea Security Initiative", "DCSA Innovation Gateway"). No-deadline rows
stay at the bottom in both directions.

**Honest scope:** The toggle applies to the Market Dashboard opportunity list
(/app/market-intel). The default remains "soonest first" so nobody's habitual view
changes unless they choose to flip it — the power-user control is additive, not a
reshuffle of everyone's screen.

---

## Coach Mode Add-On — My Clients for Solo Consultants (July 6, 2026)

**What:** A $99/mo add-on that unlocks Coach Mode ("My Clients") on the Pro plan — manage
up to 3 client businesses, each with its own pipeline, target agencies, and market
research. Previously, managing clients required the full Teams tier ($499/mo); now a solo
consultant can add just the client-management capability to their existing Pro plan.

**Why it matters:** A huge slice of GovCon is fractional BD — one consultant running
capture for a handful of small businesses. Forcing them to $499 Teams to manage 2–3
clients was a cliff; many just wouldn't cross it. The $99 add-on meets them where they
are: keep your Pro plan, add the clients you actually have. When they grow past 3 clients,
Teams (now 5 workspaces) is the natural next step, and Enterprise beyond that. It turns a
single price cliff into a smooth ladder — add-on → Teams → Enterprise.

**Proof:** The pricing ladder is deliberately anchored so each rung is a better per-client
deal only when you actually scale: add-on = 3 clients at $99, Teams = 5 clients at $499,
Enterprise = unlimited. The entitlement grants coach access without changing the user's
tier (they stay Pro), and the client cap is a hard, honest limit with a clear upgrade
path — no surprise overage, no silent degradation.

**Honest scope:** The Stripe payment link is being finalized; until it's live the upgrade
button routes to the pricing page and nothing charges. Existing Teams and enterprise
customers are unaffected — the Teams client cap moved to 5, and no current Teams
organization has more than that (the one large org is an Enterprise white-label with
unlimited workspaces).

---

## Hidden Work Discovery — Find Contracts Hiding Under Funny Names (July 6, 2026)

**What:** Mindy now surfaces opportunities that match what you actually *do* — by
meaning, not by keyword. The government routinely bundles scopes and gives them names
nobody would search: a "Building Envelope Services" contract can contain real-estate
leasing, cybersecurity, and construction all at once. A cyber firm searching "cyber"
never finds it. Hidden Work Discovery embeds the full scope-of-work of every open
opportunity and every user's capability profile, then matches them semantically — so
you get "💡 your kind of work" alerts for contracts that never say your words.

**Why it matters:** This is the worst discovery failure in GovCon — missing an
opportunity entirely because it's coded as one thing and titled as another. Title
keywords, description keywords, NAICS, and PSC all fail on multi-scope bundles, each
for a structural reason (a contract gets ONE NAICS, ONE PSC, and a title written by a
contracting officer, not by you). Matching on *meaning* is the only filter that catches
"building envelope = cyber." Until now the engine was built but effectively dark: the
capability vector it needs lived on a profile table only a few dozen power users had
filled in. This release grounds a capability vector for every user who set a real
NAICS or keyword profile — lighting the feature up across the active base.

**Proof:** Verified live in production. The market-side pool holds ~995 open
opportunities with embedded scopes; the user side now has ~1,300+ grounded capability
vectors (up from a handful). Example: a user profiled as residential + commercial
construction with "HVAC, cyber security, IT" keywords is matched to two real
infrastructure-upgrade construction solicitations ("EHRM Infrastructure Upgrades") at
0.58 semantic similarity — opportunities that never appeared in their keyword feed.

**Honest scope:** The match only fires for users who set a REAL profile — a specific
NAICS or a real keyword. We deliberately exclude the default placeholder profile new
users start with (the generic IT/healthcare seed codes), because firing "matches your
capabilities" at someone who never told us their capabilities is noise, not signal. So
the single biggest lever on coverage isn't the matcher — it's getting more users to
spend 30 seconds setting their real NAICS and keywords. The matcher is ready and
proven; it rewards a completed profile.

---

## Deal Flow Board — Team Execution on Your Pipeline (July 6, 2026)

**What:** The pipeline is now a shared team board, not a solo tracker. Assign a pursuit
to a teammate from a real member picker (not a typed email), add collaborators who are
working the deal with you, discuss it in a threaded comment log right on the card, and
filter the whole board with one-click saved views — Due this week, Needs an owner, No
next action, High value, Assigned to me. Owner and collaborator avatars stack on each
row so you see at a glance who owns what.

**Why it matters:** Winning federal work is a team sport — owner, BD lead, capture
manager, proposal writer, teaming partner all touch the same opportunity. Until now the
pipeline tracked opportunities but couldn't coordinate the people working them: one
owner, no collaborators, no discussion, and no way to slice "what needs attention this
week" without hand-filtering. The Deal Flow Board turns Market Intelligence from "alerts
and research" into "team execution" — the workflow layer between finding an opportunity
and winning it. It's also the natural pull into the Teams plan and the Coach add-on:
the moment two people work one board, the shared workspace pays for itself.

**Proof:** Verified live in production. Collaborator assignment persists to the pipeline
row and renders as stacked avatars; the threaded comment log is workspace-access-
controlled (only teammates in the same workspace can read or post); saved views compute
their match counts from the live board so the chip shows the size before you apply it.
Workspace isolation was proven directly — a saved view created in one workspace is not
visible to any other workspace or user. The internal team workspace already runs 67
shared pursuits across 3 members on this exact board.

**Honest scope:** The board is genuinely collaborative today, but most users are still
solo — every feature was built to help the solo operator too (saved views, comments as
a personal log, assignment to yourself), so there's no empty-room penalty. Custom
shared saved views (beyond the five built-ins) are stored per workspace and visible to
teammates; per-view privacy is on by request. Real-time co-editing (live cursors,
instant push) is not included — the board refreshes on load and on save, which is the
right fidelity for BD pace, not a chat app.

---

## Client Data Isolation — What Happens in One Client's Workspace Stays There (July 7, 2026)

**What:** When a coach or consultant switches into a client's workspace in Mindy, every
surface now reads and writes *only that client's data* — their generated proposals,
their Vault documents and key personnel, their pursuit-change alerts, their market
profile. A coach can run ten clients from one login and never see one client's work
bleed into another's, and never see their own work show up inside a client's account.
This release closed every place where a client view could have surfaced the coach's own
records instead of the client's, and made every "save" land in the workspace you're
actually working in.

**Why it matters:** Coach Mode and the Teams plan are only trustworthy if the walls
between workspaces are real. A consultant managing multiple contractors cannot have
Client A's capability statement, past performance, or draft proposals appear in Client
B's account — that's a confidentiality breach, not a bug. The Vault holds a business's
most sensitive material (resumes, pricing boilerplate, teaming relationships), and the
Generated library holds their proposal drafts. Getting workspace isolation exactly right
across the read path (what you see) *and* the write path (where a save goes) is the
foundation the entire white-label coach offering stands on. Without it, "manage all your
clients in one place" is a liability instead of a selling point.

**Proof:** Verified end-to-end on live production with a real coach session. Acting as a
coach with an active client workspace, the client's Generated library, Vault documents,
key-personnel roster, and pursuit-change feed each returned that client's data only — the
coach's own 49 archived proposals and 8 boilerplate documents stayed in the coach's
personal library and were absent from every client view. A full round-trip was run: a
record created while working as the client was stored under the client's workspace,
appeared in the client's Vault, and did **not** appear in the coach's own Vault — the
exact isolation guarantee, proven both directions. A full audit swept every workspace-
aware endpoint; zero client-owned surfaces remain unscoped. Also fixed a cosmetic flash
where switching clients briefly flashed "No profile yet" before the real profile loaded —
it now shows a quiet "Loading…" until the client's actual profile resolves.

**Honest scope:** This hardens *data isolation* — which records each workspace can read
and write. It is not a new permissions/role system: a coach still has full access to
every client they're assigned (that's the point of Coach Mode). Genuinely shared,
content-level caches — e.g. the compliance matrix extracted from a *public* SAM
solicitation, or anonymous "X others are tracking this" opportunity counts — are shared
by design and intentionally not per-client, because they contain no client-private data.
Account-level settings that belong to the logged-in person (SMS phone verification) stay
with that person, as they should.

---

## Sharper Matching — Precise Keywords Beat Broad Ones (July 7, 2026)

**What:** Mindy now tells you when your profile is too broad to be useful, and the
"🔥 Hot Right Now" card only surfaces opportunities that are actually *open* and a
*strong* match to what you do. If your keywords are generic single words —
"management," "technical," "services" — Mindy flags it right on your dashboard and
coaches you toward precise phrases ("program management," "technical writing") that
match far fewer, far more relevant contracts. The hot card no longer shows expired
solicitations or a vague match that only shared a common word.

**Why it matters:** The #1 failure of a market-intelligence tool isn't missing
opportunities — it's drowning you in irrelevant ones. A single word like "management"
appears in the title of 254 open federal notices; the phrase "program management"
appears in 15. Same intent, ~18× the precision. A profile built on generic words
produces hundreds of "matches" you'll never bid, which trains you to ignore the feed —
the worst outcome for a tool you're supposed to check daily. Precision is what makes a
short, trustworthy list you actually act on. And a "hot right now" card is only
credible if it's genuinely current: showing a solicitation whose deadline already
passed is worse than showing nothing.

**Proof:** Verified live in production. Measured against the live opportunity cache:
"program" matched 282 open notices and "management" 254, versus 15 for the phrase
"program management" and 0–4 for other specific phrases — the precision gap the fix
targets. The hot card now requires a future response deadline and a strong match
(a specific phrase, a PSC product-family hit, or an industry-plus-keyword hit); a lone
generic word no longer qualifies. Tested on a real over-broad profile (8 industry
codes across 5 sectors, 5 generic keywords): the card correctly shows nothing instead
of a wrong, expired "Worldwide Project Management" card, and the dashboard now displays
a precision nudge explaining exactly how to tighten it.

**Honest scope:** This sharpens *ranking and guidance* — it does not delete anyone's
keywords or silently change what they search. The broad search still runs for coverage
(you won't miss a mislabeled opportunity); precision is applied to the *highlighted*
surfaces (the hot card, the nudge) where a wrong pick is most costly. The nudge is
advice, not a wall — you can keep any keywords you want. Separately, the "hot right
now" card draws from what contractors across Mindy are actively tracking, so on a
quiet day for your specific niche it may show nothing at all; that's honest (no card
beats a stale one), and a future release may add a purely personal best-fit card that
doesn't depend on other users' activity.

---

## Best Fit For You — Your Single Strongest Open Opportunity, Every Day (July 7, 2026)

**What:** The dashboard now opens with one card: ⭐ **Best fit for you** — the single
open opportunity that most strongly matches what you actually do, with the reason it
fits shown right on it ("✓ matches 'renovation' · PSC Z2BZ · NAICS 236220"). It's
drawn from live, currently-open solicitations, ranked by how precisely they hit your
distinctive keywords, product codes, and industry — not by how many other people
happen to be looking at them. If nothing clears a genuine-strong-match bar, you see
no card (and a nudge to sharpen your profile) rather than a weak guess.

**Why it matters:** A daily tool earns its place by answering one question fast:
"what's the one thing worth my attention today?" The previous version showed the
most-*tracked* opportunity across all of Mindy — which sounds like social proof but
in practice surfaced whatever the crowd had bookmarked, and most of those had already
closed. A "hot" card pointing at an expired solicitation for work you don't do is
worse than nothing: it teaches you to distrust the card. Best Fit flips the basis
from "what's popular" to "what's *yours*, open, and strong" — a personal, current,
explainable pick. And because it shows *why* it fits, you can trust it at a glance and
act, instead of clicking through to figure out if it's relevant.

**Proof:** Verified live in production against real profiles. A contractor profiled
for renovation/remodeling work is matched to "Building 305 Office Renovations" — a
match that hit all three axes (the keyword "renovation," the PSC facility-repair
family, and NAICS 236220 building construction) with a response deadline still open.
The strong-match bar is enforced on relevance alone: an opportunity that only shared a
broad industry code with a generic keyword does **not** qualify, even if its deadline
is soon — so a profile built on vague terms correctly shows no card and is pointed to
the precision nudge instead of being handed a weak match.

**Honest scope:** Best Fit rewards a precise profile — it draws on your distinctive
keywords and product codes, so a profile of only generic words ("management,"
"services") may show no card until you add specific phrases. That's deliberate: a
blank is more honest than a bad pick, and the dashboard tells you exactly how to earn
a strong match. The "how many others are tracking this" count is still shown when it
exists, but now as a small secondary note on your best-fit pick — social proof as a
garnish, never the reason the card was chosen.

---

## Coach Mode: Each Client Sees Their Own Market (Not the Same Generic One)

**What:** In Coach Mode, a coach switches into each client's workspace and pulls a
target list of the agencies most likely to buy what that client sells. This release
corrects a data-quality problem where several demo/practice client profiles carried
generic placeholder industry codes (NAICS) that didn't match the client's actual
business — a woodworking shop tagged with IT and aircraft codes, a staffing firm
tagged as an insurance carrier. Because the codes were generic, two very different
clients resolved to the *same* short list of big federal buyers, which made the tool
look like it wasn't personalizing at all. Each affected profile was re-grounded to a
tight set of real industry codes drawn from the client's own capability keywords, and
every corrected code was validated against live federal award data before it was
saved.

**Why:** The whole promise of Coach Mode is that each client gets *their* market —
the buyers for *their* trade — not a one-size-fits-all list. When a millwork shop and
a cybersecurity firm come back with the same agencies, the coach loses trust in the
recommendation instantly. The root cause here was never the matching engine (it reads
each client's profile correctly and is workspace-isolated); it was that a profile
built on placeholder codes has nothing distinctive to match on, so everything collapses
to the handful of agencies that buy a little of everything. Grounding each profile in
the real codes for its industry is what makes the outputs diverge — and it's the same
lesson that governs real onboarding: a precise profile in, a precise market out.

**Proof:** Verified live in production after the fix. Three clients that previously
returned nearly identical agency lists now return distinct, trade-accurate ones —
the millwork client draws facilities/renovation buyers (VA, Smithsonian, FLETC), the
IT client draws technology-heavy agencies (Customs & Border Protection, ICE, DOT),
and the technical-textiles client draws uniform and apparel buyers (Coast Guard,
Federal Prison Industries/UNICOR, Maritime Administration). Overlap between the
woodworking and IT lists fell to a single agency (the VA, which buys across nearly
every category) from near-total. All corrected industry codes return real federal
awards in USASpending — no guessed or invented codes.

**Honest scope:** This was a correction to *demo/practice* client profiles used to
showcase Coach Mode, not a change to the matching logic, which was already correct and
workspace-scoped. Real clients set their own profile during onboarding; the same
principle applies — the more specific the industry codes and keywords, the more
distinct and accurate the market that comes back.

---

## Auto Setup Now Discovers Buyers by What They Buy, Not Just Who You Are

**What:** "Set up my Mindy" builds a client's starting Target List by scanning the
federal market for the agencies most likely to buy their work. This release widens
that scan on two fronts. First, it now samples the top five of a profile's industry
codes instead of three, so more of the profile contributes candidate buyers before
the list is trimmed to the strongest. Second — and more importantly — it adds a
keyword discovery pass: alongside the industry-code scan, Mindy runs the profile's
distinctive capability keywords through the same buyer search, finding agencies that
purchased that exact kind of work even when they filed it under a different industry
code. The two result sets are merged, ranked by set-aside spending (the most winnable
buyers first), and the top agencies are seeded to the Target List.

**Why:** An industry code (NAICS) tells you who the *seller* is — it's a catch-all
that both over-includes and, worse, misses buyers who classify the same work under a
neighboring code. Keywords tell you what was actually *bought*; they match the
contract's own text, so they surface buyers the code alone would never reach. Running
both axes is the same principle that governs the rest of Mindy's search: the keyword
is the discovery key, the code is the eligibility key. Only *distinctive* keywords are
used for discovery — real product phrases, not generic filler like "management" or
"services" — because a vague term would pull in every large buyer and re-flood the
list with noise, the exact over-breadth problem precise profiles are meant to avoid.

**Proof:** Both scans run concurrently, so the richer pool adds no wait. The keyword
axis reuses the same production buyer-search endpoint the Market Research tool uses
for keyword-primary discovery, and each axis's results are labelled and error-checked
independently, so one empty axis never silently masks the other. Verified in a full
production build.

**Honest scope:** Keyword discovery only fires when a profile has distinctive
keywords to scan; a profile of only generic terms still relies on its industry codes,
and is nudged toward adding specific phrases. The seeded list remains a curated
starter set (the top buyers by set-aside spend), not the entire market — the client
expands it from the full research view whenever they want more.

---

## Keywords: What You Type Is What Mindy Saves

**What:** When you add a keyword to your profile — in Settings or during onboarding —
what appears on screen is now exactly what gets saved and matched against. Two quiet
problems were fixed. First, the keyword box used to split what you typed on spaces, so
"medical supplies" became two separate words — "medical" and the generic "supplies" —
instead of the precise two-word phrase you meant. Now a keyword is split only on
commas, so a phrase stays a phrase and you can still add several at once ("medical
supplies, staffing"). Second, if you enter a word Mindy can't match on (pure filler
like "services," "support," or a too-short token like "it"), it no longer silently
disappears after you save — Mindy tells you it was skipped and suggests a specific
phrase instead.

**Why:** A precise profile is the difference between alerts you trust and alerts you
tune out, and phrases are where the precision lives — "program management" is a real
signal, "management" on its own matches almost everything. The old space-splitting
quietly destroyed the very phrases that make matching accurate, and then dropped
generic leftovers on save without explanation, which is exactly the "I typed two
keywords but my profile shows one" confusion. Showing you what will actually persist —
and why a word didn't make it — turns a silent, mysterious edit into an honest one.

**Proof:** Verified against the live sanitizer: "medical supplies" now saves as one
phrase (was two words), "IT services" survives intact (previously both words were
dropped, saving nothing), and entering a bare "services" surfaces a "too generic to
match on" note instead of vanishing. The keyword box and the onboarding add field run
the same sanitizer the profile save uses, so the on-screen chips and the saved profile
can't drift apart.

**Honest scope:** Genuinely generic single words are still kept as weak,
search-broadening signals — they just don't count as your strong, distinctive matches,
and the profile card's precision nudge points you toward specific phrases. Multi-word
phrases are always preserved, even an unusual one, because over-filtering phrases would
reintroduce the original bug.

---

## No More Duplicate Opportunities in Search & Market Dashboard

**What:** The Market Dashboard now shows each solicitation once. SAM.gov republishes
the same procurement many times — an original notice, an amendment, a re-post — each
as a separate record with its own ID but the same solicitation number. Measured across
the live active cache, that was 9.9% of everything: 857 solicitations appearing more
than once, 946 redundant rows. So a search for "concrete" or "paving" would list the
same job two or three times. The dashboard now collapses those to one canonical
record — and it keeps the *best* copy of each: the version that actually carries the
scope document (the SOW/PWS you can evaluate), with the most current deadline and the
fullest description, not whichever empty re-post happened to be newest.

**Why:** Duplicates make a result list look padded and make it harder to tell how much
real opportunity is in front of you — "22 of 373" when a tenth of those 373 are the
same handful of jobs repeated. Worse, an older amendment sometimes had the full
requirements document while a newer re-post was an empty stub; naive dedup could show
you the empty one. Collapsing to the richest, most current copy means one clean row per
opportunity, and it's always the copy you'd actually want to read. The counts you see
now reflect distinct opportunities, so "showing X of Y" finally means Y real jobs.

**Proof:** Verified against the live cache before shipping. A "concrete" search went
from 373 rows to 327 distinct opportunities (46 duplicates removed); "paving" from 92
to 80. A specific solicitation that existed as four active records — three carrying the
40,000-character SOW, one an empty newer re-post — correctly resolved to the
SOW-bearing record with the latest deadline, not the empty one. Deduplication runs
before pagination, so duplicates can no longer hide on other pages, and the total count
now counts distinct solicitations.

**Honest scope:** Records are collapsed by solicitation number; the ~1% of notices SAM
publishes with no solicitation number fall back to a title-plus-agency match, which
still catches identical re-posts. This is a read-time fix — the underlying records are
untouched, so nothing is lost and the change is fully reversible. A deeper fix at the
sync layer (so re-posts update the existing record instead of inserting a new one) is a
possible future follow-up.

---

## Coach Mode: Tracking a Client's Opportunity Now Lands in the Client's Pipeline

**What:** When a coach is working inside a client's workspace and clicks "+ Track" on
an opportunity, it now appears in that client's My Pursuits — where it belongs. Before
this fix, the track action silently saved the opportunity into the *coach's own*
pipeline instead of the client's, so the client's My Pursuits stayed empty ("0 active")
even though the button flipped to "✓ Tracking" and showed an "Added to Pipeline"
confirmation. The write was succeeding — it was just going to the wrong workspace.

**Why:** Coach Mode's entire promise is that when you switch into a client, every
action operates on that client's account. The read side already honored this (My
Pursuits correctly showed the client's pipeline), but the *write* side used the coach's
own workspace, so the two disagreed and tracked opportunities vanished from view. It
also quietly polluted the coach's personal pipeline with client work. Aligning the
write to the active workspace — the same resolution the read already used — closes that
gap so tracking behaves consistently in both directions.

**Proof:** Root cause confirmed against live data: a set of opportunities a coach
tracked while working as a client were found in the coach's own workspace, zero in the
client's — exactly matching the empty "0 active" the client view showed. After the fix,
the same track action writes to the client's workspace and the row appears in the
client's My Pursuits; a coach can also un-track a client's row (the delete path was
corrected the same way). Verified end-to-end with a coach session.

**Honest scope:** This corrects the in-app Track button in Coach Mode. Existing
opportunities that were previously misrouted into the coach's pipeline are relocated
separately. Tracking in your own (non-coach) workspace was always correct and is
unchanged.

---

## Design polish — icon system consistency (Phase 2b, Jul 9 2026)

**What:** Replaced emoji-as-icons with the lucide-react icon set across the remaining
~20 secondary `/app` panels (Recompetes, Mindy Chat, Settings, Contacts, Market
Dossier, Proposal Chat, Targeting, Decision Makers, Bid Gate, Coach, Getting Started,
Library, and the 6k-line Market Research panel, plus the smaller tail). Every icon now
renders at one consistent stroke weight, inherits the surrounding text color, and
aligns on a shared flex baseline — the same visual system Linear, Stripe, and Ramp use.

**Why:** A trustworthy-enterprise product can't mix OS-rendered emoji (which look
different on every device and read as "vibe-coded") with real UI. Consistent line
icons are the single highest-signal polish cue for "this is production software."
This completes the emoji→lucide migration begun on the 12 primary panels.

**SEO/positioning:** Reinforces the "enterprise-grade federal BD platform" narrative
for getmindy.ai — screenshots and demo reels now read as a mature SaaS surface.

**Proof:** Migration is a verified visual no-op — full `tsc --noEmit` clean,
production build ✓ (551/551 pages), and a design-token drift guard
(`scripts/audit-design-tokens.mjs`) confirms zero new raw-color usages, so every icon
color resolves through the semantic token system (`text-muted`/`text-faint`/`text-accent`
+ traffic-light status colors). Deliberate leaves (toast strings, `<option>` labels,
compliance-state glyphs, code comments) were left untouched by design.

---

## Design polish — card/radius/shadow primitives (Phase 3, Jul 9 2026)

**What:** Added the missing structural scales to the in-app design system — a named
**radius** scale (`rounded-control`/`rounded-card`/`rounded-pill`), a restrained 3-step
**elevation/shadow** scale (`shadow-raised`/`shadow-overlay`/`shadow-modal`), and a single
reusable **`<Card>`** surface primitive (`src/components/ui/Card.tsx`) that owns the card
shell copy-pasted ~100× across the app.

**Why:** After color (P1) and icons (P2), the remaining "vibe-coded" tells were an ad-hoc
corner-roundness mix (5 competing sizes, no rule) and a shadow scale that jumped straight
to the heaviest `shadow-2xl`. Enterprise SaaS surfaces (Linear, Stripe, Ramp) are calm
because these primitives are defined ONCE and reused. `<Card>` makes the dominant panel
surface a single component so it can never drift again.

**SEO/positioning:** Continues the "enterprise-grade federal BD platform" narrative for
getmindy.ai — a consistent surface/elevation system is what makes screenshots and demo
reels read as mature software rather than a prototype.

**Proof:** Tokens generate real Tailwind v4 utilities (verified in built CSS:
`.rounded-card{border-radius:.75rem}`, `.shadow-raised{…}`) with values matching today's
de-facto styling → a visual NO-OP. Migrated 3 TeamPanel cards to `<Card>` as the reference
adoption, which DROPPED raw-neutral color count (−6 in TeamPanel vs +5 in the sanctioned
Card owner = net −1). Full build ✓, tsc clean, drift guard clean. Adoption is
going-forward; the guard nudges the rest.

---

## Design polish — type scale + dead-motion cleanup (Phase 4, Jul 9 2026)

**What:** Added a named **type scale** to the in-app design system — `text-page` (24/700),
`text-title` (17/600), `text-eyebrow` (11/600 tracked), `text-micro` (10) — each bundling
size + line-height + weight so a single class is a complete heading/label style. Wired
`text-title` into the shared `CardHeader`. Also removed 7 truly-dead decorative CSS classes
(glow-cyan, text-gradient, status-dot, animate-connector-pulse, animate-fade-in/slide-up +
their orphaned keyframes).

**Why:** The app had NO heading step — 942 `text-xs` / 898 `text-sm` and a pile of arbitrary
px sizes (`text-[10px]`×187, `text-[11px]`×154), with headings picked ad-hoc from
lg/xl/2xl. A real, named heading step is what makes a UI read as designed rather than
assembled. Verified (not assumed) which motion was dead before deleting — live marketing
motion was left untouched to avoid a regression.

**SEO/positioning:** Completes the visible layer of the "enterprise-grade" system for
getmindy.ai (color → icons → surface → type). A consistent type hierarchy is the last
big tell that separates polished SaaS from a prototype.

**Proof:** Type utilities generate real Tailwind v4 rules (verified in built CSS:
`.text-title{font-size:1.0625rem;line-height:1.5rem;font-weight:600}`). Dead-motion removal
verified 0-use across all source (tsx/ts/html, incl. dynamic refs) before deletion; CSS
brace balance checked. Full build ✓, tsc clean, drift guard clean. Adopt going forward.

---

## Design polish — P5 raw-neutral → token migration begins (Dashboard, Jul 9 2026)

**What:** Started the final de-vibe-coding phase — migrating raw `slate/gray` color classes
to the semantic token system, by screen traffic. **DashboardPanel** (the most-seen screen)
is the reference pass: 91 raw-neutral usages → 6 (−85, a 93% reduction). Added two tokens for
the highest-frequency shades that lacked one: `bg-input` (slate-700, input/chip fill, 145×
app-wide) and `text-ink-soft` (slate-300, bright secondary text, 309× app-wide).

**Why:** After color tokens, icons, surface, and type (P1–P4), the last inconsistency was that
0/295 files actually USED the tokens — 207 hard-coded raw slate/gray. Routing every color
through named tokens is what lets the whole app be re-themed or audited in one place, and stops
the per-component drift that reads as "vibe-coded." Migrating by screen traffic means the
busiest surfaces get consistent first.

**Proof:** Every swap is a verified visual NO-OP — each token's hex is identical to the slate
shade it replaces (confirmed in built CSS, e.g. `.bg-input\/40{#33415566}`,
`.text-ink-soft{#cbd5e1}`, `.border-surface{#1e293b}`). Shades with no exact-hex token were
deliberately LEFT (migrating them would change the color). Drift-guard baseline dropped
10,557→10,472; the guard blocks any regression. tsc clean, production build ✓.

---

## Design polish — P5 raw-neutral migration, top-8 panels (Jul 9 2026)

**What:** Continued the token migration across the 8 highest-traffic panels — Market Research,
Proposals, Pipeline, Alerts, My Target List, Recompetes, Vault, Settings. Raw slate/gray color
classes routed through the semantic token system: **1,628 → 204 raw-neutral (−1,424)** in one
verified pass.

**Why:** Consistency at scale. After Dashboard proved the pattern, these 8 panels are where
users spend the most time, so bringing them onto the token system is the highest-leverage
consistency win — and it's what lets the whole app be re-themed or audited in one place.

**Proof:** Every swap uses the exact-hex no-op map (token color == the slate shade replaced),
so the change is invisible; shades with no exact token were left untouched (migrating them
would change the color). Verified: tsc clean, production build ✓, opacity suffixes preserved
(bg-ground-deep/40, bg-input/30, …), no malformed tokens. Drift-guard baseline dropped
10,472 → 9,048 (−14% of the total debt in one batch); the guard blocks any regression.

---

## Design polish — P5 full /app token sweep (Jul 9 2026)

**What:** Swept the entire `/app` surface (58 files across `src/components/app` and
`src/app/app`, including the Market Intel and Onboarding pages) through the semantic token
system: **1,946 → 275 raw-neutral (−1,671)** in one verified pass. Cumulative P5: 10,557 →
7,377 raw-neutral (~30% of the total color debt cleared).

**Why:** The whole in-app experience now renders through named design tokens rather than
hand-picked slate/gray values — the property that lets the app be re-themed, audited, or
tightened in one place, and the last structural "vibe-coded" tell to fall.

**Proof:** Every swap is the exact-hex no-op map (token color == the slate shade replaced),
so it's visually invisible; shades with no exact token were left (migrating would change the
color). Verified: tsc clean, production build ✓, no malformed tokens across 58 files, opacity
suffixes preserved. Drift-guard baseline 9,048 → 7,377; the guard blocks any regression.

---

## Design polish — P5 admin + marketing token sweep (Jul 9 2026)

**What:** Extended the token migration beyond `/app` into the internal admin dashboards and the
briefings / BD-assist / market-intelligence / landing surfaces — 19 files, **1,755 → 795
raw-neutral (−960)**. Cumulative P5: 10,557 → 6,417 (~39% of the total color debt cleared).

**Why:** Consistency shouldn't stop at the customer-facing app — the internal launch/ops
dashboards and the intelligence tooling are used daily by the team, and bringing them onto the
same token system means the whole product (customer + operator) is themeable and auditable from
one place.

**Proof:** Same exact-hex no-op map (token color == the slate shade replaced); shades with no
exact token left untouched. Verified: tsc clean, production build ✓, 0 malformed tokens across
19 files, opacity suffixes preserved. Drift-guard baseline 7,377 → 6,417; the guard blocks any
regression.

---

## Onboarding: keywords by meaning + UEI pitch persistence (Jul 11, 2026)

**What:** Two onboarding correctness fixes. (1) The "describe your business" step now
derives real *phrase* keywords by meaning — "we install and service commercial HVAC systems"
yields `commercial hvac`, `hvac installation`, `hvac repair`, `heating and air-conditioning`,
`facilities maintenance commercial` instead of the single stray token `hvac`. (2) The UEI
autofill path now correctly persists the AI-drafted one-liner + elevator pitch to the Vault
and seeds the profile with semantic keywords, instead of dropping them and re-prompting the
user to "set up Mindy" a second time.

**Why:** A profile is only as good as the keywords behind it. Single-word tokenization left
new users with thin, generic keyword sets that missed the body-buried opportunities titles
don't name — the exact miss the keyword-first model exists to prevent. And a UEI user who
watched Mindy pull their SAM identity, then got asked to set up again with a blank pitch, saw
the setup as broken. Both are activation killers at the most fragile moment — first run.

**SEO/Positioning:** "From your UEI to a complete, matchable profile in one pass — Mindy reads
what your company actually does and builds the keywords buyers use, not just the words in your
sentence."

**Proof:** Keywords are grounded in real USASpending award data (coverage NAICS + top PSC) and
ranked semantically against the company's own description. Verified live on getmindy.ai/app —
HVAC test input produced 12 matchable keywords; tsc clean; production build ✓.

---

## Mindy Chat v2 — chat that reaches the Data Core, not just the knowledge base (Jul 11, 2026)

**What:** The flagship Mindy Chat went from a teaching assistant (RAG over Eric's course +
podcast transcripts) to a **BD cockpit that can query the platform's live data via tool-calling**.
Ask it a question and Mindy now decides whether to pull from the knowledge base OR call a data
tool, then answers grounded in the real rows it got back. Three tiers of tools, by data
sensitivity:
- **Your own account (private):** `get_my_pipeline` ("which of my pursuits is due first?"),
  `search_my_vault` ("what's in my past performance for cybersecurity?").
- **The live federal market (public):** `search_sam_opportunities` ("what IT opps are open in
  my NAICS right now?"), `get_market_vocabulary` ("what words actually win in 541512?").
- **Contractor & competitive intel:** `get_contractor_profile` ("who is Leidos, what have they
  won?"), `find_capable_contractors` ("who can I team with in this NAICS?").

**Why:** Before v2, Mindy knew *how* to win but had no line of sight into *what* to win or
*where you stand* — every "try the [X] panel" was a question the platform could already answer,
just not in the chat. Wiring the chat to the Data Core is the jump from "chatbot over a
knowledge base" to "conversational front-end over your unified market" — the same arc HubSpot
Breeze, Salesforce Agentforce, and Notion AI all took, and the one that turns a nice feature
into the daily-open habit. It's also the highest-leverage surface: every answer gets read.

**SEO/Positioning:** "Ask Mindy about your pipeline, your past performance, the live SAM.gov
feed, or any federal contractor — in plain English — and get a real-data answer, not a search
result. The only GovCon assistant that talks to your whole market: 104K+ live opportunities,
317K contractors, your own pursuits and Vault, all in one chat." Anchors the "AI federal
contracting assistant" / "GovCon copilot" / "ask AI about federal contracts" intent against
generic ChatGPT wrappers that have no grounded federal data.

**Proof:** Every answer is grounded in the real source — SAM.gov opportunities cache (104,085
records, `sam_opportunities` FTS), the USASpending-built contractor corpus (317,135 recipients
in BigQuery + award history), the 25,252-term NAICS buyer vocabulary (`naics_vocabulary`, mined
from real award text), and the user's own `user_pipeline` + Vault. Never an LLM guess: when a
tool returns nothing, Mindy says so ("you have no pursuits yet") instead of fabricating —
enforced by a no-fabrication contract + adversarial tests. **Private data is isolated by
construction** — the pipeline/Vault tools bind the user's email from the signed session and
expose no email argument, so one user's chat physically cannot reach another's (merge-blocking
test with two real accounts). **BigQuery cost is capped** (cache-first; cold scans rate-limited
per user, guarding the June-2026 $2,075 spike). Verified live on getmindy.ai: 8/8 end-to-end
checks passed against production — real pipeline rows returned, isolation held, live SAM opp
surfaced (USMC EDCOM ITSS), and a real contractor profile returned ("Leidos, Inc… $16.6 billion
across 11,000+ awards"). 95 unit tests, full production build ✓.

---

## Mindy Chat — personalized starter prompts that show you what's now possible (Jul 11, 2026)

**What:** The chat's empty-state suggestion chips — the first thing you see before typing —
were rewritten to showcase what Chat v2 can now do, and to speak to *your* account. Instead of
four generic teaching questions, the chips now span the four live capabilities — your pipeline,
the live SAM.gov feed, contractor/competitive intel, and your Vault — and adapt to your real
profile: a user with tracked pursuits sees "Which of my pursuits has the nearest deadline?",
while a new user sees "Find me open opportunities to add to my pipeline"; the market and intel
chips fill in your actual NAICS ("What SAM opportunities are open right now in NAICS 541512?").

**Why:** A feature nobody discovers may as well not exist. Chat v2 quietly gained the ability to
read your pipeline, search live opportunities, and profile any contractor — but a user who only
ever saw "How do I respond to a Sources Sought?" would never think to ask. The starter prompts
are the discovery surface: they teach the new capability by example, in one glance, the moment
the chat opens. Personalizing them to the user's own NAICS and pipeline state turns a generic
demo into "oh — it already knows my business."

**SEO/Positioning:** "Open the chat and it already knows your market — Mindy suggests the exact
questions worth asking about your pipeline, your NAICS, and who's winning the work you want."
Reinforces the "AI that knows your federal business, not a blank chatbox" angle.

**Proof:** Personalization is grounded in the user's real saved profile — their NAICS and
set-asides from `user_notification_settings`, and a live count of their `user_pipeline` rows —
never invented: the builder never fabricates a NAICS, and only offers a "my pursuits" prompt to
users who actually have some (9 unit tests cover the no-fabrication cases). Served by
`GET /api/app/chat/suggestions` with a graceful generic fallback so the empty state never
blocks. Verified live on getmindy.ai: a user with pursuits gets the "nearest deadline" prompt,
a user without gets the "build your pipeline" prompt, and users with saved NAICS get their real
code (541512, 541511, 236…) in the market + intel chips. *(Shipping this surfaced and fixed a
latent bug — `loadBidderProfile` had been silently returning an empty profile for every user
because its query referenced a non-existent column; personalization across the chat now reads
the real profile it always should have.)*

---

## Honest response-runway — stop surfacing opportunities you can't win (2026-07-11)

**What:** The Source Feed now shows only opportunities you can actually respond to. Every
opportunity carries an honest runway badge — 🟢 24 days left · 🟡 6 days left · 🔴 2 days,
tight, act now — and the feed ranks real-runway opportunities above ones closing tomorrow, so
the top of your feed is pursuable, not a countdown of near-misses. Anything already past its
response deadline is hidden entirely.

**Why:** Federal buyers keep a notice "active" in SAM until its archive date — often weeks after
the actual response deadline — so "active" never meant "still open to bid." We measured our own
active feed and **55% of it (12,120 of 21,962 respondable opportunities) was already past its
deadline**, plus a tail of 1–2 day notices no small business can realistically turn around. New
users opened the feed, saw things they couldn't pursue, and quit. This fix makes "shown =
pursuable" true. Opportunities with no hard deadline (open Sources Sought / RFIs) still show —
there's no clock to miss.

**SEO / positioning:** "Federal contract opportunities you can actually bid — no expired
listings, honest response deadlines." Reinforces Mindy's low-floor promise: a beginner isn't
punished for not knowing that "active" ≠ "open."

**Proof:** Live measurement 2026-07-11 against `sam_opportunities` (21,962 active respondable
rows with a deadline): 55.2% past-deadline, 1.5% ≤1-day, only 44.8% with future runway. Fix:
shared runway model (`src/lib/opportunities/runway.ts`) filters the feed on the full `now()`
timestamp (was comparing a full timestamp against a date-only "midnight today" string, leaking
same-day-passed and everything-later-today), drops any closed row belt-and-suspenders, and
ranks by actionable runway. Same model drives the in-app badge so feed, badge, and sort never
disagree. 22/22 unit assertions; full production build green.

---

## Daily alert emails: runway-ranked + open RFIs no longer dropped (2026-07-12)

**What:** Two fixes to the daily opportunity alert email. (1) It now ranks strong-fit
opportunities with real response runway ABOVE ones closing in a day or two — so the top of
your email is winnable, not a panic countdown (the tight ones still appear, flagged, lower
down). (2) Open Sources Sought / RFIs that have no fixed deadline now show up — they were
being silently dropped.

**Why:** An audit of the alerts pipeline (following the in-app feed fix) found the emails did
NOT blast expired opportunities — that filter was already correct — but two subtler problems
remained. The email sorted soonest-deadline as its tiebreaker, so a 1-day scramble led the
email over a 3-week opportunity of equal fit. And the deadline filter used `>= now()`, which a
NULL deadline never satisfies, so every no-deadline opportunity (many open RFIs / Sources
Sought) was excluded from alerts, briefings, snapshots, and the market dashboard alike.

**SEO / positioning:** "Federal opportunity alerts that lead with what you can actually win —
including open RFIs, not just last-minute solicitations."

**Proof:** Shared cache filter (`fetchSamOpportunitiesFromCache`) now matches
`response_deadline >= now() OR response_deadline IS NULL`, then a respondability gate keeps a
null-deadline row only when its notice type is respondable. Verified live 2026-07-12 against
`sam_opportunities`: in a 3-code NAICS set, of 256 active null-deadline rows the gate KEEPS 2
respondable (Sources Sought + Consolidate/Bundle) and DROPS 254 Award/Justification/Presol
notices (already awarded — nothing to respond to). Zero expired rows in the dated set. Alert
email + resurface sorts now break ties on `runwayRank` (shared model). tsc clean; production
build green.

---

## Runway sweep: the "⭐ Best Fit" pick is now guaranteed pursuable (2026-07-12)

**What:** Completed the runway sweep across every surface that shows an open opportunity. The
"⭐ Best fit for you" hero card — the single opportunity Mindy holds up as your top pick — now
filters expired opps correctly and ranks by real response runway, so your best pick is always
one you can actually respond to, never one that quietly closed earlier today. The set-aside
"biddable now" count tile was corrected the same way.

**Why:** After fixing the Source Feed and the alert emails, an audit found the same expired-leak
class still live in the highest-trust surface. The Best Fit card filtered on a date-only
"midnight today" string, which lets same-day-already-passed opportunities through — measured
live at 9 such opportunities at one moment mid-day, growing through the day. It also ranked by
soonest-deadline, so a 1-day scramble could become "your best pick." An expired or last-minute
best pick is the single most corrosive thing to trust in the product.

**SEO / positioning:** "Your best-matched federal opportunity — always open, always pursuable."

**Proof:** `hot-opportunity` now filters `response_deadline >= now() OR IS NULL`, applies the
shared runway gate (drops non-respondable null-deadline rows), and ranks by `runwayRank` before
soonest-deadline. `market-overview` set-aside tile filtered the same way. Verified live: 9
active opps had a deadline earlier today (leaked by the old date-only filter, now excluded); 0
expired in the best-fit pool after the fix. `market-dossier` needed no change — it reads the
shared `fetchSamOpportunitiesFromCache`, already fixed. Every open-opportunity surface now
shares one runway model. tsc clean; production build green.

---

## Pre-track nudge: "why this fits you + your next move" on every feed card (2026-07-12)

**What:** Each opportunity in the Source Feed now shows, before you track it, a plain-language
line: ✓ why it fits YOU (your matching NAICS / keyword / a set-aside you qualify for) and →
your next move (Draft your response · Submit a letter of interest · Find the contracting
officer). A passive list becomes "here's your move."

**Why:** Measurement drove this. Of users who browse but never track, 9 of 10 have a REAL
profile — they see relevant opportunities and choose not to act. The gap isn't targeting (we
fixed runway/expired/nulls); it's motivation. The old card showed a title + badges and left
the "is this for me, and what would I do?" math to the user. This does that math for them, from
data the feed already computes.

**Honest-or-silent:** the line renders ONLY on a genuinely strong match — exact or
same-4-digit-industry-group NAICS, a real keyword hit, or a qualifying set-aside. A mere
3-digit-subsector coincidence (how the feed widens to catch non-obvious codes) earns no "fits
you" claim. Testing on a real law firm proved why this matters: 11 of 12 loose 3-digit matches
(fume-hood jobs, A/E engineering) correctly show NO nudge instead of a dishonest "Matches your
NAICS." We never claim fit we can't back.

**SEO / positioning:** "Every opportunity tells you why it fits you and what to do next — no
guesswork."

**Proof:** `src/lib/opportunities/why-fit.ts` (pure, 12 unit assertions) + inline render in
AlertsPanel, reusing the existing `computeNextAction` and the user's own `searchCriteria`
already on the client (no new endpoint). Verified on real users against live `sam_opportunities`.
tsc clean (feature files); production build green.

---

## Sharper keyword matching: stop seeding generic NAICS-title filler (2026-07-12)

**What:** Auto-derived profile keywords are now precise. When we suggest keywords from a user's
NAICS codes, we no longer seed generic filler ("computer", "systems", "management", "title",
"public") that matches hundreds of unrelated opportunities. An IT consultant's derived keywords
went from 10 wildcard words to the one that means something ("programming"); a law firm's went
from "offices, title, public, legal…" to "lawyers, notaries, abstract, settlement, accounting".

**Why:** The pre-track "why this fits you" nudge exposed it — a law firm was shown a "Life Safety
Survey" because its auto-seeded keyword "title" matched the document title. Measuring the whole
base: 90% of keyworded profiles (609 of 624) carried at least one generic word, and for 531 the
ENTIRE keyword list was NAICS-title filler. Root cause: the keyword-derivation function had its
own weak stopword list instead of the canonical distinctiveness guard.

**SEO / positioning:** "Keyword matching that knows the difference between what you do and words
that just sound official."

**Proof:** `deriveKeywordsFromNaics` now runs every candidate through the authoritative
`isDistinctiveKeyword` (single source of truth), and the generic-word set gained 8 measured
wildcards (public 846 active-opp matches · title 510 · certified 367 · preparation 281 · legal
131 · computer 85 · scientific 68 · offices 58) while deliberately KEEPING precise ones (payroll
1, notaries 0, accounting 51, landscape 23). These words stay searchable (broad search unchanged)
but no longer count as a strong signal or a "fits you" claim. Existing profiles cleaned by a
dry-run-first backfill (`scripts/clean-generic-keywords.ts`, strip-only, 78 profiles; the
all-filler profiles left untouched since NAICS matching still covers them and a blind re-derive
mislabels industries). tsc clean; production build green.

---

## "Make it mine" — the generic-feed nudge for un-set-up users (2026-07-12)

**What:** When someone browses the Source Feed while still on the default profile, a slim inline
banner now appears at the top: "This is a generic feed — you're seeing default opportunities.
Tell Mindy what you do and every opportunity, alert, and match becomes yours." Dismissible per
session. It only shows to genuinely un-set-up users and vanishes the moment they add a real NAICS
or keyword.

**Why:** Measurement found the biggest untapped lever. 86% of profiles (8,833 of 10,236) run on
DEFAULT NAICS — they never told Mindy what they do — and 217 of them are ACTIVELY browsing in the
last 30 days. They fell through every existing net: not "zero-alert" (the default consulting NAICS
matches thousands of opps), not "no NAICS" (they have the default five), and the existing setup
prompt only rendered on an EMPTY feed — but their feed is full of generic opportunities. So they
scroll a firehose of irrelevant consulting work with no signal that it's fixable. This banner is
that signal, placed in the populated feed they actually look at.

**SEO / positioning:** "A feed that becomes yours the moment you tell it what you do."

**Proof:** Renders when `userNeedsMindySetup` (canonical `hasRealProfile` check) is true on a
POPULATED feed — the gap the empty-state prompt missed. Verified targeting: fires for default-NAICS
+ generic-keyword and empty profiles; does NOT fire for a real custom profile OR a default profile
that carries even one distinctive keyword (self-resolves on first real signal). Reinforced by the
same-day keyword-precision fix — generic keywords no longer count as "set up," so the banner
correctly reaches users a stale generic keyword used to hide. tsc clean; production build green.

## Change your email without losing your account (2026-07-13)

**What:** Settings → Security now has a self-serve "Change email." Enter a new address; Mindy
sends a confirmation link to it, and only when you click that link does the change apply. Your
plan, saved pursuits, Vault, targeting profile, and billing all move with you — your old email
keeps working until you confirm, so you're never locked out. If the new email already has a Mindy
account, we block the change and route you to support to merge, rather than silently overwriting.

**Why:** Mindy keyed almost everything on the email string with no way to change it in-app, so a
member who wanted a new address just signed up again — creating a SECOND, empty free account while
their paid plan, workspace, and saved work stranded on the old email. That produced the exact
support ticket that motivated this: a paying customer signed in, saw two identities, and got
prompted to upgrade a plan she already paid for. Change-email fixes the root behavior: email is now
an editable attribute of one account, not a second identity.

**SEO / positioning:** "Change your email, keep your account — plan, pursuits, and history move
with you."

**Proof:** A shared `reKeyAccountEmail` sweep (single source of truth with the account-delete
table list, so they can't drift) moves the Supabase Auth user in place (same account id), all 19
user_email tables, the 5 Vault PII tables, ownership/collaborator columns, KV entitlement keys, and
the Stripe customer email. Verified end-to-end on a throwaway account: account fully moved, internal
account id preserved, old email freed, new email owns everything — 0 failed steps. Mandatory
verify-click (GovCon-standard, satisfies re-verify-on-credential-change); collision→block+merge;
1-change/24h rate limit; idempotent + resumable via an `email_change_log` audit row (RLS-locked to
service-role). tsc clean across all new files. Admin merge for already-duplicated accounts is the
next phase (docs/PRD-identity-model.md).

---

## Paid-account MFA (email verification code at sign-in) — 2026-07-14

**What:** Paid Mindy accounts now get a second security factor on password sign-in. After
the password is verified, Mindy emails a 6-digit code that must be entered before the
session is granted. Free accounts are unaffected (opt-in only). OAuth (Google/Microsoft)
sign-ins already carry the provider's MFA upstream, so they skip the extra step. Behind an
env flag (`MFA_ENFORCED_PAID`), default off → canary → on, and **fail-open** by design: any
error in the paid check or code send lets the paying user through rather than lock them out.

**Why:** Mindy's paying users are government contractors handling sensitive pipeline,
capability, and (in the Vault) CUI-adjacent data. A password alone is not enough. This adds
replay-resistant-adjacent protection at the exact moment of account access, and maps to the
CMMC / NIST 800-171 multi-factor-authentication control family (IA.L2-3.5.3) — reinforcing
the "trustworthy CUI custodian" positioning (see the CMMC/CUI custody strategy). It also
closes the "email-as-password-only" gap for the accounts that matter most.

**SEO / positioning:** "multi-factor authentication for government contractors",
"secure GovCon software login", "CMMC-aligned account security", "Mindy paid-account MFA".

**Proof:** Gate is E2E-proven (`scripts/e2e-paid-mfa-gate.mjs`): a genuinely-paid account →
`mfaRequired: true` + a hashed code row written to `two_factor_codes` (10-min TTL, 60s resend
throttle, 5-attempt lockout); a free account → session minted directly (unchanged). Codes are
stored hashed (never plaintext), delivered through the verified Resend/getmindy.ai pipeline
(the same sender as daily briefings). Root-caused + fixed a latent bug where the OTP table was
never actually created in prod (a dead `exec_migration` self-heal), which had left the whole
email-OTP feature inert. Migration `20260714_two_factor_codes.sql` run + verified live. tsc
clean. Go-live runbook: `tasks/paid-mfa-provider-linking-runbook.md`.

---

## Solicitation → prior awardee lookup — 2026-07-15

**What:** Paste a SAM solicitation number (e.g. `140L6226Q0013`) into Chat, header Global
Lookup, or Alerts search and Mindy returns the open notice plus the likely prior award
(who won last time, PIID, ceiling/obligated $, PoP end). New MCP tool
`get_solicitation_incumbent` (2 credits) + `GET /api/app/solicitation-incumbent?q=`.

**Why:** Contractors ask "who had this before and for how much?" on every recompete /
follow-on RFQ. Until now, solicitation numbers were treated like PIIDs → USASpending miss
→ dead end. The sol#→notice→keyword-scored prior-award chain closes that loop without
manual SAM + USASpending spelunking.

**SEO / positioning:** "who won this solicitation before", "prior awardee lookup",
"SAM solicitation incumbent", "government contract recompete intelligence".

**Proof:** Live resolve of BLM Wheatland ORC hoof-trimming RFQ `140L6226Q0013` → notice
grounded + incumbent **Matt L Keil / PIID 140L6221P0029 / ~$601K** (high confidence),
not confused with the ~$6M facility awards at the same site. Wired across Chat prompt,
MCP stdio+HTTP registry, Global Lookup award-miss fallback, and Alerts `solicitation_number`
search.

---

## MCP result caps removed — agents now see the whole market, not a sample (2026-07-23)

**What:** Five Mindy MCP tools that read Mindy's **local/cached data** were returning
artificially tiny result sets. The biggest offender, `search_sam_opportunities`, capped
every search at **8 opportunities**. Raised defaults across the board and made every cap
caller-configurable:

| Tool | Data source | Was | Now |
|------|-------------|-----|-----|
| `search_sam_opportunities` | local `sam_opportunities` cache (~30K active) | 8 (fixed) | 100 default, 1–200 configurable |
| `find_capable_contractors` | cached BigQuery rollup | 8 (fixed, not configurable) | 50 default, 1–200 configurable |
| `search_contractors` | cached BigQuery recipients index | 15 default | 50 default, max 100 |
| `get_expiring_contracts` | local `recompete_opportunities` | 25 default | 50 default, max 200 |
| `search_federal_events` | local `sam_events` | 25 default | 50 default, max 100 |
| `search_federal_contacts` | local `federal_contacts` | 25 default | 50 default, max 200 |

**Why:** These caps were justified only by "chat answers are tight" — never by cost. All
six tools read a **local Supabase table or a pre-aggregated BigQuery cache**, not a
rate-limited external API, so returning more rows is effectively free. An agent asking
"what cybersecurity opportunities are open in Florida" was silently shown 8 of hundreds.
External-API-backed tools (USASpending, SAM.gov Entity, Grants.gov, SBIR) keep their caps
— those are genuine rate-limit guards and were left untouched.

**SEO/positioning:** Mindy is the GovCon intelligence layer an AI agent can *actually
query at scale* — no other GovCon platform (SweetSpot, Govly, GovWin) exposes an MCP
surface at all, and now ours returns the real market depth instead of a teaser sample.

**Proof:** `sam_opportunities` holds ~30,676 active rows (measured live); the old cap
surfaced 0.03% of them per call. Post-fix, `search_sam_opportunities` defaults to 100 and
accepts up to 200; `find_capable_contractors` went from a hardcoded 8 to a configurable
50/200 against a rollup its own lib already supported at 200. Ceilings remain only as
model-context guards (don't dump thousands of rows into one tool result), explicitly not
data-cost guards. Verified: `tsc --noEmit` clean, 32 tier1/tier2/registry unit tests green
including new limit-clamp coverage on both `search_sam_opportunities` and
`find_capable_contractors`.

**Follow-up (same day):** Made the remaining summary-tool caps HONEST rather than
silent (CLAUDE.md Bug Prevention Rule #6). `capability_market_match` now reports
`_meta.sections` as `{ shown, available }` per section, so an agent can tell "top 8
of 40 NAICS" from "only 8 exist." `generate_market_report` adds `top_agencies_total`
(count before the top-10 display cap) and the hosted report page now reads "Showing
the top 10 of 37 with spend." No payload/behavior change — the truncation is just no
longer invisible.

---

## Opportunity Map v2 — Zillow-grade explorer (2026-07-25)

**What:** The `/opportunity-map` explorer now matches Zillow's proven house-hunting UX on
three axes. (1) **Opens to your state, not the globe** — signed-in users land zoomed to
their profile state (like Zillow opening to your city); logged-out falls back to the
continental US. The old boot fit-to-all-pins zoomed out to the whole world because a
handful of foreign notices (Sasebo, embassies) stretched the bounds. (2) **Two-up card
grid** — the right rail is now a 2-across grid of compact opportunity cards (was a single
narrow column), so twice as many opportunities are visible per screen. (3) **Money/urgency
card hierarchy** — each card leads with the emotional hook the way Zillow leads with price:
the **set-aside** ("SDVOSB set-aside" / "Open — unrestricted") in the bold price slot, a
**red deadline pill** ("🔥 5 days left"), then agency · sub-agency, the title, and a real
detail line (NAICS · place of performance · 📄 Docs on file · 👥 N contacts). (4) **Red
"Updates N" badge** on the Saved rail icon — the count of new opportunities matching your
saved searches that you haven't looked at yet, clearing when you open Saved (Zillow's
"Updates 56").

**Why:** Titles of federal notices are dry and code-heavy ("LSD-47 CMWD PPG IN 03,04,05")
and don't trigger interest on their own. Zillow solved discovery emotion with price-first
cards + a save-search retention loop that drives account creation. Federal opps have no
list price, so the hooks are **eligibility match** (this set-aside is for a business like
yours), **scarcity** (days-to-deadline), and a **"there's a real package here"** signal
(documents on file, named contacts) — every one a real column, none fabricated.

**SEO/positioning:** "Zillow for government contracts" — a map-first opportunity explorer
with saved-search alerts. Reinforces Mindy as the discovery surface small contractors
actually enjoy using, vs. the spreadsheet-grade incumbents.

**Proof:** Live map serves 992 viewport pins from `sam_opportunities`; card fields
(set-aside, NAICS, place of performance, docs, contacts, notice type) are all real columns
returned by `/api/app/opportunity-map`. Default view reads the user's `location_state` from
`user_notification_settings` via `/api/app/map-home` (MI-token authed). Badge count is
live-computed from the same filter engine the `saved-search-alerts` cron uses — new matches
not yet in `last_seen_notice_ids`.

---

## Opportunity Map — Contacts mode (companies + government buyers)

**What:** The Zillow-style Opportunity Map (`/opportunity-map`) gains a third dataset —
**Contacts** — alongside Active (open opps) and Awarded (recompetes). A Companies / Buyers
segmented control (shown only in Contacts mode) switches between two map layers: **Companies**
(award-winning federal contractors) and **Buyers** (government contracting officers & POCs),
each dropped as a purple pin on the map with a matching right-panel card list (name, company
or agency, location).

**Why:** BD is relationships. Once a contractor knows WHERE the work is, the next question is
WHO — which primes to team with in a region, and which government buyers run the offices
nearby. Putting both on the same map they already use for opportunities keeps the whole
capture motion in one surface instead of bouncing between the Contractors panel and the
contacts directory.

**SEO / positioning:** "federal contractors near me", "government contracting officers by
state", "who buys [X] in [state]", "teaming partners map" — a geographic entry point into the
same contractor + buyer intelligence Mindy already indexes.

**Proof (real data, no fabrication):**
- **Companies** come from BigQuery `searchRecipients` (317,106 award-winning recipients) —
  each firm carries real city/state + contract totals (e.g. Lockheed Martin, Fort Worth TX,
  4,850 awards / $221.0B won). Placed at the state centroid + deterministic jitter so firms
  in one state fan out instead of stacking.
- **Buyers** come from `federal_contacts` (~98K gov POCs) joined to `sam_opportunities` by
  solicitation number to recover the place-of-performance (or buying-office) state — 231,591
  contact-notice rows carry a real state. A pin is placed ONLY when a real 2-letter state
  exists; rows with no location are skipped, never invented.
- API: `GET /api/app/contacts-map?type=companies|buyers&bbox=&state=&search=` (MI-token authed).
  Verified live: companies 317,106 total / buyers 98,024 total; `state=FL` returns FL-only pins.
- Verified in a headless browser: switching to Contacts mode renders purple pins + contact
  cards (companies + buyers), toggle works, zero JS errors.

---

## SOW card facts (Tier 1) — the solicitation warns you before you read it (2026-07-26)

**What:** Mindy already extracts and stores the full SOW/Statement-of-Work text for every
opportunity that carries one (2,502 active opps). Tier 1 reads that stored text and surfaces
three facts most small businesses would otherwise miss by skimming a 20-40 page PDF:

1. **🚩 Brand-name / brand-name-or-equal flag** — a wired-buy warning. If the solicitation says
   "equal to Pollstar," "BRAND-NAME STRATASYS," or "salient characteristics," Mindy flags it on
   the map card and names the brand when one is stated. This is the single clearest signal that
   an incumbent is already favored — worth seeing before spending hours on a bid.
2. **Evaluation basis chip** — `Best Value`, `LPTA` (Lowest Price Technically Acceptable), or
   `Trade-off`. Changes the entire bid strategy: LPTA means price alone wins among technically
   acceptable offers; Best Value/Trade-off means past performance and technical approach can
   beat a lower price.
3. **Set-aside from the SOW text** — the eligibility category as literally stated in the
   document body, filling the ~22% of opps where the structured SAM `set_aside_code` field is
   null, and flagging the rare case where the posted code and the SOW's own words disagree.

**Why:** SAM.gov shows the structured metadata (NAICS, set-aside code, deadline) but the real
qualifying signals — is this wired for an incumbent, can I win on price — are buried in the SOW
body text that almost nobody reads end-to-end before deciding to bid. Mindy already has this
text stored; Tier 1 turns it into a 2-second card-level decision aid instead of a 30-page PDF
nobody opens until they've already committed hours.

**How it's built (ground_in_real_data):** every fact returned carries the verbatim SOW span
that produced it — brand-name and set-aside are resolved with tight, hand-tuned regex (validated
against a real 50-opportunity sample, catching and fixing five real false-positive classes:
generic "equal to X" spec language, SF-1449 checklist-legend forms that list every category
without selecting one, unchecked FAR-clause checkboxes, and FAR 52.212-3 boilerplate definitions
clauses that discuss a category without asserting it applies). Evaluation basis resolves via
regex first and escalates to exactly one gpt-4o-mini call ONLY when the text contains genuinely
conflicting signals (both LPTA and Best Value language) — never a blanket LLM pass, so the vast
majority of the corpus is labeled for free. Nothing is ever invented: a fact with no real text
to point to is null, not guessed.

**SEO/positioning:** "Read the fine print for you" — Mindy doesn't just list solicitations, she
tells you what the solicitation's own words mean for your odds, before you commit to reading it.

**Proof:** Measured on the real `sam_opportunities` corpus — 2,502 active opps carry SOW text
over 200 characters (the addressable set). Regex-probed prevalence: brand-name/or-equal
language in ~8% of SOWs, evaluation-basis language in ~10%, set-aside language in ~20% (a floor
— extraction finds more on the full corpus than the probe). On the accuracy-validation sample,
final hit rates were brand-name 24%, eval-basis 38%, set-aside-from-text 44% (the sample was
deliberately bucketed toward hits for validation, not representative of the full 8/10/20% base
rates). Stored in `sam_opportunities.sow_card_facts` (JSONB), computed by the same shared
`extractSowCardFacts()` the precompute cron, the detail API, and the backfill script all call —
one implementation, one source of truth.

---

## Opportunity Map — search-bar history & saved-search dropdown (Zillow-style)

**What:** Clicking the search box at the top of `/opportunity-map` now opens a Zillow-style
suggestions panel with two personalized sections: **Search history** (your recent searches on
this map, clock-icon rows) and **Saved searches** (your named saved searches, each with a red
"N new" badge counting fresh matching opportunities). Clicking a history row re-runs that search;
clicking a saved-search row applies its full mode + filters + map viewport in place — no page
reload. Every search you actually submit from the bar is recorded so the history keeps growing.
Empty accounts see a subtle "Your recent and saved searches will appear here" hint, never a
broken empty box.

**Why:** The map is a returning-visitor habit surface — a BD person checks it daily for the same
handful of niches. Making their last searches and saved alerts one click away (the exact Zillow
home-shopping pattern) removes the re-typing friction on every visit and pulls the saved-search /
alert loop (the retention move) to the front of the funnel. The saved-search "N new" badge turns
a passive saved filter into an active "come back — there's something new" pull.

**How it's built (ground_in_real_data):** both sections read REAL data the platform already
stores — Search history from `user_search_history` via `GET /api/search-capture` (740+ real rows
today), Saved searches from the `saved_searches` table via `GET /api/app/saved-searches`, and the
per-search "N new" badge from that route's `?badge=1` mode, which **live-computes** new matches by
running each saved search's filters against `sam_opportunities` and counting notice IDs not in its
`last_seen_notice_ids` — the same filter engine the alert cron uses, so the badge count is never
fabricated. Submitted searches are captured with `search_type:'zip'` deliberately, so map history
accrues WITHOUT injecting arbitrary terms into the user's alert keyword profile. Applying a saved
search reuses the exact filter state (`FILT`) and map controls the live filter bar drives — the
reverse of the existing Save-search button — so a restored search behaves identically to one built
by hand.

**SEO/positioning:** "Pick up right where you left off" — Mindy remembers the niches you hunt and
tells you when there's something new in each, the moment you open the map.

**Proof:** History reads `user_search_history` (`recent_searches`, filtered to
`tool='opportunity_map'`); saved searches + live new-match counts read `saved_searches` +
`GET /api/app/saved-searches?badge=1` (`searches[]`, `perSearch[{id,count}]`). Search capture
POSTs to `/api/search-capture` on every bar submit (`opportunity_map` added to the route's
`VALID_TOOLS`). No new tables — pure UI wiring over the existing data layer.

---

## M-Estimate(TM) — Mindy's own contract-value estimate, clearly branded

**What:** The dollar figure that used to say "Estimated contract value" on the Opportunity Map
detail drawer (and "est. value" on Favorites cards) is now **M-Estimate(TM)** — Mindy's own,
clearly-branded estimate, never mistakable for an official government figure. The drawer adds a
small distribution chart ("Where similar awards landed") showing real comparable-award amounts
with a highlight on where this opportunity's estimate sits, plus an always-visible one-line
disclaimer and an expandable "How we calculate this" note. Favorites cards show the compact form
(M-Estimate(TM) with a superscript TM) since there's no room for the full chart on a small card.

**Why:** A bare "Estimated contract value" reads exactly like a government number — a contracting
officer's Independent Government Cost Estimate (IGCE) or a solicited value — and someone mistaking
Mindy's derived estimate for an official federal figure is a real misrepresentation risk. Naming
it the way we already named the win-probability score (M-Win) makes the pattern consistent:
render every proprietary score as a branded NAME, not an unearned official-looking number. The
chart + disclosure give the estimate credibility (it's grounded in thousands of real awards, not
a guess) without publishing the exact recipe — the same "confidence without the secret sauce"
tradeoff a Zestimate(R) history chart strikes for real estate comps.

**How it's built (ground_in_real_data):** The number itself hasn't changed — it's still the
25th/50th/75th percentile of real `total_obligation` amounts from 143K cached USASpending awards
(`recompete_opportunities`), matched to the opportunity's NAICS (+ agency/sub-agency, narrowing to
the tightest set with enough comparables), via the existing `opp_value_range` RPC. New: a sibling
`opp_value_histogram` RPC computes a small set of real award-amount buckets over the SAME filtered
set in one cheap query, clamped to the 5th-95th percentile so a few outlier IDIQ-scale awards
don't collapse the chart into one giant bar and nine empty ones (a naive equal-width bucketing
over the raw range put 994/1000 rows from a real 811210 sample into a single bucket — measured
before deciding to clamp). The histogram rides along in the same cached `intel_value_range` JSONB
column the existing precompute cron and backfill script already write, so it's cached, not
recomputed on every drawer open. Degrades gracefully when the histogram RPC isn't available yet
(percentile-only display, never a fake or empty-looking chart) — verified: pre-migration, the
live RPC call correctly errors and the code falls back cleanly.

**SEO/positioning:** "Know what this contract is really worth — and know it's ours, not the
government's guess." M-Estimate(TM) sits alongside M-Win(TM) as the second branded score in
Mindy's scoring family — both grounded in real federal data, both clearly Mindy's own analysis.

**Proof:** Verified live against real data — NAICS 811210 (n=1,741 comparable awards): median
$222,408, likely range $140,296-$444,336, matching the exact numbers already in production. The
distribution chart's median correctly falls in the bucket containing the highest concentration of
real comparable awards (measured: the first bucket alone holds 1,110 of 1,741 rows — a genuinely
skewed, long-tailed distribution, which the chart displays honestly rather than smoothing over).
Rebranded on every surface that shows this estimate: the map detail drawer (full chart +
disclaimer + disclosure) and the Favorites card (compact "M-Estimate(TM)" label). Forecast
Intelligence's separately-sourced `estimated_value_range` (agency-published planned-procurement
ranges, a different feature entirely) was confirmed out of scope and left untouched.
## Companies mode now shows YOUR local firms, not just national mega-primes (2026-07-26)

**What:** The Opportunity Map's Contacts → Companies layer used to rank every region by the
GLOBAL top-100 federal contractors by dollars won, then filter to whatever fell inside the
viewport. In any region smaller than the whole country that's every national mega-prime
(Raytheon, MIT, ModernaTX) and effectively zero of the small/local firms actually doing work
there. Companies pins are now scoped to the state(s) visible in the viewport FIRST, then
ranked — so Rhode Island shows Rhode Island's own contractors, Ohio shows Ohio's, etc.
Each company card also now shows its real **set-aside eligibility** (SDVOSB, 8(a), WOSB,
HUBZone, Small Business) as a colored chip — the same legend colors already on the map — and
the Companies list can be **sorted by set-aside** so set-aside-eligible firms surface first,
alongside $ won, award count, and name.

**Why:** A small business scouting a state for potential teaming partners or local competitors
doesn't care who the 10 biggest contractors in the COUNTRY are — they care who's actually
winning work in THEIR state, and whether those firms carry a certification that changes the
teaming calculus (an 8(a) prime looking for a SDVOSB sub, for instance). Set-aside status is
exactly the kind of fact a BD team hunts for manually today; surfacing it on the map card turns
a spreadsheet exercise into a glance.

**SEO / positioning:** "federal contractors in [state]", "SDVOSB companies near me",
"8(a) contractors by state", "who's winning federal work in [state]" — the map now actually
answers the geographic version of these questions instead of defaulting to household names.

**Proof (real data, no fabrication):**
- **Root cause, measured:** querying the global top-100 federal contractors by obligated
  dollars and checking which are HQ'd in Rhode Island returns **zero** — 0 of Rhode Island's
  908 real federal contractors make the nationwide top 100. Two real RI firms confirmed
  present in BigQuery `recipients_rollup_merged`: **Tavares LLC** (Providence, RI —
  $35,497,112.67 obligated, 41 awards) and **Excell Construction Corp** (Cranston, RI —
  $9,091,800.74 obligated, 29 awards). Neither appeared on the map before this fix; both appear
  now, verified by directly querying the same state-scoped path the map uses.
- **Set-aside is derived from real awards, never guessed.** `top_contractors_by_dimension`'s
  `set_aside` dimension only carries the top ~50 firms PER set-aside NATIONWIDE (884 distinct
  firms total) — too shallow for local firms — so set-aside eligibility is looked up directly
  from `awards`, scoped to the specific firms being displayed (a bounded UEI list, never a
  state-wide or nationwide scan). Verified: Tavares LLC and Excell Construction Corp both carry
  real **"8(A) SOLE SOURCE"** awards in USASpending, which the map correctly buckets to the
  8(a) chip. A firm with no set-aside award shows no chip — never a fabricated "Open"/"None".
- Cost stayed cheap by design: a state-filtered scan of `recipients_rollup_merged` costs
  ~0.02 GB (measured on Rhode Island), and the set-aside lookup for a bounded page of firms
  costs tens of MB, both a small fraction of the BigQuery cost ceiling and far below the ~2.7 GB
  a state-wide `awards` scan would cost — never the 63-million-row `awards` table unfiltered.

---

## Opportunity Map filter row now stays consistent across Active / Awarded / Contacts (2026-07-26)

**What:** Switching between the map's three datasets (Active, Awarded, Contacts) used to swap
out the entire top filter row — Notice type, Set-aside, NAICS, and the Filters button all
disappeared in Contacts mode, replaced by a Companies/Buyers toggle. Now the same controls sit
in the same positions in all three modes; controls that don't apply to the current dataset are
greyed out in place instead of vanishing, and the Companies/Buyers toggle moved to its own small
row under the result count (next to Sort) so it never disturbs the shared bar. Set-aside stays
fully active in Contacts/Companies mode, since it now drives a real filter and sort there too.

**Why:** A filter bar that reflows every time you switch tabs forces you to relearn where things
are — the opposite of what a fast BD workflow needs. Keeping the row's shape constant means
muscle memory transfers between Active, Awarded, and Contacts.

**Proof:** The dataset dropdown, Notice type, Set-aside, NAICS, and Filters controls render in
the identical DOM positions across all three modes (verified via `tsc` + the guard test suite);
only Notice type/NAICS/Filters are visually disabled (not removed) in Contacts mode, and the
Companies/Buyers toggle now lives under the result count instead of the top row.

---

## Awarded/Recompete cards no longer mislabel active contracts as "Closed" (2026-07-26)

**What:** Two label bugs on the Opportunity Map's Awarded (Recompete) dataset are fixed. First,
cards for contracts nearing or past their expiration date wrongly showed a "● Closed" status —
the same word used for a dead solicitation — when the contract is in fact an ACTIVE AWARDED
incumbent contract being tracked for recompete. It now reads "Expires in N days" or "Expired"
(never "Closed"). Second, the map's source badge always read "Live · SAM.gov" regardless of
dataset; Awarded/Recompete data comes from USASpending's award history, not a live SAM feed, so
the badge is now dataset-aware (USASpending · Award history for Awarded, BigQuery · Award
history for Companies, Live · SAM.gov for Open/Active and Buyers).

**Why:** "Closed" on a card whose whole purpose is showing you a contract to compete FOR reads
as "there's nothing to do here," which is the opposite of the truth — these are live incumbent
contracts approaching a recompete window. Mislabeling the data source the same way undercuts
trust in the very "grounded in real data" positioning Mindy is built on.

**Proof:** Open-mode behavior is unchanged (a past-deadline solicitation still correctly shows
"Closed"); Awarded-mode cards now show "Expires in N days"/"Expired"/"Awarded" and the header
badge reads "USASpending · Award history" in that mode, verified by tracing the exact template
functions (`fmtDays`, the source-badge element) that render both.
## M-Estimate — the accuracy flywheel starts recording (Phase 0)

**What:** Every time Mindy shows an M-Estimate — the branded contract-value range on the
opportunity map/detail drawer — it's now silently recorded to an append-only log the instant
it's computed: which opportunity, its NAICS/agency/sub-agency, the exact low/median/high we
showed, how many comparable awards backed it, and which model version produced it. Nothing
changes on screen yet — this is the recording layer the future accuracy engine is built on.

**Why:** M-Estimate learns over time, the same way Zillow's Zestimate got measurably better
release over release — but only if every prediction is captured the moment it's made. Neither
USASpending nor SAM.gov offer an "as of" query; they only serve current state. So a prediction
we don't record today is unrecoverable tomorrow — there's no way to later ask "what did Mindy
tell users about this opportunity back in July." Recording starts the clock on measurable
accuracy; every day this ships later is a day of predictions that can never be scored. This is
the same append-only discipline already proven on `recompete_changes` ("the moat now counts
itself") — an ever-growing log of real predictions that becomes an asset no competitor can
buy or backfill, because it can only be built by having been live and recording the whole time.

**How it's built (ground_in_real_data):** `logMEstimate()` (`src/lib/opportunities/m-estimate-log.ts`)
writes ONE row per served estimate into `m_estimate_log` — every field is the real number
already computed by the existing comparable-award engine (`value-range.ts`'s real USASpending
percentiles, or a real predecessor contract's value); nothing is invented for the log. It's a
pure best-effort side effect: a logging failure is caught, surfaced to server logs, and never
blocks or degrades the estimate the user actually sees. Append-only by design — a later
re-computation of the same opportunity (a re-opened drawer, a future model-version bump) writes
a NEW row rather than overwriting, so the log itself preserves how an estimate evolved, which is
exactly the history the next phase (harvesting the REALIZED award amount once a solicitation
awards, then measuring our error by NAICS × agency × dollar-tier) needs to prove where Mindy's
estimates are already tight and where they honestly need to stay a wider range. See
`docs/strategy/PRD-m-estimate-self-improving-loop.md` for the full phased plan and an explicit,
measured accounting of what building the next phase (linking a prediction to its eventual real
award) actually requires — including the two real data gaps found while scoping it (BigQuery's
award records don't carry a solicitation number to join on; SAM's own award-amount field is
empty across the entire 140K-row cache today), rather than assuming that harvest is a free join.

**SEO/positioning:** "M-Estimate learns over time" — Mindy doesn't just estimate a contract's
value once; she remembers every estimate she's ever made, so the accuracy compounds instead of
resetting to zero on every new opportunity.

**Proof:** Migration `supabase/migrations/20260726_m_estimate_log.sql` (append-only,
service-role RLS, indexed on `notice_id` / `(naics, agency)` / `estimated_at`). Log call sites:
`GET /api/app/opportunity-detail` (`?intel=1`), both the cached-read and live-compute branches —
the two places a real `valueRange` is actually served to the map's detail drawer today. The log
starts at zero rows and only grows from real production traffic after deploy — there is no
seed/backfill, by design, because the whole point is that every row from here forward is a real
prediction made in the wild.

---

## Opportunity Map — dense-map clustering + honest in-view count (Phase 0, 2026-07-26)

**What:** The Federal Opportunity Map (`/opportunity-map`) now collapses dense clusters of
pins into count-bubbles that split apart as you zoom in, instead of overplotting hundreds of
overlapping dots or silently truncating a region to the first 1,000. Added
`Leaflet.markercluster` (client-side clustering, loaded from the same unpkg CDN as Leaflet) over
the pins the viewport API already returns — so a metro packed with opportunities reads as one
labeled bubble ("47") that expands into individual pins the moment you zoom. Clustering works
across every pin dataset the map serves: Open opportunities, Awarded/recompete targets, and the
Contacts layer (companies + government buyers). The right-panel header was also made honest:
when a viewport holds more matches than the map loaded, it now reads "1,000+ of N in view — zoom
in to resolve," where N is the true count of matching opportunities in the current bounds, never
the loaded slice masquerading as the total.

**Why:** The map used to render raw pins in a plain layer with no clustering and a hard 1,000-pin
cap ordered by deadline — so dense national views either overplotted into an unreadable blob or
quietly dropped everything past the first thousand, and the header could present that capped
thousand as if it were "the market." That's the one thing Zillow, Redfin, Airbnb, and Google Maps
never do: they aggregate density into count-bubbles and always state the true count in view.
Clustering removes the need to choose which pins to hide — everything in the viewport is
represented; density decides bubble-vs-pin, not dollar amount — so a small-dollar recompete in
Ohio is no longer invisible next to a $400M IT vehicle in DC.

**SEO/positioning:** "See every federal opportunity on the map, not just the biggest thousand" —
Mindy's opportunity map clusters like Zillow: dense regions become count-bubbles that expand on
zoom, and the header always tells you the real number of opportunities in view, so you never
mistake a truncated list for the whole market.

**Proof:** `Leaflet.markercluster@1.5.3` loaded via CDN alongside `leaflet@1.9.4` in
`src/app/opportunity-map/template.html` + its served mirror `template-html.ts`; the map's pin
container switched from `L.layerGroup()` to `L.markerClusterGroup({ chunkedLoading: true, … })`
(with a graceful fallback to a plain layer if the plugin is network-blocked). Honest count wired
in `src/app/opportunity-map/route.ts` `updateHeader()`, reading the API's real `totalInView` /
`capped` fields (returned by `/api/app/opportunity-map` and `/api/app/recompete-map`) instead of
the capped loaded length. `npx tsc --noEmit` clean; 536/536 unit tests pass (incl. the
`filter-bar-overflow` invariant). Phase 0 fixes everything except the densest national views,
which remain limited to the loaded set until Phase 2 (server-side geo-grid clustering).

---

## Opportunity Map — real city-level geocoding board-wide + Companies/Gov Buyers as flat datasets (2026-07-26)

**What:** Two fixes to the Federal Opportunity Map (`/opportunity-map`). (1) The dataset picker
is now **4 flat choices — Open · Awarded · Companies · Gov Buyers** — replacing the old
Companies|Buyers sub-toggle that kept landing in awkward spots (top filter row → under the
result count → cut off as "Bu…"). Each is switched the same way, in the same menu position,
same as clicking Open or Awarded — nothing to relearn. (2) Every map surface now places pins by
their REAL CITY, not a decorative ring around a state's geographic center. A new shared
`geocodeCity()` (`src/lib/geo/city-geocode.ts`) resolves a city+state to its exact coordinate
from a bundled ~29.5K-city US table (GeoNames, public domain — the same table the Open
Opportunities map already used internally, now the ONE canonical lookup every surface shares)
and falls back to the honest state centroid only when the city isn't in the table — a fallback
that's now labeled, never presented as an exact hit. Companies (award-winning federal
contractors) and Government Buyers (contracting officers/POCs) both route through it; a
Louisville, KY firm now sits on real Louisville (38.19, -85.68), not Kentucky's center
(37.5, -85.3).

**Why:** The cards on the Companies/Buyers panel already showed the real city — "Louisville KY,"
"Pascagoula MS," "Marietta GA" — but the PIN wasn't placed there; every firm in a state was
jittered around that state's single centroid, so a whole state's worth of companies scattered
into a fake ring with no relationship to where they actually are. That's the opposite of what
Zillow, Redfin, or any real map product does — the map is supposed to be the proof the location
data is real, not a decorative approximation. Once pins land on real cities, the marker
clustering that just shipped (Phase 0) becomes meaningful too: clusters now group firms by
actual geographic proximity, not by which state-ring jitter seed they happened to land near.

**Honesty, not overclaim:** the same shared geocoder was also wired into
`/api/app/recompete-map` (Awarded/expiring contracts) — but a direct measurement found
`place_of_performance_city` is empty on **all 143,527** `recompete_opportunities` rows today
(not "many," literally zero), so every recompete pin still resolves to precision:`'state'` until
a separate USASpending re-fetch recovers the missing city column. The route and the map UI both
carry that fact explicitly: pins missing a real city render **hollow** (white fill, colored
ring) with an "(approx.)" label in the popup and card — the exact same honest visual language
the Open-opps map already used for "buying office, place of performance not specified" pins, now
extended everywhere a fallback fires, so a state-centroid guess is never mistaken for a
confirmed address. A resumable `scripts/backfill-recompete-map-latlng.ts` is ready (DRY-run
verified, 0 recoverable rows today) to re-geocode the moment city recovery lands.

**SEO/positioning:** "Every company and buyer on Mindy's map sits on its real city" — Companies
and Government Buyers are first-class datasets on the Federal Opportunity Map, geocoded to their
actual city from a 29.5K-city US table, not a state-wide approximation.

**Proof:** `src/lib/geo/city-geocode.ts` (`geocodeCity()`, 9 passing unit tests in
`city-geocode.unit.test.ts` — real-city hit, state fallback, precision flag, case-insensitivity,
jitter-on-collision). Live proof: BigQuery `recipients_rollup_merged` firm **Humana Government
Business Inc** (Louisville, KY) → `geocodeCity('LOUISVILLE','KY')` → `{lat: 38.189, lng:
-85.6768, precision: 'city'}` — real Louisville, not the Kentucky state centroid (37.5, -85.3).
`recompete_opportunities` measurement: 143,527 total rows, 0 with `place_of_performance_city`,
125,692 with a stored (state-level) `map_lat`. `sam_opportunities` measurement: 30,131 active
rows, 28,381 (94%) already carry a pin, 10,587 (35%) from a real place-of-performance city
(already city-accurate — e.g. Richmond VA → 37.4483/-77.4238, Minneapolis MN → 45.0743/-93.2761
— both genuine city coordinates from the pre-existing `map-data.ts` geocoder, now reading its
city table from the same shared `city-geocode.ts` module). `npx tsc --noEmit` clean; 556/556
unit tests pass. Dataset dropdown, contact card/popup honesty labels, and marker fill verified
on a live local render (`/opportunity-map` HTTP 200, all 11 inline `<script>` blocks parse as
valid JS post-injection, dropdown shows Open/Awarded/Companies/Gov Buyers with zero `ctseg`
references remaining in the served HTML).
## Federal Code Glossary — NSN/FSC decode, Phase 1 (2026-07-26)

**What:** DoD/DLA parts-buy opportunities read like `"NSN: 2915-012187655, Rod & Piston, ACTU;
Part Number 2665806; Qty 266; WSDC 06F"` — a wall of codes a small business owner has to leave
the page and Google one by one. Mindy now decodes the NSN's item class inline: opening a parts-
buy opportunity's detail surfaces "NSN item class: 2915 — Engine Fuel System Components Aircraft"
without the user typing anything into a search engine. The decode runs on every opportunity-
detail request, live, off a bundled reference table — no external call, no delay.

**Why:** MEASURED — **2,113 of 11,240 currently open opportunities (19%) mention an NSN**, and
the same corpus scan surfaced a wider pattern worth building toward: FAR/DFARS clause citations
appear in 18% of open opps, CAGE codes in 10%, IDIQ/contract-type acronyms in 8%, set-aside and
evaluation-basis jargon in 5-6% — a genuinely intimidating wall of acronyms across the whole
corpus, not just DLA parts-buys. Every incumbent GovCon platform (GovWin, SweetSpot, HigherGov)
shows these codes exactly as SAM.gov posted them; none explain them. This is the first shipped
piece of a broader "Federal Code Glossary" architecture — one shared decode-and-explain pattern
that will extend to FAR clauses, CAGE codes, and the rest of the acronym list next (see
`docs/strategy/PRD-nsn-part-number-codify.md` for the full measured roadmap).

**SEO/positioning:** "Mindy explains the codes, not just the contract" — an NSN, a FAR clause, a
CAGE code aren't a wall you have to Google through; Mindy decodes them inline so a new entrant
can understand a DoD parts-buy as fast as a 20-year contracts veteran.

**Proof:** `src/data/fsc-codes.json` — 662 Federal Supply Class codes across 78 Federal Supply
Groups, bundled from DLA's public FSC/FSG cataloging reference, cross-verified against two
independent public mirrors (`armyproperty.com/fsg`, `everyspec.com/FSC-CODE/`) that agree on
every spot-checked code, including catching a correction: the initial brief said "2915 =
Nonaircraft" but both independent sources agree 2915 is **Aircraft** (2910 is Nonaircraft) — the
shipped table uses the verified value. `src/lib/codes/fsc.ts` (`decodeFSC`, `extractNSNs`) — 17
unit tests, including regression cases for real messy SAM title formats (underscore-glued NSNs
with no word boundary, e.g. `..._NSN_6115012345860HY_...`). Live-verified against the ACTUAL
opportunity behind Eric's example (`notice_id f80cfa6c1ab14410880236b16d62b99c`, still active in
`sam_opportunities`) and 4 more real active-opp titles pulled live from the database — 5/5 decode
correctly. Wired additively into `GET /api/app/opportunity-detail` (`bidFacts` grid + a new
`nsnDecodes` field) with zero schema change. `npx tsc --noEmit` clean; 564/564 unit tests pass.

---

## Value-tag pins — the Zillow price-tag model on the Federal Opportunity Map (2026-07-26)

**What:** The Federal Opportunity Map (`/opportunity-map`) no longer plots plain circle-dots that
cluster into count-bubbles. Every pin is now a **Zillow-style value tag** — a small rounded pill
with the dataset's dollar number printed ON the pin, in the set-aside/source color: **Open
Opportunities** show the **M-Estimate™ median** ($222K, $1.9M — the comparable-award estimate
already stored on the notice), **Awarded / Recompetes** show the **contract value** ($837M),
**Companies** show **$ won** ($65.7B). Government Buyers keep a labeled dot (a contracting officer
has no dollar figure — never a fabricated price), and any opportunity with no estimate renders a
small neutral dot rather than a made-up number. Tags **overlap on purpose** — clustering is gone
by default; the selected/hovered tag rises to front and enlarges.

**Why:** Zillow's for-sale map does not cluster — it shows a dense field of price-tag pins, and the
number on the pin is what triggers comparison and emotion ("$4.5M sitting next to $335K"). A wall
of clustered gray dots hides exactly the thing a contractor is scanning for: *how big is this?*
Putting the real dollar figure on the pin turns the map from a location plot into a
scannable market — the number is the hook that drives the bid/pursue decision.

**SEO/positioning:** "See the dollar value of every federal opportunity on one map" — Mindy's
Opportunity Map prices each open solicitation with an M-Estimate, each expiring contract with its
real ceiling, and each contractor with total obligations won, so you scan a market by dollars the
way you scan a neighborhood on Zillow.

**Proof:** Live local render (`/opportunity-map` HTTP 200, 443KB): 991 pins rendered → **910 value
tags + 81 neutral dots** (no estimate), sample tags `$247K · $676K · $1M · $222K · $1.9M · $846K`.
The `/api/app/opportunity-map` endpoint threads `intel_value_range.median` through as `est` — 913
of 1000 open pins carry a real comparable-award estimate; the other 87 correctly render dots, not
fabricated prices. Compact money format verified ($247K / $1.9M / $837M / $65.7B / $4.5M, empty for
0/null). The `leaflet.markercluster` container (PR #461) is removed — pins render directly into a
plain `L.layerGroup` and overlap like Zillow (pure-overlap v1, no far-zoom count-bubble). Color
still encodes set-aside eligibility (SDVOSB green, Small Biz blue, 8(a) purple, WOSB red, HUBZone
amber, Open gray); an approximate location (state-centroid / buying-office fallback) renders a
dashed, muted tag so it's never read as a confirmed address. **Honest caveat:** Open and Companies
tags sit at real cities (city geocoding, PR #465); Awarded/Recompete tags still sit at
state-centroid approximations (the contract's city isn't in that dataset yet) — the dollar figure
is real everywhere, the location is approximate for Awarded until a separate USASpending
city-recovery pass lands. `npx tsc --noEmit` clean; 556/556 unit tests pass; the
`filter-bar-overflow` guard stays green; all 12 inline `<script>` blocks parse as valid JS
post-injection.

---

## Opportunity Map — Draw button no longer blocks the save heart + Favorites page keeps the app chrome (2026-07-26)

**What:** Two Opportunity Map interaction fixes. (1) The map's **Draw** control moved from the
top-right corner to the **bottom-left**, so it can no longer sit on top of a pin popup's ♡ save
heart — the heart is now fully clickable with a popup open near the top of the map. (2) The
**Favorites** page (`/opportunity-map/favorites`) now renders inside the SAME app shell as the map
— the top nav (Open · Past · Contacts · Bid with confidence · Pricing · My Pursuits) and the left
rail (Search · Updates · **Favorites** highlighted) — instead of a bare standalone page.

**Why:** A popup opens anchored ABOVE its pin, so a pin near the top of the map dropped the popup's
top-right corner — where the heart lives — directly under the top-right Draw button, which
intercepted the click (a pointer-events / hit-test conflict, not just visual stacking). Separating
the two so they never share space is the durable fix ("no cards should overlay with the draw
button"). And a Favorites page that drops all the app chrome breaks the mental model — Zillow keeps
its full nav + sidebar on Favorites, so Mindy does too. A blank **"Unknown Opportunity"** card
(saved notice archived / not in the live cache) now degrades gracefully to the solicitation # /
notice_id plus a subtle "details unavailable — this notice may have been archived or removed" note,
never a blank card.

**SEO:** N/A (both surfaces are members-only, behind the MI auth token — no crawlable content).

**Proof:** `npx tsc --noEmit` clean; **573/573** unit tests pass; the `filter-bar-overflow` guard
stays green (`.fscroll` never receives `overflow`). Draw control repositioned via a localized
`.maptop` CSS override (bottom-left, `pointer-events:none` on the container + `pointer-events:auto`
on the buttons as belt-and-suspenders); bottom-left is clear of pin popups (which open upward), the
bottom-right zoom control, and the bottom-center tile status. Favorites page rebuilt with the ZHEAD
+ ZRAIL chrome mirrored from `opportunity-map/route.ts` (Favorites rail item `class="on"`); the
`realTitle()`/`unavailable` degrade path replaces any blank "Unknown Opportunity" card with a real,
clickable reference receipt.
## Recompete task-order spend — the real money, not the ceiling (2026-07-26)

**What:** Opening a recompete/Awarded contract on the Federal Opportunity Map now shows the
**ACTUAL money flowing under the vehicle**, not just its top-line ceiling. IBM's Navy IT services
contract (N0003921F3007) lists a **$837.8M contract ceiling** — the same number every incumbent
platform shows — but the drawer now also shows **"$842M actually obligated · 188 task orders · 1
location"**, with a dated ledger underneath: **$4M · Jan 12, 2026 · Washington Navy Yard, DC**,
**$462K · Dec 28, 2025**, **$12.4M · Dec 15, 2025**, and so on back through the contract's history.
Each task order also drops its own pin on the map at its real city — so the Awarded/Recompete map,
which previously plotted a single state-centroid ring per contract, now shows exactly where the
money is landing.

**Why:** A ceiling tells a subcontractor almost nothing — a $9.79M "contract value" (the average
recompete row) is the CAP, not what's being spent. What a teaming partner actually needs to know is
"is this vehicle paying out, how often, and where" — the actionable signal for "who do I call about
subbing under this." Every incumbent platform (GovWin, SweetSpot, HigherGov) shows the same
ceiling number SAM/USASpending already publishes; none surface the task-order stream underneath it.
This also fixes the Awarded map's honesty gap for free: `recompete_opportunities` carries **0 of
143,527 rows** with a real place-of-performance city (state-centroid ring, PR #465's honest
caveat) — but the task orders UNDER each contract each carry a real `pop_city` in USASpending, so
pulling the spend stream recovers the real locations in the same data call.

**The hard part (and why it wasn't done before):** USASpending PIIDs are **not globally unique** —
naively joining `piid = X OR parent_piid = X` against the 63M-row `awards` table over-matches
massively. Measured live: recompete PIID `"0002"` (a real incumbent, Peraton Government
Communications) matches **64,016 unrelated transactions / $28.7B / 11,207 different companies**
under a bare PIID join — every other award anywhere that happens to reuse that short PIID string.
Scoping the SAME query by `recipient_uei = <the incumbent's UEI>` collapses it to the real answer:
**66 task orders / $35.5M / 1 city**. Verified against 15+ real recompete contracts spanning
$2M–$196M — every one returns tens of task orders, never thousands, once scoped this way.

**SEO/positioning:** "See where the money is actually flowing, not just the ceiling" — Mindy is the
only GovCon platform that shows a contract vehicle's real, dated, located spend history instead of
the same top-line number every competitor already publishes.

**Proof:** `src/lib/recompete/task-orders.ts` (`getTaskOrders`) — the proven-safe BigQuery join
(`recipient_uei = @uei AND (piid = @piid OR parent_piid = @piid)`), verified live: IBM's
N0003921F3007 → 188 task orders / $842M actual vs. $837.8M ceiling, all Washington Navy Yard DC;
GAO's 05GA0A21C0002 (Black Knight) → 9 task orders / $2.1M across Jacksonville FL + Irvine CA;
the trap case "0002" (Peraton) → 66/$35.5M/1 city once UEI-scoped (vs. 64,016/$28.7B unscoped). A
recompete row with no `incumbent_uei` (pre-Jul-16 grouped/synthetic rows) or a collapsed
multiple-award-vehicle PIID (the "(+N more)" suffix) is refused rather than risk the trap —
verified live, both return `grounded:false` with a named reason and zero BigQuery calls. Results
cache 7 days in the existing `mcp_external_cache` table (no new migration) — confirmed live rows
post-verification, repeat drawer-opens read from cache. Each task order geocodes via the shared
`geocodeCity()` (PR #465) and drops its own value-tag pin (PR #468's pin model) on the map, cleared
when the drawer closes or a different contract opens — headless-browser-verified live: 188 pins
drawn on `window.__rcToLayer` matching the 188 transactions in the drawer, screenshot confirms the
"$842M actually obligated" / "$837.8M contract ceiling" summary line + dated ledger render
correctly. `npx tsc --noEmit` clean; 583/583 unit tests pass (10 new, covering the join-key
guard, the geocode mapping, and every graceful-degrade path); all pre-push gates green.

---

## Company detail drawer — the full contractor profile, one click from the map (2026-07-26)

**What:** Clicking any company on the Opportunity Map's **Companies** dataset — its list card OR its
$-won value-tag pin — now opens a rich, multi-section **company detail drawer**, the same drawer
shell the Open-opportunity drawer uses (Back · Save · Share · Hide · More action bar, sticky section
tabs, the same card layout and styles). Sections: **company header** (name · city/state · set-aside
chips · $ won · # awards · # agencies · # NAICS), **Award history — what they've won** (recent
awards with agency · $ · date, deep-linked to USASpending), **Top agencies they sell to** ($ + share
bars), **What they do — NAICS**, **Set-asides they hold**, and **Similar companies** (a clickable
flywheel to peer firms' drawers). The heart on the popup card and the Save button in the drawer both
save the company to the user's saved set, exactly like the opportunity hearts. A `?company=<UEI>`
share link reopens any firm's drawer directly.

**Why:** The map could pin companies but a click did nothing — companies were the one dataset with no
detail view (the Awarded drawer had been shipped as a 1-section stub; this build does NOT repeat that
mistake). A contractor researching who wins in their market, who to team with, or who the incumbent
is needs the firm's real record — not just a dot. The drawer answers "who is this company, what have
they won, who do they sell to, are they a small business, who's like them" without leaving the map.

**How it replicates (COMPOUND, GOS #9):** the company drawer reuses the opportunity drawer's exact
shell + `sec()`/`buildTabs()` section machinery + Save/Share/Hide/More bar, then swaps only the
CONTENT for accuracy. Sections genuinely N/A for a firm (Bid facts, SOW facts, Estimated value,
"Should I bid?") are consciously dropped; the primary CTA becomes company-appropriate — **View full
profile** (→ `/contractors/[slug]`), **Add to targets**, **Find their contacts**.

**SEO/positioning:** "Every company on the map is a full dossier, one click deep" — Mindy turns a map
pin into who-they-are, what-they've-won, who-they-sell-to, and who's-like-them, so a small business
can size up an incumbent or a teaming partner in seconds.

**Proof:** ONE call to `GET /api/app/company-detail?uei=` (MI-token authed, mirrors how
`opportunity-detail` feeds the opp drawer) → `src/lib/bigquery/company-detail.ts` (`getCompanyDetail`)
composes the EXISTING BigQuery recipient functions (`getBqContractorHistory` for profile + top
agencies + NAICS + recent awards, `getRecipientByUei` for HQ city/state/CAGE, `getSetAsidesForRecipients`
for real award-derived eligibility, `getSimilarRecipients` for peers) — every dollar / agency / NAICS /
set-aside traces to USASpending award records, never an LLM guess; a firm with no set-aside award
returns NO set-aside (never a fabricated "Open"/"None"), and an unresolved UEI returns an honest 404.
Save reuses the same `/api/opportunities/save` endpoint the opp hearts use (UEI as the id,
`source='company_map'`). `npx tsc --noEmit` clean; 591/591 unit tests pass (11 new: composition,
honest-miss, set-aside labels, location/approx logic, and every graceful-degrade path); silent-failure
+ rank-then-filter gates green.

**Board-wide location-honesty consolidation (same PR):** all value-tag pins now render **solid**
regardless of location precision (the dashed "approximate" pin style was dropped — it made the
state-centroid pile-up look worse). The single **"(approximate — based on state, not a confirmed
address)"** disclosure now lives ONLY in each dataset's **detail drawer** (Companies · Open · Awarded)
— never on the pins, list cards, or popups, so the compact surfaces stay clean while the honesty
signal has one authoritative home. The stale "hollow = buying office" map legend line was removed to
match.
## Logged-in app shell — profile avatar + account menu on the Opportunity Map (2026-07-26)

**What:** Every page of the Opportunity Map surface (`/opportunity-map`, `/opportunity-map/favorites`,
`/opportunity-map/saved`) now carries a Zillow-style logged-in app shell: a profile avatar top-right
showing the user's Google photo, opening an account dropdown (Opportunity Map · Favorites · Updates ·
My Pursuits · Settings · Sign out). The Updates/saved-searches page — previously a bare page with no
navigation — now wears the same top-nav + left-rail chrome as the map and Favorites, with Updates
active. Logged-out visitors see a "Sign in" avatar, never a broken image.

**Why:** A logged-in SaaS should feel like one continuous app, not a set of disconnected pages. Zillow,
HubSpot, Linear and every mature product keep a persistent avatar + account menu in the same corner on
every screen — it's how a user finds Settings, jumps between saved items, and signs out without hunting.
The map was orphaned: no consistent chrome, no clear way back to the rest of the app, and the account
icon was a dead link to a generic person glyph. This closes that gap by REUSING the existing app's
Settings surface (the `UnifiedSettingsPanel` opened via `/app?panel=settings`) rather than rebuilding it.

**SEO/positioning:** internal UX — no public SEO surface. Positioning: "one app, everywhere you look" —
Mindy's map is a first-class member surface, not a standalone tool bolted on.

**Proof:** New `GET /api/app/me` returns `{email, name, picture}` for the authenticated caller — authed
via the existing MI 2FA token (`requireUserAuth` / `x-mi-auth-token`), no new auth path; the Google photo
is read from the Supabase auth user's `user_metadata.picture` / `avatar_url`, and falls back to initials
(then a default icon) when absent. Shared chrome lives in one module (`src/app/opportunity-map/account-menu.ts`)
included verbatim by all three pages (GOS #9 — one build, dropped everywhere), so the map's own `route.ts`
edit stayed a few localized lines (import + one HTML swap + two injection points) to avoid colliding with
concurrent map work. `npx tsc --noEmit` clean; 583/583 unit tests pass (incl. the `filter-bar-overflow`
invariant); all pre-push gates green (client-auth, silent-failure, rank-then-filter, tool-catalog,
email-sender).

---

## Opportunity Map — Gov Buyer detail drawer + a distinct buyer color + a Full & Open filter (2026-07-26)

**What:** The Gov Buyers dataset on the Opportunity Map (`/opportunity-map` → "Gov Buyers") reached full
feature parity with the opp/company drawers. Clicking a government buyer (feed card OR pin) now opens a rich
**buyer detail drawer** — the same drawer shell as opportunities and companies, with person-appropriate
content: who they are (name · role/title · agency · office · location), **the opportunities they run** (the
solicitations this contracting officer / POC is named on — "what are they buying," the buyer's most useful
section), their office + agency intel (priorities / pain points), how to reach them (email / phone), and the
office roster (other contacts at the agency to network with). Buyers can now be **saved** (heart on the popup
+ Save in the drawer) exactly like opps and companies. Two more changes shipped in the same pass: Gov Buyers
now render in a distinct **authority RED** (companies stay purple) across pins, the BUYER chip, the popup/card
strip and the drawer accent; and the set-aside filter gained a **"Full & Open (no set-aside)"** checkbox —
the biggest bucket of federal work that had no way to isolate it.

**Why:** A company (a contractor you compete or team with) and a government buyer (who awards the contract)
are opposite sides of the table — they should read differently at a glance, and each deserves its own rich
profile, not a dead-end pin. The buyer drawer answers the BD question "who is this person and what do they
buy?" in one click. And Full & Open work — 4,801 of 11,239 active opportunities (~43%) carry NO set-aside —
was invisible to any large business (or anyone after unrestricted work): the set-aside filter could only pick
program checkboxes, never "the unrestricted majority." A `.in('set_aside_code', …)` can literally never match
those rows (they're NULL), so it needed its own predicate.

**SEO/positioning:** internal member surface — no public SEO page. Positioning: "every dataset is a
first-class profile" (GOS #9 COMPOUND — replicate the proven build, modify only for accuracy) and "see the
whole market, not just the set-aside slice."

**Proof:** New `GET /api/app/buyer-detail?id=` (MI-token authed, mirrors `company-detail` / `opportunity-detail`)
returns the drawer's data in ONE call, grounded entirely in real data — `federal_contacts` ⋈ `sam_opportunities`
(the solicitations a POC is named on), the `federal_contacts` office roster, and `getUnifiedAgencyIntelligence`
for agency priorities/pain points — never an LLM guess. The phone-as-name guard (#462, `isUsableContactCard`) is
honored, so a "Telephone: 7175503112" placeholder is never shown as a name. The buyer drawer REPLICATES the opp
drawer's shell verbatim (same `oppDrawer`/`oppBody` DOM, same Back·Save·Share·Hide·More bar, same `sec()` /
`buildTabs()` machinery, same sticky tabs), so it is a full multi-section profile, not a stub; consciously N/A
sections (Bid facts, SOW, Estimated value, set-aside chips, "Should I bid?") are dropped per GOS #9c because they
are meaningless for a person. Buyer red = `#dc2626`, companies purple = `#7c3aed`, keyed on the dataset (not
per-set-aside — that legend was removed in #476). The Full & Open filter maps to `set_aside_code IS NULL`,
measured against prod at exactly **4,801** active opportunities, and combines with the group checkboxes as an OR
(check Full & Open + Small Business → 8,519 = 4,801 + 3,718, verified) in one shared `applyMapFilters` (the same
lib the saved-search cron uses). `npx tsc --noEmit` clean; 602/602 unit tests pass (incl. new `full-open-filter`
+ `buyer-detail` suites and the `filter-bar-overflow` invariant); silent-failure + rank-then-filter gates green.

---

## Opportunity Map — Awarded (Recompete) detail drawer brought to full section parity (2026-07-26)

**What:** The Awarded dataset on the Opportunity Map (`/opportunity-map` → "Awarded") had a
STRIPPED detail drawer — just a facts grid, the task-order spend stream, and a "Should I bid?"
button. It now reaches full section parity with the open-opportunity drawer: clicking an expiring
contract opens a rich multi-section profile with the **Recompete facts**, the **actual task-order
spend** stream (the real obligated money vs. the ceiling), a dedicated **Contract history · who
holds this now** section (the current incumbent, contract value, expiry, UEI and PIID), **Know your
buyer · agency intel** (the awarding agency's priorities and known pain points), **Pricing intel ·
what vendors charge here** (GSA CALC labor rates for the NAICS), the **BD roster** of other contacts
at that agency to network with, and the **"Should I bid?"** recompete decision tool — with sticky
section tabs, exactly like the open-opp drawer.

**Why:** GOS #9 (COMPOUND) — the open-opportunity drawer is the gold master that accumulated every
feature we like; every other dataset must replicate the same applicable sections, not ship a
stripped-down version. The Awarded drawer had ~1-2 rich sections vs. the opp drawer's ~18, so a
contractor researching a recompete target got a fraction of the intelligence. The incumbent IS the
recompete target (the firm you'd displace), the agency's priorities tell you how to position, and
vendor pricing tells you what to bid — all of it belongs on the recompete profile. Sections that are
genuinely solicitation-specific (SOW facts, scope of work, interested vendors, attachments) or would
be redundant (an M-Estimate value range, when the recompete already carries a REAL contract value
and a known incumbent) are consciously N/A per GOS #9c.

**SEO/positioning:** internal member surface — no public SEO page. Positioning: "every dataset is a
first-class profile" (GOS #9 COMPOUND) and "a recompete isn't a row — it's a full intelligence
dossier on the incumbent, the buyer, and the price."

**Proof:** New `GET /api/app/recompete-detail?naics=&agency=&title=` reuses the SAME `buildOppIntel()`
engine the open-opp drawer uses (agency intel via `getUnifiedAgencyIntelligence`, pricing via
`getPricingIntel`) — never an LLM guess — and returns ONLY the two sections the recompete row doesn't
already carry (`agency`, `pricing`), deliberately dropping `predecessor`/`valueRange` server-side
because the recompete already has a real incumbent + contract value. The Contract-history/incumbent
section is built from the USASpending award row already in hand (no fetch). The new intel + BD roster
load on-demand and **fail soft per section** (a slow or empty tool collapses that section silently;
a thrown intel build returns `success:true` + null sections, never a 500). The task-order spend
section (#472) is untouched — it still fetches via `loadTaskOrders` and renders the real obligated
total vs. the ceiling. Every new section reuses the shared `sec()` + `buildTabs()` machinery so the
sticky tabs pick them up automatically. `npx tsc --noEmit` clean; 611/611 unit tests pass (incl. a
new `recompete-detail` suite asserting the GOS-#9c drop, fail-soft, and the do-not-disturb
task-order invariant); silent-failure + rank-then-filter + client-auth + tool-catalog gates green.
## Opportunity Map — Recompete pins move from state centroids to real task-order cities (2026-07-26)

**What:** Recompete/Awarded pins on the Opportunity Map used to pile into a handful of dots per state — every
one of the 134,162 clean `recompete_opportunities` rows had `map_lat/map_lng` set to a pure STATE-CENTROID +
jitter, because the contract-level record's `place_of_performance_city` is empty table-wide (0 of 134,162 rows).
A new resumable backfill (`scripts/backfill-recompete-map-latlng.ts`) recovers each contract's REAL work
location from its **task orders** — the individual delivery/funding actions under the contract, which carry a
real place-of-performance city far more often than the parent contract record does — using the SAME
proven-safe, UEI-scoped BigQuery join already shipped for the task-order spend feature
(`src/lib/recompete/task-orders.ts`). Among a contract's task orders, it picks the city with the **largest
total obligation** (money follows the real work site) and geocodes it via the board-wide `geocodeCity()` lib,
so a Sandia National Labs contract now pins on Albuquerque instead of dead-center New Mexico, and an Oak Ridge
National Lab contract pins on Oak Ridge, TN instead of mid-state Tennessee. Every row is stamped with a new
`map_loc_source` column (`task_order_city` vs `state_approx`) so the map — and any future surface — can tell a
real city hit from the honest fallback; the fallback is NEVER a fabricated coordinate, only the pre-existing
state-centroid, still labeled "(approximate)" in the drawer.

**Why:** A map whose pins visually communicate "location" but are secretly all sitting at 9 fixed points per
state is worse than no map at all — it looks precise and isn't. Recompete/Awarded intelligence exists so a
contractor can see WHERE federal work is actually happening near them; state-only pins can't answer that. The
task-order recovery is the only grounded path to a real address, because the parent contract record simply
never carried one — inventing a city from the incumbent's HQ or a nearby office would violate the "never
fabricate a coordinate" rule that already governs every other map dataset.

**SEO/positioning:** internal member surface (`/opportunity-map` → Recompetes/Awarded mode) — no public SEO
page. Positioning: honest data over impressive-looking data — the map only ever shows a real city or an
explicitly labeled approximation, never a guess dressed up as precision.

**Proof:** Measured live against prod (`recompete_opportunities`, `quality_flag IS NULL`, 134,173 rows with an
`incumbent_uei`): an unbiased 300-row sample (ordered by `contract_id`, not value) recovered a real task-order
city for **266/300 (88.7%)**, with 0 failures. Projected across the full table: ~118,967 real-city pins vs
~15,206 honest state-approximations. Sample before/after (largest contracts first): NATIONAL TECHNOLOGY &
ENGINEERING SOLUTIONS OF SANDIA (DENA0003525) moved from `(34.72, -105.67)` [state-centroid NM] to
`(35.17, -106.68)` [Albuquerque, NM]; CONSOLIDATED NUCLEAR SECURITY (DENA0001942) moved from mid-Tennessee to
`(35.99, -84.24)` [Oak Ridge, TN]; SAVANNAH RIVER NUCLEAR SOLUTIONS moved to Aiken, SC; THE BOEING COMPANY
(NAS1510000) moved to Houston, TX; LOCKHEED MARTIN SERVICES moved to Oak Ridge, TN. The dominant-city selection
(rank by total obligation per city, tie-break by most-recent action date, city-precision txns only — never a
task-order's own state-level fallback) is unit-tested (`tests/unit/backfill-recompete-map-latlng.test.ts`, 9
cases). `npx tsc --noEmit` clean; full unit suite 62/62 files, 611/611 tests pass. `GET /api/app/recompete-map`
needed NO code change — it already prefers a live-geocoded real city over the stored `map_lat/map_lng` and
reports `locPrecision` honestly, so the backfilled rows upgrade automatically. The `--go` bulk write (~134K
rows, real BigQuery cost) was intentionally NOT run in this pass — DRY-run only, scoped and reported for
sign-off first.

---

## Awarded/Recompete drawer — task-order spend chart + "Similar recompetes" flywheel (2026-07-26)

**What:** Two additions to the AWARDED/Recompete detail drawer on the Opportunity Map
(`/opportunity-map` → Awarded/Recompetes mode).

1. **Task-order spend, now as a bar chart over time.** The "Actual task-order spend" section already
   showed a summary card (actually-obligated $ vs contract ceiling · N task orders · locations) and a
   dated list of every obligation. The obligations are a TIME SERIES, so the section now LEADS with a
   compact bar-chart-over-time: each task order is a bar positioned earliest→latest (x = action date),
   height scaled to the largest obligation, with the date range labeled on the axis. The dated list stays
   below but is capped to the 9 most-recent orders with the rest ("▸ show all N task orders") behind an
   expander — a 188-row contract no longer dumps its whole ledger inline. Same plain-CSS-bar approach as
   the M-Estimate distribution chart (no chart library). Reads the SAME data already fetched for the
   section (no new request); a contract with fewer than 3 plottable orders skips the chart (a 1–2-bar
   chart is noise); null-dollar and undated rows are excluded from the chart but stay in the list.

2. **"Similar recompetes" peer cards.** The Open-opportunity drawer has "Similar opportunities" and the
   Company drawer has "Similar companies" — the AWARDED drawer was missing its equivalent. It now ends
   with a "Similar recompetes" section of clickable peer cards (incumbent · contract value · expires ·
   agency); clicking one opens that recompete's own drawer. "Similar" = other recompete contracts in the
   same service line OR the same agency, drawn from the rows already loaded client-side on the map (no
   extra fetch), self excluded, up to 6.

Plus a one-word card-tag trim: the Awarded list-card tag "Recompete target" → "Target" (the
Awarded/Recompetes dataset selection already establishes these are recompetes — dropping the redundant
word).

**Why:** The task-order stream is the moat made visible — the REAL money an incumbent actually drew down
against the ceiling, contract by contract. As plain text it read as a ledger; as a chart it reads as a
payout rhythm at a glance (front-loaded vs steady vs tapering), which is what a challenger needs to judge
the recompete. "Similar recompetes" is the peer flywheel that keeps a contractor exploring adjacent
displacement targets without leaving the drawer — the same "keep discovering" pattern Zillow uses with
"similar homes," applied to expiring federal contracts.

**SEO/positioning:** internal member surface (`/opportunity-map`, Awarded mode) — no public SEO page.
Positioning: every bar and every peer card is a real USASpending award record, not a synthesized estimate.

**Proof:** `rcChartData` (chart data-prep: dates→bars, skips null-$ and undated rows, returns null below
3 bars) and `rcSimilarRows` (same-line/agency filter, self-excluded by nid AND sol, recompete-rows-only,
deduped, capped) are pure functions unit-tested by `rc-task-order-chart.unit.test.ts` (4 cases) and
`rc-similar.unit.test.ts` (5 cases), extracted and eval'd straight from the shipped `route.ts` so the
tests track the real source. The summary card + the on-demand `recompete-task-orders` fetch were left
untouched. `npx tsc --noEmit` clean; full unit suite 65/65 files, 629/629 tests pass; the
`filter-bar-overflow` guard stays green.

---

## Opportunity Map — drawer parity across every dataset (Awarded / Company / Gov Buyer)

**What:** Closed the last drawer-parity gaps so the Awarded (recompete), Company, and Gov Buyer
drawers behave like the gold-master Open/opportunity drawer — every dataset now shares the same
Save / Share / More / Similar / deep-link machinery.

- **Awarded / Recompete:**
  - **Share now round-trips.** The recompete Share button emits a `?recompete=<id>` link (was
    `?opp=<piid>`, which 404'd through the open-opp fetch on reload). A matching `?recompete=` boot
    deep-link handler switches the map to the Awarded dataset and opens that recompete's drawer —
    mirroring the existing `?company=` / `?buyer=` handlers.
  - **"More" is live.** The recompete drawer's More button (and a new "View on USASpending" in-body
    action) now open the USASpending record for the contract's PIID (was a dead `uiLink:''`).
  - **Popup Save heart** on recompete pins now tags the save as a recompete (so it lands cleanly in
    Favorites with an incumbent/value/expiry snapshot, not a bare unresolvable opp id).
  - **In-body actions row:** "Track this recompete" (Save), "Draft capture strategy", "View on
    USASpending" — the same actions()-block pattern the open-opp drawer has.
  - **Trait chips** (service line · set-aside · expiry window) under the header, reusing the opp
    drawer's chip styling.
- **Company:** a **"Know your buyer · agency intel"** section (agency priorities + pain points) for
  the firm's #1 (top-dollar) agency — the exact `getUnifiedAgencyIntelligence` the opp drawer uses.
  Fail-soft: no intel → the section collapses silently.
- **Gov Buyer:** **"Similar buyers"** is now a real clickable peer-card flywheel (other
  decision-makers at the same agency/office, each opening that buyer's drawer) instead of a dead CTA
  link; the buyer drawer's **"More"** now opens the agency's SAM.gov opportunities page (was a dead
  `uiLink:''`).
- **M-Estimate™ absence is explained:** ~11% of active opps have too few comparable awards to
  estimate, so the M-Estimate section used to render blank. It now shows an honest "No M-Estimate —
  too few comparable federal awards" note under the same header (open-opp drawer only; recompete has a
  real contract value, so it's untouched). No fabricated number.

**Why:** A drawer that can't be shared, saved, or clicked deeper is half a product — and a Share link
that 404s on reload actively breaks trust. Parity across datasets means a contractor learns ONE set of
gestures (heart to save, Share to send, Similar to keep exploring) and they work everywhere, the way
Zillow's card behaves identically whether you're looking at a house, a building, or a neighborhood.
Explaining the M-Estimate's absence turns a silent blank (reads as a bug) into a credibility signal:
Mindy shows a range only when the real award history supports one.

**SEO/positioning:** internal member surface (`/opportunity-map`) — no public SEO page. Positioning:
every drawer fact, peer card, and agency-intel line is grounded in real data (USASpending awards,
federal_contacts, agency_intelligence) — never an LLM guess; a missing estimate is disclosed, not faked.

**Proof:** the pure data-prep behind each gap is unit-tested, extracted and eval'd straight from the
shipped `route.ts`/libs so the tests track the real source: `usaspendingUrlForRecompete` (the More link,
4 cases), `recompeteTraitChips` + `recompeteExpiryWindow` (trait chips, 8 cases), `buyerSimilarPeers`
(similar-buyers filter, 4 cases), and the Share/deep-link round-trip wiring (4 cases). `npx tsc --noEmit`
clean; full unit suite 69/69 files, 646/646 tests pass; the `filter-bar-overflow` guard stays green.

---

## Opportunity Map — constant drawer skeleton (GOS invariant #10)

**What:** Every dataset drawer now shows the SAME set of sections in the SAME order every time —
whether or not each section has data. A section with no data renders its header + a muted placeholder
in its normal slot instead of vanishing. Sections made always-render (open-opp drawer): M-Estimate™
(no estimate → "too few comparable awards"), Contract history ("No incumbent identified"), Know your
buyer · agency intel ("Agency intel not available"), Pricing intel ("Pricing data not available for
this NAICS"), Scope of work, Similar opportunities, and the BD roster ("Sign in…" / "No additional
contacts found"). The same rule is applied to the Awarded (agency intel + pricing + similar), Company
(agencies, NAICS, set-asides, similar, agency intel), and Gov Buyer (similar buyers, roster) drawers.
Even a failed/empty intel fetch now renders the placeholder skeleton (renderIntel({})), never a blank.

**Why:** A section that disappears when empty reads as a bug ("why does this opp have a price and that
one doesn't?") and makes the drawer feel inconsistent from card to card. A constant skeleton means the
tab bar is deterministic and a contractor always knows where each fact lives — the section that says
"not available" is itself information (Mindy has no fabricated number here), the same trust signal a
mature product sends. No fabrication: an empty section states the honest reason, never a fake value.

**SEO/positioning:** internal member surface (`/opportunity-map`) — no public SEO page.

**Proof:** `constant-skeleton.unit.test.ts` (9 cases) asserts on the shipped `route.ts` that every
always-render section has its empty-state placeholder + anchor, and that the intel fetches pass `{}`
(not `''`) on a miss so the skeleton survives a failed fetch. `npx tsc --noEmit` clean; full unit
suite 70/70 files, 655/655 tests; `filter-bar-overflow` guard green.

---

## Opportunity Map — M-Estimate™ price leads the opp drawer (Zillow price-placement)

**What:** On the open-opportunity detail drawer, the M-Estimate™ price is now the FIRST prominent
element — a big median + low–high band header directly under the drawer's action bar (like Zillow
puts the home price at the top). The methodology (the distribution chart + the "Mindy's estimate …
not a government figure" disclaimer + the "▸ How we calculate this" expander) moved to a separate
lower "How we estimate this · M-Estimate™ methodology" section. The top price header ALWAYS renders,
even when there's no estimate (~11% of opps): it shows "No estimate — too few comparable federal
awards for this NAICS" prominently at the top, never hidden or collapsed. Awarded/Company/Buyer price
logic is untouched (Awarded already leads with the real contract value, Company with $ won).

**Why:** The price is the single most important thing a contractor wants at a glance — burying it
lower among the intel sections made them hunt. Leading with it (and keeping the "how it's computed"
one scroll down) is the exact pattern Zillow uses with the Zestimate, and it makes the number the hook
while the methodology stays available for anyone who wants to verify it. Always showing the slot —
number OR honest "no estimate" — means the drawer reads consistently opp to opp (GOS invariant #10).

**SEO/positioning:** internal member surface (`/opportunity-map`) — no public SEO page. The estimate
is branded M-Estimate™ (Mindy's own, grounded in real USASpending award history) and always disclosed
as not a government IGCE — a real number when the data supports one, an honest "no estimate" when not.

**Proof:** `constant-skeleton.unit.test.ts` (13 cases) asserts the shipped source renders the `#mEstTop`
price slot before the bid-facts section, that `mEstTopHTML` (number only) and `mEstMethodologyHTML`
(chart + how-we-calculate, lower) are split, that the top slot is filled on both success and failure of
the intel fetch, and that the "Value" tab targets the top price with a separate "How we estimate" tab.
`npx tsc --noEmit` clean; full unit suite 70/70 files, 659/659 tests; `filter-bar-overflow` guard green.

---

## Opportunity Map — "Ways to win this" bidirectional cross-sell (the next-move engine)

**What:** Every opportunity-map drawer now connects the two sides of the table. On an OPEN SAM
opportunity, a "🤝 Subcontract targets nearby" section surfaces the awarded contracts in the SAME
NAICS + SAME state — the primes already winning this kind of work, i.e. who to team with as a
subcontractor. Each card shows the incumbent · contract value · agency · expiry and opens that
awarded contract's drawer. On an AWARDED / recompete contract, a "🎯 Open bids like this" section
surfaces the open SAM opportunities in the same NAICS + state — direct-bid targets you could pursue
right now (title · agency · set-aside · due date), each opening that opportunity's drawer. Both
sections reuse the existing `.sim-card` flywheel, get their own sticky tab, and ALWAYS render — an
honest "No awarded contracts found in NAICS X, ST" / "No open opportunities found …" placeholder when
there's no match (GOS invariant #10), never a vanished section.

**Why:** A drawer used to be a dead-end record — you saw one opp or one award and had nowhere to go.
The incumbents (GovWin / SweetSpot / HigherGov) silo opps and awards into separate screens; nobody
connects "here's an open bid AND here's exactly who already wins this work nearby to team with." That
connective step is the market-intelligence move a BD person makes by hand, and Mindy now makes it in
one click, in both directions — turning each drawer into a next-move engine. It's a moat competitors
structurally don't do because they treat opportunities and awards as different products.

**How (grounded, quota-safe):** Match is NAICS + state, computed PURELY in Supabase — it touches NO
BigQuery (the feature is unaffected by BQ quota). Open→awarded queries `recompete_opportunities`
(real per-contract USASpending rows, `quality_flag IS NULL`), ranked by contract value, deduped
against the multi-award-IDIQ echo. Awarded→open queries `sam_opportunities` (active, deadline in the
future), matching place-of-performance OR buying-office state (SAM's pop_state is only ~36% filled).
Both apply the NAICS+state scope INSIDE the fetch before the order+limit (rank-then-filter safe) and
fail soft to the empty state.

**Proof:** MEASURED feasibility — 65% of open-opp NAICS+state pairs have a matching awarded contract;
the reverse is denser (10,259 awarded pairs). Verified against live prod Supabase: 541512/FL → 105
awarded contracts (Peraton $798M, GDIT, ManTech …); 541611/VA → real open solicitations. Grounded in
real data on both sides (USASpending awards + SAM notices) — no LLM guesses. `cross-sell.unit.test.ts`
(18 cases) pins the NAICS+state filter, self-exclusion, the CROSS_SELL_LIMIT cap, the IDIQ dedupe, the
invalid-key → [] guard, fail-soft → [], the drawer wiring, and the GOS #10 empty-state render.
`npx tsc --noEmit` clean; full unit suite 73/73 files, 692/692 tests; rank-then-filter + supabase-error
gates green.

**SEO/positioning:** internal member surface (`/opportunity-map`) — no public SEO page. The
positioning line: *connective intelligence — the only GovCon tool that turns any opportunity into a
teaming target and any award into a bid target, in one click.*

---

## "How this buyer buys" — the small-business-fit signal (2026-07-26)

**What:** A "How this buyer buys" section on the Opportunity Map's **Awarded Contracts** and
**Government Buyers** drawers. It reads a buyer's real award history and tells a small business, in
plain English, whether they can win here — a green "🟢 Small-business friendly" badge when the agency
buys a lot via **purchase orders** (simplified-acquisition buys with a low past-performance wall), a
"🔒 Vehicle-gated" badge when most awards are **delivery/task orders** under existing contract vehicles
(a teaming/sub play), plus the mix as a bar and the typical award size.

**Why:** GOS Invariant #11 — every field is a signal; reveal the pattern, tell the story. `contract_type`
is not metadata, it's a buying-behavior tell. Incumbents (GovWin/SweetSpot/HigherGov) show a contract
list; nobody translates the *pattern* into "you can walk in and win a small buy here" vs "get on the
vehicle first." That translation is the value a small business actually needs.

**SEO/positioning:** internal member surface — no public SEO page. Positioning line: *we don't just
list a buyer's contracts — we read how they buy and tell you if you can win.*

**Proof (real data, measured 2026-07-26):** purchase-order share varies **14%–36%** across agencies —
Defense Logistics Agency **36%** (very SB-friendly), Veterans Affairs **25%**, NASA **15%**, Army **14%**
(more vehicle-heavy) — a 2.5× spread, a genuine differentiating signal, not noise. Computed live from
`recompete_opportunities` (129K+ real per-contract award rows). Set-aside friendliness is intentionally
NOT claimed on awarded contracts (the USASpending award feed omits set-aside) — shown honestly as
"not tracked on awards," never fabricated.

## Certification provenance — "SBA-certified" vs "SAM self-identified" (2026-07-28)
**What:** Every set-aside certification Mindy surfaces (8(a), SDVOSB, WOSB, HUBZone) now carries its
SOURCE. 8(a) and HUBZone come from SBA-certified SAM codes (authoritative); SDVOSB and WOSB come from
SAM's self-identified field, so they're labeled as such — never presented as the authoritative SBA
determination. **Why:** a VetCert-certified SDVOSB firm can read as "not SDVOSB" in SAM's self-cert
field, and vice-versa — presenting self-cert as fact misleads on the exact axis a set-aside platform
must get right. **SEO:** "is a contractor really SDVOSB certified", "SBA VetCert vs SAM self-certified",
"how to verify set-aside eligibility". **Proof:** derived from real SAM v3 entity codes (A6=SBA 8(a),
XX=SBA HUBZone) in recipient_certifications; the lookup_sam_entity MCP tool returns a cert_provenance
block + an explicit caveat. Authoritative SBA VetCert data ingest is the announced next step.

---

## One map, every opportunity horizon (2026-07-31)

**What:** The Opportunity Map now shows all four federal-funding horizons on a single map at once — **Open** solicitations you can bid today (green), **Recompetes** (expiring incumbents' contracts, amber), **Forecasts** (upcoming procurements 6–18 months out, violet), and **Grants** (open + forecasted federal grant funding, green). Each is a color-coded pin; toggle any category on/off from the Filters panel ("Show on the map"). A Source filter (SAM / DLA / SBIR) narrows the open bids to one pipeline.

**Why:** A contractor's real question is *"what can I act on — now, soon, or coming?"* Splitting those across four separate views made you switch back and forth and miss the picture. One map, color = time horizon, means the whole opportunity landscape for your area is on screen together — and it scales: every new source is just another filter, never a redesign.

**SEO:** federal opportunity map, government contract map, SAM opportunities map, federal grants map, recompete tracker map, contract forecast map, find government contracts near me.

**Proof:** all real, grounded data — ~103,000 open SAM/DLA solicitations, 129K+ recompete contracts (USASpending, 100% UEI), 7,500+ agency forecasts, and 1,727 actionable Grants.gov opportunities (1,225 posted + 502 forecasted), each pinned from its real place of performance or awarding-agency HQ. Verified live on getmindy.ai: all five sources render together (5,024 pins in a national view), DLA-only filtering returns 1,000 supply bids, and category toggles add/remove exactly their pins.

---

## NSN Intelligence Layer — DLA reference price on every supply bid (2026-07-31)

**What:** When a DLA/DIBBS supply bid opens in Mindy, the raw National Stock Number (NSN) is now decoded into decision-grade intel: the item's real name, the **government reference unit price** (the bid floor), and the manufacturer part number + CAGE + company. Powered by an ingested copy of DLA's own FLIS/PUB LOG catalog — ~7.2M named NSNs, ~5.5M with reference prices.

**Why:** A DLA bidder used to stare at a bare NSN and a quantity with no idea *what the item is* or *what it's worth* — they'd have to research it by hand before deciding whether to bid or what to quote. The government's cataloged unit price is the single most decision-grade number you can hand a bidder: it's the anchor their margin is measured against. This turns Mindy's DLA drawer from a lookup into a bid-decision tool — and because NSNs appear on SAM opportunities too (not just DIBBS), it's a foundation the whole app can build on.

**SEO:** NSN lookup, national stock number price, DLA reference price, NSN to part number, CAGE code lookup, DIBBS bid pricing, federal supply catalog price.

**Proof:** Real DLA FLIS/PUB LOG data, ingested from DLA's public Electronic Reading Room (monthly). Verified end-to-end on real NSNs before shipping: `5340-01-521-9195 → "CLOSER,DOOR" → $46.20/EA → part# BHMA-A156.4 (CAGE 41280)`; `4310-00-000-050 → "COMPRESSOR UNIT,RECIPROCATING" → $3,228.01/EA`. Honest by design: an NSN with no cataloged price shows "no catalog reference," never a fabricated number, and the price is labeled a government-catalog benchmark, not a live market quote.

---

## Opportunity Map — Industry filter is now a Zillow-style multi-select (2026-08-01)

**What:** The map's **Industry** dropdown is now a Zillow "Home Type"–style **multi-select checkbox** menu. Instead of picking one industry, users check any number of them (Construction, IT Services, Cybersecurity, Professional Services, Healthcare, Logistics & Supply, …) with big blue checkboxes, a **"Deselect all"** header toggle, and an **Apply** button. Every checked industry's NAICS codes are OR'd together into the map filter, so one search can span several industries at once. The pill reads the single industry's name when one is picked, or "Industry · N" when several are. It sits on the Opportunities and Players maps and is hidden in DLA mode (where the FSC supply-class filter takes its place).

**Why:** Real contractors rarely live in exactly one industry — a firm does construction *and* logistics, or IT *and* cybersecurity. The old single-select forced them to run the map once per industry and mentally merge the results. Multi-select checkboxes match the pattern people already know from Zillow/Airbnb filters (check what fits, uncheck what doesn't, Apply), so the map now answers "show me everything across my actual book of business" in one pass — no relearning, no repeated searches.

**SEO:** federal opportunity map, multi-industry contract search, NAICS filter, government contracting by industry, opportunity map filters.

**Proof:** Verified live in a headless browser before shipping — the dropdown builds all industry rows from the real preset catalog, checking two industries (Construction + Cybersecurity) marks both, "Deselect all" clears them, and Apply commits the union to the map filter and relabels the pill "Industry · 2" (zero page errors). Uses the same shared preset→NAICS codes that power onboarding and alerts, so the map filter and a user's saved profile stay consistent.

---

## Opportunity Map — Agency filter is now a multi-select (matches Industry) (2026-08-01)

**What:** The map's **Buying agency** dropdown is now a Zillow-style **multi-select checkbox** menu, matching the Industry filter. Every agency starts **checked** (= the whole map); you **deselect** the ones you don't want, or check a subset (e.g. Department of Defense + Department of State + Homeland Security), then **Apply**. The chosen agencies are OR'd together, so one search can span several agencies at once. The pill reads a single agency's name when one is picked, or "Agency · N" for several.

**Why:** BD teams routinely pursue more than one agency (DoD *and* VA; DHS *and* Justice). The old single-select forced one agency at a time. Multi-select lets a contractor frame their whole target set — "everyone I sell to" — in one pass, and the all-checked default honestly represents the full map rather than an empty-looking "nothing selected" state.

**SEO:** federal opportunity map, filter contracts by agency, multi-agency search, buying agency filter, DoD VA DHS opportunities.

**Proof:** Verified live (headless + API) before shipping. The pill defaults to all 16 curated agencies checked; a Defense + State subset narrows the live map from 5,849 to 4,250 opportunities, and State-alone returns 239 (no "United States …" false positives). The hard part — federal agency names appear in different word orders across sources ("STATE, DEPARTMENT OF" in SAM vs "Department of State" in the awards data) — is handled by matching both orders, so one selection means the same agency on the Open, Recompete, Forecast, and Contacts maps. All-checked (or deselect-all) applies no filter, so agencies outside the curated list are never silently hidden. 10 unit tests guard the matching logic.

---

## Saved-search alert emails now use the Target-card format (2026-08-01)

**What:** The "N new matches for <your saved search>" email that the Opportunity Map's **Save search** sends now renders each opportunity as the app's **Target card** — a bordered card with a colored top strip, a **set-aside chip** (8(a) / SDVOSB / WOSB / HUBZone), a bold title, an **agency · location** subline, a labeled **SET-ASIDE / NAICS / DUE** field grid, and a **View details →** link. A ≤3-day deadline turns the card's strip and DUE field **red** with a day countdown. Topped with the Mindy logo and an **Open the map** button.

**Why:** The old email was a bare list — a bold title and one grey run-on line ("DEPT OF DEFENSE · Jacksonville, FL · due Aug 14 · NAICS 541519"). It was hard to scan, gave no visual sense of urgency or eligibility, and looked nothing like the product it came from. The card format makes each opportunity scannable at a glance, surfaces the set-aside eligibility (the #1 bid-decision axis) as a chip, and flags closing-soon deadlines in red — so a contractor can triage their inbox the same way they triage the map.

**SEO:** federal opportunity alerts, saved search email, contract deadline alerts, set-aside opportunity notifications, GovCon bid alerts.

**Proof:** Email-safe table HTML (nested tables + inline styles — Gmail and Outlook strip flexbox/grid), rendered and screenshot-verified before shipping. The set-aside chip maps only real SAM `set_aside_code` values — a notice with no set-aside shows "Full & open", never a fabricated eligibility. 8 unit tests guard the chip mapping, the ≤3-day urgency flag, agency title-casing, the 25-card cap, and the text fallback. Extracted into `src/lib/alerts/saved-search-email.ts` so the exact email is testable and previewable offline.

---

## Saved-search alert email now pixel-matches the live Opportunity Map card (2026-08-01)

**What:** The saved-search alert email's cards were rebuilt to match the live `/opportunity-map` result card 1:1 — same weights, chips, colors, and spacing. Each opportunity shows a 3px green "new match" rule, a **Posted-ago** chip (green) + **notice-type** chip (grey, from the real `notice_type` — Presolicitation / Solicitation / Combined Synopsis / Sources Sought / RFQ), a red-dot **"N days left"** pill when the deadline is ≤7 days, a bold title, a **bold-agency · light-location** buyer line, a boxed **SET-ASIDE / NAICS / DUE** grid (regular-weight values, red date-only Due), and a mono solicitation# + bold blue **View details →** footer.

**Why:** The email should look like the product it came from — an alert that visually mirrors the app builds trust and recognition, and every element (notice type, set-aside, days-left, posted) is a real bid-triage signal the contractor uses. The redesign removes redundancy (days-left appears only in the pill, not also on the Due field; posted appears only as the chip) so nothing reads twice.

**SEO:** federal opportunity alerts, saved search email, contract deadline alerts, set-aside notifications, notice type alerts.

**Proof:** The card CSS was copied verbatim from the live map card (fetched and matched token-for-token), then re-rendered from the actual `buildEmail` code path and screenshot-verified before shipping. Grounded in real data: the notice-type chip shows the stored `sam_opportunities.notice_type` label (never a fabricated type), set-aside maps only real `set_aside_code` values ("Full & open" when none), and Posted/Due come from `posted_date`/`response_deadline`. 12 unit tests guard the mapping, the ≤7-day urgency pill, date-only Due, posted-ago, and the text fallback.

---

## Opportunity Map pin popup redesigned to lead with buyer identity, not the price (2026-08-03)

**What:** Clicking a pin on the Opportunity Map opens a popup card that now leads with the **buyer's identity** — the specific sub-agency (e.g. "EPA Region 4", "Veterans Health Administration") in small-caps typography with a calm landmark anchor and, when the buyer is genuinely small-business-friendly, an "SB-friendly" badge. The **value comes second**: a recompete (an awarded contract) shows its **real firm contract value** ("$46.9M") as a hard number, while an open opportunity (no award yet) shows an estimate band with a "≈" mark so it reads as an estimate, never a quoted price. The redundant "Current incumbent" line — which on a recompete just repeated the company already named at the top of the card — is hidden unless there's a genuinely different incumbent to show. The popup now speaks the exact same visual language as the result-list card, so the pin, the card, and the popup can never disagree.

**Why:** The old popup led with the company title and a facts grid that put "Contract value" first, so every pin looked the same at a glance and the number competed with the name for attention. Leading with the sub-agency gives each opportunity an identity a contractor recognizes ("this is an Army buy", "this is a VA buy") — the way a listing leads with the neighborhood, not the price. Showing the real contract value on a recompete (with no "≈") and a clearly-marked estimate on an open opportunity keeps the number honest: a firm award figure and a modeled estimate are different things and should never look identical. Dropping the incumbent-equals-title line removes noise so the card says one thing once.

**SEO:** federal opportunity map, contract recompete value, incumbent contractor lookup, sub-agency buyer intelligence, GovCon opportunity card, place of performance map.

**Proof:** Rendered headless from the real popup code and screenshot-verified before shipping — a KEMRON recompete showed the EPA Region 4 identity above a firm "$46.9M" (no "≈") with the incumbent line correctly absent (the company is the title), and an open Cloud Migration opportunity showed the Veterans Health Administration identity above an "≈ $4.9M" estimate with a genuinely different incumbent (Booz Allen Hamilton) shown. Grounded in real data: the value on a recompete is the actual award amount (never a fabricated "$0" — a recompete with no value on file says so honestly), and the "SB-friendly" badge reflects the buyer's measured purchase-order share, computed server-side, not an AI guess. 11 unit tests lock the identity-first order, the real-value-no-"≈" rule, and the incumbent-hidden-when-equal rule.

---

## Opportunity Map pins now cluster at zoom-out so the map is readable, not a wall of price tags (2026-08-03)

**What:** When you zoom the Opportunity Map out to a country or multi-state view, nearby pins now collapse into a single **count bubble** — e.g. `40 Opportunities · $311M` — instead of a wall of overlapping value tags. Zoom back in and the bubbles expand into the individual `$`-value pins, exactly as before. Click a bubble and the map flies in toward that cluster and opens it up. The same behavior powers the **Network** map, where a bubble reads `23 Contractors · 7 Agencies`. It's the Google-Maps / Zillow model: one legible count at a distance, individual listings up close.

**Why:** At country zoom the eastern US was an unreadable pile of overlapping price tags — you couldn't tell where the density was or read a single number. Clustering turns that noise into signal: a bubble tells you *how many* opportunities sit in a region and *how much* total value is on the table there, so you can spot the hot corridors at a glance and drill into the one that matters. The count and dollar total on each bubble are real — the dollars are summed from the individual opportunities' own estimates and contract values, so a cluster's total always equals the sum of the pins inside it. Nothing is invented: a bubble sits at the true average location of its members, and a region with no dollar figures shows just the count.

**SEO:** federal opportunity map, contract opportunity clustering, opportunity density map, GovCon map by region, contract value heat map, opportunities by state.

**Proof:** Verified headless with the real Leaflet map before shipping — a 72-pin eastern-US view collapsed into 7 readable bubbles (`40 Opportunities · $311M`, `10 Opportunities · $146M`, …) at country zoom, and at street zoom the same rows rendered as 72 individual value pins with zero cluster bubbles (before/after screenshots). Grounded in real data: the dollar total sums each opportunity's actual estimate or contract value (never a formatted-string parse that would undercount), the count is a real member count, and the bubble's position is the members' true centroid. The Network map bubble showed `23 Contractors · 7 Agencies` and drops any zero segment (never "0 Agencies"). 16 unit tests guard the bucketing, the entity-aware labels, the zoom threshold, the real-sum, and the drill-in click.

---

## The M-Estimate now prices what was *bought*, not the seller's industry code — and never invents a giant (2026-08-03)

**What:** Every opportunity on the map carries an **M-Estimate™** — a grounded dollar range for what the work is likely worth. This release makes that number trustworthy in every direction. Mindy now prices an opportunity by its **PSC** (Product/Service Code — *what is actually being bought*) instead of its broad NAICS (*who the seller nominally is*). A Bureau of Prisons buy for a handful of Motorola radios carries the broad IT-services NAICS 541519, but its PSC says "radios" — so Mindy prices it against real radio contracts (~$2M), not a $77M IT mega-vehicle. The estimate leans on the true predecessor contract when there's a confident same-product match, falls back to a comparable-award band when there isn't, keeps a **real large value** when the prior contract is a genuine same-class recompete (an $82M dredging job stays $82M), and stays silent rather than guessing when nothing fits. Recompetes — which already have a real awarded value — show that number directly and never get a modeled estimate. The result: across **14,367 live opportunities, zero** now show an implausible figure (the maximum any M-Estimate reaches is a real $99.7M naval contract), down from **237** that had been showing fabricated values as high as **$42 billion**.

**Why:** An estimate that's off by 1,000× isn't a rounding error — it's the difference between a small business bidding and walking away. The core insight is one every GovCon veteran knows and most tools miss: **NAICS is who the seller is; PSC is what was bought** — and for pricing, what was bought is the truth. NAICS codes are broad ("Other Computer Related Services" covers a $25,000 radio order and a $3.8 billion Army IT program alike), so pricing off NAICS lets a giant unrelated contract masquerade as the market. Pricing off PSC — the actual product or service class — anchors the number to real, comparable work. Just as important is knowing when *not* to show a number: a modeled estimate and a real awarded contract value are different things, so a recompete shows its firm figure while an open opportunity shows an estimate, and when the data doesn't support a confident number Mindy says so instead of fabricating one. Contractors can price a pursuit at a glance and trust it — the estimate reflects the actual product market, not an artifact of the classification system.

**SEO:** federal contract value estimate, GovCon opportunity pricing, PSC vs NAICS, how much is a government contract worth, contract award value lookup, incumbent contract value, federal market pricing intelligence, place of performance contract estimate.

**Proof:** Every figure was verified against **live USASpending data**, not a green build. Worked examples, each confirmed live: a BOP APX-radio buy dropped from a fabricated **$77.1M** (a wrongly-matched L3Harris IT IDV) to a real **~$2M** with the correct radio incumbent; "Kitchen Equipment for the Missouri National Guard" dropped from **$11.6 billion** (matched to Sikorsky's National Guard *aircraft* contract) to **$9M** with a real kitchen contractor; a real **$82M** Newark Bay dredging recompete correctly *keeps* its $82M (its predecessor is genuinely the prior dredging of the same channel). Grounded-not-guessed throughout: the estimate is computed from real federal award amounts (capped so a governmentwide IDIQ ceiling can't pose as one opportunity), a recompete shows its actual award figure, and when no confident match exists the card shows an honest comparable-award band or nothing — never a fabricated number. The whole-population sweep confirmed **0 of 14,367** live opportunities show an implausible estimate. Guarded by unit tests plus a live oracle that re-checks the branded number against ground truth.

---

## The map pin popup is now an "Expanded Decision Card" — six fields, one action, no database dump (2026-08-04)

**What:** Click any pin on the Opportunity Map and the popup is now a compact **decision card**, not a mini spreadsheet. It answers one question — *is this worth opening the full listing?* — in six calm slots: a **lifecycle header** (Open now · Recompete · Forecast, with the horizon date on its own quiet line), the **buyer's identity** (the sub-agency plus its strongest signal, e.g. "Army · Repeat Buyer"), the **value**, the **title** (clamped to two lines so every card shares the same rhythm), **one plain-English sentence** built from the record's own fields ("Due Aug 17 · Posted Jul 23", "Incumbent expires Mar 2027", "Planned for Q2 FY2026"), and **one action button that matches the lifecycle** — Track Forecast, Review Opportunity, or Analyze Recompete. Everything heavier — the exact NAICS, the response-due grid, the solicitation number, the "View on SAM" link — now lives one level deeper, on the full listing, where it belongs. A **forecast** shows the agency's **own published estimate range** (e.g. "$2M–$7.5M") as a real government figure with no "≈"; only an **open** opportunity with no published number shows Mindy's modeled "≈ M-Estimate"; a **recompete** shows its real contract value. Same visual language as the result-list card and the full listing, so the flow reads as one system: **Map → Decision Card → Expanded Decision Card → Listing → Pursuit**.

**Why:** A popup crammed with every field forces the reader to *hunt* for the one thing that decides whether to keep going — so it decides nothing. The rule that shaped this release: **every field on the popup must justify why it helps someone decide whether to open the full listing; if it doesn't change that decision, it lives one level deeper.** That's why the four-box grid and the solicitation UUID came out, why the title is clamped so long titles can't break the rhythm, and why the action button names the actual next step instead of a generic "Should I bid?". It also fixes an honesty gap: a forecast is *planned* work the agency has itself put a dollar figure on, so showing that figure straight (no "≈") is more truthful than layering Mindy's model on top of a number the government already published. The estimate leads, but it no longer *overwhelms* — it's sized so the eye reads identity → number → title, in that order.

**SEO:** federal opportunity preview card, contract decision card, government forecast value, agency published estimate, opportunity map popup, GovCon lifecycle Open Recompete Forecast, should I bid federal contract.

**Proof:** Grounded in real data end-to-end. The forecast value is the agency's own `estimated_value_range` from the forecast record (populated on 97.6% of forecasts; verified against the live database), shown verbatim — never a modeled or invented number, and an honest "Estimate pending" when the agency published none. The one context sentence is assembled purely from the record's own dated fields, never written by an AI. The redesign is also **instrumented**: every popup open and every action-button click is logged (signed-in users, fire-and-forget) with the opportunity's lifecycle and identity, so the product can now measure which listings get opened, which action buttons get clicked, and which lifecycle converts — the data that replaces opinion about what to build next. Verified: the nine new interface elements are present in the generated map, the forecast value columns exist on the forecast table, and TypeScript compiles clean; live pin verification on production follows the deploy.

---

## The opportunity listing is now a decision workspace, not a database record (2026-08-04)

**What:** Open a listing and the page reads like a capture manager's actual thought process, top to bottom — **Snapshot** (what is this?) → **🎯 Should I Pursue This?** (is it worth chasing?) → **Opportunity Intelligence** (what's being requested?) → **Market Intelligence** (what does the market look like?) → **Buyer Intelligence** (who am I selling to?) → **Decision Makers** (who should I know?) → **✍️ Win This Contract** (how do I execute?) → **Related Opportunities** (what else?). The sticky **Next Actions** bar (Start Pursuit · Generate Proposal · View on SAM) stays pinned to the bottom no matter how far you scroll. A one-tap tab rail follows the same eight questions.

**Why:** The card answers "should I *open* this?" The listing answers a different, bigger question: "should I *pursue* this?" — so every section has to earn its place against that decision. The order encodes a real capture sequence: **Understand → Decide → Research → Know the Buyer → Execute.** Two deliberate calls make it sharper. "Win This Contract" now sits *above* "Related Opportunities," because once you've decided to pursue, your next thought is *help me win* — not *show me something else*; execution is the goal, related listings are a browsing convenience, so execution comes first. And "Next Actions" isn't a section you scroll to — it's always there at the bottom, so the primary action is one tap away from anywhere on the page. The guiding rule, stamped at the top of the spec: the listing is not a database record, it's a decision workspace — every field must help someone decide whether to pursue, or help them win.

**SEO:** federal opportunity listing, should I bid on this contract, GovCon capture workflow, bid decision workspace, pursue or pass federal contract, opportunity decision flow.

**Proof:** The reorder is content-and-labels only — the page's layout, column widths, spacing, and type scale are untouched (verified: the change added zero sizing or layout code). Every section still renders its real, grounded data — the M-Estimate from comparable federal awards, the incumbent and contract history from USASpending, the decision makers from the real office roster — in the new order. The "Should I Pursue This?" analysis stays on-demand (it runs the real Bid/No-Go engine when you ask for it), so the page stays instant to open. Verified across the full test suite (1,862 tests) with the tab order and section sequence asserted, then confirmed live on production.

---

## M-Win™ joins M-Estimate™ in the listing hero — your personal odds, grounded in your profile (2026-08-04)

**What:** Every open-opportunity listing now leads with **two** branded numbers side by side: the **M-Estimate™** (what the work is worth) and the new **M-Win™** — your personal win-probability for that specific opportunity, shown as a percentage with a one-line "why" ("Win-probability · strong NAICS + set-aside fit"). It's computed from *your* profile — your NAICS, certifications and set-aside eligibility, target agencies, and typical contract size — against that opportunity. If you haven't set up a profile yet, the card is honest about it: instead of a made-up number, it shows "Complete your profile to unlock M-Win" with a one-tap link to set it up.

**Why:** M-Estimate answers "how big is this?" M-Win answers the more personal question a contractor actually asks: "what are *my* odds here?" Together they turn the listing hero into a two-second read — is this worth my size, and is it worth my odds. Crucially, M-Win is only ever a real number when it's grounded in your real profile; we never show a fabricated or generic percentage dressed up as personalized, because a wrong win score sends you chasing the wrong bid. No profile means no number — just an honest nudge to set one up. And the hero stays instant: M-Win loads on its own, so the M-Estimate and the rest of the page never wait on it.

**SEO:** federal contract win probability, M-Win score, should I bid win odds, GovCon win probability by profile, personalized bid fit score, set-aside match score.

**Proof:** M-Win is the *same* win-probability model that powers Mindy's scoring elsewhere — the one guarded by our automated oracle (a perfect profile-to-opportunity match scores 98, a no-profile call falls back to a fixed baseline, and an unrelated opportunity always scores lower than a strong match). The listing hero calls that exact model, so the number you see here matches M-Win everywhere else — no second, divergent formula. Every factor traces to your real profile data (NAICS match, set-aside eligibility, agency experience, contract-size fit) and to the opportunity's real fields; nothing is invented. When we can't ground it — signed out, no profile, or a compute hiccup — the card says so plainly rather than showing a number. Verified end to end: a signed-out or profile-less user never sees a percentage (only the honest "complete profile" card), a real profile produces the real score, and the whole path is covered by unit tests plus the win-probability oracle.

---

## "Should I Pursue This?" is now a filled decision card, not a button (2026-08-04)

**What:** The listing's signature section — "Should I Pursue This?" — used to be a single button you had to click. Now it arrives already answered: a **Pursue / Watch / Skip** recommendation with Mindy's one-line call, a **Why** column (the real strengths — your set-aside match, the buyer's repeat-buy history, a value that fits your past performance), a **Risks** column (short response windows, an entrenched incumbent), and a **Win factors** line. The deeper **Bid / No-Bid** AI analysis stays a button you press when you want Mindy's full written reasoning.

**Why:** This is the heart of the listing — the whole point is to help you decide whether to chase an opportunity, so that decision shouldn't be hidden behind a click. Everything shown before you press anything is **grounded**: it comes from the same win-probability model that produces your M-Win score, computed against your real profile — not an AI guess. Because it's the model's own factors (not a language-model call), it's instant and free to show on every listing, so the section is always populated with a real recommendation. The one thing that does cost a moment — the full written Bid/No-Bid reasoning — stays on-demand behind its button, so you get the at-a-glance call for free and the deep analysis only when you ask. And when we can't ground it (you're signed out or haven't set up a profile), the section shows just the button rather than a made-up recommendation.

**SEO:** should I bid on this contract, pursue or pass federal opportunity, bid no-bid decision, GovCon pursuit recommendation, win factors federal contract, capture decision workspace.

**Proof:** Every part of the pre-filled card traces to real data. The Pursue/Watch/Skip call is derived from your win-probability score; the Why and Risks lines are the actual positive and negative factors the model scored (NAICS match, set-aside eligibility, agency experience, contract-size fit) against your real profile and the opportunity's real fields; the Win factors are the named strengths that earned points. Nothing is invented — if there's no profile to score against, there's no recommendation, just the button. Verified by unit tests that pin the recommendation thresholds and the factor-to-Why/Risks mapping, plus the drawer guard that keeps the card behind the grounded check and preserves the on-demand Bid/No-Bid analysis.

---

## Pursuits is a work queue, not a CRM — the next action is the whole row (2026-08-05)

**What:** The Pursuits page ("mission control" for the opportunities you're actively working) was rebuilt so each row leads with the one thing that matters: **the next action**, rendered as the large, bold focal line. The opportunity title drops to a small line above it, the value moves to a quiet chip on the far right, and a meta line underneath shows the due-relative and a "**Updated N ago**" badge. The header KPIs dropped "Pipeline value" and now read **Active · Need attention · Due this week · Waiting** — the four numbers that describe *work*, not valuation. Health chips gained a reason ("At Risk · action overdue", "Stalled · no next step"). The subtitle is now "Know what needs your attention today," and the primary button stays "**Continue**."

**Why:** People open their pursuit list asking "what needs me *today*?" — not "what's my pipeline worth?" So the page optimizes for work: the next action dominates every row as a plain human sentence, the KPIs count things you can act on, and pipeline valuation moves to Reports where it belongs. "Continue" (not "Open") is deliberate — you're resuming work, not browsing a record. Where the data can't support a widget, we leave it out rather than fake it: there's no "waiting on customer" signal stored, so that tile is honestly labeled "Waiting" and counts by the same rule as the Waiting section, so the two always reconcile.

**SEO:** federal contract pursuit tracker, GovCon capture work queue, next action pipeline, bid pursuit management, what to work on today federal contracting, opportunity pursuit dashboard.

**Proof:** Grounded end to end. Every row's next action is the pursuit's real `next_action`, shown verbatim — with one honest guard: a handful of older rows carry an internal action-key (e.g. `request_pursuit_brief`) instead of a sentence, so those are mapped to a readable label or, if unknown, shown as "No next step set" — never a raw code, never an invented step. The health reason traces only to real fields (the next-action date, the response deadline, the priority); the "Updated N ago" badge reads the row's real `updated_at` and omits itself if absent rather than showing a fake time; the "Waiting" tile reuses the exact rule of the Waiting section so the count can't drift. Verified: TypeScript compiles clean, the derivation helpers are locked by unit tests (13/13, including the health-reason object and the action-key humanizer), a headless render of real-shaped rows passes 15/15 checks with zero JavaScript errors, and the full production build (546 pages) is green.

---

## The Watchlist Morning Brief now tells you *why* each market matters today (2026-08-05)

**What:** The Watchlist opens with an actionable read of your day — "64 new opportunities across 3 markets. Start where the biggest changes happened." — and three KPIs sized for planning: New opportunities, Current matched value, and **Closing this week** (not just today). Each saved market gets a **Today's Story**: a few grounded reasons it deserves your attention — *Repeat buyer*, *Small-business friendly*, *Early-stage (sources sought)*, *Closing soon* — plus a **recent-change line** ("1 deadline moved", "1 amendment") when Mindy has actually detected a change on an opportunity you track. Markets are named in plain English ("Cybersecurity," not "NAICS 541512"), and the button is dynamic: "Explore 61 New Opportunities →". You can sort by Most new, Most urgent, or Biggest market.

**Why:** A watchlist should answer "where do I spend my time this morning?" — so every element is a reason to act, and every number is real. The Today's Story reasons come straight from each opportunity's own signals (its repeat-buyer history, set-aside friendliness, lifecycle stage), and the change line comes from Mindy's live amendment tracker — the same one watching your pursuits — so it appears **only when a real change happened**, never as a hollow "0." Where the honest answer is "nothing new," the page says so plainly instead of inventing activity. Trend language ("up from yesterday," sparklines) is deliberately absent until enough daily history has accumulated to make it true.

**SEO:** federal opportunity watchlist, saved search alerts, contract deadline this week, why pursue this market, GovCon morning brief, amendment tracking federal contracts, repeat buyer signal.

**Proof:** Every figure is grounded end to end. New-opportunity counts, matched value (a sum of grounded M-Estimate medians, nulls skipped — never $0-filled), and "closing this week" all run through the same shared matching engine the daily alerts use, so the Watchlist can't disagree with your inbox. The Today's Story reasons are tallied from each matched opportunity's real DNA signals; the change line reads Mindy's actual amendment log (deadline moves, re-posted notices, cancellations) scoped to the opportunities you track, rendering only when a real row exists. What can't be grounded yet — "since yesterday," unread state, deltas — is left out rather than faked. Verified: TypeScript compiles clean, the grounding rules are locked by 14 unit tests, and a headless render of real-shaped data (including the honest "nothing new" and "no story" cases) produces zero errors.

---

## The Market Intelligence report now reads like a briefing, not a dashboard (2026-08-05)

**What:** The Reports page was resequenced to read top-to-bottom like a market briefing: the **Executive Brief** (renamed from "AI market summary"), then **Opportunity DNA** — Mindy's signature signal — promoted to sit directly beneath it, then the buyers, the money, the forecasts, and the biggest open opportunities. The DNA section swapped its pie chart for **ranked horizontal bars**, so you can compare strand mix at a glance (Repeat buyer, Full & open, Early cycle, Set-aside…) instead of squinting at wedges.

**Why:** A report should have a reading order — a headline, then the thing that makes it different, then the supporting detail — not three interchangeable dashboard tiles. Opportunity DNA is the differentiator, so it comes first, right under the brief. And horizontal bars beat a pie every time for comparison: your eye reads length instantly, where pie wedges force you to estimate angles. "Executive Brief" also replaces "AI market summary" because the value is the grounded intelligence, not the fact that a model helped write the sentence — the name should read premium, not like a chatbot.

**SEO:** federal market intelligence report, opportunity DNA, market briefing GovCon, contract market analysis, executive brief federal contracting, top buyers by agency.

**Proof:** This was a presentation pass — the reordering, the pie-to-bars swap, and the rename touch only layout and labels; every number is the same grounded figure from the same market-intelligence engine (total market value, top buying sub-agencies by obligated dollars, the DNA strand mix across real open opportunities, place-of-performance value, forecasts). The DNA bars are share-of-total percentages so their lengths are directly comparable, and the section still omits itself entirely when the data isn't there — never an invented chart. Verified: TypeScript compiles clean, no pie-chart rendering code remains, and the full production build passes.

---

## Market Intelligence reports now end with recommended actions, not just data (2026-08-05)

**What:** The Reports page got a final polish pass. It now reads in a clean narrative order — Executive Brief → Opportunity DNA → Top Buyers → Forecasts → Largest Open Opportunities → Where the Money Is (geography last) — and **ends with a "Recommended actions" list**: a few concrete next steps like *Watch <top agency> · Monitor <N> upcoming forecasts · Focus on <top state> · Review <N> upcoming recompetes*. The Saved Markets rail on the left now shows each market's total value like a watchlist, and the "SB-friendly buyers" metric reads "None identified" when it's genuinely zero instead of a bare "0" that looked broken.

**Why:** A market report should end with what to *do*, not trail off in a data table — so the last thing you read is an action list, and every action points back to the map. Those recommendations are generated entirely from the report's own numbers — the biggest buyer, the real forecast count, the top state by value, the number of expiring contracts — so they're advice you can trust, not a language model's guess. The value-per-market rail turns Saved Markets from a settings list into a portfolio view. And "None identified" is simply the honest way to show a real zero without it reading as an error.

**SEO:** federal market recommended actions, GovCon market report, what to bid next, top buying agency, upcoming recompetes, market watchlist federal contracting.

**Proof:** Every recommendation traces to a real field already on the page (top buyer by obligated dollars, forecast count, top place-of-performance state, expiring-contract count) — a line only appears when its data is present, and the section disappears entirely when there's nothing grounded to recommend; there is no generated prose. The per-market values on the rail are the same total-market figures the report shows, cached as you open each market (never a placeholder). The market-trend arrow is deliberately held back until enough daily history has accumulated to compute a real direction — it shows nothing rather than a fabricated up-arrow. Verified: TypeScript clean, the recommendation logic locked by 7 unit tests (including omit-when-absent and real-zero cases), and the full production build passes.

---

## The Watchlist card is now "Market Signals," not settings (2026-08-05)

**What:** A polish pass on the Watchlist. Each saved market's fact block is now titled **"Market Signals"** — the quick read of *why* a market deserves attention (Repeat Buyers, Small-business friendly, Early-stage, Closing soon), with a little more visual separation so it scans on its own. The "N new" badge is now **green** (new opportunities are good news), and the alert-frequency setting moved off the card into the ⋮ menu, so the row is about the market, not configuration.

**Why:** These are *signals*, not a story — a glance-able set of facts that tell you what's happening in a market before you open anything. A watchlist row should read like a market, not a settings panel: the market's name, its signals, and one action. Frequency of email alerts is a preference you set once, so it belongs in the overflow menu, not competing with the content. And a "new opportunities" count is good news, so it reads green.

**SEO:** market signals, federal contracting watchlist, repeat buyer market, GovCon morning brief, what's happening in this market, saved search signals.

**Proof:** Every signal is a real count from the market's own opportunities (the repeat-buyer, small-business-friendly, early-stage and closing-soon strands), tallied through the same matching engine the daily alerts use — no charts, no generated prose, just facts. This was a presentation pass: the rename, the green badge, the moved setting, and the spacing touch labels and layout only; the underlying grounded data is unchanged. Verified: TypeScript clean, existing Watchlist tests still green, no emoji, full production build passes.

---

## One clear vocabulary across the product (2026-08-05)

**What:** A terminology pass so each name in Mindy means exactly one thing. **Today's Intel** is the homepage briefing ("what changed today?"). **Today's Lens** is the preconfigured map view that opens already focused on the day's signals ("how should I explore?") — and the button that opens it now says "Open Today's Lens" everywhere, matching the label you see once you arrive, instead of the old "Open Today's Map." **Market Signals** are the grounded facts on each Watchlist card ("why did this market move?"). The email briefings' news section, which used to also be called "Market Signals," is now "Market Highlights" — because the headlines that matter to your market are a different thing from the buyer-behavior signals on a card.

**Why:** As a product grows, overlapping names quietly erode trust — a user who clicks "Open Today's Map" and lands on something called "Today's Lens" wonders if they went to the wrong place. Crisp, distinct language is the difference between a collection of features and a coherent product. Each surface now answers one question in one consistent voice: Today's Intel (what changed), the map's Today's Lens (where to explore), Market Signals (why a market moved), Reports (what to understand), Pursuits (what to do).

**SEO:** federal market intelligence, Today's Intel, market signals, GovCon product, market news briefing.

**Proof:** This was a labels-only pass — the map view, the Watchlist facts, and the email sections are the same features with the same grounded data; only the words a user reads changed, so the concepts line up one-to-one. Internal code identifiers and data keys were deliberately left untouched. Verified: TypeScript compiles clean, the Watchlist tests still pass, and the full production build succeeds.

---

## Saved is now an inbox, not a bookmark folder (2026-08-05)

**What:** The Saved page was rebuilt around the same Decision Card you see on the map — the estimate, the DNA identity line ("Air Force · Repeat Buyer"), the lifecycle header — grouped like an inbox: **Needs Attention · Closing Soon · Watching** (and a collapsed Closed group so nothing is ever lost). Each card carries a tiny "Saved because · Repeat Buyer" line so you remember why it mattered, and the primary action is **Start Pursuit →**: click it and the opportunity moves to Pursuits and leaves Saved — exactly like processing an email. The header tells you the one thing that matters — "3 saved opportunities need your attention today" — and the workflow filters (Needs Attention / Watching / Closing Soon / Forecasts) replace sorting by when you happened to save something.

**Why:** Contractors don't wake up asking "what did I bookmark first?" — they ask "what needs me today?" So Saved is now a working queue of the opportunities you're watching, not a static grid. Reusing the Decision Card means Saved speaks the same language as the rest of the product; grouping by urgency means the page answers its own question; and "Start Pursuit" turning Saved into Pursuits gives the whole product one clean flow: **Watchlist → Map → Saved → Pursuits** — markets, discovery, watching, working. Four distinct states that feel like one product.

**SEO:** federal opportunity inbox, saved opportunities, GovCon watchlist, start pursuit, decision card, opportunities I'm watching, process saved contracts.

**Proof:** Every signal is grounded. "Needs Attention" only ever shows what's real — an opportunity closing within three days, or a deadline that actually moved on the notice (diffed against the copy captured when you saved it) — never an invented "amendment" or "new forecast" badge, because those don't have a data source for a saved-but-not-yet-tracked opportunity. "Saved because" is the opportunity's own real DNA strand, omitted when there is none. And "Start Pursuit" creates the tracked pursuit first and only then removes the favorite — so a hiccup never loses your saved item. Verified: TypeScript compiles clean, the grouping logic is locked by 25 unit tests (each opportunity lands in exactly one group), the full test suite (405) passes, and a headless render confirms the groups, the reused card, the grounded header, and the create-then-remove flow with zero JavaScript errors.

---

## Mindy for Government — the APEX pages (/gov · /institute · /pilot)

**What:** Three new agency-facing pages on getmindy.ai — a government landing page (`/gov`), a one-page research institute (`/institute`), and a pilot-program page (`/pilot`) — under the banner "The Mindy Institute for Public Procurement." They exist to give public-agency buyers (at events like APEX) a 30-second understanding of what Mindy does for *agencies*: reach the qualified small businesses their traditional procurement channels are missing.

**Why:** Most vendors tell an agency "we help contractors find opportunities" or "we help you post solicitations." Mindy says something different and more defensible: **agencies don't have a posting problem — they have a discovery problem.** Posting is the easy part; making sure the right suppliers (especially first-time small businesses) actually *find* a solicitation is where competition is won or lost. This reframe is the whole positioning — a problem the industry has quietly accepted for years — and it's grounded in the government's own numbers, not a pitch.

**SEO:** supplier discovery for government, increase competition in federal procurement, reach qualified small businesses, small business participation, procurement outcomes, supplier intelligence, government contracting pilot, competition gap, new-entrant decline.

**Proof:** Every statistic on these pages is real and sourced in a footer that appears on all three: a **38%** decline in small businesses selling common goods/services to the government (2010–2019) and a **79%** decline in *new* entrants (2005–2019), both from the Bipartisan Policy Center's 2021 procurement-reform report drawing on CSIS + SBA data; DoD small-business vendors falling **43%** (42,723 → 24,296, 2011–2020) from GAO‑22‑104621; the FY2023 small-business share of **28.4% / $178.6B** from the SBA Procurement Scorecard; and OMB memo M‑23‑11 ("Creating a More Diverse and Resilient Federal Marketplace") as the supplier-base priority. The narrative deliberately does **not** claim agencies fail the 23% goal (they exceed it) — the honest, harder-to-dismiss point is that the dollars flow to a *shrinking* pool. No figure is modeled or projected; the pilot page's case-study block is explicitly labeled a template, not results. The pages are positioning only — no app, auth, or database coupling — with a distinct civic-navy + oxide-teal identity separate from the contractor product, and the real Newsreader + Inter typefaces are embedded so an agency officer's browser renders them exactly as designed. Verified: TypeScript compiles clean and a headless render of all three routes shows zero JavaScript errors with the embedded fonts and full sourced content intact.

---

## The Mindy Institute research library (/institute)

**What:** Four new grounded white papers published as designed, downloadable pages under `/institute` — turning the Institute into a real publications hub alongside the live Competition Gap paper. **No. 2 — The MLS Problem in Public Procurement** (bid notices are public by law, but the path to them runs through paid intermediaries — the Zillow/MLS analogy). **No. 3 — 90,887 Front Doors** (federal has one place to look; state and local has ninety thousand purchasing entities and no equivalent). **No. 4 — Who Isn't Bidding on Your City's Contracts** (the #1 reason firms don't bid is that they never heard about it). **No. 5 — The Bidder Pool Is Shrinking** (DOT-funded research names bidder outreach as the highest-return fix, and 70% of states don't do it).

**Why:** These extend Mindy's thesis from the federal/small-business world into **state and local government** — cities, counties, and special districts — which is exactly where the audience and the early adopters are. The MLS/Zillow framing is the same metaphor the whole product is built on: public information exists, but a paid layer sits between the public and its own records. The papers make the case to city and county leadership that reaching more qualified firms is a *pricing* lever, not a fairness talking point.

**SEO:** public procurement bid notices, why firms don't bid, thin bidder pool, bidder outreach cost savings, municipal solicitation distribution, DemandStar alternative free bid posting, 90,887 governments, open contracting, state and local procurement.

**Proof:** Every figure and quotation is the author's own, cited to a public source — the 2022 Census of Governments (90,887 entities), GAO's FY2024 contracting snapshot ($755B), the DOT/NBER Liscow-Nober-Slattery study (the 17.6% / 70% findings, with pinpoint page numbers and the Romano-Wolf adjusted p = 0.01), the Raleigh and Boston disparity studies (presented *with* their own sample-size caveats), and the access-layer companies' own published pricing pages, FAQs, terms of use, and supplier marketing. The papers are unusually careful — they refuse to invent a state/local procurement dollar figure because none authoritatively exists, they note where the Zillow analogy breaks, and they flag the litigation example's limits. That rigor is the point: it reads as research, not vendor marketing. Each paper renders from its markdown verbatim into the same designed, printable page as the live Competition Gap paper, with a Download-PDF button. Verified: TypeScript compiles clean, and a headless render of all four routes returns HTTP 200 with the embedded fonts, tables, blockquotes, and full sourced content — zero JavaScript errors.

---

## The Mindy Institute — one Institute, honestly labeled (2026-08-07)

**What:** Consolidated two conflicting research surfaces into one. `/research` is now the single canonical **Mindy Institute** — publications that cite permanent Observatory standards (OBS-###). The older `/institute` gallery of six ungrounded marketing white papers is reframed as a public **Research Backlog**: each is relabeled a **Research Concept**, states the claim it believes the evidence will support, and names the Observatory standard it awaits (or "standard not yet defined" where none exists). Every concept carries a visible status banner and a *Publication Status* footer linking to the maturity ladder at `/research/how-we-publish`. `/research` gained a **Research Agenda** section that lists the concepts by the standard each awaits; `/research/about` now encodes a numbered **3-rule editorial charter**.

**Why:** Authority compounds when it traces to a defensible measure and fractures when two "Institutes" disagree. The rule the whole surface now enforces (Eric): *the Institute publishes a conclusion only when the supporting Observatory standards are mature.* The six papers weren't deleted or hidden — the principle is "never hide truthful content, always label it accurately." A concept kept online and honestly marked is an intellectual trail: it shows the question predated the evidence, and it stays archived as a precursor even after the real publication ships.

**SEO:** mindy institute, federal procurement research, small business participation benchmark, competition gap procurement, research concept, procurement observatory, why firms don't bid, bidder pool shrinking, how we publish research, observatory standard OBS.

**Proof:** No fabricated standards — concepts map only to OBS ids that exist (OBS-009 Competition depth Beta, OBS-004 Attention concentration), and where none exists they say "standard not yet defined" rather than invent one. Nothing deleted, nothing noindexed, no migration. `npx tsc --noEmit` clean; a headless probe rendered all four registry concepts with the Research Concept banner, the live-cited standard + maturity, the Publication Status footer, and zero "White Paper No." on the cover.

---

## In-modal signup — first visit never leaves the map (2026-08-08)

**What:** A first-time visitor on the Opportunity Map who clicks Save (or any gated action) now sees a sign-in modal where "Create a free account" completes **inside the modal** — Name + work email → an honest "your account has been created, we've emailed a secure setup link, and what you were saving will be waiting for you here" state. They can keep browsing (every save queues); when they finish setup they land back on the map with a welcome-back. Only OAuth/MFA redirect to complete a provider or code step. This is a Homepage-Readiness prerequisite for making Maps the front door.

**Why:** The moment a new user decides to save their first opportunity is the highest-intent, highest-friction point in onboarding. Sending them to a separate app to "go create an account and come back" breaks the experience before they've become a user. Keeping account creation in place — and telling them their work is already safe — turns that moment into a promise kept, not a chore assigned. Government contractors expect email verification (SAM, UEI, CAGE); the win isn't skipping the email, it's never losing the intent.

**SEO:** federal opportunity map, save government contract opportunities, create free GovCon account, Mindy signup, small business federal contracting map.

**Proof:** Reuses the existing verified-email signup endpoint (`mindy-signup`) — no new security surface, all disposable-domain / MX / rate-limit guards intact. The pending action is persisted to localStorage before the email round-trip so it survives the trip. tsc clean; 432 map unit tests green including 8 new assertions that lock the contract (four modal steps, no page-leave on create, real endpoint, queue-before-email, outcome-first copy, OAuth-still-redirects-by-design).

---

## Settings, without leaving the map (2026-08-08)

**What:** The Opportunity Map account menu's Settings now opens a **map-native drawer** for the settings people actually touch day to day — alert frequency, industry (NAICS codes), keywords, and target agencies — instead of bouncing to the separate app. Change a preference, hit Save, keep browsing. Account administration (billing, security, text alerts, team) opens the full settings surface in a new tab, clearly labeled.

**Why:** As the map becomes the place contractors open first, account management that throws them back into a legacy screen makes the whole thing feel half-migrated. The daily levers — how often Mindy emails you, which codes and keywords define your market, which agencies you're chasing — belong right where you're working. Everything the drawer writes goes through the same canonical save path as onboarding, so a NAICS code is stored exactly as entered (no accidental fan-out into a whole family that would flood your alerts).

**SEO:** Mindy settings, alert frequency federal opportunities, NAICS keywords target agencies, manage opportunity alerts, GovCon market preferences.

**Proof:** Reuses the existing preferences read (`/api/alerts/preferences`) and the canonical profile-save (`/api/app/profile`, `precise` mode) — no new endpoint, no migration. Verified against live production: settings load with real values and save returns "Profile updated successfully." tsc clean; 440 map unit tests green including 8 that lock the drawer's contract (four sections, all seven real frequency options incl. Mon/Wed/Fri and Tue/Thu, read-the-same-endpoint, write-the-canonical-path, heavy-admin-stays-linked-out).

---

## M-Estimate™ — the comps and the price history behind the number (2026-08-08)

**What:** Mindy's M-Estimate on an opportunity now shows the *evidence* behind the estimate, not just the band. Two new pieces in the Market Intelligence section of the listing drawer: a **Comparable awards** list — the actual recent contracts this estimate is built from (who won, for how much, which year, which buying sub-agency) — and a **Median award value by year** timeline showing whether this kind of work is trending up or down. Both sit alongside the existing "where awards land by size" distribution.

**Why:** A price estimate you can't see the basis for is a black box. Zillow doesn't just show a Zestimate — it shows the nearby homes that sold and the price history, because that's what makes the number believable. Government contractors decide whether to pursue a bid partly on expected contract size; showing the real comparable awards and the year-over-year trend turns "trust our estimate" into "here's the evidence, judge for yourself." Every row is a real federal award — nothing modeled, nothing invented; when the comparable set is too thin, the section simply doesn't appear rather than fabricate a trend.

**SEO:** M-Estimate comparable awards, federal contract value history, government contract comps, what similar contracts were awarded for, procurement price history, expected contract size.

**Proof:** Both the comps list and the timeline read from the same cached USASpending award history (`recompete_opportunities`) and the same filter as the estimate band, so the list, the year-series, the distribution, and the median all describe one comparable set — they can never disagree. Median (not average) per year so a single outlier can't distort a trend; a year with too few comparables is omitted, not shown as a fake data point. tsc clean; 24 library tests + 440 map tests green; a live verification script proves the two data functions return real, in-range, correctly-ordered awards.

---

## Opportunity Map — dots at launch, all three horizons, start in your state (2026-08-12)

**What:** Opening `/opportunity-map` no longer dumps you on a CONUS-wide cluster-burst of count bubbles with only Open opportunities showing. The map now (1) plots every pin as a small colored **dot** at launch zoom (hover still shows value / agency / days left; zoom in and the $-value tags return), (2) shows **Open + Recompete + Forecast** together so the whole market is visible, and (3) starts **zoomed into a single state** — last place you looked, then your profile state, then the state you're browsing from.

**Why:** Cluster bubbles hid the market behind a number. Hover already existed, so overlapping dots are readable. Open-only hid recompetes and forecasts that a contractor should see on day one. Starting at the whole country is the opposite of how people hunt work.

**Proof:** Boot is CONUS `[[38,-96], 4.5]`; `ensureUS()` snaps back if the center leaves the US. No Leaflet `maxBounds` (west=-180 wrapped the globe onto Morocco). `__horizons={open:true,recompete:true,forecast:true}`. Pin zoom tiers superseded 2026-08-12 (dots until z=10; country zoom hides pins).

---

## Opportunity Map — Zillow dots until you zoom in close (2026-08-12)

**What:** The Opportunity Map no longer paints a wall of `$` tags across a regional view. Like Zillow: **country zoom has no pins** (a chip reads "Zoom in to see opportunities"); **regional zoom is small colored dots**; **neighborhood zoom (z ≥ 10) is the dollar-value tags**. Hover on a dot still shows value / agency / days left. Overlapping dots are allowed — count-bubbles stay off wherever pins render.

**Why:** Dollar signs on every pin make a Midwest-wide map unreadable. Zillow solved this with dots at distance and prices only when you are close enough to compare listings. Contractors scanning a state should see density, not a `$` wallpaper.

**Proof:** `PIN_DOT_ZOOM=5`, `PIN_TAG_ZOOM=10`, `CLUSTER_MAX_ZOOM=0`, `function pinTooFar(`, `#zoomHint` "Zoom in to see opportunities". pinFace returns `''` at z=6 and z=9, `$` at z=10.


---

## Network Map — company profiles open again (2026-08-14)

**What:** Clicking any company on the Network Map opens its full profile drawer — name, location, total federal dollars won, award count, agencies sold to, NAICS worked, active-since span, and the M-Scale™ tier with its "how we calculate this" explainer. Previously every company card opened a drawer that said only "Network hiccup — try opening it again," no matter which firm you clicked or how many times you retried.

**Why:** The Network Map's whole promise is "click a company, see who they are" — 317,106 companies and 120,498 government buyers mapped by location. A detail view that never opened made the map a browsing surface with no payoff. The message also pointed in the wrong direction: it blamed the network, so retrying (the one thing it told you to do) could never work.

**SEO:** federal contractor profile, government contractor lookup by location, who won federal contracts, contractor award history, federal contractor map, company federal spending profile.

**Proof:** The API was never at fault — `/api/app/company-detail` returned HTTP 200 with the complete company record throughout. The failure was a client-side scope bug: the drawer's renderer called a tier function defined in a different `<script>` block, threw a `ReferenceError`, and the surrounding error handler mislabeled it as a network drop. Fixed by exposing the function across the block boundary. Verified by a headless reproduction against production (IMPRES Technology Solutions — $480M won, 1,839 awards) plus a regression test proven to fail with the original code and pass with the fix; full production build green, 535 map tests passing.
## Opportunity Map — search several industries at once, without guessing the syntax (2026-08-14)

**What:** The NAICS filter on the Opportunity Map now works like the tag fields people already know. Type or paste codes however you like — `541512 541611`, comma-separated, or one per line — and each becomes a labeled chip showing the code *and* its official industry name. Type a word like "construction" and pick from the matching codes. Chips are removable; the map filters on exactly what you see.

**Why:** The old field was a single text box that accepted anything and split only on commas. Nothing told you multiple codes were allowed, let alone that they needed commas — so typing two codes with a space between them, or a word you never selected, quietly returned the wrong opportunities. No error, no empty state, just a plausible-looking map built on a filter that meant nothing. A filter that fails loudly is a nuisance; one that fails silently costs a contractor the bid they never saw.

**SEO:** filter federal opportunities by NAICS, multiple NAICS code search, search contracts by industry code, NAICS lookup by keyword, government contract filters.

**Proof:** Every code is verified against the live NAICS directory before it becomes a chip — an invalid number like 999999 is rejected with a message instead of silently matching nothing. Unresolved text never reaches the query: if a half-typed word is still in the box, applying is blocked with an inline prompt rather than filtering on a guess. Verified in a real browser against the production build: "541512 541611" produces two named chips, a bogus code is refused without disturbing the valid ones, and 539 map tests pass.
## Network Map — narrow to one agency, or one buying office (2026-08-14)

**What:** The Network Map's Government Buyers view can now be filtered to a single **buying office** by its 6-character office code (a DoDAAC like `W912PL`), alongside the existing agency filter. Enter the code and the map and list collapse from 122,000 contacts to the people who actually work that office — for W912PL, the Army Corps' Los Angeles District, that's 18 named contacts.

**Why:** "Department of Defense" is not a customer you can call. Contracting happens at the office level, and a contractor working a specific district needs that district's people — not a department-wide list they have to sift. Agency narrows the haystack; office finds the desk.

**SEO:** federal buying office contacts, DoDAAC lookup, contracting officer by office, government buyer directory, find contracting officers by agency.

**Proof:** Office matching is anchored on the solicitation numbers an office actually issues, because the contact records' own office field is empty on every row — a filter on that field would silently return nothing. Verified live: W912PL returns 116 contact records for 18 real named Defense people; an unrecognized code is ignored rather than emptying the map; and because a buying-office code describes government, not industry, applying it to the Companies view returns an explicit "not applicable" message instead of quietly leaving every firm on screen.
## Industry days, where you'll actually see them (2026-08-14)

**What:** Federal industry days, pre-bid conferences and forecast sessions now surface in three places they were missing. On an **opportunity**, an "Upcoming events" section shows events you can still attend — labeled with why it matched ("Matched to this solicitation" vs "Matched to buying office"). On the **Network** and in **Market Research**, past events become buyer-behavior signals: "Runs Industry Days — 7 in the past year."

**Why:** An industry day is one of the highest-leverage hours a contractor can spend — it's where you meet the people who write the requirement, before the RFP exists. Mindy had thousands of these on file and showed them nowhere. Splitting them by usefulness matters too: an event next month is something you *do*; an event last March tells you something about *how that office buys*. Only the first belongs on an opportunity you're evaluating today.

**SEO:** federal industry day schedule, government pre-bid conference, agency outreach events, contracting officer industry engagement, where to meet government buyers.

**Proof:** Events are matched most-specific-first — this solicitation's own event, then its buying office's, then its agency's — and only one level is ever shown, so an agency-wide event never dilutes a match to your actual notice. Department-level matches are labeled "Department-wide event" rather than implied as relevant, because most Defense events carry only a department-level tag. Sources-sought notices are excluded (they're opportunities, already on the map). Past events never appear on an opportunity page. Where an event has no recoverable venue in the source data, no venue is shown rather than a fragment. Verified live in the running app.
## Today's Intel — the daily front page of public procurement (2026-08-15)

**What:** A new destination at `getmindy.ai/today`. Instead of a marketing page, you land on what actually changed in federal contracting today: opportunities posted in the last 24 hours, contracts entering recompete, upcoming industry events, which industries are moving week over week, and which agencies are buying. Returning users see their saved markets to continue; first-time visitors get four ways in. One button opens the map.

**Why:** Most software homepages ask you what you're looking for. That only works if you already know. Public procurement is the opposite problem — the opportunity you needed was posted by an agency you'd never searched for, in a market you didn't know was growing. So the page answers before it asks: here's what changed, come find something you didn't know to look for.

**SEO:** federal contracting news today, new government contract opportunities, federal procurement daily update, what agencies are buying, government contract recompetes.

**Proof:** Every figure is a live database query at page load — no cached marketing numbers, no estimates. Agency counts are exact counts rather than samples (an early build truncated Defense to 669 against a true 6,272; that's the kind of error this page is built to make impossible). Industry movement is a real week-over-week comparison, and a change is only called out when it clears a meaningful threshold — small swings aren't dressed up as news. Where an industry code has no plain-English name, the row is dropped rather than shown as a bare number. Page renders in under half a second.

## Today's Intel, redesigned as a front page (2026-08-15)

**What:** Today's Intel now reads like the front page of a newspaper rather than a metrics dashboard. One story leads — "Dept of Defense is driving 66% of new federal demand" — sized to dominate the screen, with the supporting numbers deliberately subordinate beneath it. Below that: Top Buyers, Trending Markets (the industries moving week over week, with the real posting counts behind each percentage), and three Featured Opportunities you can actually bid on. The page is white, matching the map, the reports and the pursuit pages.

**Why:** A wall of equally-weighted statistics tells you a lot and suggests nothing. A front page makes an editorial judgment: *this* is the thing that mattered today. That judgment is what turns a page you check into a page you return to — and it's composed from queried numbers, never written by a model. The visual consistency matters for the same reason: a section that suddenly turns black reads as a different application, not a different tab.

**SEO:** federal contracting news today, which agencies are buying now, government contract market trends, trending federal procurement industries, daily federal contract briefing.

**Proof:** The headline is assembled from live counts under explicit rules — it names a buyer's concentration only when that buyer genuinely dominates, and cites an industry's momentum only when the swing clears a real threshold, so noise is never dressed as news. Trending Markets shows both sides of every comparison (Food manufacturing 37 → 60 postings, +62%) so the percentage can be checked rather than trusted. An early build of this section rendered empty because the two weeks being compared were counted with mismatched filters and a row cap — it now counts both windows identically and completely, and the figures reconcile exactly with a direct database count.

## Every link into the map now carries what you were looking at (2026-08-15)

**What:** Links that send you to the map no longer drop the thing that made you click. A market report's "Back to map" returns you to that same market. The browse hub's "Top buying agencies" and "Top markets" rows open the map already scoped to that agency or industry. A saved-search alert email — "12 new matches for *Construction — Open*" — now opens the map narrowed to that saved search rather than to everything, and each opportunity in it opens inside the map rather than bouncing you out to SAM.gov. And a featured opportunity on Today's Intel carries its own characteristics across: open one marked *Repeat Buyer · SB-Friendly · Set-Aside* and the map behind it shows the rest of the market that shares those traits.

**Why:** A link that discards its context makes you rebuild, by hand, the search you were already looking at — and most people don't; they leave. This is the difference between a briefing that points at the map and a briefing that configures it. It matters most on the highest-intent click there is: someone opening an alert email about a search they set up themselves. That person should land inside their search, not at the front door of a national database.

**SEO:** filtered federal contract search, saved search alerts government contracts, agency-specific contract opportunities, small business set-aside opportunity map, federal procurement by industry.

**Proof:** Every claim here was measured in a real browser against the live database, not asserted in a test. Against a 145,467-opportunity baseline: an agency link narrows to 62,099, an agency-and-state link to 804, and a featured card's characteristics to 135,222 — and the map's own filter controls visibly update to show what was applied, so the filtering can be checked rather than trusted. Only characteristics the map can genuinely filter on are ever put in a link: three real ones (including the second most common) have no corresponding filter, and a card carrying only those links without the parameter rather than shipping a link that looks filtered and isn't. Two defects were found and fixed by this measurement, both of which had been live: the "open the map" button in saved-search alert emails, and the characteristics filter itself — which had been silently applying nothing on every surface that used it, including the daily alert email, while the address bar showed a filter that was never applied.

## Today's Intel becomes a control panel for the map (2026-08-16)

**What:** Every number on the front page is now a door. Click "1,371 posted in the latest day" and the map opens showing exactly those — with the Posted filter visibly set to *Last 24 hours*, so you can see what was applied and change it. Click "116,552 contracts up for recompete" and the map switches to the recompete view. Click an agency, an industry, or a featured opportunity and the same thing happens. The one number that has no map view — upcoming industry events — is now shown as a plain figure rather than a link, because sending you to a map that cannot display events is worse than not offering the click.

**Why:** A homepage that only describes the market makes you rebuild, by hand, the view you were just reading about. Most people don't; they leave. The page should hand you a configured map, not a starting point — a briefing that creates a question and a map that answers it, in one click. That also means being honest about the exception: a link that quietly does nothing costs more trust than a number that never claimed to be a link.

**SEO:** federal contracts posted today, government contract recompetes this year, filtered federal opportunity search, daily federal procurement briefing, government contracting market dashboard.

**Proof:** Every claim was measured in a real browser against the live database, not asserted in a test. From a 145,467-opportunity baseline: posted-today narrows to 134,478, posted-this-week to 140,059, and recompetes to 115,730 — and in each case the map's own visible controls update to match, so the filtering can be checked rather than trusted. The recompete view switches through the same control the on-screen toggle uses, which carries the guard preventing every view from being turned off at once. A defect was found and fixed by this measurement: the filter applied while the control still read "Any time", meaning a user could neither see nor clear what a link had done — a gap that also affected restoring a saved search, and is fixed for both.

## The headline opens the market it is describing (2026-08-16)

**What:** The front page's lead story now takes you to the market it just told you about. When the headline reads "Dept of Defense is driving 66% of new federal demand," the button beneath it opens the map filtered to that agency — 62,099 opportunities instead of all 145,467. When the story is about this week's surge, it opens on this week's postings; when it names an industry, it opens that industry; when it simply reports what landed overnight, it opens the overnight window. The "Players" link in the navigation, which previously landed on the opportunity map, now actually opens the people map it names.

**Why:** A headline that makes a specific claim and then hands you an unfiltered national database asks you to go find the evidence yourself. The claim and the proof should be one click apart. This was the last unconfigured link on the page: every number, every card, every heading now opens a map that reflects it.

**SEO:** federal contract opportunities by agency, defense contract opportunities, government buying trends this week, federal procurement by industry, government buyer directory.

**Proof:** Measured in a real browser: the headline's button narrows the map from 145,467 opportunities to 62,099 and the map's own agency control visibly reads "Department of Defense," so the filter can be checked rather than trusted. The headline link is not a separately constructed URL — it reuses the exact link the Top Buyers row already publishes, so the two can never disagree about where that agency's market is. A branch whose subject has no link of its own falls back to the week of postings it cites, never to an unfiltered map.

## The front page opens the map through today's lens (2026-08-16)

**What:** The lead story's button now opens the map filtered two ways at once: to the market the headline is about, *and* to the pattern today's opportunities actually share. When Defense is driving the day's demand and the featured contracts are mostly repeat buyers who buy from small businesses, the button opens Defense work matching that profile — 54,446 opportunities rather than 62,096 for the agency alone, or 145,460 for everything. The page says what it is about to do in plain words beneath the button ("Opens filtered to Repeat Buyers · SB-Friendly"), and the map names the same lens when you arrive.

**Why:** A filter you could have set yourself saves you a click. A lens is different: it's a view of the market that you would not have thought to build, assembled from what today's opportunities have in common. That's the difference between a page that points at the map and a page that configures it — and it's why the briefing and the map are one product rather than two.

**SEO:** repeat federal buyers, small-business-friendly contract opportunities, defense contracts for small business, federal opportunities by buying pattern, daily contract briefing.

**Proof:** The lens is derived from the featured opportunities' own characteristics — no estimate, no model, no separate query. A characteristic must appear on at least two of the three featured contracts to be named, because one contract is an opportunity and not a pattern; when nothing clears that bar the page says nothing rather than inventing a trend. Only characteristics the map can genuinely filter on are ever offered, so the promise beneath the button always matches what the map does. Measured in a browser: 145,460 → 62,096 with the agency alone → 54,446 with the lens applied, both filters visible in the map's own controls.

## Two dead links in the product, found and fixed (2026-08-16)

**What:** Every forecast opportunity in an alert email pointed at a map view that did not exist — the link named a filter the map had never been able to read, so the click landed on the full national database instead of the forecasts the email was about. Fixed. A second link with the same defect, in a saved-search section, was corrected before that section ships.

**Why:** A link that quietly does nothing is worse than no link, because the reader assumes the product showed them what it promised and concludes the data is thin. These are the highest-intent clicks there are — someone opening an alert about opportunities they asked to hear about — and they were landing on everything instead of the thing.

**SEO:** federal contract forecast alerts, upcoming government contract opportunities, agency procurement forecasts, forecast opportunity notifications.

**Proof:** Found by auditing every link the product emits against the list of views the map can actually produce, rather than by trusting that a shipped link works — the same audit now runs as an automated test, so a future link naming a view that does not exist fails before it can reach an inbox.

## Players becomes the moment signing in makes sense (2026-08-16)

**What:** Clicking "Players" as a first-time visitor now opens an invitation rather than an error. Previously the map switched to a dataset the visitor could not load, the request was refused, and the screen kept showing the previous view's count — software that looks broken. Now the click is intercepted before anything changes: the map stays exactly where it was, and a panel explains what is behind it — buying offices, incumbents, contracting officers and supplier relationships connected to the opportunities on your map — with a promise that the map will be waiting when they return. Signing in switches to Players; nothing switches before that.

**Why:** Anonymous visitors already get a great deal here: the daily briefing, the day's lens, the map, the opportunities, the listings. Players is the first place where asking for a sign-in is honest, because the trade changes from *the market* to *the relationships inside it*. That is a value ladder, not a paywall — and the ask lands at the moment the visitor has just understood why it matters, rather than at the door.

**SEO:** federal buying offices, government contracting officers, contract incumbents, small business liaison officers, federal supplier relationships.

**Proof:** Verified in a browser from both sides. A signed-out visitor: the map does not change dataset, no failed request is made at all, the count on screen stays correct for what they are looking at, and the panel appears. A signed-in user: no panel, the dataset switches, the data loads, and the count updates from 145,460 to 157,393. The failure mode this replaces was measured on the live site the same day.

## The moment you see what you're joining (2026-08-16)

**What:** Clicking Players as a first-time visitor now opens a panel that shows what is behind it rather than explaining that it is closed. Seven things are named — buying offices, contracting officers, incumbents, teaming partners, small business offices, buyer DNA, industry events — above a deliberately blurred preview of a real buyer record, so the shape of what is being unlocked is visible without being readable. Sign in with Google, Microsoft, or email. Underneath: your current map will be waiting when you return, and it will be — the exact view, filters and lens included, travels through the sign-in and back.

**Why:** This is the first and only place the product asks anonymous visitors for anything, and first impressions of a paywall are remembered. A panel that says "sign in to see who's buying" describes a restriction. A panel that shows seven named capabilities over a blurred record says "here is what you are about to unlock" — the same information, the opposite feeling. The difference decides whether someone is just looking or joining.

**SEO:** federal buying offices, government contracting officer directory, contract incumbents, small business liaison officers, federal teaming partners, buyer intelligence.

**Proof:** Verified in a browser. The panel renders all seven capabilities with a real blur applied, and the sign-in link carries the complete current map address — an agency filter and a lens both survive the round trip intact, which is what makes the promise beneath the button literally true rather than reassuring. A signed-in user never sees any of it: the map switches straight to Players, the data loads, and the count updates, with none of the panel rendered at all.

---

## Continue Where You Left Off (MCP paywall continuation) — 2026-08-23

**What:** When a free user asks Mindy for a second premium analysis — another Market
Report, another Capability Match — the limit no longer ends the conversation. Mindy names
what the first report covered, what upgrading unlocks, and saves the exact request. After
upgrading, one click runs it. The saved request survives checkout: NAICS 541512 × Virginia
is still NAICS 541512 × Virginia on the other side.

**Why:** The old message was a price quote and a link — "This tool costs 100 credits; your
balance is 0" — and the request was discarded. That is the highest-intent moment in the
product: someone just got a useful answer and asked for another. It sold nothing and lost
their work, so a paying user landed on a dashboard instead of the report they were three
seconds from.

**SEO / positioning:** Reinforces the product truth that a contractor does not have *a*
market — they have several NAICS codes, adjacent states, and a market that changes as
federal spending moves. One report is a sample of a market, not a market.

**Proof:** Mindy Day (2026-08-22) put 104 new users on MCP; five reached the end of the free
100-credit grant, three of them on a single premium call. Every refusal now writes a row to
`mcp_paywall_attempts` carrying the full rejected → checkout → purchase → resume → complete
path, which makes "wanted another report but did not buy" countable for the first time —
previously indistinguishable from "never wanted one." Nothing runs without an explicit
click, so an upgrade never silently spends 100 credits.

---

## Proposal Workspace instrumentation (2026-08-23)

**What.** The Proposal Workspace funnel — Workspace opened → Section drafted → Compliance run
→ Proposal exported — is now measured per distinct user and segmented by entitlement, behind
`/api/admin/proposal-funnel`. No customer-facing behaviour changed: no gate, no tier, no UI.

**Why.** We could not answer a basic question about our own product: how many people actually
use proposal drafting, and are they free or paying? The workspace stored no owned artifact and
emitted no events, so the honest estimate of affected free users spanned 19–356. Deciding what
to charge for on a range that wide is guessing. This is the measurement that has to exist
*before* a pricing decision, not a justification produced after one.

**SEO.** None — internal analytics surface, admin-gated.

**Proof.** Distinct-user counts read from `user_engagement` (`event_source='proposal'`),
segmented against the real Pro population — the union of `purchases`, the `access_*` flags and
`access_team`, because no single flag captures it. Steps report `null` rather than `0` until an
emitter has actually been observed in production, so "not measured" is never presented as
"nobody used it". A pre-push gate (`audit-proposal-telemetry.mjs`) enforces that no proposal
text ever enters analytics — identifiers and counts only.

---

## BQ awards ingest — deterministic staging schema (2026-08-29)

**What.** The weekly USASpending awards warehouse ingest now loads bulk CSV exports into
BigQuery staging with a deterministic all-STRING schema (phone, fax, ZIP, IDs, and every other
source column land as text). Typed normalization happens only in the MERGE step via explicit
`SAFE_CAST` / `CAST`. Split ZIP exports append file 2+ with `--noreplace` after a `--replace`
first file, and any staging load failure aborts before MERGE, recipients rebuild, or clock stamp.

**Why.** Run #5 reached acquisition in seconds but failed when `bq load --autodetect` inferred
`recipient_fax_number` as INT64 from early numeric-looking rows, then rejected formatted values
like `(626) 440-2724` in the 1M-row export. Autodetect on sparsely populated identifier columns
is the same failure class as the gold-master bulk ingest's STRING-only raw landing — we mirrored
that pattern instead of patching one column.

**SEO.** None — warehouse reliability infrastructure.

**Proof.** Fixture `two-member-fax-part1.csv` + `two-member-fax-part2.csv` (numeric fax in part 1,
formatted fax in part 2) loads into one staging table under unit/integration tests; production
apply remains gated by `apply_confirmation=APPLY_INCREMENTAL_100_DAY_CORRECTION` with 90-minute
acquisition poll unchanged from PR #1395.

---

## BQ awards ingest — bounded split-export staging planner (2026-08-30)

**What.** Multi-file USASpending staging loads now read only the first CSV record from each
member (bounded I/O), treat file 1 as the authoritative header, and classify later members as
duplicate header (`skip_leading_rows=1`), headerless data (`skip_leading_rows=0`), or fail closed on
conflicting headers. Staging failures emit a sanitized error code and member basename (no swallowed
underlying errors).

**Why.** Run #6 failed before any `bq load` because the prior planner either compared file-2’s first
data row to file-1’s header or read entire multi-GB CSVs via `readFileSync` — the exact failure class
was unprovable until reproduction tests showed headerless split members trip legacy header equality.

**SEO.** None — warehouse reliability infrastructure.

**Proof.** `split-export-part1-with-header.csv` + `split-export-part2-headerless.csv` reproduces run #6
legacy mismatch; new planner sets `skip_leading_rows=0` on file 2. Multi-MB bounded-read test proves
only the first 64KiB is consulted. 65/65 unit tests pass; run #7 dispatch intentionally deferred.

---

## BQ awards ingest — guarded weekly schedule (2026-08-30)

**What.** GitHub Actions `bq-awards-ingest` now fires every Sunday 14:00 UTC on the same guarded
`apply_incremental` path as manual dispatch (fail-closed validator, 90-minute acquisition poll,
180-minute job timeout, pre/post apply verification, concurrency group `bq-awards-ingest`).

**Why.** Run #7 closed the Aug-11 warehouse gap; without a schedule the failure class returns to
`acquisition_stopped` the next time USASpending moves ahead of the watermark.

**SEO.** None — warehouse reliability infrastructure.

**Proof.** Workflow contract tests in `awards-ingest.unit.test.ts` pin `BQ_AWARDS_WEEKLY_SCHEDULE_CRON`
and scheduled confirmation resolution; run #7 post-apply verify shows `freshness_status=healthy` at
`sourceActionMax=2026-08-28`.

---

## BigQuery cache generation bump + serving freshness gate (2026-08-30)

**What.** `DATA_VERSION` advanced to `v4-2026-08-28` so KV-backed contractor/award caches orphan
pre-recovery keys; `readLiveGeneration()` reads `awards_active_version.source_as_of` so the daily
awards-refresh cron sees upstream 2026-08-28 > live 2026-08-11 and enqueues a rebuild.

**Why.** Measured after run #7: warehouse MAX(action_date) was 2026-08-28 while live serving still
captured through 2026-08-11 and KV keys remained on `v3-2026-06`.

**SEO.** Contractor/award pages refresh from the durable serving layer after the next gated rebuild
—not an blind KV wipe.

**Proof.** Live query: `awards_active_version.source_as_of=2026-08-11` vs post-apply
`awards_max_action_date=2026-08-28`; freshness evaluation returns `shouldRebuild: true`.

---

## MCP capability_market_match — honest grounded flag (2026-08-30)

**What.** Lead keyword selection prefers multi-word capability phrases over bare generic unigrams;
`_meta.grounded` is false whenever P0-1 marks the anchor unverified (even when coverage rows exist).

**Why.** 23/32 benchmark companies received wrong markets while `grounded:true` — agents treated
unverified keyword anchors as verdicts.

**SEO.** None — MCP decision-quality fix.

**Proof.** `capability-market-match-grounding.unit.test.ts`; machine-shop repro no longer anchors on
`small` when `precision machining` is available.

---

## Share flywheel — typed recompete URLs restore the award (2026-09-07)

**What.** A shared Awarded/Recompete map URL (`?recompete=<contract_id>`) reopens that exact
award for the recipient: Awarded mode, the VA Decatur (or any) contract drawer, same URL.
Viewport and the 1,000-pin cap no longer decide whether the record exists.

**Why.** Charlie Whitfield shared `?recompete=CONT_AWD_36C24721F0485_3600_GS07F0168T_4730`.
Mindy generated the right typed address, then a generic boot opener forced it through
`/api/app/opportunity-detail` (SAM/DIBBS only) → "Couldn't load this opportunity", while
the rail stayed on 128k open Opportunities. A later handler treated the error drawer as
success. Share is the flywheel; a dead restore kills it.

**SEO.** Shared listing URLs are the product's public surface. A working `?recompete=`
round-trip is how awarded-contract intel spreads beyond a signed-in session.

**Proof.** `GET /api/app/recompete-row?id=CONT_AWD_36C24721F0485_3600_GS07F0168T_4730`
returns `{ success:true, pin }` (id=contract_id, VA / Decatur). Unit tests lock: generic
boot handler does not grab `recompete`; success is `__recompeteOpenedId`, not `.show`;
Share still emits `?recompete=`.

---

## Share flywheel — recompete URL isolates Awarded horizon (2026-09-07)

**What.** A `?recompete=` share now lands in Awarded/Recompete context: Open and Forecast
horizons off, rail is the awarded corpus (not the mixed 128k Opportunities list). The
drawer still opens the exact contract.

**Why.** The drawer-only fix left `window.__mapMode='recompete'` while
`window.__horizons` stayed `{open,recompete,forecast:true}`. The live Opportunities map
merges those horizons, so the recipient still saw Chalk Rock (OPEN NOW) next to a VA
award. Share must restore the record AND the corpus.

**SEO.** Same public `?recompete=` URL. Recipients land on awarded-contract intel, not
the open-opportunity universe.

**Proof.** Boot calls `__isolateHorizon('recompete')` (the same toggleHorizon loop a
human uses). Init writes `{open:false,recompete:true,forecast:false}` before the first
`fetchView`, so `/api/app/opportunity-map` and `/forecast-map` are not requested on that
share load.

---

## lookup_sam_entity — live self-id types and primary NAICS (2026-09-08)

**What.** A UEI lookup now keeps the SAM self-identified VOSB/SDVOSB codes and the
`goodsAndServices.primaryNaics` already present on the live entity payload. TRAINING
CENTER PROS INC (`NB2RPSSAB614`) surfaces as VOSB + SDVOSB with primary NAICS 332999
instead of dropping both.

**Why.** Live SAM stores those facts on `businessTypeList` and `primaryNaics`. The
mapper only read `sbaBusinessTypeList` and per-item `isPrimary`, so an empty SBA list
looked like "not SDVOSB" and no primary. Local extract already had the labels; the
live path did not.

**SEO.** SAM.gov entity lookup / SDVOSB self-identification — Mindy reports the
registration SAM already returned, including self-identified veteran status.

**Proof.** `src/lib/sam/entity-selfid-mapper-parity.unit.test.ts`: live fixture has
QF/A5 + primary 332999; `transformEntity` emits hasSDVOSB, VOSB+SDVOSB, primary
332999, expiry 2027-08-24. 2X/F do not become 8(a). North Star keeps 8(a)/HUBZone/WOSB
without inventing SDVOSB. Live vs local agree on meaning, not expiry vintage.

---

## Map Alert delivery restored (2026-09-09)

**What.** Saved-search (Map Alert) emails reach the people who asked for them even when
they already received today's daily alert. Profile-scoped watches use the same NAICS
profile the map uses.

**Why.** The daily Map Alert cron had been erroring for 10 days. Two causes, both
measured: it read a column that does not exist on `user_profiles` (all 6 "my market"
watches failed), and the 3-email/day cap treated Map Alert as leftover mail after the
daily alert had already used a slot.

**SEO.** Saved search alerts / SAM.gov watchlist email — Mindy delivers the matches
the contractor saved, not a capped remainder.

**Proof.** `CAP_EXEMPT_TYPES` includes `saved_search_alert` (suppression still honored).
The cron reads `user_notification_settings`. A rejected send no longer marks notices
seen. Live: 69 enabled watches, 0 suppressions among owners, 13/34 owners were at the
cap before this cron on 2026-09-09.

---

## /try deadlines + relevance (2026-09-09)

**What.** Beginner opportunity cards show the real SAM response deadline with a
calendar date (`Due today · Sept 9`, `Due in 8 days · Sept 16`). If the listing
has no parseable deadline, the card says **Deadline: check listing** — never a
fabricated "Due today." Off-topic keyword hits (a team-training contract that
only matched the word "Building") are dropped when their NAICS sits outside the
resolved market sector.

**Why.** A beginner arriving from "Mindy understands your business" who sees one
wrong card, all marked due today, distrusts the whole set. Missing dates are
unknown, not today.

**SEO.** Find government HVAC contracts / SAM.gov deadlines in plain English /
government construction opportunities for beginners.

**Proof.** `getmindy.ai/try` cards never render a bare "Due today"; HVAC /
construction searches do not return W911S226QA089 (Dale Carnegie training).

## Hidden-market reveal — /try (2026-09-09)

**What.** Type what you do. Mindy shows what your own words would have found,
then the current opportunities that live under the government's buying language
you did not type. "You'd have found X. Mindy found Y." No NAICS, no PSC, no
dollar market-size.

**Why.** Beginners miss work because they search the words they know. The
hidden market is real SAM listings under coverage-derived category names, after
dedupe. If coverage adds nothing new, Mindy says so and does not invent a
hidden market.

**SEO.** Find government contracts without a NAICS code / hidden federal market
/ government buys janitorial / lawn care government contracts.

**Proof.** `getmindy.ai/try` → POST `/api/beginner/search` →
`searchBeginnerHiddenMarket`. `expandedMatchCount` is `|B \ A|`. Uncovered
cards are omitted unless the reveal is `strong` or `expanded_only`. Failed
search is "couldn't measure," never "0 hidden."

## /try searches the open-notice cache, not USASpending (2026-09-13)

**What.** `/try` finds current SAM listings from Mindy's `sam_opportunities`
cache. Award-history coverage is not on the default path.

**Why.** USASpending answers "what was bought." `/try` answers "what is open."
Using award NAICS as a gate hid live LiDAR survey notices behind aircraft
manufacturing. The cache already has the open corpus.

**SEO.** Search open federal opportunities in plain English.

**Proof.** `searchBeginnerHiddenMarket` without `getCoverage` returns lidar
cards. `npm run verify:beginner-try` samples live titles and asserts `/try`
does not empty when the cache has the noun.

## /try shows awarded task orders when nothing is open (2026-09-13)

**What.** If `/try` finds no open solicitation, it still shows recently awarded
work: SAM Award Notices in `sam_opportunities`, plus task/delivery orders from
Mindy's USASpending warehouse (BigQuery `awards` rows with a parent IDV).
Cards say "Recently awarded" / "Task order — already awarded," never "open to
bid now." Links go to SAM or usaspending.gov/award, not a cold `/awards/[id]`
page.

**Why.** SAM has no "task order" notice type. Award Notices are only the awards
posted to SAM, and the open-opportunity filter drops all of them (null
deadline). The real task-order stream is already in BigQuery. Keyword search
there is ~2.6 GiB, so it runs only when open SAM is empty and is cached 7 days.

**SEO.** Find recently awarded federal window washing / lawn care / task orders.

**Proof.** `searchBqTaskOrders` in `src/lib/beginner/task-orders-bq.ts`.
hidden-market.unit.test.ts: BQ-only fill, BQ-then-SAM merge, HVAC open hit
skips BQ. Live POST `/api/beginner/search` for "I do window washing".

## /try lidar + UAS drones finds open LiDAR work (2026-09-13)

**What.** Typing "work with lidar for uas drones" on `/try` shows current LiDAR
listings (survey flights, sUAS mappers) — not "government buys this but nothing
is open."

**Why.** SAM title search is a substring of the whole keyword. A six-word
sentence matches nothing, even when "lidar" is on live notices. Coverage also
led with aircraft manufacturing, so surveying LiDAR in NAICS 541370 was dropped
as off-sector. Search the distinctive noun; keep a listing when the title
carries the user's word.

**SEO.** Find government LiDAR / UAS drone contracts without a NAICS code.

**Proof.** `beginnerDirectKeyword('work with lidar for uas drones')` → `lidar`.
Live SAM titles include "WESTERN MINES LIDAR SURVEY" (541370) and "UAS LIDAR
YELLOWSCAN MAPPER ULTRA". HVAC Dale Carnegie training stays out.

## /try "fix doors" returns construction work (2026-09-13)

**What.** Typing "fix doors" on `/try` shows current construction door listings
(replace/repair garage doors, operating-room doors, hangar doors) — not a
follow-up prompt, and not car-door manufacturing.

**Why.** Short phrases failed a 12-character keyword floor, and searching the
literal words "fix doors" misses titles that say Replace/Repair. "doors" alone
is a USASpending homonym (auto manufacturing outspends building construction).
"door repair" is the buying language that grounds NAICS 236220.

**SEO.** Find government contracts for door repair / construction without a
NAICS code.

**Proof.** `repairBuyingPhrases('fix doors')` → `door repair`. Live SAM titles
include "Replace Garage Doors" (238290) and "Repair Operating Room Doors".
`hidden-market.unit.test.ts` keeps those and drops 336111 automobile doors.

## Instant-aha beginner landing — /try (2026-09-08)

**What.** A visitor types "I clean office buildings" and immediately sees that
the federal government buys that work, a few current opportunities in plain
English, and one next step into Mindy. No NAICS, PSC, or GovCon vocabulary
required.

**Why.** The intelligence already existed. The wall was the first screen. This
page is the aha, not a dashboard.

**SEO.** Find government contracts without a NAICS code / federal contracting
for beginners / does the government buy janitorial services.

**Proof.** `getmindy.ai/try` → POST `/api/beginner/search` → Fix #1
`searchBeginnerOpportunities`. Reveals only grounded lines (no invented dollar
market). Cards omit codes. Empty and unavailable are different messages.

## /try empty search is empty — not "here is what we found" (2026-09-12)

**What.** If a `/try` search has nothing to show, Mindy says the open market
is empty (or that nothing matching is open). It does not stack "here is what
we found" on top of "we couldn't find matching."

**Why.** `thin` used `totalUniqueCount <= 2`, so a genuine 0 after the
relevance gate looked like a small found market. That is a trust-killer on
the first aha screen.

**SEO.** Find government contracts without a NAICS code / does the government
buy what I sell.

**Proof.** `EMPTY_OPEN_MARKET_MESSAGE` in `src/lib/beginner/types.ts`.
`decideRevealState` requires ≥1 unique listing for `thin`.
`hidden-market.unit.test.ts` fails if a 0-hit or relevance-filtered-to-zero
search still says "here is what we found."

## Beginner translation seam — type what you do (2026-09-08)

**What.** A beginner can type "I clean office buildings" and see open SAM
opportunities in plain English: whether it's open to bid, who it's reserved for,
when it's due, what to do next, and a working SAM link. They never have to know
NAICS, PSC, or set-aside codes. Those codes stay underneath for retrieval.

**Why.** GovCon vocabulary is the wall. The intelligence already existed
(`derive_company_keywords`, `get_keyword_coverage`, `search_sam_opportunities`).
This seam translates it. A business description is not 8(a)/WOSB/SDVOSB
evidence — cards say "Who it's for: Small businesses," never "you qualify."

**SEO.** Government contracting for beginners / SAM.gov in plain English /
find federal contracts without a NAICS code.

**Proof.** Live 2026-09-08: "I clean office buildings" → coverage keyword
`cleaning`, primary NAICS 561720 Janitorial Services. "I do lawn care and
grounds maintenance" → `lawn care` / 561730 / SAM `W912LR26QA045`
(https://sam.gov/workspace/contract/opp/d8b5ab62c3e44b7fba2fa35c7ce1085d/view).
`npm run verify:beginner`. Unit tests fail if raw codes (`SBA`, `8A`) or
"likely you" return to the beginner card.

## Account avatar is the signed-in person, never "?" (2026-09-14)

**What.** The Maps / Today header chip shows the Google photo when we have
one, otherwise the user's name or email initial. A signed-out visitor sees
Log In. A photo that 404s falls back to the initial.

**Why.** Signed-in users on getmindy.ai/ and /opportunity-map were looking at
a purple "?" that read as help. MI sessions are HMAC payload.sig, not JWTs.
The header decoder read the signature slot, sent an empty email to
`/api/app/me`, and painted "?". Identity was sitting in the token the whole
time.

**SEO.** Government contracting software account / SAM.gov alternative login.

**Proof.** `decodeMiTokenEmail` + `profileFromAuthUser` in
`src/lib/mindy/account-avatar.ts`. Live chip on `/` and `/opportunity-map`
after deploy. Unit tests fail if initials return "?" or HMAC email is read
from split(".")[1].

## Markets → Players names the dataset "Players" (2026-09-14)

**What.** Clicking Players from Markets (or Today, Vault, Watchlist, Saved,
Pursuits) lands on the Players map with the dataset dropdown labeled
**Players**. Old `?mode=buyers` bookmarks still work; they resolve to the
same map.

**Why.** The in-map Players tab already used the companies dataset (Companies
+ Gov Buyers on one map). Sibling pages linked `?mode=buyers`, a value the
dropdown does not offer, so the control went blank.

**SEO.** Federal contractor map / government buyer contacts / SAM.gov
alternative.

**Proof.** `if(mode==='buyers')mode='companies'` in
`src/app/opportunity-map/route.ts` `setMapMode` and `__playersGate`. Sibling
nav hrefs are `?mode=companies`. Tests:
`network-drawer-dispatch.unit.test.ts`,
`players-gate-simulated-auth.unit.test.ts`,
`map-rail-inventory.unit.test.ts`.

## Daily Alert Open Contract D — market first, keywords prefer (2026-09-13)

**What.** The Maps / Today header chip shows the Google photo when we have
one, otherwise the user's name or email initial. A signed-out visitor sees
Log In. A photo that 404s falls back to the initial.

**Why.** Signed-in users on getmindy.ai/ and /opportunity-map were looking at
a purple "?" that read as help. MI sessions are HMAC payload.sig, not JWTs.
The header decoder read the signature slot, sent an empty email to
`/api/app/me`, and painted "?". Identity was sitting in the token the whole
time.

**SEO.** Government contracting software account / SAM.gov alternative login.

**Proof.** `decodeMiTokenEmail` + `profileFromAuthUser` in
`src/lib/mindy/account-avatar.ts`. Live chip on `/` and `/opportunity-map`
after deploy. Unit tests fail if initials return "?" or HMAC email is read
from split(".")[1].

## Daily Alert Open Contract D — market first, keywords prefer (2026-09-13)

**What.** Daily Alert Open SAM now treats NAICS/PSC as the market. Distinctive
keywords prefer inside that set. Generic singles (`repair`, `installation`,
`delivery`) rank only and never expand the query. If those keywords miss, the
email still sends the Open NAICS/PSC set and says so: "No keyword hits in your
market. Showing open opportunities in your NAICS/PSC codes."

**Why.** The old matcher ORed keywords into the market, then silently fell back
to NAICS when the 200-row pull had no keyword hits. Generic words pulled milk,
bread, DLA repair, and UPS rental into a facilities firm's alert. A miss is not
an empty market. Recompetes are a later section, not a substitute for Open.

**SEO.** Daily government contract alerts by NAICS / SAM.gov opportunity email
that matches your market.

**Proof.** Live replay 2026-09-13T13:41Z for `[email removed]`
(NAICS 561210 / 561720 / 561730 / 561790 / 238990). Old OR pull top titles:
cubicle upgrade, UPS rental, shaft/tube/switch assembly, FLIR repair. Contract
D: 30 distinctive hits inside the Open market — janitorial, grounds, facility
management; no milk/bread/DLA. Zero-distinctive probe (`quantum computing` +
`satellite communications`) kept 200 Open NAICS/PSC rows and used the say-so
line; it did not mention recompetes. Tests:
`src/lib/alerts/open-contract-d.unit.test.ts`.

## Daily Alert Coming Back to Market — recompetes as a second section (2026-09-13)

**What.** Daily Alert now has a separate **Coming Back to Market** block under
Open SAM. It lists up to five existing contracts in the user's NAICS market
that expire in 6–18 months (nearer expirations can follow, but do not lead).
Each row shows incumbent, agency, NAICS/PSC, obligated value, and period-of-
performance end. The section says these are not confirmed solicitations.

**Why.** Advanced users said a SAM-only alert is not the whole market.
Recompetes are capture work, not "bid today." They must not replace Open when
keywords miss, and they must not wait for an empty Open list.

**SEO.** Federal contract recompete alerts / contracts coming back to market /
incumbent expiration email.

**Proof.** `queryExpiringContracts` on `recompete_opportunities` (`quality_flag`
IS NULL, 18-month horizon). Keywords are not applied — so "interior" cannot
collapse a construction list to Department of the Interior. Failed or
unknown-count queries omit the section; they never print "0 recompetes."
Tests: `src/lib/alerts/coming-back-to-market.unit.test.ts`. Live six-user
reconstruction in the 2026-09-13 ship report. Open D matcher unchanged.

## Daily Alert Coming Back targeting — relevance over dollars (2026-09-13)

**What.** Coming Back still lists up to five contracts approaching expiration.
It now ranks customer-relevant NAICS first, then the 6–18 month window, then
size-fit, then dollars. DOE/NNSA nuclear M&O vehicles are labeled teaming
unless the profile shows nuclear or laboratory capability. Value is labeled
**Potential value (ceiling)** or **Obligated**, never as the amount that will
be recompeted.

**Why.** A lone 561210 on an IT or default profile was ranking Sandia / CNS /
SRNS as the "best" recompetes for every user who inherited that code. Facilities
firms still see 561210. Software firms do not get nuclear M&O as their top five.

**SEO.** Federal contract recompete alerts sized to your NAICS / teaming vs
prime on expiring contracts.

**Proof.** Live matcher replay 2026-09-13. LWP (user_confirmed facilities,
Small Business) leads with Readiness Management Support $26.3M and R&R
Janitorial $23.3M, not Sandia $43.2B. Radus and Kkurka no longer share that
DOE list. Open D unchanged. Tests in
`src/lib/alerts/coming-back-to-market.unit.test.ts`.

## Daily Alert Coming Back — exact-code relevance (2026-09-13)

**What.** Coming Back now ranks each stored six-digit NAICS on its own:
`primary_confirmed`, `secondary_confirmed`, `inferred`, or `system_default`.
Exact code matches outrank three-digit-family similarity. Profiles that hold
only system defaults still get discovery rows, labeled **Based on your starter
market**, with a link to confirm the market.

**Why.** Treating the majority 541 family as "core" ranked Booz Allen 541611
management consulting as equal to IT codes 541511/541512. Family similarity
is not confirmation. A code is confirmed only when that exact code has
company evidence.

**SEO.** Federal recompete alerts matched to your NAICS codes / confirm your
government contracting market.

**Proof.** Live matcher replay 2026-09-13. Radus
(`[email removed]`, keyword `programming`): Peraton 541511
leads; Booz Allen 541611 $211.8M is fifth and `inferred`. Kkurka
(`[email removed]`) is `system_default` on every code — starter-market label.
541611 still wins when the profile has management-consulting evidence. Open D
7/7. Tests: `src/lib/alerts/coming-back-to-market.unit.test.ts`.

## Daily Alert Coming Back — Census-direct evidence (2026-09-13)

**What.** Coming Back maps a capability phrase to one Census 2022 six-digit
code. Keyword matches are `evidence_supported`, not confirmation.
`primary_confirmed` / `secondary_confirmed` are persisted user choices on
`aggregated_profile.naics_priorities`. Settings and onboarding let a user mark
each stored code primary, secondary, or remove it. Starter-market emails link
to `/app?panel=settings`.

**Why.** “Carpentry” had been attached to 238990 All Other Specialty Trade,
and “architectural” to 541330 Engineering Services. Those titles are 238350
Finish Carpentry and 541310 Architectural Services. Adjacent meaning is not
evidence.

**SEO.** Confirm your NAICS codes / federal recompete alerts by exact industry
code.

**Proof.** Live matcher replay 2026-09-13. LWP 238990 is `inferred` (carpentry
does not explain it). Tryon 541330 is Engineering Services from “engineering”,
not architecture. Radus programming supports 541511 only; 541512 stays
`inferred`. Open D 7/7. Tests:
`src/lib/alerts/coming-back-to-market.unit.test.ts`.

## Daily Alert Coming Back — suggested codes to review (2026-09-13)

**What.** Confirm-your-market Settings now lists Suggested codes to review
when capability text maps directly to a Census six-digit that is not stored.
Add is optional. Coming Back still queries stored codes only.

**Why.** LWP mentions carpentry but had no 238350 Finish Carpentry
Contractors. Tryon mentions architecture but had no 541310 Architectural
Services. Those gaps were invisible, so users could not confirm the right
market.

**SEO.** Confirm missing NAICS codes from your capability statement.

**Proof.** Reconstruction fixtures: LWP carpentry → 238350 shown, not added.
Tryon architectural → 541310 shown, not added. Tests:
`src/lib/alerts/coming-back-to-market.unit.test.ts`.

## Daily Alert shared mode contract (2026-09-13)

**What.** Every daily-alert user has an `alert_mode` on
`aggregated_profile`: `market_discovery` or `focused`. Legacy rows with no
value stay on Market Discovery. Focused requires at least one distinctive
keyword. New users who configure distinctive keywords start on Focused.
Existing users do not flip when they edit keywords. Invalid NAICS/PSC codes
are rejected on save (400) and shown in Confirm your market — they are never
silently deleted. Coming Back stays a separate section and never fills an
omitted Open list.

**Why.** Keywords were documented as required filters while Market Discovery
still sent the NAICS/PSC Open market. Focused is the opt-in that omits Open
when distinctive keywords miss. One shared matcher. No customer-specific
branches.

**SEO.** Federal opportunity alerts by market discovery vs focused keywords.

**Proof.** Alert-enabled targeting population: 721 distinctive / 28
generic-only / 7 sanitize-emptied / 945 no-keyword-with-NAICS. Focused
eligible 721; would-send Open 439; would-omit 282. Tests:
`src/lib/alerts/alert-mode.unit.test.ts`.

## Shared Census NAICS write guard (2026-09-13)

**What.** Every profile NAICS write uses the Census 2022 table. A newly typed
unknown code cannot be added. Manage preferences and Settings show
`618210 — Invalid NAICS code` with a direct Remove. Remaining unsaved
edits stay. Legacy invalids stay on the row until the customer removes
them. Open and Coming Back expand only known codes. PSC/FSC writes accept
the official 4-character shape, including product classes `6520`, `8405`,
and `8905`. `AQ93` stays stored. `user_confirmed` is list-level only.

**Why.** A stored typo such as `618210` was still expanded into daily-alert
matching. Hard-400 on the whole list also blocked keyword saves. The
smaller PSC spend table is not the product catalog.

**SEO.** Valid NAICS codes for federal contract alerts / Census 2022 NAICS
validation.

**Proof.** Fixture reconstruction (no profile write): Jonathan's list still
stores `618210` and `518210`. Matching drops `618210` and keeps `611420`,
`611430`, `611710`. No `518210` suggestion. Tests:
`src/lib/codes/validate-market-codes.unit.test.ts`,
`src/lib/codes/naics-write-paths.unit.test.ts`,
`src/lib/alerts/coming-back-to-market.unit.test.ts`.

## Paid checkout writes the briefing send-path (2026-09-13)

**What.** A Mindy Ai checkout now writes `customer_classifications.briefings_access`
on Path A (`/api/stripe-webhook`), the same gate daily/weekly AI briefings
actually read. App-tier Pro/Team credit grants (`app_tier_pro` /
`app_tier_team`) count as paid standing for proprietary MCP tools. An
unsubscribe stays paused when the customer later saves targeting. Paid
briefings use the same Open + saved-industry matcher as daily alerts, and
weekly calendars drop invented past years.

**Why.** Checkout granted KV + `access_briefings` while the send cron keyed
on classification — a $149 subscriber could wait a day-plus for an admin
bulk grant. Saving NAICS after Unsubscribe turned daily mail back on.
Weekly templates invented 2023 calendar dates. None of that is the product
a paying contractor bought.

**SEO.** Mindy Pro briefing access after Stripe checkout / unsubscribe
preferences that stay paused.

**Proof.** No-send reconstruction for the verified Gmail case: current Open
daily + paid briefing both land on in-market NAICS `541512`; the weekly
template is an exact hash match and 6/6 calendar dates are dropped as
invented. Population at reconstruction: 18 `access_briefings` rows without
an entitled classification; 4 app-tier ledger emails missing the old paid
reasons; 50 Mindy Ai purchases with null `stripe_session_id`. Tests:
`src/lib/billing/grant-briefing-classification.unit.test.ts`,
`src/lib/alerts/paused-delivery.unit.test.ts`,
`src/lib/mcp/extraction-guard.unit.test.ts`,
`src/lib/briefings/calendar-sanitize.unit.test.ts`. No customer writes,
refunds, identity merges, or credit adjustments.

## Weekly calendar dates are source records, not LLM years (2026-09-13)

**What.** Weekly Deep Dive calendar entries now require a source identifier
and a verified ISO date from the contract/award record. Cached templates
without those fields are omitted at send. A keyword cannot pull an
opportunity from outside the customer's saved NAICS market. Short acronyms
such as PAM stay searchable only when the rest of the keyword list supplies
the identity/security context.

**Why.** A year-window sanitizer still accepted invented current-year dates
and unparseable rows. Distinctive keyword hits were a route around the
saved market via inferred PSC expansion.

**SEO.** Federal weekly briefing calendar grounded in USASpending dates /
NAICS market boundary for opportunity alerts.

**Proof.** Tests: `src/lib/briefings/calendar-sanitize.unit.test.ts`,
`src/lib/alerts/open-contract-d.unit.test.ts`,
`src/lib/market/keyword-sanitize.unit.test.ts`. Classification gaps are
reconciled read-only in
`scripts/reconcile-briefing-classification-gaps.ts` — not auto-applied.

## Weekly opportunities are source records, not LLM titles (2026-09-13)

**What.** Weekly Deep Dive opportunities now require a source ID, the
award's actual title, a current status from the verified period of
performance, and a market-match reason inside the saved NAICS market.
Generate-time builds that list from USASpending records and only overlays
LLM analysis onto a matching source ID. Send-time drops cached rows that
lack those four fields, so a stale template cannot bypass the gate. An
empty calendar is kept empty when no verified event dates exist.

**Why.** Removing invented calendar years fixed dates, not the ten cached
opportunity names. Those titles were still LLM copy with no source and no
industry reason.

**SEO.** Weekly federal briefing opportunities grounded in USASpending
awards / NAICS market-match for recompete intel.

**Proof.** No-send reconstruction for Adam Sokolowski's exact hash
`d77a03ddeebddd9e8e950706b07feb31` (week of 2026-09-14): 8 current
USASpending awards, each with source ID, actual title, current status,
and NAICS market-match; calendar has 6 verified future dates and no
invented years. Cached LLM titles (ITSSC / GOES-R / CPT) are gone.
All 12 send-week templates regenerated the same way (0 ungrounded).
Tests: `src/lib/briefings/opportunity-sanitize.unit.test.ts`,
`src/lib/briefings/weekly-contracts.unit.test.ts`. Reconstruct:
`scripts/regenerate-weekly-templates.ts`. Stripe entitlement
(read-only): `scripts/verify-stripe-entitlement.ts`.

## MarketScope is an executable retrieval contract (2026-09-13)

**What.** Ralph Phase 1 market-research reports now treat MarketScope as a
retrieval contract, not descriptive metadata. Every evidence-producing
section emits a machine-readable manifest of requested vs consumed vs
unsupported dimensions, plus whether the evidence is in-scope, contextual,
expanded, or unresolved. Empty strict-scope history stays empty/unknown.
Office DoDAACs (e.g. FA4610) are queried as `awarding_office_code` in the
awards warehouse. USASpending `search_past_contracts` is recorded as
unable to filter awarding office — not emulated with keyword matching.
Installation-context awards bought by another agency are classified, not
discarded. Statewide NAICS supplier samples are labeled as state capacity,
not as that office's supplier market.

**Why.** The second Vandenberg run stored DAF / USSF / 30 CONS / FA4610
and then silently dropped the agency on an empty history retry, never
queried the office, and treated California 236220 suppliers as the
Vandenberg/30 CONS market.

**SEO.** Contracting-office market research / DoDAAC award history /
FAR market-research report grounded in USASpending awarding-office codes.

**Proof.** Live Vandenberg re-run: BQ `awarding_office_code=FA4610` +
NAICS 236220 + PSC Z2JZ + CA returned 25 in-scope 30 CONS awards including
FA461022F0114; W912PL26CA005 kept as installation-context (USACE), not
buyer history; expansions `[]`; Rule-of-Two remains undetermined on
California 236220 capacity evidence. Blind NAVSEA N00024 / 336611 / VA
populated office history without widening. Blind DLA SPE4A1 / 111110 / WY
returned strict empty (0) with no silent drop. Tests:
`src/lib/mrr/market-scope.unit.test.ts`.

## Maps account chip + Players nav stay signed-in (2026-09-14)

**What.** A signed-in contractor on getmindy.ai `/` and `/opportunity-map`
sees their Google/Microsoft photo or their initials — never a purple
question mark. Markets → Players opens the Players map with the dropdown
labeled Players.

**Why.** HMAC sessions were decoded as JWTs, so the header asked `/api/app/me`
with an empty email and painted `?`. Sibling chrome linked `?mode=buyers`,
which is not an option in the dataset pill, so Players rendered blank. A
later production deploy can overwrite the HTML even when a branch's unit
tests still pass.

**SEO.** Signed-in federal market map account / government buyers and
contractors on the Opportunity Map.

**Proof.** `npm run verify:maps-account` (source). `--live` is the currently
serving host — before merge that can be the previous good build. After
production is Ready, `--live --expect-sha <release>` requires the served
`maps-account-build` stamp to match. Missing HMAC secrets report NOT
TESTED; a configured secret that gets HTTP 401 fails. The script does not
Google-login or paint the chip. Browser acceptance: signed-in photo or
initials on `/` and `/opportunity-map`; Markets → Players shows Players.

## Ralph demo: one question to a contracting-officer decision (2026-09-14)

**What.** `/app/market-research` now starts from one plain-language question
("What market are you researching?"). Primary CTA is "Research this market."
Header value: "Turn a requirement into defensible market research." Safety is a
compact Public-data research banner (Learn more expands detail). Fixture chips
are removed from Ask; placeholder is a non-clickable Fort Belvoir example.
Advanced / Edit research scope is **not** on Ask — after interpretation,
Confirm offers Edit question, Edit scope, and View technical scope. Ralph
resolves buyer, service, installation, contracting office, and requirement,
then shows "Here's the market I'll research" before "Run research." Progress
uses five human stages. The result leads with found / supports / does not
support / recommended next action, in four presentation states (SUPPORTED,
MORE RESEARCH NEEDED, CONFLICTING EVIDENCE, DATA UNAVAILABLE) — not a yes/no.
Buyer history, installation context, and broader market capacity stay in
separate cards. Manifests and coverage ratios stay under Evidence & methodology.
Raw `sample_coverage` is scrubbed from Decision copy.

**Why.** A contracting officer should not have to type NAICS, PSC, or a
DoDAAC to get a defensible Phase 1 market-research decision. Internal
diagnostics (`sample_coverage`, family keys, manifests) belong under
Evidence & methodology. Ask must feel like a buyer product, not a test harness.

**SEO.** FAR market research report / Rule of Two evidence / contracting
office award history from a plain-language market question.

**Proof.** Interpreter fixtures (tests, not UI chips): Vandenberg SABER →
FA4610 / 30 CONS; NAVSEA HQ → N00024; DLA Aviation clarifies office then
SPE4A1 + Wyoming + NAICS 111110. Decision renderer keeps undetermined as
MORE RESEARCH NEEDED or DATA UNAVAILABLE. Ask polish: no fixture chips, no
Advanced on Ask, compact public-data banner, Confirm-only Edit scope /
View technical scope. Tests: `interpret-market.unit.test.ts`,
`decision-brief.unit.test.ts`, `ralph-audit-artifacts.unit.test.ts`.


## Forecast subagency identity — 15 structured children (2026-09-14)

**What.** Forecast agency filters now resolve **child / subagency** identities
(USCG, CBP, FEMA, TSA, USSS, CMS, NIH, Fish & Wildlife, NPS, Forest Service,
FAS, PBS, NAVFAC, NAVAIR, NAVSEA) through the same shared resolver used by
Maps, MCP, `/api/forecasts`, and saved-search alerts. An alias resolves the
identity; a **structured anchor** selects rows (`bureau` path/exact value, or
Navy DoDAAC set). Children are always scoped to their parent `source_agency`
first — they never inherit the parent corpus.

**Why.** Before this, NAVFAC/NAVAIR/NAVSEA each returned all 8,881 Navy rows
(21,961 false-positive returns), while the 12 civilian children returned 0
despite 3,004 attributable rows. Parent-generic rows (8,380) stay parent-only
on purpose. NPS ships its thin true set (14). NAVSUP is not shipped (no
DoDAAC anchor).

**SEO.** Coast Guard forecast / NAVFAC forecast / NIH procurement forecast /
Fish and Wildlife Service forecast — child-level, not parent dump.

**Proof.** Live `npm run verify:forecast-agency`: all 15 children match audited
counts (USCG 702 … NAVFAC 2,278 … NPS 14); sibling overlap 0; department
identity unregressed (35,751/35,751 reachable). Unit: agency-identity +
agency-identity-children + forecast-agency-filter parity.

## MCP schedule discovery — natural language watches (2026-09-14)

**What.** Claude Desktop / MCP connectors now discover market watches from everyday
language — "schedule this," "run this search every week," "monitor this market,"
"keep me updated," "email me new opportunities," "create a watch" — without requiring
the word "alerts." Shared connector `instructions` plus an updated
`schedule_market_search` title/description. Unsupported filters are rejected instead
of silently broadening the watch. Cadence is daily/weekly/paused only; exact clock
times are explained before save.

**Why.** Customers talk about monitoring markets and getting emailed new opportunities.
Gatekeeping discovery behind "alerts" made scheduling look unavailable even when the
tool was listed.

**SEO.** schedule SAM search / monitor federal market / watch government opportunities
MCP / email new solicitations.

**Proof.** Unit: `schedule-discovery.unit.test.ts` (all six phrases in tool description;
instructions route to `schedule_market_search`; inspect-tools-first). Filter reject:
`validate-filters.unit.test.ts` (unknown keys + strategy strands). Live: catalog
description + MCP initialize `instructions` after deploy.

---

## Sponsored accounts — sponsor-funded recurring access (2026-09-15)

**What.** An organization can sponsor a contractor's Mindy access: the sponsor
funds a recurring monthly credit allowance, the sponsored user keeps their own
login, history, and data. The sponsorship is a first-class record — allowance,
sponsor, start and expiry — not a name on an internal list. It ends on its own
date without anyone remembering to switch it off.

**Why.** Sponsorship is how SBDCs, PTACs, primes, and funders already support
small contractors, and previously we could only express it as a manual credit
grant that someone had to repeat by hand each month. When that was forgotten the
account hit a wall silently — which is exactly what happened before this shipped:
an account sat blocked for four days generating 59 rejected calls that nobody
saw. The allowance now renews monthly on its own, and exhaustion is detected
rather than discovered.

**Honest scope.** This is account infrastructure, not a purchasable plan —
there is no self-serve "sponsor someone" checkout (that would need a sponsor-side
billing relationship we do not have). Sponsorships are provisioned internally
today. Alerting is detection-and-reporting; outbound notification is deliberately
off pending review. Retry/rate-limit protection is a separate release (coming).

**SEO.** Sponsored government contracting software / SBDC contractor tools /
sponsor a small business GovCon subscription.

**Proof.** First entitlement live 2026-09-15: Encore Funding → 8,000 credits/mo,
expires 2027-03-15, enforced by `sponsor_active_entitlements`. Grant atomicity
verified against live Postgres — 20 concurrent grants on one key produced exactly
1 applied grant and 1 ledger row (balance 8,000, not 160,000); a 25,000 balance
against an 8,000 ceiling granted 0 and was never reduced. Detection independently
surfaced the real 38-rejection exhaustion event. 5,060 unit tests pass.

---

## DB health alerts report measured latency — not an unmeasured cause (2026-09-15)

**What.** When the hourly `db-health-watch` probe crosses the warning threshold,
Slack now says **Mindy data API latency elevated** and lists the measured fields:
first PostgREST/reachability ms, subsequent check ms, connections current/max,
active connections, longest query, and whether the DB is reachable. It does not
blame ingest/backfill, memory pressure, or tell you to right-size the database.
A true failed/critical reachability probe still alerts as **Mindy DB DOWN**.

**Why.** A 2026-09-15 healthy→degraded flip was 3,970ms on the first PostgREST
request while same-cycle DB checks were 137–144ms and connections were 31/160.
The old alert copy diagnosed "heavy ingest/backfill" from a static template —
that cause was never measured. Ops alerts must not invent a root cause.

**SEO.** (Internal reliability — not a customer-facing surface.)

**Proof.** `src/lib/ops/db-health-alert.ts` + `db-health-alert.unit.test.ts`
(banned phrases fail the build). Every run persists
`reachability_ms | alert_count_ms | pg_stats_ms | overall_ms` to KV
`dbhealth:probeSamples` so future P50/P90 use real probe timings, not
`cron_job_runs.duration_ms` as a proxy.

---

## find_opportunities — Unified Opportunity Map FIND (MCP)

**What:** One MCP tool answers "find opportunities in my market" across three horizons the Opportunity Map already shows: Open now (live SAM), Coming back (recompetes), Coming soon (forecasts). Customers do not need to know SAM / recompete / forecast vocabulary.

**Why:** Host agents previously defaulted to SAM-only search (~10.6K actionable notices). The Map's actionable discovery surface spans Open + Coming back + Coming soon (~16.5× raw rows under measured definitions). FIND composes those horizons with independent envelopes so an empty Open result is not a market-wide zero.

**SEO / proof:** Grounded per-horizon counts from `sam_opportunities`, `recompete_opportunities`, `agency_forecasts`. Cross-class unique procurements are not claimed. Credits: 10 per compose (not 5×3). Watch coverage disclosed as Open + Coming soon until recompete alerts ship.

**As of:** 2026-09-15

---

## get_current_acquisition_intelligence — Current Acquisition Intelligence v0 (2026-09-15)

**What.** MCP journey slot after FIND: one composed package answers what **changed** about how a buyer is buying for a capability scope, what Mindy sees **now**, supported implications, and do-differently actions — each tied to cited live rows (recompete_changes, SAM opps, recompetes, forecasts, events). Pathway claims require explicit record evidence; CSO/OT/consortium/rapid/PAE gaps are named, not invented.

**Why.** Customers need "what should I do differently because of what changed" — not pain-point prose, not set-aside-first qualification, not playbook SOCOM claims.

**SEO / proof.** Unit: `current-acquisition-intelligence.unit.test.ts` (killer rule, pathway classifiers, no set-aside _next). Host probes: `scripts/probe-cai-v0.mjs` (SOCOM cyber, VA IT, USACE construction). Credits: 8. Journey: FIND → CURRENT INTELLIGENCE → PATHWAY.

---

## CAI language guardrails — unavailable ≠ zero; pathways ≠ future certainty (2026-09-15)

**What.** Host/CAI packaging never describes a failed/unavailable horizon as zero demand; `SUPPORTED_IMPLICATION` / `DO_DIFFERENTLY` stay hedged; absolute transitions (“competition already happened,” “binding constraint is,” “whatever replaces X is where the money goes next”) are banned unless citations establish them. Observed pathways (incl. CSO) remain pathway-first record evidence with explicit “not future certainty” wording.

**Why.** Host over-claim turned historical vehicle/CSO language into acquisition strategy certainty and invented do-differently when the package was empty.

**SEO / proof.** Unit: absolute-claim scrub + CSO disclaimer; `MCP_CONNECTOR_INSTRUCTIONS` CAI block; host re-run `scripts/host-cai-socom-routing.mts` (SOCOM cyber).

---

## CAI v0 frozen — PATHWAY/TALENT is the next gate (2026-09-15)

**What.** Current Acquisition Intelligence v0 marked complete. Production journey: FIND → UNDERSTAND → CURRENT INTELLIGENCE. Next layer is PATHWAY/TALENT (Morehouse: doors first, then verifiable talent proof) — inventory existing company evidence vs CAI doors before any new tool.

**Why.** Empty unearned `do_differently` is a feature; polishing CAI further would recreate generic synthesis. The product gate is matchability without set-aside-first.

**SEO / proof.** Freeze: `docs/PRD-current-acquisition-intelligence-v0.md` §14 · Gate: `docs/PRD-pathway-talent-gate.md` · CLAUDE in-flight. **Prod acceptance:** `market-assassin` → getmindy.ai (61 tools, CAI 8cr + guardrail catalog language). Accidental `cai-language-guardrails` Vercel project deploy is **not** acceptance evidence.

---

## match_company_to_pathways — PATHWAY FIT v0 (2026-09-15)

**What.** After CAI, match a company’s stranger-verifiable public record (UEI awards + SAM certs) to buyer-side acquisition doors. Determinations SUPPORTED_FIT / POSSIBLE_FIT / NOT_ESTABLISHED / NOT_APPLICABLE with two-sided evidence, `proof_to_lead_with`, `proof_missing`, transparent `pf_rank_v1`, and one `_next` missing-proof question. `no_proven_door` is success.

**Why.** Customers ask which doors they can walk through — without inventing Talent, vehicle portfolios, or set-aside-first strategy.

**SEO / proof.** Contract: `docs/PRD-pathway-fit-v0.md`. Unit: `pathway-fit.unit.test.ts` + `pathway-fit-load.unit.test.ts` (#1548 name→UEI unique/ambiguous/none; no second resolver). Live probes: `scripts/probe-pathway-fit-live.mts`. Credits: 8. Catalog 62. **Branch `feat/pathway-fit-v0` — stop before merge.**


## understand_customer — UNDERSTAND after FIND (2026-09-15)

**What:** After a specific Opportunity Map FIND hit, Mindy can show what this customer cares about
and what to say — a three-part grounded package: the opportunity says, broader agency research
shows, and what that suggests you emphasize. One MCP tool (`understand_customer`, 5 credits).

**Why:** FIND alone surfaces work; the next customer question is always “so what do I say to this
buyer?” Host agents already offer that step via `_next`; this fulfills it without inventing a pitch.

**SEO / discoverability:** “what does this agency care about”, “how to talk to [agency] about [RFP]”,
GovCon capture messaging grounded in the notice + curated agency intel.

**Proof:** Live notice_id + agency → sections grounded from `sam_opportunities` +
`getUnifiedAgencyIntelligence`; emphasize bullets are token-overlap only (empty when no overlap).
FIND specific `_next.tool === understand_customer`. Catalog 60. Capability/Response/Meeting brief
outputs intentionally deferred.

---

## MCP commercial refusal contract — insufficient credits ≠ server failure (2026-09-15)

**What.** When an MCP tool is refused for insufficient credits, Mindy now returns a structured `INSUFFICIENT_CREDITS` payload (required / available / shortfall, `retryable: false`, continue URL) as a normal tool result — not an MCP `isError`. Customer copy leads with exact numbers: "You need 50 credits… You currently have 45."

**Why.** A real user hit `capability_market_match` with 45 credits (tool costs 50). Claude showed "Failed" and said "Mindy's server isn't responding — let me retry once" because the transport marked commercial refusals as `isError: true`. That is a commercial gate, not a timeout. The attempt remains on `/mcp/continue`.

**SEO / proof.** Incident call `88c978d4-…` / paywall `59cb41f1-…`: balance 45, required 50, status `rejected_no_credits`, zero debit. Regression: `commercial-refusal.unit.test.ts` (45 vs 50 → no `runMcpTool`, structured contract, no isError).


---

## Capability-to-Market Match — deadline-aware coverage (P1 reliability)

**What.** `capability_market_match` runs under a ~55s soft budget (under the 60s
MCP `maxDuration`; measured cold coverage for the selected lead phrase ≈38s plus
~4s keyword derivation). USASpending fetches inside `keywordCoverage` carry
AbortSignal. Optional enrichment (competitors / forecasts / recompetes / vocabulary)
is deadline-bounded at the caller so a hung downstream call cannot hold the tool
to a Vercel 504. Coverage timeout → honest degraded miss (not "$0 market").
Enrichment omitted for time → `sections_omitted` metadata; core market stays
grounded and billable at full price.

**Why.** Coverage fan-out — and then hung enrichment — could burn the full 60s MCP
platform limit. Timed-out ≠ "no federal market." Skipping enrichment ≠ a discount.
A 22s wall was below real coverage latency and made the happy path impossible.

**Proof.** Unit tests: hanging coverage / hanging competitors / hanging forecasts
all return inside budget; metered tests lock DEFECT-7 uncharged vs full 50-credit
success when grounded + sections_omitted. Preview: hung paths return ≤budget with
no 504; representative drones capability completes grounded under 55s.



---

## Living GAO → customer surfaces (Institute / SI Phase II)

**What.** The living GAO RSS pipeline (`institute_sources` → `agency_pain_points_db`) is now registered in the control plane as `data_source_instances.institute_gao` under dataset `strategic_intelligence`, with first-class five-clock semantics. Customer surfaces (TMR, MCP `get_agency_intel`, `/api/pain-points`, agency hierarchy search, unified agency intel) read through ONE shared sourced-intelligence path: living cited GAO claims first, legacy JSON second and labeled `LEGACY_MANUAL` — never merged into an indistinguishable string list. GovInfo GAOREPORTS writer is quarantined; AI `build-pain-points` outputs are tagged `MINDY_INTERPRETATION`.

**Why.** The living pipeline was healthy and current but customer-invisible; the 3,043-row JSON corpus was customer-facing but mostly unsourced. Promoting GAO end-to-end makes citations the default without deleting legacy coverage.

**Proof.** Unit tests: gao-instance clocks, document-agency no-force-map, sourced-pain-points provenance, GovInfo quarantine. Cron stamps `data_source_instances`; held population from `institute_sources` only (not GovInfo / JSON).

---

## PATHWAY FIT honest miss is a complete answer (no research menu)

**What.** When Mindy cannot prove an acquisition door (`no_proven_door`), that finding is the product: no door I can prove yet, what can be verified, what proof is missing, and what would change the answer. At most one evidence-changing question. No opportunity-search / awards / company-history menu, no FIND restart, no manufactured pathway.

**Why.** An honest miss is intelligence. Offering a three-option research menu after “I cannot establish a door” treats emptiness as failure and manufactures a next step the evidence does not support.

**SEO.** Pathway fit, acquisition door, no proven door, GovCon company-to-buyer match.

**Proof.** Host rules + MCP connector instructions treat `no_proven_door === true` as a complete successful result. `_next` on an honest miss is empty or one vehicle/demo question — never a questionnaire. Red-team 1–7 in `pathway-fit.unit.test.ts`; connector copy in `schedule-discovery.unit.test.ts`.

---

## Potato v1 journey — FIND through WATCH, no new engines

**What.** After PATHWAY FIT, Mindy finishes the customer conversation: verified proof + one missing-proof question (Talent thin), then capability-statement / response / meeting language from that evidence (Position), one concrete next action (Act), then “want me to watch this?” with Open-now + Coming-soon coverage only (Monitor). Naive users do not need SAM/NAICS/CSO vocabulary to advance.

**Why.** The architecture was already there. Leaving the host at “here are doors” stranded customers before language, action, and watch.

**SEO.** GovCon capability statement, opportunity response, customer meeting prep, SAM.gov watch.

**Proof.** Connector Potato v1 journey copy; FIND `_next` continues UNDERSTAND when an open hit exists; UNDERSTAND `_next` is Current Intelligence; PATHWAY FIT talent sections; `composeActFromPathwayFit` honest-miss stop vs one grounded action. Talent/Position/Act/Monitor host rules are on MCP initialize instructions (not journey copy only). Naive SOCOM host: FIND → UNDERSTAND → CAI → PATHWAY FIT CSO/OT POSSIBLE → owner-asserted labeled → capability statement → one action → watch asked, `schedule_market_search` not called. Catalog 62.

---

## Potato P2 — value before qualification

**What.** Broad “I sell X and want to sell to Y / help me” now gets a first market read before intake. Mindy calls `find_opportunities` once with the user’s words, presents Open now / Coming back / Coming soon (unavailable is not zero), names one evidence-supported starting point, then asks one plain-English refine. Company, clearance, certifications, and deliverable choice wait until they change the next decision.

**Why.** A production naive SOCOM turn spent ~4 minutes on four qualification questions and three FIND calls (30 credits) before showing the market. The host still produced a useful artifact after the user skipped every question — proof those questions were not prerequisites for first value.

**SEO.** GovCon first market read, sell to SOCOM, Army construction opportunities, VA IT services, time to first value.

**Proof.** Connector `P2_FIRST_TURN_INSTRUCTIONS` leads MCP initialize. FIND results carry `presentation.host_rules` (same local-contract pattern as Current Intelligence / Pathway Fit). Naive host A/B/C: exactly 1 FIND, 10 credits, Open/Coming back/Coming soon presented, one refine, no company/clearance/deliverable before value. Ledger `eric@govcongiants.com` 2026-09-17 22:51–22:52 UTC: three `find_opportunities` success rows, `credits_charged=10` each (one per prompt). v1 horizon honesty and confirmation-gated UNDERSTAND unchanged.

---

## Potato P3 — market understanding (customer language in)

**What.** `find_opportunities` now interprets “I sell cybersecurity to SOCOM” as a government market without asking the customer for NAICS, PSC, or legal agency names. Buyer aliases (SOCOM / USSOCOM / U.S. Special Operations Command) are spelling, not a wider department. When cyber classification is thin, Coming back can return this buyer’s IT-coded contracts as **related-market candidates** — never as confirmed cybersecurity demand. Missing forecast publishers are coverage-not-established, not a measured zero.

**Why.** P2 sequenced first value correctly, then returned 0/0/0 because FIND looked for the literal word “cybersecurity” on the parent awarding-agency column. USSOCOM cyber-relevant work is stored as “U.S. Special Operations Command” on the sub-agency column and billed under IT NAICS, not the word cybersecurity.

**SEO.** sell to SOCOM, USSOCOM cybersecurity contracts, federal IT recompetes, GovCon market language.

**Proof.** Interpretation contract on the FIND payload (`market_interpretation`, `evidence_class` DIRECT_MATCH vs RELATED_MARKET_CANDIDATE). Customer-facing `summary.coming_back` carries `direct_match` and `related_market_candidate` separately; `comingBackHostClaim` and `summary.headline` refuse a mixed “39 cybersecurity recompetes” sentence for 8+31. Unit tests: SOCOM / USSOCOM / U.S. Special Operations Command share one canonical without DoD; generic 541511/541512/541519 is RELATED not cyber; physical security and bare “security” do not enter the related-IT family; 160th SOAR is not a SIEM/SOAR signal; SOCOM forecast identity is coverage `'none'`; `creditsFor('find_opportunities') === 10`. Live 2026-09-17: `cybersecurity`+`SOCOM` → Open empty 0 · Coming back 39 (8 direct · 31 related-market) · Coming soon unavailable (`coverage_unestablished`). Named PIIDs: H9241524F0002 DIRECT (DJ01 + “Cybersecurity Support Services”); H9223922F0028 / H9241524F0028 / H9241522F0062 RELATED (IT NAICS, no cyber claim). P2 one-FIND sequencing unchanged. Blind-market table in the P3 stop report.

---

## Daily Alert Coming Back rank — market, then distinctive, then lead window, then value (2026-09-17)

**What.** Daily Alert keeps two sections. **Open Now** is respondable SAM. **Coming Back to Market** is expiring contracts worth positioning for — never implied as currently soliciting. Rank inside Coming Back is locked: stored NAICS/PSC market → distinctive-keyword preference inside that market → 6–18 months remaining, then 3–6, then >18 if needed to fill the cap → value. Under 3 months is excluded. Distinctive misses keep the NAICS/PSC set; generic singles never expand it. Existing $250M+ / nuclear M&O teaming stays; keyword-hit count, capture-band, and soonest-PoP are not primary sorts.

**Why.** A ranking replay on five real profiles showed the useful list is the user's market, preferred by distinctive description/PSC hits, then the capture window, then dollars. Hit-count and soonest-PoP put the wrong incumbents first. Mixing Open and Recompete into one list would make a contract that is still running look bid-today.

**SEO.** Federal recompete alerts, contracts coming back to market, SAM.gov daily alerts vs expiring contracts, 6–18 month capture window.

**Proof.** Live render 2026-09-17 (`scripts/render-coming-back-alert-examples.ts`) for five replay users — each HTML has both headings, Coming Back copy “not confirmed solicitations / prepare capture, not to bid today”, and no mixed Open/Recompete ids: [email removed] Open Now janitorial SAM + Coming Back Goodwill CDC $38.8M / ServiceSource FBI $33.0M (561720, lead_6_18); [email removed] Open Now + Coming Back Saliense $24.7M (541512); [email removed] roofing distinctive miss retains 238160/236220 (RQ-WM Jordan JV $239.7M, under the existing $250M teaming line); [email removed] Arrow Arc $32.1M (541910); [email removed] generic “construction” does not expand the stored 236220 market. Units: `coming-back-to-market.unit.test.ts` (window order, omit <3 months, miss keeps market, generic does not expand, hit-count not primary), `alert-mode.unit.test.ts` (Coming Back HTML has no “currently soliciting” / “Open Now”), `population-contract.unit.test.ts` (`OPEN_NOW_HEADING`). MINDY-006/007 overlay + preserve-enrichment restored onto this branch so the deploy does not revert them.

---

## Potato P4 — Open FIND ranks market relevance before deadline (2026-09-17)

**What.** Open now on `find_opportunities` over-fetches one `sam_opportunities` pool (cap 500), then ranks **DIRECT_MATCH → RELATED_MARKET_CANDIDATE → WEAK_NON_MARKET**, and only then sorts `response_deadline` inside each tier. Deadline is no longer the first sort. Relevance evidence is NAICS **or** PSC **or** word-boundary/phrase market text — not a 2-character substring such as “it” inside *solicitation* / *with* / *city*.

**Why.** “I sell IT services and want to work with the VA” was ranking ceiling lifts and carpet cleaning first because stop-word stripping left token `it`, Open matched `%it%` across title/description/SOW, every survivor scored equal, and `response_deadline ASC` plus a visible limit of 5 hid the real IT work. Measured before: P@5 = 0.00, P@10 = 0.00, P@25 = 0.12. Actual IT notices (Enterprise QA Software, DistillerSR, C&P Help Desk) sat lower in the same result set.

**SEO.** VA IT services opportunities, SAM.gov opportunity ranking, sell IT to Veterans Affairs, federal help desk RFP, relevance before urgency.

**Proof.** Live 2026-09-17, same FIND compose, 10 credits, one call. VA + IT services: P@5 **0.00 → 1.00**, P@10 **0.00 → 1.00**, P@25 **0.12 → 0.76**. Rank 1 = Enterprise QA Software (541519/DA10); rank 6 = DistillerSR (513210/DA10 — PSC evidence, not NAICS-only); rank 17 = C&P Help Desk Tier 2 (541512/DA01, recovered because cap 500 covers the 357-row union; 100/200 truncated it). Construction + Army control stayed P@5/P@10/P@25 = 1.00 with deadline still ordering inside DIRECT. SOCOM + cybersecurity Open stayed honestly empty; Coming back 8 DIRECT / 31 RELATED; Coming soon unavailable, not zero. Cap 500 is the smallest of {100, 200, 500} that kept later-deadline DIRECT in the pool. Units: `open-relevance.unit.test.ts`. **Not a P4 win:** DLA janitorial 561210 Installation Support is existing Facilities taxonomy debt; ML + Air Force token/AFFAIRS buyer-needle debt is unchanged.

P2 one-FIND / first-value / one-refine and P3 buyer-normalization / DIRECT vs RELATED are unchanged.

---

## Solicitation Family v1 — confirmed identity, not a lifecycle super-entity (2026-09-18)

**What.** A known SAM solicitation becomes one family: confirmed aliases (SAM
solicitation number + official customer RFP token), version membership, and a
current-notice pointer. A pursuit keeps the notice the user actually worked
from. Family-aware monitoring can say "a newer amendment posted" without
rewriting that worked-from id. Documents stay on the version that carried them.

**Why.** Known-ID truth (#1557) already picks the latest stored version for a
solicitation number. Users still attach work to an older UUID. Without a family,
Mindy either lies ("you worked from Amd 0003") or goes silent when a sibling
amendment posts. Family v1 is the persistence seam. It is not FIND, not PAE,
and not a forecast/award/recompete merge.

**SEO.** Track SAM.gov amendments / current solicitation version / RFP
N0017426R1003 / Indian Head MASA.

**Proof.** MASA gold: customer RFP `N0017426R1003` and SAM token
`N0017425RFPREQIHDMDept0002` are one family (`sol:N0017425RFPREQIHDMDEPT0002`).
Current notice `f1aa309fa39040a4929d90a7d88fd091`, Amendment 0003, deadline
2026-08-27, status archived. Explicit Original UUID
`ce85c48dc296497eb902a0a73ac45680` remains that historical record. Unit:
`solicitation-family.unit.test.ts` tests 1–20. Production known-ID proof is
#1557 (`741ec0d3`) on getmindy.ai. Family v1 (#1558) is live as **lazy persist
only** (production canary 2026-09-19: one MASA family, Original `notice_id`
preserved). Targeted 3,729-family backfill and the 44,560-family fleet are
blocked. Do not build a `--go` writer until historical discovery (#1560) shows
persisted families are worth populating.

## OSBP / federal-contact agency identity (2026-09-20)

**What.** Federal contact search and OSBP lookup now share one agency-identity matcher. Substring containment is not identity: "STATE" no longer matches "UNITED STATES COAST GUARD", so Gail Clark / `sdbupolicy@state.gov` is not prepended as a Coast Guard OSBP. Coast Guard resolves to the directory USCG row (Maria L. Kersey-Robinson, `uscg-smallbusiness@uscg.mil`, `directorVerified` 2026-06). Parent queries return the parent record or a roster — never the first child. Email domains may flag a mismatch; they do not override an established office identity. Unknown report agencies get a labeled generic fallback, not an asserted OSBP.

**Why.** `search_federal_contacts({ agency: "United States Coast Guard", role: "small business" })` returned a State OSDBU contact with no uncertainty flag, while `lookup_federal_osbp` correctly said the name was not in the directory. Contractors would have emailed the wrong office.

**SEO.** Coast Guard OSBP / USCG small business / federal OSDBU contact / Department of Homeland Security OSBP / Navy OSBP roster.

**Proof.** Units 2026-09-20: `agency-identity.unit.test.ts` Coast Guard gold + independent State/DOE/DOT/DHS/Navy identities + parent first-wins property + email flag-without-veto + before/after collision audit on the tested query set (STATE collisions > 100; ENERGY → BOEM ×2; TRANSPORTATION → TSA ×2 — counts describe that query set, not the production population). `command-info-osbp-alias.unit.test.ts` FM-06 aliases stay bounded, resolve to known directory keys, and do not capture Navy/DHS/USCG parent queries. Reports fallback: unknown agency → `osbpSource: 'generic_fallback'`, labeled, no `directorVerified`. 79 tests across identity, alias, provenance, roster, and no-fabrication. Directory provenance for USCG is June 2026 verification, not a fresh contact check. **Stop before merge** — PR only.

---

## Historical Solicitation Discovery — lookup_solicitation (2026-09-18)

**What.** A dedicated MCP tool looks up a solicitation the customer already worked — by known id or by memory ("I submitted a Navy manufacturing bid at Indian Head recently") — including closed and archived notices. Closed is not gone. Closed is not awarded.

**Why.** FIND only answers "what can I sell into now." The original MASA failure was discovery: Mindy stored the SAM family, but the host called FIND first and the archived notice never appeared. Historical lookup short-circuits that path.

**SEO.** find archived SAM solicitation, lookup past bid, NSWC Indian Head MASA, closed solicitation not awarded, SAM amendment history.

**Proof.** Tool `lookup_solicitation`, 5 credits, local `sam_opportunities` only (no web, no sow_text). Result kinds: `RESOLVED_SOLICITATION` vs `MATCHED_CANDIDATE`. Amendments collapse via production #1557. MASA without a number is a strong candidate, not silent identity. Open control `70RTAC26R00000007` stays OPEN / `not_biddable=false`. FIND is unchanged: "I sell IT services and want to work with the VA" still calls `find_opportunities` once at 10 credits.

---

## MCP decision integrity — evidence, not guesses (2026-09-18)

**What.** MCP notice, contact, incumbent, spend, OSBP, and entity tools now refuse to treat a guess as a fact. A notice UUID keeps that notice's deadline; a solicitation-number family with conflicting close dates is flagged. Contacts that only match by email domain stay uncertain. An incumbent is named only when PSC or distinctive title evidence supports it. Spend that could not be fetched is unavailable, not $0. An agency missing from the OSBP directory is a coverage gap, not "no office." An entity lookup that failed is not an unregistered business; DBA names are searched without picking the first ambiguous match.

**Why.** Bid decisions were being made from the wrong amendment, the wrong office, or an unsupported prior award. Empty results looked like "$0" or "not registered" when the real answer was "we don't know." Compliance-matrix extraction on a notice ID was truncating attachment text that a manual paste of the same documents extracted fully.

**SEO.** SAM.gov solicitation deadline, federal incumbent identification, OSBP contact, SAM entity lookup, compliance matrix from SAM notice.

**Proof.** Units 2026-09-18: `notice-identity` UUID vs solicitation-number deadline conflict + 28-shall paste vs 20k cap; `incumbent-evidence` NAICS-alone never grounds; `derive-subagency` email domain is not a verdict (`@state.gov` on Navy `N40084…` is conflict, not State; `@uscg.mil` on a Navy prefix is conflict, not Coast Guard); `resolve-solicitation` MASA UUID keeps the original close date; `annual-obligations` unavailable ≠ $0; `federal-osbp-provenance` not_in_directory ≠ no_osbp_listed; `sam-entity-empty-success` lookup_failed ≠ unregistered + DBA + Tanaq-family ambiguous; contractor-resolution punctuation / first-match / corpus-miss controls unchanged. Pricing (`packages.ts` / `TOOL_CREDITS`) untouched. A notice-ID matrix that returns 96 rows with `truncated_attachments: 5` proves retrieval and honest truncation, not extraction completeness. Named-DoDAAC contact lookups keep that office even when overseas (N40084 / May Dayday `@state.gov` is conflict + Navy, not filtered away as Far East).


---

## Mindy Institute — Federal Legislation (automatic legislative discovery)

**What.** Mindy now discovers federal legislation on its own and keeps every
legislative version as its own citable document. When a defense authorization bill
moves — introduced, reported, engrossed, reported in the other chamber, conference,
signed — each of those texts is a separate Institute record carrying its Congress,
chamber, bill number, version, action date and source URL. House and Senate versions
are never merged into one "NDAA 2027," because until conference they are competing
texts and the provision a contractor is reading may not survive.

**Why.** Legislation is the earliest demand signal in government contracting:
authorization language precedes budget, which precedes forecast, which precedes
solicitation. Mindy previously had no legislative watcher at all — the prior NDAA
content was hand-merged prose from a script with a bill number hardcoded in it, so a
new fiscal year's bill could only arrive if a human re-ran it. Discovery is now
dynamic: the collector matches on bill TITLE across the current Congress, so next
year's bill is found without anyone editing code.

**Honest scope.** This ships the DOCUMENT layer, not section-level provision
extraction. Mindy can tell you which version of a bill it holds and cite it exactly;
it does not yet parse individual sections. The 45 legacy `FY2026 NDAA:` pain-point
strings are **not** authoritative NDAA records and are explicitly excluded from this
corpus pending separate remediation.

**SEO.** FY2027 NDAA tracking / defense authorization bill status / NDAA committee
report language / how legislation becomes a federal contract.

**Proof.** Live against api.congress.gov 2026-09-18, zero hardcoded identifiers:
discovery scanned 1,500 recently-updated bills of the 119th Congress and returned
**H.R. 8800** (3 House versions + H. Rept. 119-698), **S. 4784** (Senate-reported +
S. Rept. 119-127) and **S. 1071** (FY2026 NDAA, correctly typed `enacted_law` —
Public Law 119-60). Five discovery states proven distinguishable in the same run:
`source_unavailable` · `not_yet_introduced` · `introduced` · `diverging` · `enacted`
— so "Mindy has nothing" can never again read the same as "nothing exists."

---

## Legislative discovery that can prove its own coverage (2026-09-20)

**What.** Mindy's legislative watcher now does two separate jobs. *Discovery* looks for
newly-introduced measures across a time-bounded window and checks its own work against
the count Congress reports for that same window. *Tracking* re-polls every bill Mindy
already knows about by name, forever. A bill does not have to stay "recently updated"
to keep being followed.

**Why.** The first version scanned a fixed slice of the most-recently-updated bills.
That is fine the week a bill moves and silently wrong a month later: on production,
S. 4784 had drifted to position 2,948 in the feed and simply vanished from the results
— while the run still reported success. Raising the page count would have bought a few
weeks and returned the same silent gap. Coverage is now a measured fact: if Mindy
cannot finish the window, it says so and refuses to advance its cursor, rather than
reporting an empty result as an answer.

**Honest scope.** Still the document layer — no section-level provision extraction.

**SEO.** NDAA bill tracking / defense authorization status / federal legislation
monitoring for contractors.

**Proof.** Live against api.congress.gov 2026-09-20: a full pass covered **18,962 of
18,962** bills in the 119th Congress (`coverage: complete`) and found **14** NDAA-titled
measures — including S. 4784 and S. 1071, both of which the old fixed-window scan
missed entirely. An incremental pass covered **3,163 of 3,163** in 13 pages. The old
6-page configuration now reports `coverage: partial` with the cursor unmoved instead of
a confident empty result.

---

## NAVSEA command intel, Navy spend grain, DBA lookup, matrix source coverage (2026-09-20)

**What.** Commands are what users type. `get_agency_intel("Naval Sea Systems Command")`
now resolves NAVSEA instead of returning `agency:null`. Navy contract dollars stay
labeled as Department of the Navy parent-service spend — never as a NAVSEA total.
Small-business percentages are three different metrics: set-aside codes, small-business
recipients, and the SBA 23% goaling figure. Trade-name lookup (`Monarch Yachts`) finds
the SAM DBA. A compliance matrix is complete only when named source specs that exist
in the RFP are in the matrix — not when the row count looks non-zero.

**Why.** Round 2 of the Monarch MCP log still had NAVSEA identity null and Monarch's
DBA as `not_found`. The matrix "fix" of 25 rows had missed LOA, flight deck, SCIF,
berthing, and magazine from Section 3.0. Navy $176.6B with toptier 097 was being
read as DoD-wide spend, and 3.4% set-aside was being compared to the 23% statutory
goal as if they shared a denominator.

**SEO.** NAVSEA market intelligence / Navy small-business spend / SAM DBA search /
compliance matrix completeness / SYSCOM vs military department spending.

**Proof.** Directory grain tests: NAVSEA → PARENT_SERVICE / command spend
NOT_ESTABLISHED; Navy → REQUESTED $ at the service. Measured FY2025 USASpending
A/B/C/D: Navy subtier **$176.56B**, DoD toptier **$491.77B**, Navy small-business
recipients **$22.13B (12.5%)**. DBA exact-stem unique-picks Monarch Marine Works
among live Monarch* legal names. Matrix coverage test fails a 25-row extract that
misses the five Section 3.0 specs. Original `lookup_federal_osbp("United States
Coast Guard")` payload → Maria L. Kersey-Robinson, uscg-smallbusiness@uscg.mil,
director_verified 2026-06 (issue-log #6).

---

## Lot due-dates, ungrounded incumbents, PIEE (2026-09-20)

**What.** A SAM `response_deadline` is not the only date on a multi-lot RFP.
`lookup_solicitation` / `get_solicitation_incumbent` now surface Lot 1 vs Lot 2
due-dates from the synopsis and flag `deadline_conflict` when they disagree with
the SAM field. An ungrounded prior-award candidate (Mazak on SCB MAC) is no
longer copied into `incumbent` / `incumbent_name`. PIEE/WAWF is detected from
the synopsis even when there is no SOW heading.

**Why.** Original N00024-26-R-2200 failed because Lot 1 is due 13 August 2026
and Lot 2 / SAM is 31 August 2026 — sibling UUID days were the wrong conflict
class. Naming Mazak while `grounded_incumbent` was false repeated the original
unsupported-incumbent failure.

**SEO.** SAM solicitation deadline conflict / incumbent evidence / PIEE proposal
submission.

**Proof.** Fixture is the SCB MAC synopsis. Unit tests: Lot 1 2026-08-13 + Lot 2
2026-08-31 vs SAM 2026-08-31 → `lot_due_dates`; `namedIncumbent` returns null for
a high-confidence NAICS-only Mazak hit; `detectPiee` true on the PIEE paragraph.

---

## Keyword coverage measures the market — it does not name it (2026-09-20)

**What.** `get_keyword_coverage` now measures federal contract actions in BigQuery
(`usaspending.awards`) for the latest complete fiscal year: word-boundary match on
the award description, `SUM(obligation_amount)` at transaction grain. It returns
the measured NAICS/PSC/agency distribution. It does **not** decide that the
customer's market *is* the lead NAICS.

**Why.** The old live USASpending path mixed description text with NAICS/PSC
titles, then a 40% "dominant NAICS" gate treated the lead share as identity.
On warehouse description-match, HVAC's dollar-lead is commercial building
construction and drones' dollar-lead is aircraft manufacturing. Those are
measured categories in the matched set. They are not "HVAC means 236220" or
"drones means 336411." Ranking stays on the keyword until a later
interpretation layer (Senses v2) exists.

**Honest scope.** Warehouse failure is unknown, not $0. No live API fallback.
`codeMarketSize()` is still the live USASpending API (candidate for a later
warehouse cutover). Senses v2 is not built.

**Not established by coverage alone (neutralized 2026-09-20):**
- company primary NAICS / company market identity (`profile-from-text` keeps
  `naics: []` and surfaces `coverageCandidates` for display / user confirm)
- forecast / recompete / set-aside tile routing (`market-overview` uses
  corroborated `?naics=` or keyword language — never `coverageCodes` alone)
- opportunity eligibility on `/try` (coverage sector is a relevance signal;
  dollar-peak sector is not an exclusionary identity gate)

Company/market identity requires corroborating graph evidence (SAM registration,
award history, user-confirmed codes, vault). Capability Market Match remains the
pattern: coverage candidate + SAM/award overlap → corroborated node.

**SEO.** Federal market size by keyword / NAICS is the wrong primary key /
description-match contract spend.

**Proof.** Unit tests fail if HVAC at 52% 236220, drones at 64% 336411, or
patrol at 78.6% 336611 collapse ranking to `keyword_naics`. Live BQ FY2025
description match: patrol ≈ $903M lead 336611 (measured shipbuilding share,
not identity); HVAC ≈ $1.26B lead 236220 52%; drones ≈ $90M lead 336411 64%.
V1/V2/V3 identity-boundary unit suites: profile-from-text keeps `naics: []` when
coverage leads 236220/336411; market-overview never calls tile helpers with
coverageCodes alone; beginner relevance admits 238220/336612 same-sector siblings
and still drops Dale Carnegie / dirty IT slivers.


### SCIF recovery + Monarch Yachts reconciliation (2026-09-20)

**What.** Compliance-matrix extraction now deterministically recovers named Section 3.0 specs (including SCIF) when the LLM skips notional capability lines without shall/must. `lookup_sam_entity` on a genuine miss returns `_meta.reconciliation` proving live legal-name, live DBA, and local mirror were all checked.

**Why.** Notice `6552b25b…` states "Notional 750 sq ft SCIF" in source but the matrix omitted it. Monarch Yachts was framed as a DBA lookup failure; current SAM + mirror return no row — the DBA classifier works on fixtures, so the honest product answer is reconciled `not_found`, not a phantom UEI.

**SEO.** SCIF / compliance matrix / SAM entity DBA lookup / Monarch Yachts registration.

**Proof.** Unit: SCIF recovery from the notional sentence; Monarch zero-hit reconciliation meta. Live: notice `6552b25bf0e648f39b44228275998eef` → `FULL_HAS_SCIF true`, `missing_from_matrix: []`; `lookup_sam_entity({name:"Monarch Yachts"})` → `not_found` with legal/DBA/local hits all 0.

## LEGACY_MANUAL priority dollars omitted until sourced (2026-09-20)

**What.** `get_agency_intel` / shared sourced-pain-points reader no longer surfaces unsourced dollar figures from LEGACY_MANUAL priority prose (NAVSEA Columbia-class / Virginia-class / SIOP / etc.). Qualitative program and opportunity framing stays, still labeled LEGACY_MANUAL. Issue-log tracker separates developer-verified, Round-PDF independently verified, agent recheck, and documented limitations (Round 3 = 6 of 6 *retestable*, not 14/14).

**Why.** Round 3 correctly flagged that LEGACY_MANUAL NAVSEA lines carrying "$2.3B / $1.1B / …" read as budget fact to a skimmer even when provenance is labeled. Those amounts were curated editorial content with null source_url — not SCN/CRS-backed figures.

**SEO.** NAVSEA priorities / agency intel provenance / LEGACY_MANUAL / Columbia-class / SIOP.

**Proof.** Unit: `omitUnsourcedDollarAmounts` strips `$2.3B` while keeping Columbia-class; dollar-only inputs (`"$2.3B"`, `"Allocated $2.3B"`) empty and are **omitted** (never restored via `out || text`). SOURCE_FACT dollars kept. Agent recheck recorded; audit **not fully closed** (#13 unverified this pass; #12 identity passed / retrieval incomplete; public-domain dollar suppression awaits separately approved release). Tracker: `docs/issue-log-14-tracker.md`.

## POTETO — Market Report Presentation Truth (2026-09-22)

**What.** Every number, row, date, count and status in `generate_market_report` now agrees with what Mindy measured. The report shows every market figure side by side in "How this market was measured" (headline + literal phrase + synonym basis), each labelled with the question it answers. KPIs print "N shown below" when the population is larger than the table. Recompete rows carry the contract number, forecast rows carry the incumbent, cross-listed forecast copies are removed, set-aside flags are never shown as categories, and the old `estimated_recompete_date` is relabelled `capture_start_date` (PoP end − 12 months) with `capture_start_passed`.

**Why.** A client-ready report that contradicts itself loses the "your data is wrong" argument even when every figure is real. Production showed a $90.0M drones headline beside a "$11.0B — this is the market the report measures" tier, a `$0` literal tier beside a $919.7M construction headline, "15 recompetes" above 12 rows, sections marked `ok` with zero rows, and a DHS `true` in the Set-aside column.

**SEO.** Federal market report / market sizing methodology / recompete capture date / agency forecast set-aside / NAICS market reconciliation.

**Proof.** Live gold masters (`scripts/acceptance/poteto-market-report-presentation.mts`): construction grounds 2/7 with 2 `ok` (was 2/7 beside 4 `ok`); the drones two-tier insight holds (336411 = 64% of 17 codes); MA/236220 removes 4 cross-listed forecast copies (Acquisition Gateway listing `7799` ingested as `7799` and `GW-L:7799` — 3,311 such twins in `agency_forecasts`); recompete KPIs read 24,661 / 5,517 / 65 found with 15 shown. Hermetic regressions fail when each fix is reverted.

## POTETO — Incumbent Evidence Truth (2026-09-22)

**What.** When Mindy lists prior-award candidates for a solicitation, each candidate's confidence now agrees with its own evidence. A candidate in a different NAICS sector (construction vs telecom) is labelled low confidence; a candidate that matches neither the notice's NAICS nor its PSC can no longer be labelled high. `find_predecessor_award` no longer presents a different-kind-of-work award as the "likely incumbent". Product Service Code matches are now actually recognised — before this fix they never registered.

**Why.** A contractor asking "who is the incumbent, and how sure are you?" deserves a label that means what it says. Production showed AT&T's guest-WiFi task order marked "high confidence" beside a demolition/asbestos solicitation, on nothing but shared place names (East Orange, Lyons) — and one tool still named AT&T as the likely incumbent.

**SEO.** Federal incumbent contractor lookup / predecessor contract / recompete incumbent / solicitation incumbent confidence / PSC match.

**Proof.** Live gold masters (`scripts/acceptance/poteto-incumbent-evidence.mts`, USAspending + SAM cache): VA `36C24226Q0857` — all 5 candidates now `low` with `sector_conflict`, no incumbent named on either tool; real recompetes still identified with high confidence and matching PSC — Palm Beach Harbor dredging → Weeks Marine (Z1KF), NRS St Paul janitorial → Americlean (S201), WV grounds maintenance → Joliva (S208). Hermetic regressions fail when each fix is reverted.

## POTETO — Credit Integrity (2026-09-22)

**What.** Mindy's MCP credits are now charged only when Mindy actually does the research. A request missing its required input (for example, a pursuit dossier with no solicitation number) is refused before it runs and costs nothing, with a message naming the argument to send. A market report whose required market measurement did not complete is withheld and costs nothing. Legitimate answers still cost the normal price — including "we measured this market and there isn't enough evidence to publish."

**Why.** "Charge me when Mindy successfully performs the requested research." Production showed a 100-credit charge for an empty pursuit dossier returned in 1 ms because the request used an argument name the tool doesn't accept.

**SEO.** Pay-per-result GovCon research API / MCP credits billing / fair usage-based pricing / no charge for failed requests.

**Proof.** Production ledger before the fix: −100 credits at 2026-09-22T17:04:56Z on a 1 ms `build_pursuit_dossier` call (the only such charge across 55 charged dossier calls). After: a hermetic suite drives the real dossier and market-report tools through the real metering path (13 tests; the gold-master tests fail when the fix is reverted), and a live test against the real credit ledger reconciles exactly — 3 billable outcomes debited, invalid input / measurement failure / replays debited 0. Tool prices are unchanged.

**Follow-up (same day) — empty is knowledge, failure is unknown.** Mindy now tells apart "we measured this market and found no federal awards" (a real, billable answer) from "we couldn't measure it" (not billed). Hosted verification showed an empty market being treated as a system failure and not charged; the same distinction now holds on the NAICS path, for malformed warehouse responses, and for a solicitation lookup that reports its own failure. Proof: 11 regressions that fail when the fixes are reverted, and the real credit ledger reconciling empty-market and no-match answers at the normal price while failures stay at 0.

## POTETO — Compliance Matrix Truth (2026-09-22)

**What.** Mindy's compliance matrix now proves every row. Each requirement it returns carries the solicitation's own words, found in a named document at an exact location. It cites a section only when that section is printed in the document. Anything Mindy could not verify is listed separately with the reason, never mixed into the trusted matrix. Mindy also says how much of the package it actually read, document by document.

**Why.** "Tell me what the solicitation actually requires, show me where it came from, and never invent a requirement, quote, section or citation." A compliance matrix is a high-trust artifact: one invented "Section L" or a misquoted submittal can send a proposal team after something the government never asked for.

**SEO.** Federal RFP compliance matrix / verified solicitation requirements / Section L and M shredding / FAR 52.212-1 instructions to offerors / source-cited proposal requirements.

**Proof.** Gold master VA `36C24226Q0857` (7 SAM documents, 257,724 characters, stored package). Before: 68 unverified rows in production, including 13 submittal items paired with an unrelated sentence, 39 rows with section labels the document doesn't print, and a reproduced run citing "Section L" 4 times in a package that has no Section L (its instructions are FAR 52.212-1 in Section E). After: every trusted row re-verifies against the stored source text through an independent checker (`scripts/acceptance/poteto-compliance-matrix-truth.mts`, 24/24). The matrix now also discloses that the extractor reads 50,000 of 257,724 characters, so it never presents a partial read as the complete requirement set.

## POTETO — Compliance Matrix Completeness (2026-09-22)

**What.** Mindy's compliance matrix now reads the whole solicitation package, not the first 50,000 characters of it. Every document is accounted for: requirement-bearing documents are read in full; data payloads (wage-rate tables), exact duplicates and a document uploaded for a different contract are set aside with the reason stated. Every row still carries the solicitation's own words at an exact location, and the matrix says plainly whether it is complete, partial, or unproven — and why.

**Why.** "Read the entire usable solicitation package, find the requirements wherever they appear, and tell me honestly whether the matrix is complete." On a real VA package the evaluation factors — the 5-page Technical Capability Statement limit, seven license and insurance submissions, the staffing and waste-disposal plans — sat past the point Mindy used to stop reading. A matrix that misses how you will be scored is not a compliance matrix.

**SEO.** Full solicitation compliance matrix / RFP shredding across all attachments / FAR 52.212-2 evaluation factors extraction / Section E instructions to offerors / verified proposal requirements.

**Proof.** Gold master VA `36C24226Q0857` (SAM package, 7 attachments, 257,724 characters). Before (production): 50,000 characters read, 60 verified rows, 2 of 17 hand-built recall anchors recovered. After (same day, same model): every requirement-bearing character read (159,939 of 159,939), 186 verified rows, 15 of 17 anchors recovered, each of the 186 quotes independently re-found in its named document, zero invented Section L citations, zero unsupported figures, 20 seconds. Price unchanged (20 credits). Live in production (2026-09-22, hosted re-run): every requirement-bearing character read, 16 of 17 recall anchors, 180 independently verified rows, and an obligation read by two overlapping passes shows up once — with both readings and both sources kept.

## POTETO — NDAA Legislative Intelligence Live (2026-09-22)

**What.** Mindy's NDAA intelligence now says exactly what the law is. Every FY2026 NDAA requirement Mindy shows cites the enacted statute and section (Public Law 119-60), figures are checked against the enacted text, and provisions that were only proposed in a bill that never became law are no longer presented as requirements. Mindy tracks each legislative version separately — introduced, reported, passed, enrolled, enacted — and states each one's legal weight, so a bill's introduced text is never mistaken for law.

**Why.** Contractors plan capture around NDAA mandates. A requirement that was proposed but never enacted, or a threshold stated wrong, sends a proposal in the wrong direction. On audit, most of Mindy's prior FY2026 NDAA items were real, enacted law — they simply carried no citation — while a few misstated the law (the Cost Accounting Standards threshold is $100M, not $35M).

**SEO.** FY2026 NDAA requirements for contractors / Public Law 119-60 / NDAA cost accounting standards threshold / BIOSECURE Act NDAA / FY2027 NDAA status tracker.

**Proof.** Audited against congress.gov texts of PL 119-60 (S. 1071) and S. 2296: 32 of 45 prior claims enacted and now cited by section, 6 corrected, 7 retired, every original preserved with its evidence. Congress truth for the FY2026 and FY2027 NDAA (5 vehicles, 14 text versions, 5 committee reports) is held in full. Live in production 2026-09-23 (weekly Congress sync, health invariant green). The legislative corpus itself is not yet a customer-facing surface; the corrected FY2026 claims are.

## POTETO — Opportunity Share Truth (2026-09-23)

**What.** When someone shares a government opportunity from the Mindy Map, the link preview on Facebook, LinkedIn, X, iMessage or Slack now shows *that opportunity*: its title, the buying agency, the place of performance, the response deadline and the solicitation number. Mindy is a small "via Mindy" credit in the corner, not the headline. Closed, archived and award notices are labelled as such, so an old link never looks like an open bid.

**Why.** A shared link is how a contractor brings a teaming partner in. Before this, every shared opportunity previewed as "GETMINDY.AI / Mindy Map" with a purple logo — the preview named the product and hid the thing being shared, so nobody could tell a mower solicitation from a construction IDIQ without clicking.

**SEO.** Share federal opportunity link / SAM.gov solicitation link preview / government contract opportunity share / teaming partner opportunity share.

**Proof.** Production before (2026-09-23, requested as facebookexternalhit, LinkedInBot, Twitterbot and curl): `/opportunity-map?opp=0fdb5f972b2a46648adf2e2b8a6558ce` returned 200 with zero `og:`/`twitter:` tags and `<title>Mindy Map</title>`. After: server-rendered `og:title` "CES Hillside Mower — Government Opportunity", a 1200×630 card, and a description built only from the `sam_opportunities` row (Dept. of the Army · Place of performance: West Virginia · Responses due Sep 29, 2026 · Solicitation W50S9J-26-Q-0013). Fields SAM does not provide are left off the card, never estimated.

## POTETO — Opportunity Share Attribution (2026-09-23)

**What.** Mindy can now follow a shared opportunity all the way through: the share, the colleague who opened it, whether they signed up, whether they put Mindy to work within a week (saved an opportunity, set a watch, or started a pursuit) and whether they became a customer. Every shared link identifies the individual share, so Mindy knows which opportunity and which sharer brought someone in. It works however the person signs up: email, Google or Microsoft.

**Why.** Contractors share opportunities with teaming partners. That is the growth loop Mindy is built around, and until now it couldn't be measured: every link past the share looked like any other listing link. Google and Microsoft signups also recorded no source at all. The question "how many customers came from shared opportunities?" had no answer.

**SEO.** Internal measurement capability; no public page. Supports "share federal opportunities with teaming partners" positioning, which can now be backed by measured numbers once they accrue.

**Proof.** Audit (2026-09-23): 94 shares by 31 users since Aug 4, with 0 attributable arrivals, signups or purchases; 574 of 1,327 accounts since Jul 6 carried any signup source. After: a real-browser acceptance run against a production build and the live database. One share was opened by four anonymous browsers, which became four accounts through the Google-, Microsoft-, email- and password-signup routes; one of them activated and paid. The funnel query attributed the $149.00 to that share, its opportunity and its sharer. It excluded a fake share id, a real id lifted onto another opportunity, and alert, briefing, saved-search and direct traffic. The activation and payment were inserted in a rolled-back transaction, and every synthetic row was deleted and re-counted to zero. Real numbers accrue from ship date; earlier shares cannot be attributed retroactively.

## Task orders by vehicle — OASIS+ (2026-09-24)

**What.** Mindy can now restrict a task-order search to one contract vehicle or one parent contract. Ask for management consulting under OASIS+ and every order returned was placed under a verified OASIS+ contract. Each one shows the parent contract it was ordered against, the OASIS+ pool that contract came from (Unrestricted, Total Small Business, 8(a), HUBZone, SDVOSB or WOSB), and the words in the order that make it management consulting. The same search opens on the Mindy Map with one link, and the count, the list, the pages and the map all agree. Ask for a vehicle Mindy cannot identify, and it says so instead of showing everything.

**Why.** "What is flowing through the vehicle I hold (or want)?" is the first question a vehicle holder asks. Mindy previously had no way to answer it: a vehicle name typed into a task-order search was ignored, and the orders came back from every vehicle. The obvious shortcut, treating every GSA contract number that starts a certain way as OASIS+, would have mixed in the original OASIS vehicle. Its holders carry similar contract numbers, but it is a different vehicle.

**SEO.** OASIS+ task orders / OASIS+ management consulting task orders / GSA OASIS+ pools small business 8(a) HUBZone SDVOSB WOSB unrestricted / task orders under a contract vehicle / OASIS vs OASIS+.

**Proof.** 5,778 parent contracts checked against their own USASpending award records (the solicitation each was awarded under). 237 are OASIS+ holder contracts under GSA's six published OASIS+ solicitations (47QRCA23R0001–0006), and 2 could not be read and are shown as unknown. Measured live on 2026-09-24, read-only:
- 285 active OASIS+ orders; 23 of them are management consulting.
- An independent recount found the same 23.
- The Map link shows 15 of those orders as pins, lists the 8 that have no location, and draws the same pins.
- 134 original-OASIS parent contracts in the table; none was counted as OASIS+.

Scope: active orders (period of performance not ended), not the full history. A vehicle's orders say nothing about any company's eligibility or membership.

*Update (same day, after review).* Every narrowing you add is either applied or refused, never silently ignored:
- **Applied:** state (where the work happens), a minimum order value, NAICS and agency. The result lists which filters it used.
- **Refused, with a plain reason:** filters the order data can't support, such as PSC codes or action dates.

A bare contract number that appears under two agencies now asks which one you mean. Orders with no recorded parent contract are counted separately, never dropped. Live: OASIS+ management consulting in DC with a minimum order value of $1M returned 6 orders, and the Map showed the same 6.

---

## Ask Mindy where a bill stands in Congress (2026-09-26)

**What.** Any AI agent connected to Mindy can now ask "What is the status of the FY2027 NDAA?",
"Has it become law?", "Show me H.R. 8800" or "PL 119-60" and get the answer from Mindy's own stored
Congress record — each House and Senate bill kept separate, every version with its stage and law
status, the latest stored action, the committee reports, and a congress.gov link for each document.

**Why it matters.** Before this, an agent asked about the NDAA went to the open web even with Mindy
connected. Now the answer comes from a record that can prove its own coverage, and it says exactly
what it can't establish.

**Honest scope.** Status and documents, not text: Mindy does not hold bill text, so it will not say
what a bill requires — it says so instead of guessing. It tracks NDAA bills in the current Congress
(not appropriations or other bills), and it stores the latest action on each bill, not the full
voting history. "Reported by committee" is never shown as "passed", and "passed the House" is never
shown as law.

**SEO.** FY2027 NDAA status / has the NDAA passed / NDAA House vs Senate bill / defense authorization
bill tracker for contractors.

**Proof.** Production data 2026-09-26: FY2027 → not enacted; H.R. 8800 passed the House (engrossed
2026-07-22), S. 4784 reported in the Senate with S. Rept. 119-127. FY2026 → enacted as S. 1071,
Public Law 119-60.


---

## Mindy inside ChatGPT: a read-only federal research connector (coming — not yet submitted) (2026-10-02)

**What.** A ChatGPT-specific Mindy connector at `mcp.getmindy.ai/chatgpt/mcp`. A ChatGPT user
who signs in with their Mindy account can ask federal contracting questions in plain English and
get answers from public government records: open SAM.gov solicitations, contracts coming up for
recompete, agency forecasts, the full text and attachments of a solicitation, past awards, the likely
incumbent behind a solicitation, firms that have won work in a market (competitors or teaming
partners), contractor award history, SAM.gov registrations and certifications, small-business market
depth (the Rule of Two), grants, agency research, and NDAA status in Congress. Fifteen read-only
tools, each described for what the user is trying to do.

**Why it matters.** Many small businesses already ask ChatGPT about federal contracting and get
answers from memory or the open web. This connector grounds those answers in the actual records,
with notice IDs, contract numbers and sam.gov / usaspending.gov / grants.gov / congress.gov links the
user can check, and it says "not found" or "unavailable" instead of filling gaps.

**Honest scope.** Not yet submitted to OpenAI and not yet tested against a live ChatGPT connection.
Read-only research only: no proposal drafting, no CRM, no saved searches or alerts, no maps or
widgets inside ChatGPT. It uses an existing Mindy account and its existing credits; it does not
create free credits and shows no prices or purchase links inside ChatGPT. Submission waits on
OpenAI's answer about using an existing account balance.

**SEO.** federal contracting ChatGPT plugin / SAM.gov in ChatGPT / find government contracts with
ChatGPT / who holds this federal contract ChatGPT.

**Proof.** Tool behaviour is the same code the Claude connector already runs. Unit tests prove:
exactly 15 tools on the ChatGPT endpoint and the Claude endpoint's public catalog unchanged; tokens for one
endpoint are rejected by the other; no price, purchase link or credit line in any ChatGPT
description, result or refusal; no free-credit grant and no automatic card recharge triggered from
a ChatGPT call. Result projection is tested on real captured tool output (find_opportunities,
lookup_solicitation, get_legislation_status, get_solicitation_documents, find_capable_contractors).

---

## Honest alert status: what YOUR watch can do, not a guess about everyone's (2026-10-05)

**What.** When a customer saves or lists a market watch through Mindy's AI connector, the answer
starts with THAT watch: saved and valid; blocked (and why); skipped by the last run; waiting for its
first check (which records today's matches without emailing); no new match yet; or alerts sent. Only
then, and only if it matters, it says how the "saved-search alerts" job did — a partial failure that
did not affect this watch, or a confirmed failure of the job — never a claim about all Mindy email.

**Why it matters.** One broken search used to mark the whole nightly alert run as failed, and an AI
assistant turned that into "Mindy's email alerts are unreliable" for a customer whose watches were
fine. The reverse error is as bad: calling delivery healthy because a save succeeded. A bounced
address is now an action item, not an outage; a failed database lookup is an error, not a bounce.

**Honest scope.** Built from Mindy's own job records and the email provider's send ledger. "Sent"
means the provider accepted the email; inbox placement is not visible to Mindy and is never claimed.
Watches on filters a data source cannot represent (for example Marine Corps on forecasts) say so.

**SEO.** reliable federal contract alerts / SAM.gov opportunity email alerts / saved search alerts government contracts.

**Proof.** Production run history 2026-09-29 to 2026-10-05: the job reported failures every day
while the provider ledger shows 46 alert emails accepted on 2026-10-04 (from 118 searches evaluated)
and 48 on 2026-10-05 (from 134). The status now reads "partial failure" with Oct 5 as the last
accepted alert, not "no successful sends since Sept 29". End-to-end test: a mixed run (successful
send, malformed search, bounced address, failed lookup, brand-new watch) produces the right message
for each customer and one correctly classified ops alert (`mixed-run-release.unit.test.ts`).

---

## "Marine Corps" means the Marine Corps (2026-10-06)

**What.** Filtering opportunities, map views and saved-search alerts by "Marine Corps" (or "USMC")
now returns Marine Corps contracting offices. Previously it returned nothing, because SAM.gov files
every Marine Corps notice under the Department of the Navy.

**Why it matters.** Small businesses that target the Marine Corps were getting empty results and
silent watches. Mindy now reads SAM's own organization hierarchy for the contracting office, so the
filter selects Marine Corps buying offices without pulling in the rest of the Navy.

**Honest scope.** Covers SAM.gov opportunities (Map open notices, saved-search alerts). A few Navy
notices that SAM publishes without a contracting-office path cannot be attributed and are not
included. Recompete and forecast views still use their own agency fields.

**SEO.** Marine Corps contracting opportunities / USMC government contracts / Marine Corps RFPs small business.

**Proof.** SAM.gov opportunity data in Mindy (2026-10-06): 1,135 Marine Corps notices identified
through the SAM Federal Hierarchy path, 19 open, versus 0 before. Unit test
`hierarchy-sub-agency.unit.test.ts` checks real Marine Corps and non-Marine Navy notices.

## Mindy does not charge for a request it could not run (2026-11-07)

**What:** A Mindy MCP tool call that is missing the company, solicitation or other identifier the
tool needs is now refused before it runs and costs nothing. If the request used a wrong parameter
name, the reply names it and suggests the right one: "Unrecognized parameter company_name. Did you
mean company?" If a call still runs without a misspelled optional filter, the result lists the
ignored parameter. Contractor award history and profiles now state how current the data is
separately from the company's own last contract action.

**Why:** Developers and AI agents guess parameter names. They should not pay for that guess, and a
quiet company should not make a current report look three months old.

**SEO:** government contracting API, federal contract data MCP server, contractor award history API.

**Proof:** 13 tools measured by calling them with no identifier: each did no work and was billable
before this change. Source: `REQUIRED_ONE_OF` in `src/lib/mcp/credit-integrity.ts`, and
`route.unknown-params.unit.test.ts` for real requests on both MCP endpoints.
---

## Federal events you can actually attend come first (2026-11-07)

**What.** Asking Mindy about an agency's events now lists the ones you can attend (industry days,
webinars, conferences) ahead of sources-sought notices, and tells you how many of each it found. The
National Veterans Small Business Engagement (Cleveland, December 8-9, 2026) is now in the catalog with
its date and registration link, and searching for it by name works.

**Why it matters.** "Where do I show up to win this buyer?" needs a place and a date. Notices are worth
answering, but they are not events, and they were crowding the real events out of the results.

**Honest scope.** Curated dates are shown only where we read them from the organizer's own page, and each
says where and when it was read. Most catalog entries still hold a typical month, not a date, and the
catalog shows when it was last fully reviewed. SAM.gov event labels come from notice text and some are
imperfect.

**SEO.** National Veterans Small Business Engagement 2026 / NVSBE Cleveland / VA small business events /
federal industry days for small business.

**Proof.** VA OSDBU NVSBE page (va.gov/osdbu/nvsbe, read 2026-11-07) for date, venue and registration.
Live `sam_events` query for VA, 3 months: the conference and both labelled industry days appear ahead of
the notices. Test: `federal-events-ranking.unit.test.ts`.
## Saved-search alerts tell you when they can't reach you (2026-11-07)

**What.** If a saved search can't send email, its owner now sees why on that search: an invalid NAICS code, or an account email on the do-not-send list after a bounce, complaint or unsubscribe. Connected AI agents also see how far the latest alert got: accepted by the email provider, then taken by the receiving mail server.

**Why it matters.** A blocked search used to look exactly like a quiet market. Someone could wait weeks for an alert that was never going to come. Now the problem is visible where they manage the search, with the step that fixes it.

**Honest scope.** Mindy can see that the receiving mail server took an alert. It cannot see whether the message landed in the inbox or in spam, and it says so. Delivery evidence is per account, because a send isn't tied to one search. The notice appears in the app; Mindy doesn't email the owner about it.

**SEO.** Federal opportunity alerts / saved search email alerts for government contracts / SAM.gov alert delivery.

**Proof.** Live data, 2026-11-07, read-only: `email_provider_events` holds 1,864 delivery events for 1,864 saved-search alerts over 30 days. Latest `cron_job_runs` row: 142 searches evaluated, 78 alerts accepted, 5 searches blocked and now named to their owners.


## More credits on Mid and Growth MCP plans, same price (2026-11-13)

**What.** Mindy's credit plans for Claude, Cursor and other AI agents now include more credits at the same prices. Entry stays $99 for 500 credits a month. Mid goes from 2,000 to 3,000 credits a month at $249. Growth goes from 3,500 to 5,000 a month at $399. Annual plans keep the two-months-free price and deliver a full year upfront: 6,000, 36,000 and 60,000 credits.

**Why it matters.** Mid now covers about half again as much opportunity work as before, and Growth about 40% more, with no change to the bill. The plan finder, the usage examples and the comparison table all work from the same numbers, so the recommended plan matches what the account receives.

**Honest scope.** Prices, top-ups and plan names are unchanged. Current subscribers get the new allowance on their next paid invoice. Credits already granted are untouched.

**SEO.** MCP server pricing / AI agent federal contracting credits / Mindy MCP plans.

**Proof.** `src/lib/mcp/packages.ts` SUBSCRIPTION_PLANS is both what the page displays and what the Stripe webhook grants, keyed by price id. Test: `UnifiedPricing.credits.unit.test.tsx` pins the grant for every monthly and annual price and renders the page to check the cards and comparison table.

## Pricing page hero: intelligence for you and your AI agents (2026-11-13)

**What.** The /mcp/pricing hero now reads "Federal market intelligence for you and your AI agents." The line under it names what Mindy does (find opportunities, research competitors, track recompetes) and where it works: Claude, Cursor, and any MCP-compatible agent.

**Why it matters.** The old headline was a price comparison. A visitor arriving from an AI tool couldn't tell at a glance that Mindy runs inside their agent. Now that is in the first screen, next to the trial line, and the plan cards sit higher on the page.

**Honest scope.** Copy and layout only. Plans, prices, credits, trial terms, checkout links and the webinar banner are unchanged. The tools named are the ones the MCP setup page already documents.

**SEO.** Federal market intelligence for AI agents / GovCon MCP server / Mindy for Claude and Cursor.

**Proof.** `UnifiedPricing.hero.unit.test.tsx` pins the headline, supporting copy, agent list and trial line, and checks that plan credits and checkout links render unchanged.

## The 14-day free trial is the hero offer on /mcp/pricing (2026-11-13)

**What.** Directly under the headline, /mcp/pricing now leads with the trial: "Your federal intelligence team. Free for 14 days." and one button, "Start your 14-day free trial". Under the button: 14 days free · Cancel anytime · No sales call. The terms sit right below: Mindy Pro, card required, no charge for 14 days, then $149/mo or $1,490/yr, with a reminder before the first charge.

**Why it matters.** The trial was a small line under the AI-tool badges and easy to miss. It is now the first action on the page. Signed-in Pro, Team and Enterprise accounts don't see the offer at all, so a paying customer is never pointed at a second subscription.

**Honest scope.** Same trial as before: the existing Pro trial checkout, card required, 14 days. No new pricing, no discount, no deadline. Plans, credits and checkout links are unchanged.

**SEO.** Federal market intelligence free trial / GovCon software 14-day trial / Mindy Pro free trial.

**Proof.** `UnifiedPricing.hero.unit.test.tsx` pins the hero order, the CTA's link (the Pro card's own trial link for the selected billing period), the trial terms, and that Pro/Team/Enterprise accounts get no offer.

## See what your AI agent produces before you pick a plan (2026-11-13)

**What.** Mindy's gallery of finished AI agent work is now one click from everywhere a buyer decides. "Mindy in your AI" in the top bar opens a short menu: See examples, Connect your AI, and Pricing for AI agents. The AI agent pricing page opens with a link to the examples, and each activity in the plan finder (find opportunities, vet the incumbent, price the bid, draft a win strategy, build a teaming shortlist, draft the proposal) has a "See example" link to that exact piece of finished work. Every example can be shared by link, and each one ends with a way to connect your AI or see plans.

**Why it matters.** Most contractors have never heard the term MCP. Showing the finished work first (a capture plan, an incumbent check, labor rates, a proposal draft) answers "what would I get?" before asking anyone to estimate credits or pick a plan.

**Honest scope.** Gallery results are samples: company names and figures are illustrative, and the page says so on every example. A real run returns live federal data. Exact prompts stay behind sign-in. Prices, credits and plans are unchanged.

**SEO.** AI agent examples for government contracting / Claude federal contracting examples / MCP server for federal market research.

**Proof.** Examples come from `src/lib/mcp/gallery.ts` (unchanged). The activity-to-example map is `PRICING_TASK_EXAMPLES` in `src/lib/mcp/gallery-links.ts`; `gallery.unit.test.ts` fails if a mapped example or activity stops existing. Headless check: plan finder results identical to the live page.


## Ask Mindy: safer actions, clearer answers when data is missing (2026-11-14)

**What.** Ask Mindy now says plainly when a data lookup was unavailable instead of answering without data, flags an answer that ran out of room, uses today's date for every time window, and sends a message on Enter (Shift+Enter for a new line). Behind the scenes every lookup Ask Mindy runs is recorded, and actions that delete or change data outside Mindy now wait for your confirmation instead of running automatically.

**Why it matters.** A research assistant is only useful if "nothing found" means nothing exists. Ask Mindy no longer turns a failed lookup into a confident "none".

**Honest scope.** This is a reliability and safety release, not the full agent upgrade. A few actions are temporarily unavailable from chat (deleting an alert, adding contacts to a CRM, creating a saved market report, exporting a proposal file); each still works from its own screen in Mindy. Underlying search fixes come in the next phase.

**SEO.** AI assistant for federal contracting research / GovCon AI chat / Mindy Ask Mindy.

**Proof.** `src/lib/chat/chat-tool-policy.ts`, `src/lib/chat/chat-tool-executor.ts`, and their unit tests; execution rows in `mcp_call_log` with channel `app_chat`.

## One Mindy account, one set of free credits (2026-11-14, not yet live)

**What.** New Mindy accounts receive the existing introductory credits when they register, whether they start on the Opportunity Map, in the app, or by connecting an AI assistant. Each account receives them once.

**Why it matters.** Until now only people who connected through MCP received the free credits. Someone who signed up on the map started with nothing to try Mindy's research with.

**Honest scope.** Credits are not a Pro trial and grant no Pro features. Starting a Pro trial still requires a card. Existing accounts keep their balances; this applies to accounts created after launch.

**SEO.** Free government contracting research credits / free Mindy account / GovCon AI free trial credits.

**Proof.** Grant amount from production configuration and the credit ledger (299 grants of 100 credits through 2026-11-12). One-grant-per-account enforced by the database's unique index, tested against the real function.

## Ask Mindy about any opportunity, right on the map (2026-11-14, not yet live)

**What.** Every opportunity card on the Opportunity Map can open a conversation with Mindy about that solicitation. Ask what it requires, who held it before, whether it fits your company, or who to contact, without leaving the map or uploading anything.

**Why it matters.** People find opportunities on the map but had to go elsewhere to understand them. Now the answer is one click from the card, and each opportunity keeps its own conversation.

**Honest scope.** Answers come from Mindy's copy of the SAM.gov record and the statement of work when Mindy has extracted it; when something is not in the record, Mindy says so. Free accounts use their existing credits for answers on opportunity cards; Mindy Pro includes it. Ships behind a flag and is off until launch.

**SEO.** Ask questions about a government solicitation / AI for SAM.gov opportunities / understand a federal RFP quickly.

**Proof.** Context is loaded server-side from `sam_opportunities` (89% of open notices carry full notice text, 12% an extracted statement of work, measured 2026-11-14); every answer is sourced to the SAM.gov notice.

## "None" now means none: every Mindy lookup says what it checked (2026-11-14)

**What.** Every Mindy data lookup, in Ask Mindy and through AI agents connected over MCP, now reports what kind of answer it is: results, a verified zero, a filter it could not apply, an incomplete list, or a source that was unavailable. The expiring-contracts lookup now accepts several states and NAICS codes at once ("Tennessee, Mississippi or Arkansas"; "5613, 5611, 4931"), understands state names, and lists every task order ending in the window at the top of the result instead of only inside its parent vehicle.

**Why it matters.** The most damaging research error is a confident "there is nothing" when the filter simply did not run. A contractor who hears "no staffing contracts expiring in Tennessee" walks away from real recompetes. Mindy now refuses to call a dropped filter a zero, and an AI agent using Mindy gets the same signal in machine-readable form.

**Honest scope.** The contract reports what a lookup did; it does not make a source more complete than it is. A list capped by the row limit is labeled incomplete rather than expanded automatically. An unrecognized state or code is reported back, never guessed.

**SEO.** expiring federal contracts by state / recompete contracts Tennessee / federal contracts expiring in the next 18 months / AI federal contract research accuracy.

**Proof.** `src/lib/mcp/result-contract.ts` (shared contract) and `src/mcp/tools/expiring-contracts.ts`. Live read-only check on production data (2026-11-14): NAICS 561320 in Tennessee went from zero listed records (nine orders hidden under vehicles) to nine listed, including 36C24927N0097 (ends 2027-03-31) and 15JA4522F00000022 (ends 2027-09-07); the three-state staffing search returns 28 records with zero out-of-state rows.

## Forecast date labels stay honest (2026-11-18)

**What.** Forecast alert cards, the Forecasts panel, and the map forecast drawer no longer present Mindy's sync time as an agency "posted" date. Sync appears separately as "Synced …" / "Last synced" / "Last synced by Mindy" when established; SAM cards still say "Posted …".

**Why it matters.** Calling a sync clock a posting date invents a fact the agency never published — the same class of honesty failure as fabricating a deadline.

**Honest scope.** Customer-facing copy only. No DB writes. MCP `as_of` / `stale_sources` (#2143) unchanged.

**Proof.** `src/lib/alerts/forecast-alert-row.ts` + `dateActivityChip` in `saved-search-email.ts`; unit tests in `forecast-alert-row.unit.test.ts` and `saved-search-email.unit.test.ts`.

## Ask Mindy workspace: spreadsheet uploads + in-chat document downloads (2026-11-18)

**What.** Ask Mindy accepts Excel and CSV uploads alongside PDF and Word, and when Mindy saves a generated strategy or capability document, Download PDF / Download Word buttons appear under the answer.

**Why it matters.** A research conversation should end with a file the customer can send — without leaving chat to hunt the Vault, and without pasting private download links into the reply.

**Honest scope.** Uploads and generated-file saves stay behind the existing Vault flags and CUI/classified gates. Spreadsheet clearance columns (e.g. a SECRET cell in a rate sheet) are not treated as document banners. XLSX/CSV *export* generation is a later package.

**SEO.** Ask Mindy upload Excel / download capability statement PDF / GovCon AI research report.

**Proof.** PR #2185 — `spreadsheetMarkingBody` + `GeneratedDownloadChips` + SSE `deliverables`; vault/create-document/chip unit tests.

## Ask Mindy delivers Excel and CSV alongside Word and PDF (2026-11-18)

**What.** When a generated Ask Mindy document includes tables — or you ask for a spreadsheet — Mindy also saves Excel and CSV copies you can download from the same in-chat buttons.

**Why it matters.** Strategy work often needs a sheet for the numbers, not only a narrative PDF. One research turn can hand the customer a Word brief, a PDF, and a spreadsheet without leaving the conversation.

**Honest scope.** Spreadsheet export uses the document's table blocks (or a Summary sheet when there are none). CSV cells are formula-injection safe. Still behind the Vault generated-files flag.

**Proof.** `render-spreadsheet.ts` + `create_document` W4 path; sample deliverables in the release package.

## Ask Mindy shows the report in the chat, not just a download (2026-11-20)

**What.** When Ask Mindy builds a Federal Market Profile (or any saved document, or a packaged market report), the report opens right in the conversation, above the answer, with the pathways, awards and "The read" visible. Download PDF / Word buttons sit underneath as the secondary action.

**Why it matters.** Customers used to get only download buttons and never saw the data in chat, so a stale file from an earlier run looked like the answer. Reading the report in place means what you see is what you download.

**Honest scope.** The on-screen report is the saved document rendered by the same engine as the PDF and Word files. Older chats keep their older files; ask again to get the current report.

**Proof.** `ChatReportPreview` + `/api/app/vault/documents/preview`; `chat-report-preview.unit.test.tsx`, `mindy-chat-report-preview.unit.test.tsx`, and the rich-model extraction test in `fmp-writeup-grounding.unit.test.ts`.

## Ask Mindy FMP: gold pathways, named POCs, single download chips (2026-11-20)

**What.** Federal Market Profile reports now keep vehicle / sources-sought / Clara Barton forecast pathways ahead of open RFQs, pull named notice points of contact via solicitation lookup, show the PAE section when DoD buyers appear in tool results (not only when the customer typed "defense"), and show one PDF and one Word download chip instead of five duplicates.

**Why it matters.** A name-only Ask for a civil firm was landing open Sacramento bids and "Firm Fixed Price" as contacts while the gold Claude report had Inspection MATOC → JBAB → Capitol → Clara Barton and named POCs. Duplicate download chips also crushed the report title.

**Honest scope.** Host DocModel + pathway supplements + map/preview chip dedupe. Competitor "where it leads" geography still depends on contractor tool fields when present.

**Proof.** `buildFmpPathwaySupplementalCalls` (Clara Barton / GWMP forecasts + `lookup_solicitation` for gold sols); `enrichPathwayTitle` + open-RFQ cap; `fmpDefenseBuyersAppearFromEvidence`; `cleanFiles` / preview sibling dedupe; `fmp-writeup-grounding.unit.test.ts`.


## Stable account identity — MCP credits survive email change (2026-09-14)

**What.** Mindy adopts Supabase `auth.users.id` as the canonical `account_id` for MCP prepaid credits. Monthly Pro grants and Stripe top-ups dual-write `account_id` and use exactly-once keys `pro:acct:<uuid>:<YYYY-MM>` (plus legacy email keys in the same set). Verified change-email updates the email attribute without orphaning balances; consolidation merges two signups onto one account_id.

**Why.** Email-as-primary-key stranded balances when a customer bought on one inbox and signed in on another, or changed email after a grant. Customer-specific billing remaps are banned — ownership follows the stable account, not a support alias table.

**SEO.** GovCon MCP credits / change Mindy account email / prepaid API credits survive email update.

**Proof.** Migration `20260914_account_id_mcp_credits.sql` (hand-run). Unit: `src/lib/identity/pro-monthly-keys.unit.test.ts`, `src/lib/identity/account-credit-invariants.unit.test.ts`. Grant cron skips (logs) when Stripe billing email has no `account_id` — no email-only double-grant path.

## Ask Mindy checks its own recommendation before you see it (coming, flag off), 2026-11-24

**What:** Ask "what open opportunities are there for janitorial services in Florida?" and Mindy now decides before it answers.
- **Checks every candidate** against its record: the right state (even when the record's state field disagrees with its own description), the right kind of work, whether a nonprofit holds it under a mandatory-source program, whether the set-aside fits you, and whether the deadline or capture window has passed.
- **Ranks what's left:** the best pursuits, why each one, what stands in the way, and the move to make this week.
- **Gets reviewed by a separate AI** against a fixed standard (relevant, pursuable, reasoned, actionable, clear) before anything is shown or published. If the answer fails, Mindy fixes it once or tells you plainly what it could not verify.

**Why:** A report full of correct numbers can still leave you guessing. In a Florida janitorial check, 4 of the 7 contracts a standard report listed were in Mississippi or DC, held by a mandatory-source nonprofit, or for different work. Mindy now catches that and tells you which 3 to chase.

**SEO:** federal contract opportunities near me, janitorial government contracts Florida, which government contracts should I bid on, federal recompete opportunities.

**Proof:** Live run 2026-11-24 (USASpending award records via the Mindy warehouse, SAM.gov open notices via find_opportunities). Florida janitorial: 7 coming-back contracts checked, 3 pursuable. 4 open notices checked, none for cleaning, matching Claude + the Mindy MCP the same day. The reviewer passed 5/5; a polished metrics-only answer failed 3 of 5. Source: `src/lib/ask-mindy/intelligence-gate.ts`, fixture `src/lib/ask-mindy/__fixtures__/fl-janitorial-recompetes-2026-11-24.json`. Behind `ASK_MINDY_INTELLIGENCE_GATE` (off).

## Connect your Google Workspace or Microsoft 365 account to Ask Mindy (coming, flag off), 2026-11-24

**What:** Connect a business Google or Microsoft account once. Ask Mindy will be able to use a file you choose (like your capability statement), prepare a buyer email as a draft in your own Gmail or Outlook, and add a follow-up to your calendar, each only after you approve it. First step built: secure account connection with least-privilege permissions, scoped to your workspace, with disconnect anytime.

**Why:** After Mindy finds a contract worth pursuing, the work still happens in five other apps. Connecting the tools you already use turns intelligence into action without copy and paste.

**SEO:** government contracting outreach email, capability statement outreach, federal BD follow-up, Gmail Outlook government contracts assistant.

**Proof:** Not yet customer-visible. Permissions are stated honestly before consent: with Google, Mindy can open only the files you pick (`drive.file`); with Microsoft, the `Files.Read` permission covers all of your OneDrive files, and Mindy opens only the one you choose. This part asks for file access only; mail and calendar permissions come later, with the features that use them, and Mindy never asks for permission to send mail. A consent link only works in the browser that started it. Source: `src/lib/connected-apps/`, spec `docs/connected-apps/CONNECTED-APPS-SPEC-2026-11-24.md`. Behind `CONNECTED_APPS` (off).

## Use a file from your Google Drive or OneDrive in Ask Mindy (coming, flag off), 2026-11-24

**What:** Pick your capability statement or a past-performance write-up straight from your connected Google Drive or OneDrive, and Ask Mindy reads that one file to tailor its answer. It quotes only what the file says and names the file it came from.

**Why:** Your best proof of capability already lives in your drive. Re-uploading it every time is friction, and copy-pasting it loses the source.

**SEO:** use capability statement with AI, government contracting capability statement Google Drive, federal BD AI assistant OneDrive.

**Proof:** Not yet customer-visible. Mindy reads only the file you pick: the selection is signed for your workspace and expires after 24 hours, and Mindy cannot browse or search your drive. File text is treated as reference data, never as instructions. Source: `src/lib/connected-apps/files.ts`, `read-file-tool.ts`. Behind `CONNECTED_APPS` (off).


## Deep research reads the file you attach, 2026-11-27

**What:** When you attach your capability statement (uploaded from your computer, or picked from Google Drive or OneDrive) and ask Mindy's deep research for a market report, a capability statement or a plain "what does this company do", Mindy now works from that file. The company in the file is the subject, even when it differs from the company saved in your profile, and names, codes, UEI and CAGE are quoted as the file states them.

**Why:** Consultants and teaming partners research companies other than their own. Before this fix, deep research ignored the attachment and answered for the profile company instead, so a report for a prospect came back about you.

**SEO:** AI market research from capability statement, federal market report for a company, capability statement analysis AI, government contracting research assistant.

**Proof:** Found in the 2026-11-27 production dry run: an uploaded EFS capability statement produced a report on the saved profile company, and a Google Drive file and a OneDrive file each got "no file attached". Tests now prove the attached file's text reaches the research model on every step (`src/lib/ask-mindy/research-attachments.unit.test.ts`, red on the previous code, green with the fix). Deep research is in beta for selected accounts.

## PDFs from Google Drive and OneDrive now read correctly in Ask Mindy, 2026-11-27

**What:** A PDF you pick from your connected Google Drive or OneDrive (a capability statement, a past-performance write-up) is now read by Ask Mindy the same way an uploaded PDF is.

**Why:** Mindy was telling customers a normal text PDF "has no readable text" when it came from Drive or OneDrive, while the same file uploaded from the computer worked.

**SEO:** read capability statement from Google Drive, AI capability statement analysis, OneDrive PDF government contracting assistant.

**Proof:** Found in the 2026-11-27 production re-test: Encore_Capabilities_Statement_Suite380.pdf (a LibreOffice text PDF; Mindy's own extractor reads 2,603 characters from it locally) came back unreadable from Drive. The PDF reader's helper file was not shipped with the chat service; it now is (production build: chat bundle 123 MB of the 250 MB limit). Test: `src/lib/connected-apps/pdf-worker-bundle.unit.test.ts`. Connected apps are in limited release.

## How to sell to a DOE national lab, in Ask Mindy, 2026-11-28

**What:** Ask Mindy now answers "how do I sell to Sandia / Los Alamos / Oak Ridge / the national labs" for all 17 DOE national laboratories. For each lab it gives the operator that does the buying, where suppliers register (Ariba, iSupplier, the lab's own portal, SAM.gov), the published small-business goals, the small-business office's mailbox, what the lab buys most from small businesses, and its published buying rules (for example, Sandia posts RFQs under $350K for 3 business days as "Small Business First"). Every fact links to the lab's or DOE's own page, and anything a lab does not publish is labelled not published.

**Why:** National labs buy through their operating contractors, and much of that buying never appears in SAM.gov or in federal subaward data. The lab's own supplier portal is the way in, and small businesses rarely know which portal, which rules or which office.

**SEO:** how to sell to national labs, Sandia small business, Los Alamos supplier registration Ariba, Oak Ridge National Laboratory small business, DOE national laboratory subcontracting, FFRDC supplier portal.

**Proof:** Sources are official lab pages and DOE's Small Business Program Manager Directory (energy.gov). Coverage: 17 of 17 DOE national labs, with unpublished fields left blank (no operator publishes its UEI). Sandia's operator, NTESS, reports no subawards in federal subaward data for its prime contract, which is why the portal route matters. A unit test fails on any fact without a source (`src/lib/labs/lab-directory.unit.test.ts`). Ask Mindy only for now; not yet on the MCP connector.

## Save search keeps your filters honest, 2026-12-04

**What:** Saving a search on the Opportunity Map now works with the filters people actually use. Multi-select set-asides and notice types carry straight into the alert. Filters that alerts can't apply, like contract value or buying office, are named before you save, and you choose whether to save without them. On the default map, Mindy offers to watch your own market instead of refusing. If your sign-in has expired, Mindy asks you to sign in again and finishes the same save, rather than failing.

**Why:** Some people pressed Save and got a refusal they couldn't act on, so they left without the watch they wanted. Now every refusal says what to change, in plain words.

**Honest scope:** Alerts still cover Open Now and Coming Soon only. Filters that only narrow Coming Back contracts, the Buyers view or DLA supply bids are not part of an alert, and Mindy says so rather than quietly dropping them. A watch saved with alerts Off follows the same rules.

**SEO:** Save government contract searches / federal opportunity alerts by set-aside / SAM.gov saved search alerts.

**Proof:** 12 signed-in users hit a failed save in the 35 days to 2026-11-14 (`user_engagement`, `watch_save_failed`); 7 never saved a search afterward (`saved_searches`). End-to-end tests run the real map save handler against the real saved-search service (`src/app/opportunity-map/save-search-errors.unit.test.ts`).

---

## Mindy in ChatGPT: the full Mindy toolset, not a 15-tool subset (2026-12-14)

**What.** The Mindy connector in ChatGPT now carries every tool the Claude connector does: opportunity and recompete search, award and contractor intelligence, forecasts, events, pursuit dossiers, compliance matrices, proposal drafts, saved market watches, your company profile and past performance, and a plain balance check. Tools that save, change, delete or generate something are labeled so ChatGPT asks before running them.

**Why it matters.** A user who works in ChatGPT no longer hits a wall where Mindy "can't do that here". The same questions get the same grounded answers, with record IDs and source links.

**Honest scope.** Not yet submitted to OpenAI. No prices, purchase links or card prompts appear in ChatGPT; it uses an existing Mindy account's credits and never creates any. CRM actions stay Claude-only. After the release, the connector's tool list must be refreshed in ChatGPT.

**SEO.** federal contracting ChatGPT connector / GovCon tools in ChatGPT / SAM.gov search in ChatGPT.

**Proof.** `src/lib/mcp/chatgpt-profile.unit.test.ts` and `src/app/chatgpt/mcp/__tests__/route.unit.test.ts`: ChatGPT's tool names equal the public catalog; write tools are not read-only and only delete_market_schedule is destructive; no commerce wording in any description; per-user tools run as the signed-in OAuth user, never an email argument.


### Search engines get our best pages first — 2026-12-24

**What shipped.** Google is offered one short list of complete, stable, linked pages: product, comparison, tutorial, blog, set-aside, research, agency and top-contractor pages, plus selected contractor profiles. Everything else still loads for every visitor and stays open to Bing and AI assistants.

**Why it matters.** A ranking or a list page never shows a zero because a cache was empty: it shows the last saved ranking with its date, or asks the visitor to retry.

**Honest scope.** This decides what Google is asked to read. It does not promise rankings. Contractor profiles join the list only when they pass a completeness check (coming).

**SEO.** top federal contractors by state / federal agency contract directory / GovWin alternative / 8(a) set-aside contracts.

**Proof.** `src/lib/seo/index-list.unit.test.ts` (sitemap and robots tag read one list) and `src/lib/seo/listed-pages-cold-cache.unit.test.tsx`.


### Contractor profiles that answer the first six questions — 2026-12-24

**What shipped.** 150 federal contractor profiles now show, each with its date: net obligations in the latest 12 months and the change from the 12 before, the largest customer, business size and SBA certifications in SAM.gov, the contract number on every recent award, contracts ending in the next 18 months, rank among companies selling the same NAICS to the same agency, and the forecasts and open notices from those same buyers.

**Why it matters.** Before a call with a prime or a competitor review, one page says who buys from them, where they rank, and which of their contracts is coming back.

**Honest scope.** 150 profiles, not the whole database. Figures are net obligations from USAspending, not revenue. Defense actions are published about 90 days late, so the 12 months end with the last month Defense has fully reported. A value the source does not hold reads "Not stated".

**SEO.** <company> federal contracts / <company> government contract ranking / <company> expiring contracts / top contractors for NAICS by agency.

**Proof.** USAspending and SAM.gov, stored by `scripts/build-contractor-facts.ts`; `src/lib/seo/contractor-facts.unit.test.ts` holds every listed company to at least five of six sections.
