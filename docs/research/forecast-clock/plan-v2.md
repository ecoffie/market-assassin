# Study 4, plan v2: does the agency keep its own forecast quarter? (frozen before the v2 run)

Status: **draft, for independent review (Antigravity) before anything runs.** Public USAspending data plus one
read-only production export run by Eric. $0, no model calls.

## Why a v2
Plan v1 ([`plan.md`](plan.md)) ran on 400 forecasts on 2026-12-20 ([`findings.md`](findings.md)). Three problems
surfaced, each visible only after the data came in:

1. **Vehicles had no end date under the v1 rule.** 128 of the 400 are IDIQs or BPAs. USAspending leaves their
   period-of-performance end empty and records an ordering-period end instead, so the v1 rule returned "unknown".
2. **Joined numbers.** 44 of the 98 not-found numbers join a parent vehicle and an order number (for example
   `N0017819D8844N0001421F3000`). An exploratory split recovered an order for 26 ([`split_numbers.py`](split_numbers.py)).
3. **"Kept past plan" mixed two things.** It caught contracts ending at the planned quarter and then extended, and also
   3 contracts that had ended 4 to 10 months earlier and were revived later (found in review of #3525).

All three fixes were chosen after seeing the v1 data. Applied to the same 400 forecasts, they can only describe
those forecasts. So v2 states its rules now and tests them on **a fresh holdout of 400 forecasts that no one has
looked at**. The holdout result is the v2 headline. The re-run of the original 400 is reported beside it as a check,
labelled post hoc.

## Data
1. **Holdout sample (one read-only production query, run by Eric):** [`holdout-sample.sql`](holdout-sample.sql). Same
   population, filters, one-row-per-number rule and seeded order as `forecast-sample.sql`, the next 400 in that order
   (offset 400). On 2026-12-19 about 1,150 contracts had a planned quarter before 2026-06-30, so the holdout does not
   overlap the v1 sample. Output: public values only (publisher, normalized contract number, fiscal year, quarter,
   computed planned quarter end, forecast created_at). Saved as `holdout.csv`.
2. **Outcome (public, no production access):** full USAspending modification history per award, via the per-award
   download, as in v1. The v1 histories are cached and reused; only holdout awards are downloaded.

## Rules (fixed now)

### Finding the award
For each forecast number, in this order; the first step that gives exactly one award is used:
1. **Placeholder.** A number that contains `PCARD` or `CREDITCARD`, or has no digit at all (an office name, a company
   name, free text), is `placeholder`. It is counted but never looked up, and stays outside every denominator. Tested
   on the v1 sample, this flags 27 of the 98 not-found numbers and one number v1 "found": `FBI`, which matched a
   USAspending award whose ID is literally "FBI" and is almost certainly not the incumbent. A broader rule ("no run
   of 4 digits") was rejected because it flagged 19 real GSA schedule numbers such as `GS35F142BA`.
2. **As given.** Look the number up (contracts and IDVs). One award: use it. More than one: `ambiguous`.
3. **Split, order at the end.** Not found and longer than 17 characters: try each tail of 13 to 18 characters that looks
   like an award number (4 to 6 letters or digits, then 2 digits, then a letter), with at least 10 characters before
   it. The first tail with exactly one award is used.
4. **Split, order at the start.** Still not found: try each head of 13 to 18 characters with the same pattern, with at
   least 8 characters after it (the case `75H71221F80018GS07F001GA`).
5. Still nothing: `not_found`. If any lookup in steps 2 to 4 returned an error after 3 tries, the result is
   `lookup_failed` instead: unknown, never counted as missing.

Recorded for every forecast: which step found the award (`as_given`, `split_tail`, `split_head`).

**Duplicates.** If two forecasts in the same sample resolve to the same award, both are kept as separate forecasts.
Each is judged against its own planned quarter. The count of awards shared this way is reported.

### The end date in force on Q
Q is the planned quarter end. Unchanged from v1 for awards: "the end date in force on Q" is the last non-empty current
end date recorded on or before Q, in transaction order (action date, then modification number compared as a number,
then end date). A row whose end date is earlier than its own action date is skipped.

**New for vehicles:** if no row of an award's history has a period-of-performance current end date, the same rule is
applied to `ordering_period_end_date`, and the award is tagged `vehicle`. Otherwise it is tagged `contract`. The rule
never mixes the two fields within one award.

### Outcomes
Let E = the end date in force on Q.
- **unknown**: E cannot be found (for example, the award started after Q).
- **already_running_past_plan**: E is more than 90 days after Q.
- **kept_on**: E is within 90 days of Q (either side), and a modification dated after Q moved the end date more than
  30 days past Q. Recorded: months past Q, and whether the move was an option exercise (FPDS action type G).
- **ran_to_plan**: E is within 90 days of Q, and no modification after Q moved it more than 30 days past Q.
- **ended_then_extended**: E is more than 90 days before Q, and a modification after Q moved the end date more than
  30 days past Q. (In v1 these were counted as "kept past plan".)
- **ended_before_plan**: E is more than 90 days before Q, and nothing after Q moved it.

## What is reported

**Headline (holdout only):**
1. **Where the planned quarter falls against the incumbent's end date.** Among decided forecasts (every outcome
   except placeholder, ambiguous, not_found, lookup_failed and unknown): the share `already_running_past_plan`, the
   share `ended_before_plan` plus `ended_then_extended`, and the share within 90 days. Each has a Wilson 95% interval,
   plus the median months between E and Q.
2. **Kept on at the quarter.** `kept_on` as a share of `ran_to_plan + kept_on`, with a Wilson 95% interval, plus the
   share of those moves that were option exercises.

Both are given for contracts and vehicles separately and combined, and by publisher. Any cell with fewer than 30
decided forecasts (headline 1) or fewer than 30 live at the quarter (headline 2) shows counts only, no rate.

**Check (original 400, labelled post hoc):** the same tables. If a headline rate on the holdout falls outside the 95%
interval of the original 400, or the reverse, the report says so.

**Data-quality counts (both samples):** placeholder, ambiguous, not_found, lookup_failed, found by split, shared
awards, contracts vs vehicles. These feed the planned Mindy Institute report on USAspending gaps.

## What this cannot say (unchanged from v1, plus one)
- Whether a follow-on was awarded on time. Kept on shows only that the incumbent kept working.
- Forecasts are overwritten in place, so Q is the quarter in our copy today, not necessarily the first one published.
- Five publishers, mostly HHS and Navy. Not a statement about all agencies.
- **New:** a vehicle's ordering period ending is not the same as its work ending: orders placed before the end can run
  past it. For vehicles, the outcome measures the agency's ability to place new orders, not the incumbent's last day.

## Files
- **Run by Eric, read-only:** `holdout-sample.sql`, output `holdout.csv`.
- **Written after this plan passes review:** `outcome_v2.py`, which applies the rules above and reuses `outcome.py`'s
  download and ordering code. Outputs: `outcome_v2_holdout.csv`, `outcome_v2_original.csv` and `findings-v2.md`.
