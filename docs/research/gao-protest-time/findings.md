# Does a GAO protest buy the losing incumbent time? (Mindy research study #5)

Status: **third registered pass complete (protocol v3, amendment 2). Target of 150 decidable cases NOT met (93 reached across all passes; Stratum B exhausted and Rule 4 failed validation gate).**

## Correction (2026-12-22): wrong contracts removed

**Quote these figures, not the ones further down.** Each of the 93 decided cases was read against its GAO decision
(`contract-audit-v3.csv`): 60 have the right contract, **19 the wrong one, 14 are doubtful**. Only the 60 are counted here.

| Group | Decided before | Confirmed | Any extension | Excl. option-only | Median months added |
|---|---|---|---|---|---|
| Stratum A, original 100 | 38 | 22 | 15/22, 68.2% (47.3-83.6%) | 12/19, 63.2% (41.0-80.9%) | 4.0 |
| Stratum A, new | 44 | 30 | 23/30, 76.7% (59.1-88.2%) | 16/23, 69.6% (49.1-84.4%) | 3.0 |
| **Stratum A, total (headline)** | 82 | **52** | **38/52, 73.1%** (59.7-83.2%) | **28/42, 66.7%** (51.6-79.0%); was 59.7% | **4.0**; was 5.0 |
| Stratum B | 11 | 8 | 7 of 8 | 5 of 6 | too few to rate |

Reproduce: `python3 contract_audit_score.py` (it also prints the old figures from the same files).

- **Cause, file: `scripts/gao-protest-time/identify.mts:65-66`** (office rule: firm name, office code and dates) and `identify.mts:83` (pilot match: firm name and a full contract number). Neither compares the work, place or customer. Example: B-414621 is about a USAID program in Zambia; the contract used was in Ghana.
- **How it was read:** two readers, each with half the cases, were not given outcomes. Their company searches showed some later awards, so the check was not perfectly blind. One reader judged each contract. All 19 "wrong" calls were checked again: 16 are plain from the text; 3 rest on inference (B-404740, B-407079.2, B-420967).
- **Bridge awards:** all 8 behind the confirmed "yes" cases match the same firm, service and place.
- **Also affected:** the Rule 4 validation gate below used these contract matches as the right answers, so its 48% precision figure is not reliable. Rule 4 stays unused. The tables by type and by GAO outcome below still include the wrong contracts.
- **Unchanged:** this does not show that a protest causes the extra time.

## Third registered pass: protocol v3, amendment 2 — wider population + two strata (2026-12-12)

**The target of 150 decidable cases was not met: 93 decidable at-risk cases across all passes (first pass `v2` = 36, second pass `v2b` = 2, third pass `v3` = 55).** The protocol was registered before any v3 query or download ([`protocol-v3-amendment-2.md`](protocol-v3-amendment-2.md), commit `85a2bb522`). Outputs: [`candidates-v3.json`](candidates-v3.json), [`population-v3.json`](population-v3.json), [`rule4-validation-v3.json`](rule4-validation-v3.json), [`identified-v3.json`](identified-v3.json), [`history-v3.json`](history-v3.json), [`cases-v3.csv`](cases-v3.csv), [`score-v3.json`](score-v3.json). Zero live SAM.gov calls were made. BigQuery queries were `SELECT` only, dry-run first, totalling **26.577 GB** (`26,576,970,806` bytes across 3 queries; single-query max `10.528 GB`, well under the 100 GB / 1 TB caps).

### Validation gates

- **Reader calibration gate (Section 3.2) — PASS:** Both independent readers (Labeller + Verifier, no USAspending access) ran on the 30 seeded original cases (`sha256('study5-v3-calib:' + B-number)`, lowest 30) before reading any new candidate. **28 / 30** kept (`KEEP + CONFIRM`) and **27 / 30** strict `nameMatches` against `labels.json` (threshold `>= 27/30`; the 28th kept case is `B-421537`, `"Oscar Deuce, LLC, doing business as ODL Services"` vs `"ODL Services"`).
- **Rule 4 validation gate (Section 4) — FAIL (Rule 4 NOT used):** Rule 4 alone (BigQuery `awarding_sub_agency` + recipient name + live at F) ran on the 40 v2-identified incumbents (`10.528 GB` scan) before touching any new case. Returned an award in **25 / 40** (recall floor `>= 24/40` met), but matched v2's exact PIID in only **12 / 25 (48.0%)** (failed the `>= 90%` [36/40] precision floor; 4 ambiguous, 11 none). Incumbents routinely hold multiple concurrent contracts inside the same military department or sub-agency, so sub-agency + soonest end date picks the wrong PIID over half the time. Per Section 4, **Rule 4 was not used**; all v3 cases were identified with **Rules 1 and 3 only**.

### Headline rates (decidable at-risk cases; 95% Wilson intervals)

| Group | Cases | Decidable (Y/N) | Any extension (95% Wilson) | Excl. option-only (95% Wilson) | Months added median (range) |
|---|---|---|---|---|---|
| **Stratum A — original 100 (`v2` + `v2b`)** | 100 | 38 (22 / 16) | **57.9%** (42.2–72.1%) | **52.9%** (18/34; 36.7–68.5%) | 5.05 (0.7–39.6) |
| **Stratum A — new (`v3`, Rules 1 & 3)** | 220 | 44 (33 / 11) | **75.0%** (60.6–85.4%) | **66.7%** (22/33; 49.6–80.2%) | 4.0 (0.7–51.0) |
| **Stratum A — total (100 + 220 new, headline)** | 320 | 82 (55 / 27) | **67.1%** (56.3–76.3%) | **59.7%** (40/67; 47.7–70.6%) | 5.0 (0.7–51.0) |
| **Stratum B — another offeror protested (`v3`)** | 77 | 11 (9 / 2) | **81.8%** (52.3–94.9%) | **77.8%** (7/9; 45.3–93.7%) | 4.0 (2.0–8.0) |
| **A + B: different questions, pooled for timing only** | 397 | 93 (64 / 29) | **68.8%** (58.8–77.3%) | **61.8%** (47/76; 50.6–71.9%) | 4.6 (0.7–51.0) |

### Passes kept apart (never presented as one original result)

- **First registered pass (`v2`, fixed 100):** 36 decidable (21 YES / 15 NO), 3 NOT AT RISK, 61 UNDECIDABLE.
- **Second registered pass (`v2b`, amendment 1 BigQuery link on 55 remaining):** +2 decidable (1 YES / 1 NO), 0 NOT AT RISK, 53 UNDECIDABLE.
- **Third registered pass (`v3`, amendment 2 — 220 new Stratum A + 77 Stratum B in 2 batches):** +55 decidable (42 YES / 13 NO), 6 NOT AT RISK, 236 UNDECIDABLE.
- **Stopping rule (Section 6):** Stratum A (220) + Stratum B Batch 1 (50) yielded 63 identified cases (max possible total `38 + 63 = 101 < 150`), so Batch 2 (remaining 27 Stratum B) ran to completion. Stratum B ran out at 93 total decidable cases; per Section 6 the population is not widened again under this amendment.

### Counts at every step, per stratum (`v3`)

| Step | Stratum A (new) | Stratum B (new) | Notes |
|---|---|---|---|
| **Candidates extracted** (`candidates-v3.json`) | 335 | 124 | From 5,659 unique decisions (1,482 mentioning "incumbent"; 281 non-award protests excluded; 148 already-screened excluded from A) |
| **Excluded by two readers** (`population-v3.json`) | 115 | 47 | **A:** `not_award_protest` 53, `other_firm_incumbent` 34, `unclear` 11, `incumbent_was_sub_or_team` 8, `affiliate_or_lease_or_nonfederal` 6, `reader_missing_response` 2, `verifier_rejected` 1. **B:** `unclear` 27, `not_award_protest` 9, `affiliate_or_lease_or_nonfederal` 6, `labeller_excluded` 2, `reader_missing_response` 2, `incumbent_was_sub_or_team` 1 |
| **Kept (`KEEP + CONFIRM`)** | 220 | 77 | Stratum B processed in 2 seeded batches (50 + 27) |
| **Identified — Rule 1 (`office`)** | 51 | 12 | USAspending office code + name + live at F (`identify.mts` logic) |
| **Identified — Rule 3 (`bq`)** | 5 | 1 | BigQuery `solicitation_identifier` link (`16.049 GB` across 2 batch queries) |
| **Identified — Rule 4 (`rule4`)** | 0 | 0 | Disabled after failing validation gate (`12/25 = 48.0%`) |
| **Ambiguous** | 7 | 5 | Two live awards ending within 30 days |
| **Not identified (`none`)** | 157 | 59 | No matching award under solicitation office or warehouse solicitation link |
| **Histories complete** (`history-v3.json`) | 56 / 56 | 13 / 13 | All 69 new per-award USAspending downloads completed (`114 / 114` total with v2b seed) |
| **NOT AT RISK** | 5 | 1 | E0 already > D + 180 days |
| **YES** | 33 | 9 | A: 14 option, 17 extension_mod, 6 bridge (11 option-only). B: 4 option, 6 extension_mod, 1 bridge (2 option-only) |
| **NO** | 11 | 2 | Full history read, no extension in W, no bridge award |
| **UNDECIDABLE (total)** | 171 | 65 | **A:** no incumbent identified 157, ambiguous incumbent 7, bridge search capped at 100 results 7. **B:** no incumbent identified 59, ambiguous incumbent 5, bridge search capped at 100 results 1 |

### Months added by stratum and type (YES cases)

- **Stratum A — total (100 + 220, n = 55):** overall median **5.0** months (range 0.7–51.0) · option median **5.05** (n = 28, 1.0–36.0) · extension_mod median **4.1** (n = 32, 0.7–51.0) · bridge median **4.0** (n = 9, 0.9–12.0).
  - *Original 100 (`v2`+`v2b`, n = 22):* overall 5.05 (0.7–39.6) · option 5.05 (n = 14, 3.0–18.0) · extension_mod 5.0 (n = 15, 0.7–39.6) · bridge 11.9 (n = 3, 0.9–12.0).
  - *New Stratum A (`v3`, n = 33):* overall 4.0 (0.7–51.0) · option 5.5 (n = 14, 1.0–36.0) · extension_mod 4.0 (n = 17, 0.7–51.0) · bridge 3.4 (n = 6, 2.0–8.1).
- **Stratum B (`v3`, n = 9):** overall median **4.0** months (range 2.0–8.0) · option median **6.5** (n = 4, 3.0–8.0) · extension_mod median **4.45** (n = 6, 2.0–8.0) · bridge **4.0** (n = 1, 4.0–4.0).
- **A + B pooled for timing only (n = 64):** overall median **4.6** months (range 0.7–51.0) · option **5.05** (n = 32, 1.0–36.0) · extension_mod **4.1** (n = 38, 0.7–51.0) · bridge **4.0** (n = 10, 0.9–12.0).

### By GAO outcome (descriptive only)

| Group | Denied (YES / NO / NAR / UND) | Sustained (YES / NO / NAR / UND) | Dismissed (YES / NO / NAR / UND) |
|---|---|---|---|
| **Stratum A — original 100** | 21 / 15 / 3 / 46 | 1 / 1 / 0 / 9 | 0 / 0 / 0 / 4 |
| **Stratum A — new (`v3`)** | 23 / 10 / 4 / 129 | 7 / 0 / 1 / 22 | 3 / 1 / 0 / 9 |
| **Stratum A — total (320)** | 44 / 25 / 7 / 175 | 8 / 1 / 1 / 31 | 3 / 1 / 0 / 13 |
| **Stratum B (`v3`)** | 9 / 2 / 1 / 52 | 0 / 0 / 0 / 5 | 0 / 0 / 0 / 1 |
| **A + B (pooled)** | 53 / 27 / 8 / 227 | 8 / 1 / 1 / 36 | 3 / 1 / 0 / 14 |

### Limits

- **Timing is not cause:** extensions during a protest window may have been planned regardless of the protest, and CICA stays are not directly observed in USAspending data.
- **F is often estimated:** most cases use `D − 100 days` when the decision does not state a full filing date.
- **Name matching misses renamed or acquired firms:** those remain `UNDECIDABLE` and are never hand-matched after the fact.
- **Stratum B answers a different question:** under a CICA stay the incumbent often stays on regardless of who protested, so Stratum B is useful for recompete timing but must never be presented as answering Stratum A's question ("does the losing incumbent's protest buy it time?").
- **Target missed because Rule 4 failed validation:** Rules 1 and 3 identified 23.2% of kept v3 cases (69 / 297), yielding 55 new decidable cases (93 total across all passes, short of 150).

---

## Second registered pass: amendment 1, BigQuery solicitation link (2026-12-11)

**The target of 50 decidable cases is still not met: 38 in total (first pass 36 + second pass 2).** The rule was registered
before any query ([`protocol-v2-amendment-1.md`](protocol-v2-amendment-1.md), `1795c948`). Results:
[`score-v2b.json`](score-v2b.json) (`by_pass` keeps the passes apart), [`cases-v2b.csv`](cases-v2b.csv),
[`identified-v2b.json`](identified-v2b.json), [`history-v2b.json`](history-v2b.json),
[`bq-solicitation-link.csv`](bq-solicitation-link.csv).

The query was read-only (SELECT only, no SAM calls). Eric's Claude Local executor ran it on 2026-12-11: the dry run reported
8,024,666,455 bytes (about 8.0 GB), and the run returned 110 rows. Pass b was then reproduced from the branch by the Data Core
session: `cases-v2b.csv` came out byte-identical and `score-v2b.json` identical apart from `built_at`.

- **Scope:** the 55 protests the first pass could not identify.
  - 8 name no solicitation, so they are out of reach.
  - 47 were queried.
- **Linkage was the binding limit.**
  - Only **8 of the 47** solicitation numbers matched an award's `solicitation_identifier` in the warehouse.
  - **39** returned "solicitation not found in the warehouse". That is not evidence that no award exists: the field may be
    blank or formatted differently, or the awards may predate the warehouse's 2015-10-01 start.
  - Of the 8 linked: **4 incumbents identified**, **2 ambiguous**, and 2 with no live award to the protester in those offices.
- **Outcomes of the 4:**
  - **1 YES** (`DEAC5210NA29739`: an extension modification, 7 months).
  - **1 NO** (`HHSN272201600042C`).
  - **2 UNDECIDABLE**: no extension in the history, but the bridge-award search hit its 100-result cap. Under the registered
    rule a NO can't be concluded, so they stay undecidable. The cap is not changed after seeing these results.
- **Combined, first and second registered pass** (fixed 100):
  - **22 YES / 16 NO** decidable, 3 not at risk, 59 undecidable.
  - Undecidable reasons: 49 no incumbent identified, 7 ambiguous, 3 bridge search failed.
  - Rate: 22 of 38 (58%). The first-pass result (21 of 36) stands as the original; this is a second pass, not a revision.
- **Process note:** the first run of pass b came back all UNDECIDABLE. `history.mts` read `--max-wait-min` as NaN when the flag
  was absent, so the downloads were never collected. That was fixed in `63403d42`, and the rerun completed all 45 histories.
  Each pass now has its own history file (`history-v2.json`, `history-v2b.json`).

**Reading:** the second pass adds little. The constraint is the warehouse's solicitation link, not the decision rules. Reaching
50 would need a different identification source:
- the solicitation's SAM.gov award notice, which names the awardee and the contract number (needs the SAM key, so a local job);
- or a wider population with a new hand check.
Either is a third registered step, not a change to these two.

## v2 result (2026-12-11, registered protocol; supersedes the pilot figures below)

**Status: still measuring. The target of 50 decidable cases was not met (36).** Rules were registered before collection in
[`protocol-v2.md`](protocol-v2.md) (commit `6e8a2b13`). Headline numbers: [`score-v2.json`](score-v2.json). Every case and its
reason: [`cases-v2.csv`](cases-v2.csv). Scripts: `scripts/gao-protest-time/` (`identify.mts` → `history.mts` → `score.mts`;
the rules themselves are in `decide.ts`, with 14 unit tests in `tests/unit/gao-protest-time-decide.unit.test.ts`).

What is new: USAspending's public per-award download carries the period-of-performance end date **on every action**
(`TransactionHistory` file). The pilot couldn't see that, which is why 20 of its 38 cases were unknown.

- **Population:** the same 100 hand-verified incumbent protests (fixed).
  - **40 incumbents identified**: 21 by the solicitation's office code plus name plus live at filing; 19 from the pilot's verified matches.
  - **5 ambiguous** (two candidate awards ending within 30 days of each other).
  - **55 not identified.** Causes: no award to the protester under the solicitation's office live at filing; the protester's name
    matches more than 3,000 awards; or the decision names no solicitation. Raising the search cap from 5 to 30 pages added none.
  - All 40 action histories downloaded completely.
- **Outcomes:** **21 YES, 15 NO, 3 NOT AT RISK** (the contract already ran more than 180 days past the decision), **61 UNDECIDABLE**
  (55 not identified, 5 ambiguous, 1 bridge search failed). None were dropped.
- **Rate (decidable, at risk):** an extension or bridge was signed during the protest or within 180 days of the decision in
  **21 of 36 (58%; 95% Wilson range about 42-73%)**. Leaving out the 4 cases extended only through option exercises (a scheduled
  option is not time a protest bought): **17 of 32 (53%; about 36-69%)**. By identification rule: office code 13 of 20,
  pilot match 8 of 16.
- **How (YES cases can have more than one type):** option exercise 14, extension modification 14, bridge award 3. Hand-read window
  actions include "THIS BRIDGE MODIFICATION WILL EXTEND", "EXECUTE 30 DAY OPTION PERIOD 1" and month-by-month option steps.
  Short options and month-by-month steps are how agencies keep an incumbent working while a protest runs.
- **How long:** months added median **5.0** (n = 21, range 0.7-39.6). The median is still 5.0 without the option-only cases (n = 17).
  The 39.6 is inflated: that record's end date had lapsed two years before the protest (`HHSM500T0007`). One other YES has an
  end date before filing (`VA24416J0006`). Both are kept as the rules decide them.
- **By GAO outcome:** denied 20 YES / 14 NO; sustained 1 / 1; dismissed 0 / 0 (all 4 undecidable). Descriptive only: too few
  sustained cases to compare.
- **Cross-check against the pilot's hand reading** (a different method: wording of modifications): on the 12 cases where both
  identified the same award and both decided, **11 agree** (5 YES, 6 NO). The exception is `N6523618F3045`, which the pilot read as
  NO. v2 finds a 3-day, $230K, sole-source (FAR 6.302-1) order to the incumbent starting just after its order ended. By the
  registered rule (≤ 12 months, not competed) that is a bridge, but it is a borderline one.

**Reading:** in the decidable cases, more often than not the losing incumbent kept working (through an extension, a short option
or a bridge) during the protest or soon after the decision. The sample is small (36), the range is wide, and **timing is not
cause**: agencies extend for many reasons, and the data can't show which extensions the protest caused. Not publishable yet.

**To reach 50+ decidable cases** (needs a new registered step, not a change to this one):
- (a) identify the 55 through the follow-on award: in BigQuery `awards`, `solicitation_identifier` = the solicitation the decision
  names gives the award the protest was about, and its office and dates narrow the incumbent search (Codex Local, read-only);
- (b) widen the population with the next GAO candidates (the 148-candidate rule has been exhausted; a looser incumbent sentence
  match would need a new hand check).

## Verified recount (2026-12-10, supersedes the Results headline below)

The first pass counted matches that cannot be checked. Recounted on matches where the contract number is complete
(9+ characters, so the award can be looked up) **and** the protester's name matches the USAspending recipient:

- **38 of 100** incumbent contracts verifiably identified (dropped from 56: 15 matches whose "contract number" is a
  4-character order number without its parent contract, e.g. `KY01`, `0002`; and 3 whose recipient is another firm,
  e.g. SRA International's protest matched to a General Dynamics award, which is the winner, not the incumbent).
- Of the 38: **8 extended** after the protest was filed, **10 not extended**, **20 cannot be told** (post-filing
  modifications without extension wording; the API does not give the end date before each modification).
- The 8 extensions were read by hand: "extend the current contract", a "COMBS bridge", repeated "no-cost extension",
  FAR 52.217-8 "extension of services", and two bridge-style new awards. Months added are stated for 4 (2.0, 3.0, 3.9,
  8.8; median 3.45).
- **Reading:** at least 8 of 38 (21%) protesting incumbents verifiably kept working under an extension or bridge; 10 of
  the 18 decidable cases did not. With 18 decidable cases this is a pilot, not a rate. Denied 35 / sustained 3 cannot
  be compared.
- **To finish:** pull the decision PDFs for the contract or solicitation number (most name the solicitation, which
  links to the follow-on, and many name the incumbent contract), resolve order numbers to their parent IDV, and use
  BigQuery transaction history (via Codex Local, read-only) to get the end date before and after each post-filing
  modification, which turns the 20 unknowns into yes/no. Target: 50+ decidable cases.

The original first-pass figures follow, unchanged, for the record.
 Every number below is a count or median over `cases.csv` (100 rows; script `run.py`).

## What was done
- 100 hand-verified GAO decisions where the protester was the incumbent (`scripts/gao-incumbent-eval/labels.json`; 85 denied, 11 sustained, 4 dismissed).
- For each, `run.py` looked for the incumbent contract on USAspending (recipient name + awarding agency parsed from the decision text, contract live around the estimated filing date), pulled the award's transactions and period of performance, and looked for modifications dated on or after the estimated filing date.

## Results
- Identified (confidence "medium"): **56 of 100**. Unresolved: **44** (no matching contract, or several indistinguishable candidates). Zero cases reached "high": no decision text named the incumbent contract number.
- Of the 56 identified, **12 extended** (wording in a post-filing modification, or a new bridge/extension-style award to the same firm), **13 no** (no modification after the filing date, or contract end date within 30 days of it), **31 unknown** (post-filing modifications exist but carry no extension wording, and the API does not give the contract's end date before each modification, so extension cannot be confirmed or ruled out).
- Of the 12 extended: 10 from modification text (extend, bridge, 52.217-8, no-cost extension), 2 from a bridge-style new award.
- Ceiling-to-floor reading: 12/56 = 21% are confirmed extensions; at most 43/56 (12 + 31 unknown) could be. 13/56 = 23% clearly were not. These are not estimates of the true rate.

By outcome (identified cases only):

| Outcome | Identified | Extended | No | Unknown | Months added (stated cases) |
|---|---|---|---|---|---|
| denied | 49 | 10 | 12 | 27 | 8.8, 3.0, 3.9 (median 3.9) |
| sustained | 6 | 2 | 1 | 3 | 2.0 |
| dismissed | 1 | 0 | 0 | 1 | none |
| all | 56 | 12 | 13 | 31 | 2.0, 3.0, 3.9, 8.8 (median 3.45) |

**Months added is known for only 4 of the 12 extended cases** (explicit durations in modification text or the length of the bridge award). The other 8 do not state a duration, so no median over all extensions can be given. Sustained vs denied cannot be compared: 6 vs 49 identified cases, 2 vs 10 extensions.

Answer supported by this data: extensions after an incumbent protest do occur (12 confirmed cases, including 52.217-8 extension-of-services mods and "bridge" modifications), but the data cannot say how often, or how long, with any precision.

## Caveats
- **Identification is heuristic.** Contracts were matched by recipient name, agency, live dates and word overlap with the decision text; 44 cases failed. A medium match can be the wrong contract for a large vendor with many awards. Spot-checked a dozen: recipient, agency and dates were plausible, but this is not proof. Successor entities appear (e.g. a firm later renamed).
- **Filing dates are estimates** (published_date minus 100 days, flagged per row in `filing_date_source`). Protests resolved early (dismissals) or decisions near day 100 shift the window by weeks.
- **Cannot see end dates per modification.** USAspending's API exposes only the current end date, so months added is taken from wording, not computed. "Unknown" is not "no".
- **Extension types mixed.** Option exercises are counted separately (`option_exercised_post_filing`: 23 of 56 identified rows); an option exercise is not counted as an extension. 52.217-8 extensions, "bridge" modifications and no-cost extensions are all counted as "yes", with no way to tell protest-caused from already-planned extensions. A protest-driven stay is not the same as an agency choosing to extend; text-matching cannot show causation.
- **Bridge-style new awards** (2 cases) are matched on description words (bridge, interim, extension, short-term, stop-gap) to the same recipient and agency after filing; they are not mods of the incumbent contract.
- **Survivorship.** Only protests that GAO decided on the merits with a clear incumbent are included; the sample skews to denied (85%), and USAspending coverage skews to better-identified, larger contractors.
- No claims about any individual competitor.

## Reproduce
`GAO_EVAL_DIR=<checkout with out/cases.json> python3 run.py` (about 40 minutes uncached; `out/cases.json` is rebuilt by `scripts/gao-incumbent-eval/build-cases.mts`).

A failed or incomplete USAspending fetch (award detail, any transactions page, more than 10 pages, or the bridge-award search) leaves `extended` as unknown, never "no"; the reason is written in `evidence`. Re-run from scratch on 2026-12-11 after this guard was added: `cases.csv` unchanged, no fetch failed, so the verified recount (8 yes / 10 no / 20 unknown of 38) and the first-pass figures (12 / 13 / 31 of 56) both stand.
