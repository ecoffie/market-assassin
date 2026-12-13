# Does a GAO protest buy the losing incumbent time? (Mindy research study #5)

Status: **pilot (measuring)**. Not publishable: too few cases can be decided.

## Decided from per-modification end dates (2026-12-13, supersedes the 2026-12-10 recount below)

The 2026-12-10 recount left 20 of 38 cases "cannot be told" because USAspending's award API only gives the latest end
date. USAspending's public per-award download (`/api/v2/download/contract/`, pulled 2026-12-13) has the current end date
on **every** modification. `end_dates.py` uses it, and writes one row per case to `mod_end_dates.csv`.

**Rule.** For each case, the filing date is the existing estimate (published date minus 100 days).
- `end_before` is the end date in force just before filing.
- **Yes:** a non-option modification dated within 12 months after filing moved the end date past both its previous
  value and `end_before`, or `run.py` found a bridge-style new award to the same firm.
- **No:** nothing moved the end date in that window, or only option exercises did. Option exercises are not counted as
  extensions, the same definition as before. 10 cases are option-only.
- **Unknown:** no modification before the filing date, or the matched contract had ended more than 6 months before
  filing, which means it is probably not the protested contract.

**Identified set: 53.** These are the 38 from the recount plus the 15 task or delivery orders. The recount dropped
those 15 as "a 4-character order number without its parent", but every one of them was matched to a USAspending award
whose ID names its parent vehicle (e.g. `KY01` under `W15P7T14DA215`), so each can be looked up. They are matched by
the same heuristic as the 38.

| | Cases | Yes (extended) | No | Unknown |
|---|---|---|---|---|
| Full contract numbers | 38 | 15 | 21 | 2 |
| Orders under a named parent vehicle | 15 | 8 | 7 | 0 |
| **All identified** | **53** | **23** | **28** | **2** |

- **51 of 53 are decidable**, which meets the pilot's target of 50 or more. 23 of the 51 (45%) were extended within
  12 months of filing. 28 were not.
- **Months added** is known for 21 of the 23 extensions, from the end-date change. The other 2 are bridge awards. The
  median is 4.0 months. Half the values fall between 2.4 and 8.9 months. One case went from 2021-07 to 2026-06 because a
  re-scoping modification raised the end date by 59 months; it is counted but is not a protest bridge.
- **By outcome:** denied 20 yes / 25 no / 2 unknown; sustained 3 / 2; dismissed 0 / 1. Sustained vs denied still
  cannot be compared, with 5 decidable sustained cases.
- **Agrees with run.py's wording calls.** run.py had decided 22 of these 53 cases from modification wording.
  - All 11 of its "no" calls are still no.
  - 9 of its 11 "yes" calls are still yes.
  - 1 is now unknown (B-410359: the matched contract ended in 2012, two years before filing).
  - 1 is now no (B-409147: its extension wording is on a February 2015 modification, 16 months after filing, outside
    the window).
- **Window sensitivity** over the 53: a 6-month window gives 18 yes / 33 no, 12 months gives 23 / 28, and 24 months
  gives 28 / 23 (2 unknown each). Read the 12-month result as "the incumbent's contract was extended while the protest
  and transition ran", not as a protest-caused delay.
- **Three cases set aside by the recount are corporate successors, not other firms.** Dell Services Federal Government
  became NTT DATA Services Federal Government. Computer Sciences' federal arm became CSRA. SRA International merged
  into CSRA, which General Dynamics IT later bought. USAspending shows the current name. Adding them gives 56 identified:
  24 yes, 30 no, 2 unknown. They are kept out of the headline until a person confirms each contract against its
  decision.

**Hand check: 20 cases, drawn at random in two rounds of 10 (seeds in Reproduce).** Each sampled case's decision was
read against the raw modification rows, including dates, action types, end dates and descriptions.
- **Round 1, under the first version of the rule: 2 errors.**
  - B-411647 was called option-only. In fact, after the option was exercised, the end date was cut and then extended
    again by funding modifications. The rule now compares each modification with the one before it, not with the
    highest end date seen.
  - B-414621 was called "no", but its matched contract had ended 2 years before the protest, so it is the wrong
    contract. The rule now marks such cases unknown.
  - Both fixes are in `end_dates.py`, and all counts above are from the fixed rule.
- **Round 2, under the fixed rule: 0 errors in 10.**
  - Several extensions say so in plain words: B-419323 mod P00031 "PERIOD OF PERFORMANCE EXTENSION" and B-407079's
    bridge award "(EXTENSION 1)".

**Caveats still open:**
- Identification is still heuristic: recipient, agency and dates, with no contract number from the decision text. 12
  of the 51 decided contracts kept running more than 2 years past filing (`long_running` in `mod_end_dates.csv`). An
  incumbent that lost the follow-on usually would not keep a contract that long, so some of these may be the wrong
  contract, or work split across vehicles.
- Filing dates are estimates.
- Text and dates cannot show causation: the agency might have extended anyway.

**Status:** still a pilot, because identification is heuristic. 51 decidable cases is enough to report the rate with
its caveats once a reviewer has read it. It is not yet customer copy.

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
Per-modification step (2026-12-13): download each matched award with `POST https://api.usaspending.gov/api/v2/download/contract/ {"award_id": <the id in source_urls>}`, save its `*_TransactionHistory_1.csv` as `<dir>/<b_number>.csv`, then `python3 end_dates.py <dir> 365` (writes `mod_end_dates.csv`; 182 and 730 for the window check). Hand-check samples: `random.seed(20261213)` then `random.seed(202612132)`, 10 decided cases each, the second excluding the first.

`GAO_EVAL_DIR=<checkout with out/cases.json> python3 run.py` (about 40 minutes uncached; `out/cases.json` is rebuilt by `scripts/gao-incumbent-eval/build-cases.mts`).

A failed or incomplete USAspending fetch (award detail, any transactions page, more than 10 pages, or the bridge-award search) leaves `extended` as unknown, never "no"; the reason is written in `evidence`. Re-run from scratch on 2026-12-11 after this guard was added: `cases.csv` unchanged, no fetch failed, so the verified recount (8 yes / 10 no / 20 unknown of 38) and the first-pass figures (12 / 13 / 31 of 56) both stand.
