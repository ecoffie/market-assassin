# Study 4, plan v2: does the agency keep its own forecast quarter? (frozen before the v2 run)

Status: **FROZEN 2026-12-21. Antigravity review 3: PASS (reviews 1 and 2 were NEEDS CHANGES, fixed in #3542).** Rules below do not change after the holdout is pulled. Public USAspending data plus one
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
   population, filters, one-row-per-number rule and seeded order as `forecast-sample.sql`, with two changes:
   - It returns **every** eligible number with its rank in the seeded order, not rows 401 to 800. The table is
     overwritten in place, so rows added or removed since 2026-12-19 can shift ranks; an offset could then pull v1
     numbers into the holdout. Instead `outcome_v2.py` drops every number that is in v1's `sample.csv` and takes the
     first 400 that remain, in rank order. It reports how many v1 numbers were missing from the export or ranked past
     400 (a measure of drift since v1).
   - The one-row-per-number rule breaks ties on `created_at` with the row `id`, so two runs pick the same row.
   Output: public values only (publisher, normalized contract number, fiscal year, quarter, computed planned quarter
   end, forecast created_at, rank). Saved as `holdout.csv`. On 2026-12-19 about 1,150 numbers were eligible.
2. **Outcome (public, no production access):** full USAspending modification history per award, via the per-award
   download, as in v1. The v1 histories are cached and reused; only holdout awards are downloaded.

## Order of work (so no rule is chosen after seeing the holdout)
1. This plan passes review.
2. `outcome_v2.py` is written to the rules below, tested on the v1 sample, committed and pushed. Its commit is
   recorded in `findings-v2.md`.
3. Only then does Eric run `holdout-sample.sql`. The holdout is run once with that commit, unchanged. Any later change
   to the code is reported as a deviation, with the result both before and after it.

## Rules (fixed now)

### Finding the award
For each forecast number, in this order. A lookup that still errors after 3 tries stops the search at once: the result
is `lookup_failed` (unknown, never counted as missing), and no later step runs.
1. **Placeholder.** A number that contains `PCARD` or `CREDITCARD`, or has no digit at all (an office name, a company
   name, free text), is `placeholder`. It is counted but never looked up, and stays outside every denominator. Tested
   on the v1 sample, this flags 27 of the 98 not-found numbers and one number v1 "found": `FBI`, which matched a
   USAspending award whose ID is literally "FBI" and is almost certainly not the incumbent. A broader rule ("no run
   of 4 digits") was rejected because it flagged 19 real GSA schedule numbers such as `GS35F142BA`.
2. **As given.** Look the number up (contracts and IDVs). One award: use it. More than one: `ambiguous`, stop.
   None: go on.
3. **Split, order at the end.** Candidates are tails of length 13, 14, ... 18, shortest first, that leave at least 10
   characters before them and that match `^[A-Z0-9]{4,6}[0-9]{2}[A-Z]` from the tail's first character. Each
   candidate is looked up in turn: one award, use it; more than one, `ambiguous`, stop; none, try the next.
4. **Split, order at the start.** Same, for heads of length 13 to 18, shortest first, that leave at least 8 characters
   after them and match the same pattern from the number's first character (the case `75H71221F80018GS07F001GA`).
5. Still nothing: `not_found`.

Recorded for every forecast: which step found the award (`as_given`, `split_tail`, `split_head`). A history download
that fails after 3 tries is also `lookup_failed`, not `unknown`.

**Duplicates within a sample.** If two forecasts in the same sample resolve to the same award, both are kept as
separate forecasts. Each is judged against its own planned quarter. The count of awards shared this way is reported.

**Overlap with v1.** "The v1 sample's awards" are the USAspending award IDs that `outcome_v2.py` resolves on
`sample.csv` (step 2 of the order of work). A holdout forecast that resolves to one of them is `v1_overlap`: it is
left out of every holdout rate and median (contracts, vehicles and by publisher), since that award has already been
seen. It is not replaced from rank 401 onward. The count is reported. (In v1, `75H71124F80088`
appeared both on its own and inside a joined number.)

### The end date in force on Q
Q is the planned quarter end. Unchanged from v1 for awards: "the end date in force on Q" is the last non-empty current
end date recorded on or before Q, in transaction order. A row whose end date is earlier than its own action date is
skipped.

**Which end date.** If any row of an award's history has a period-of-performance current end date, that field is used
and the award is tagged `contract`. If none does but some row has `ordering_period_end_date`, that field is used and
the award is tagged `vehicle`. If neither field is ever filled, the award is tagged `no_end_date` and its outcome is
`unknown`. The rule never mixes the two fields within one award.

**Transaction order:** action date, then modification number compared as a number, then the end date in use for that
award (`outcome.py` breaks the last tie on the PoP end, which is empty on vehicles).

### Outcomes
Let E = the end date in force on Q. A **qualifying move** is a modification dated after Q whose end date (same field)
is later than E, more than 30 days past Q, and not earlier than its own action date. If several qualify, the first in
transaction order is used for "months past Q" (its new end minus Q) and "option exercise" (FPDS action type G). The
outcomes below cover every award with an E, and each award gets exactly one:
- **unknown**: E cannot be found (for example, the award started after Q, or `no_end_date`).
- **already_running_past_plan**: E is more than 90 days after Q.
- **kept_on**: E is within 90 days of Q (either side), and there is a qualifying move.
- **ran_to_plan**: E is within 90 days of Q, and there is no qualifying move.
- **ended_then_extended**: E is more than 90 days before Q, and there is a qualifying move. (In v1 these were
  counted as "kept past plan".)
- **ended_before_plan**: E is more than 90 days before Q, and there is no qualifying move.

Two changes from v1's code, both stated here before the run: a post-Q row whose end is earlier than its own action
date no longer counts as a move, and the outcome of a download failure is `lookup_failed`.

## What is reported

**Contracts are the headline. Vehicles are a separate table. There is no combined rate.** A vehicle's end date
measures something else (see "What this cannot say"), so the two are never pooled into one rate; combined counts
appear only in the data-quality table.

**Sizes.** Every rate is shown with its Wilson 95% interval, never alone. Three tiers, for every table: **full
sample** if the denominator is 100 or more, the bar v1 set and kept (v1 had 55 live at the quarter and withheld the
rate); only a full-sample contracts rate is a headline. With 30 to
99 it is shown, labelled "small sample", with its interval. Under 30: counts only. On v1's numbers, the holdout will
probably have fewer than 100 contracts live at the quarter, so headline 2 is likely to come out as "small sample".
That is reported as it falls.

**Headline 1 (holdout, contracts): where the planned quarter falls against the incumbent's end date.** Among decided
forecasts (every outcome except placeholder, ambiguous, not_found, lookup_failed, unknown and v1_overlap): the share
`already_running_past_plan`, the share `ended_before_plan` plus `ended_then_extended`, and the share within 90 days.
Medians, each with its n, and only if n is 10 or more: months from Q to E for `already_running_past_plan`; months
from E to Q for `ended_before_plan` plus `ended_then_extended`.

**Headline 2 (holdout, contracts): kept on at the quarter.** `kept_on` as a share of `ran_to_plan + kept_on`, plus the
median months past Q of the `kept_on` moves, with its n, only if n is 10 or more. The share of moves that were option exercises is a rate only if
`kept_on` is 30 or more; otherwise it is counts.

**Vehicles (holdout).** The same two tables for vehicles, under the same size rules, with the vehicle caveat printed
directly above them.

**By publisher.** One by-publisher table for contracts and a separate by-publisher table for vehicles, never pooled
across the two, under the same size rules.

**Check (original 400, labelled post hoc):** the same tables. If a holdout rate falls outside the original's 95%
interval, or the reverse, the report says so. This is an informal warning, not a test: two samples with the same true
rate trip it about 1 time in 6.

**Data-quality counts (both samples):** placeholder, ambiguous, not_found, lookup_failed, found by split, awards shared
within a sample, holdout awards shared with v1, v1 numbers missing from the holdout export or ranked past 400,
and contract / vehicle /
no_end_date. These feed the Mindy Institute report on USAspending gaps.

## What this cannot say (unchanged from v1, plus two)
- Whether a follow-on was awarded on time. For contracts, kept on shows only that the incumbent kept working. For
  vehicles it does not even show that (see the two vehicle caveats below).
- Forecasts are overwritten in place, so Q is the quarter in our copy today, not necessarily the first one published.
- Five publishers, mostly HHS and Navy. Not a statement about all agencies.
- **New: a vehicle's ordering period ending is not its work ending.** Orders placed before the end can run past it.
  For vehicles, the outcome measures the agency's ability to place new orders, not the incumbent's last day.
- **New: a vehicle number may stand for one task order.** Agencies often put the parent vehicle's number (a GSA
  Schedule running 5 to 20 years, or a multi-award IDIQ) on a forecast for a single task order's recompete. Then the
  planned quarter is compared with the wrong thing: the parent's long ordering period inflates
  `already_running_past_plan` (83 of 128 vehicles in v1), and an extension of the parent looks like `kept_on` even if
  that task ended. This is why vehicles are never pooled with contracts.

## Files
- **Written and committed first (step 2 above):** `outcome_v2.py`, which applies the rules above and reuses `outcome.py`'s
  download code and cache.
- **Run by Eric, read-only, after that commit:** `holdout-sample.sql`, output `holdout.csv`.
- **Outputs:** `outcome_v2_holdout.csv`, `outcome_v2_original.csv` and `findings-v2.md`.
