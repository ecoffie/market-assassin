# Study 5 comparison, plan v3: protested losses against ordinary losses

**Withdrawn 2026-12-22.** The protested side (16 of 33) is not usable: 7 of the 33 contracts are the wrong contract and 4 are
doubtful. See the top of `findings.md` and `protested_identity_audit.csv`. The text below is the plan as it was frozen;
its statement that "16 of 33 stands" no longer holds.

Status: **v3, frozen 2026-12-22.** Independent review: Max (Grok), PASS WITH NITS at commit 5a00218a. Eric approved the
run the same day. $0: public data only. No rule or control changes after this commit.
Replaces v2, which review rejected at commit 3cd4a8be. No control outcome was read under v1, v2 or v3.

## The question

An incumbent loses its recompete. How often does it keep working past the end date it had, when it files a GAO protest,
and when no protest is known? This is a description of two groups. **It cannot show that a protest buys time.**

## Why v2 was dropped

v2 compared protested contracts with similar contracts that were mostly not being recompeted, so a gap could have come
from the recompete rather than the protest. In v3 both groups lost a recompete. That also removes the parts review found broken:
matching on lifetime dollars, the candidate list cut off in contract-number order, and the matched-set bootstrap.

## The two groups

| | Protested | Ordinary loss |
|---|---|---|
| Source | `cases.csv` + `end_dates.csv`, already measured | T4 hand labels marked LOST, `scripts/incumbent-eval/followon-labels-109.json` |
| Count | 33 running contracts, 16 kept working | 37 labels; 1 excluded because its incumbent protested; **36 frozen in `controls.csv`** |
| Clock starts | estimated protest filing date | the day the follow-on contract was signed |

- "No known protest" means no published GAO decision naming the incumbent from the signing date to 365 days after. The
  source is the GAO dataset at commit fc079103 (file SHA-256 6a7e01c4…8dda, 7,004 rows).
- The name match was tested on the 33 known protesters: it found 32. It missed one company that had changed its name.
- `controls.csv` is frozen. No control may be added, dropped or replaced after review.

## The outcome, the same on both sides

`end_dates.py`'s `judge()`, unchanged, reads the end date on every modification in the USAspending history.

- **Kept:** the first later move of the end date is not an option, or is an option of 6 months or less, or the firm got a bridge award.
- **Not kept:** no later move, or only an option longer than 6 months, and no bridge award.
- **Unknown:** the download or the bridge search failed. Counted, and left out of the share. Never read as "not kept".
- **Ended before:** the contract had already ended when the clock started. Counted, and left out, as on the protested side.

A bridge award is a new award to the same firm (whole name) from the same sub-agency, starting within 550 days, with
bridge, interim, extension, short-term or stop-gap in its description. A search that is cut off is unknown.

**The published 16 of 33 was re-checked.** The old search did not confirm the recipient and could miss new awards. The
corrected search on the 17 "not kept" contracts found none (`protested_bridges.csv`), so 16 of 33 stands.

## The numbers we will report

1. Primary: both shares, and the difference with Newcombe's 95% interval.
2. The same with unknown controls counted as all kept, then as none kept.
3. Two checks, never the headline: contracts with 90 days or less left, and definitive contracts only.

**Size of gap this can see:** about 34 points at 80% power, with 33 against 35 contracts. Smaller gaps will be missed.

## What we may say (`claim()` in `comparison.py`)

- Fewer than 20 decided controls, or more than 20% unknown: counts only, no comparison.
- "The shares differ in these two groups" only if the primary interval and both unknown-case intervals exclude zero.
- Otherwise: "no difference shown; the study can only see a large one".
- In every case: "not shown to be caused by the protest".

## Known limits, to be printed with the result

- **Different clocks.** A filing usually comes after the award, but can come before it. A contract whose end date passed in between is
  excluded on one side only.
- **Different contracts.** 21 of the 33 protested are task or delivery orders; every control is a definitive contract.
  The definitive-only check has just 12 protested contracts.
- **Different years.** Protest filings run from 2013 to 2025. Control follow-ons were signed from 2023 to 2025.
- **Hidden protests.** Most protests end without a published decision, so some controls may have been protested. That
  would hide a real difference.
- **Controls needed a follow-on we could find by hand.** The protested side did not.
- **Firms choose to protest.** Those with more to gain may be the ones who file.
- **Clustered controls.** 8 of the 36 frozen controls (22%) come from one office (`Office of the Assistant Secretary for Administration and Management`), including 2 contracts held by the same firm (`CAREER SYSTEMS DEVELOPMENT CORPORATION`), which departs mildly from Newcombe's independence assumption.
- **Truncated protest window for 2025 controls.** The pinned GAO dataset ends `2025-12-22`, so the 3 controls signed in 2025 (`W56KGY18C0008`, `80GSFC17C0015`, `70LGLY18CGLB00003`) are checked for 303, 258 and 187 days after signing rather than the full 365 days.

## What was seen before this plan was fixed

- The 33 protested outcomes (published 2026-12-17).
- For 21 of the controls, the days left on the clock's start date, read from saved histories to check they were running.
- The T6 timing study's published group medians, which include 22 of these lost contracts.
- No control's later end-date move, verdict or bridge award.

## Steps

1. Independent review of this plan and the code. `run` refuses until `REVIEWED` is set in the commit recording the pass.
2. `python3 comparison.py run`: about 36 history downloads, roughly 1 to 2 hours at USAspending's usual pace. The saved
   T6 histories cannot replace them, because they lack the field that separates options from extensions.
3. Report, then a second review of the findings before anything is published.

Checks without a network: `python3 comparison.py check` (must give 16 of 33) and `python3 -m unittest test_comparison`.
