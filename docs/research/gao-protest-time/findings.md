# Does a GAO protest buy the losing incumbent time? (Mindy research study #5)

Status: **WITHDRAWN 2026-12-22. Do not quote 16 of 33 (48%), or any other count of contracts kept, extended or not kept below.**

The incumbent contracts were not checked against the GAO decisions. Reading each decision next to its contract
(`protested_identity_audit.csv`) found **7 of the 33 are the wrong contract and 4 more are doubtful**. Example: B-412960
is about a clinic in Beaver County, Pennsylvania; the contract used is a clinic in Kingston, New York.

- **Cause, file: `run.py:119-122`.** A contract was accepted on firm name, agency and as little as one or two shared words. Place and program were not compared.
- **The 2 bridge awards are also wrong for the contracts they were counted for** (file: `run.py:243`, which checks firm, office and wording, not the work). B-407079's contract is in Wheeling, West Virginia; the award found is in Greenville, North Carolina. B-412960's award is for the Beaver clinic, not Kingston.
- **Checks that missed it:** "the protester's name matches the recipient" and the 2026-12-22 bridge re-check. Neither compares the work.

The audit was done by one reader who had already seen the outcomes, so no corrected rate is given. To restore this
study, someone who cannot see the outcomes must confirm each contract against its decision, and then the same rule is run again.
Everything below is kept as the record of what was done.

## Withdrawn: end dates on every modification (2026-12-16, supersedes the 2026-12-10 recount below)

**What to do differently:** if you lose a recompete as the incumbent and protest, plan for the agency to keep you
working a few more months through a short extension, but don't count on it: in about a third of these cases nothing
moved. This is what happened in 33 cases, not proof that the protest caused it.

The 20 "cannot be told" cases were undecidable because the USAspending API returns only the latest end date. The
free per-award download (`POST /api/v2/download/contract/`) has the end date recorded on **every** modification, so
each case can be decided by reading whether a modification after the filing date moved the end date
(`end_dates.py`, output `end_dates.csv`, public data only, no Mindy data).

Of the 38 verifiably identified incumbent contracts (protester's name matches the USAspending recipient),
**5 had already ended before the estimated filing date** and drop out. For the **33** that were running:

| What happened after the protest was filed | Contracts | Months added |
|---|---|---|
| End date moved by a non-option modification (supplemental agreement, added work, funding action) | 9 | 1.0 to 5.9 (median 3.6) |
| Short option exercise, 6 months or less (consistent with FAR 52.217-8 "extension of services"; the clause is not visible in the data) | 5 | 1.0 to 3.0 |
| Bridge-style new award to the same firm (found in the 2026-12-10 pass; a separate award, so its end date is not on the incumbent contract) | 2 | |
| **Kept working past the end date, other than a routine option year** | **16 of 33 (48%)** | |
| Full option year exercised (12 to 13 months) | 5 | 12 to 13 |
| No end date moved within 365 days of filing | 12 | |

- Timing: 11 of the 14 end-date moves that were not option years came within 120 days of the filing date (GAO
  decides within 100 days); 3 came 200 to 330 days later and are less likely to be protest-related.
- With the filing date moved 30 days earlier (dates are estimates: published date minus 100 days), 3 contracts
  counted as already ended become running with no move, and 1 "no" becomes an extension: 17 of 36 (47%).
- Outcome: 31 of the 33 running cases were denied, 2 sustained (1 no, 1 bridge award), so denied vs sustained cannot be compared.
- What the 2026-12-10 pass called "yes" (8): 5 confirmed as end-date extensions, 1 as a short option, 2 bridge awards.
  Its 10 "no": 6 confirmed, 4 had already ended before filing.

**End date in force (corrected 2026-12-17).** The end date in force at filing is the last end date recorded before
filing, in transaction order, skipping any row whose end is earlier than its own action date (a modification cannot
set an end in the past: those 53 of 1,779 rows restate an old date at closeout or are recording errors). The
2026-12-16 version took the largest end date instead, which keeps a date that a later modification shortened. The
correction changed one case: B-422776.2 had recorded a 2026-07-07 end in 2021-22 and a 2025-06-07 end later, so it
moves from a 5-month option 114 days after filing to a 4-month extension 61 days after filing. The headline (16 of 33),
the 120-day timing (11 of 14) and the 30-days-earlier sensitivity (17 of 36) are unchanged.
Because the last row now decides, transaction order matters: rows are sorted by action date, then modification
number compared as a number ('9' before '10'; the history files have unpadded numbers such as 16, 17 and 578), then end
date for rows tied on both. Re-run with that order: no verdict changed.

**How the rule was set.** The rule was written before reading the 20 undecided cases (one, B-422616, was looked at
first while checking the download format). Its first version counted every later end date and so counted routine
option years and a close-out change on a contract that had already ended. It was then aligned with this study's own
definition, written on 2026-12-10, that an option exercise is not an extension: only the first end-date move within
365 days counts, it is labelled "option" when the FPDS action type is G (exercise an option), and contracts that had
already ended are dropped. Both versions are described in `end_dates.py`.

**What this cannot say.** There is no comparison group: contracts that were not protested also get extended,
optioned and bridged. Until the same rule runs on matched unprotested contracts (same agency, size and end year),
48% is a description, not an effect of the protest. Order numbers without a parent contract (15) and the 44
unidentified protests stay out: their decision texts cite only solicitation numbers (R/Q), never the incumbent
contract (checked on all 59; 43 cite a solicitation, 0 cite a findable contract). Getting past 33 needs a
solicitation-to-award mapping.

**Name matching.** 3 of 41 resolved contracts are excluded because the protester's name shares no word with the
recipient: SRA International vs a General Dynamics award (the winner), SOC vs a universities association, and
Computer Sciences Corporation vs CSRA LLC (CSC's later spin-off, so this one may be the right contract).


## Withdrawn: recount (2026-12-10, superseded by the 2026-12-16 section above)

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
