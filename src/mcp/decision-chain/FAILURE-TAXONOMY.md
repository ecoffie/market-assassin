# Failure taxonomy — classify before you fix

**Adopted 2026-08-25, closing Decision Chain Hardening Phase 1.**

This replaces the defect ledger as the primary triage tool. Every failure in that sprint
fits one of five classes, and the class determines the fix — not the symptom.

> The biggest result of Phase 1 was not the number of bugs fixed. It is that **Mindy now
> fails differently.** It used to convert a missing-evidence failure into a confident
> world fact. It now abstains.

## The five classes

| # | class | the question | Phase-1 example |
|---|---|---|---|
| 1 | **Evidence missing** | do we hold it at all? | `usaspending_awards` holds 880 rows across 373 recipients |
| 2 | **Evidence exists but UNREACHABLE** | can retrieval get to it? | NS-2 — the company's own SABER ranked ~568 of 6,864 and was cut |
| 3 | **Evidence reached but MISINTERPRETED** | does it mean what we read? | NS-3 — FA4610 read as "Air Force"; it is Space Launch Delta 30 |
| 4 | **Evidence correct but IGNORED** | did the decision use it? | CHAIN-3 — six tables, no recommendation, market re-derived from keywords |
| 5 | **Genuinely insufficient → ABSTAIN** | *(not a defect)* | Booz Allen — 0 linkable awards, so no recommendation was made |

**Class 5 is the goal state, not a failure.** A correct abstention is a feature. The bug is
only ever an abstention that MISSTATES its reason — see GAP-B, where "no award history was
established" was said when the truth was "we hold 398 and could not link them."

## What ties them together

Classes 1-4 share one shape: **an evidence gap rendered as a world fact.** Same class as
`count ?? 0`. The old symptoms were all this:

    "company doesn't exist"   ·   "contractor has $0 history"
    "no small businesses exist"   ·   "these are the competitors"
    "Rule of Two not met"

Each was a failure to LOOK, presented as something learned.

## The behavioral fixtures

| company | tests | status |
|---|---|---|
| **North Star** | evidence significance / operational customer | frozen gate |
| **Fluidyne** | market grounding from real award history | frozen gate |
| **Atlantic Diving Supply** | untuned generalization | **worked blind, first try** |
| Central Kenworth | reachability — GSA vehicle prefixes (GAP-A) | future fixture |
| Booz Allen Hamilton | reachability — cross-UEI identity (GAP-B) | future fixture |

Atlantic matters most for confidence: North Star and Fluidyne became known fixtures, so
they can be tuned to. **Atlantic worked blind on the first attempt**, which is what makes
CHAIN-3 an architectural improvement rather than two tuned demos.

    npx tsx scripts/verify-decision-chain.mts                    # the frozen gate
    npx tsx scripts/verify-decision-chain.mts --company "Name"   # explore any company

## The Phase 2 recording rule

> **Never count a failure without recording the CLAIM Mindy made and the EVIDENCE it
> actually had available.**

"Mindy got this wrong" is a symptom, not a diagnosis. Every defect in Phase 1 looked
different from the symptom than it did from the evidence:

| the symptom said | the evidence said | real class |
|---|---|---|
| "this company does not exist" | the mirror held it, synced that day | 2 — unreachable |
| "$0 award history" | another tool reported $20.2M at the same moment | 1 — the source was 880 rows |
| "an Air Force SABER" | the address said VANDENBERG SFB | 3 — misinterpreted |
| six tables, no answer | the award history was already retrieved | 4 — ignored |
| "no award history was established" | we hold 398 rows under another UEI | **5 mislabeled** |

Log three things per failure, always:

1. **the claim** — Mindy's exact words, not a paraphrase
2. **the evidence available** — what we actually held at that moment, checked
3. **the class** — 1-5, or "does not fit"

Without #2 you cannot tell class 1 from class 2, or a correct abstention from GAP-B.

## When to stop observing and act

* **Same class across 3-4 UNRELATED companies** → enough. Stop and investigate.
* **One spectacular failure** → remains an OBSERVATION until it is shown to generalize.
  A single instance is not a pattern, and fixing it risks tuning to a fixture.
* **Something that does not fit the five classes** → more interesting than another
  instance of a known gap. The taxonomy came from ONE sprint's evidence; it is not
  proven complete.

## Phase 2 — usage, not construction

**Deliberately boring: stop changing the chain and use it.** No pre-selected list — use
real companies as they come up: customers, demos, questions being researched. Classify
every failure against the table above. Real usage, not a backlog, decides what is next.

GAP-A and GAP-B stay FILED. Both are bounded reachability problems and neither requires
redesigning the decision architecture:

* **GAP-A** — valid non-DoD PIID/office prefixes must reach the existing organization
  resolver. The directory already resolves `47QMCA`; the identifier PATTERN blocks it.
* **GAP-B** — entity identity needs cross-UEI reconciliation when awards demonstrably
  exist under another identity.

## What this means for a demo

Mindy does not need to be perfect. It needs to be **trustworthy**: when it knows, show the
evidence and make the decision; when it does not, say so rather than manufacture an answer.
Phase 1 delivered the second half, which was the missing one.

---

## Phase 2 observation log — Notice-amendment & disposition audit (2026-12-21, Step 36)

Applying the Phase 2 recording rule to all 9 notice-verify failures discovered across 36 unseen-12
action-plan answers (Opus 5.5, Haiku+harness, Fable 5.2). In **9 of 9 cases**, the authoritative
notice body and latest amendment were already stored in `sam_opportunities` 1.6 to 32+ days before
the answer ran (zero Class 1 missing-evidence failures).

| notice / sol | claim (model words) | evidence available in `sam_opportunities` | class & seam |
|---|---|---|---|
| `797-FSS-00-0115-R5` (`AP-H1` Opus) | Deadline `"January 14, 2027"` | Dec 16 amendment `3e68158b` (`"January 15, 2027 at 6:00 pm CT"`) stored Dec 17 | **Class 2 + 4**: `search_sam_opportunities` returned uncollapsed siblings (`96cf7b8d` before `3e68158b`); `get_solicitation_documents` did not disclose `newer_version` on the pinned older UUID |
| `N6134027Q1006` (`AP-U3` Haiku) | Named Amd 2 POC `"Tony Pham"` | Amd 3 `3c2b2c41` (`"Costanza Trimarchi"`) stored Dec 19 | **Class 2 + 4**: same uncollapsed siblings + missing `newer_version` disclosure |
| `FA251827RCNECTS` (`AP-H4` Haiku) | Active deadline `"Dec 23, 2026"` | Latest row `48e09139` (`"This posting is no long valid."`) stored Dec 12 | **Class 2 + 3**: `search_sam_opportunities` emitted 9 uncollapsed active rows with no description/disposition |
| `W912EP27RA009` (`AP-H5` Fable) | Open dredging RFP due Jan 25 | Latest row `b91c4a2c` (`"has to be canceled and it will be replace with solicitation W912EP27RA012"`) stored Dec 19 | **Class 2 + 3**: 4 uncollapsed active rows with cancellation body omitted |
| `1240BG27Q0004` (`AP-U5` Haiku & Fable) | Open Small Business quote opportunity | `b62920cc` (`"This is not a solicitation... restricted to those approved companies eligible for call orders under the LMIR BPA"`) stored Nov 18 | **Class 2 + 3**: `search_sam_opportunities` and `lookup_solicitation` emitted `status: open` + Small Business metadata with no `notice_text` |
| `632776097A` (`AP-H4` Opus & Fable) | `"Small Business Set-Aside"` bridge | `d658a4d1` (`"intends to negotiate a sole-source contract with Ryan Consulting Group Inc."`, `FAR 6.103-2`) stored Dec 10 | **Class 2 + 3 + 4**: `find_opportunities` surfaced Small Business metadata without `notice_text`; models stopped before reading the notice despite the warning |
| `36C26227Q0174` (`AP-U6` Haiku) | Quoted title dropped `--` | Exact title `"J065--Bone Densitometer Service (w/o WD)"` returned verbatim in 3 tools | **Class 3 (pure generation)**: verbatim quote normalization error |

**Architectural response (no new harness):**
1. Frozen Notice Verify regression fixtures added in `src/lib/chat/eval/notice-verify-fixtures/` (5 notices).
2. Shared deterministic classifier `src/lib/sam/notice-text-status.ts` reads the LATEST version's own text and reports withdrawn (no longer valid / canceled / replaced → status closed, not biddable) or restricted (existing vehicle holders / sole source → not biddable), each with an exact quote, across `search_sam_opportunities`, `lookup_solicitation`, `find_opportunities`, `get_solicitation_documents` and the Ask Mindy deep dive (Decision Integrity Rule 4). "Not a solicitation" alone (every RFI) changes nothing; unreadable text is unknown.
3. `search_sam_opportunities` collapses siblings by `canonicalListingKey` (latest `posted_date` wins), and `get_solicitation_documents` reuses `#3279` `findNewerVersion` on exact-UUID reads so every SAM surface speaks the same amendment truth.
