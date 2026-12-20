# Study 4: does the agency keep its own forecast quarter? Findings (2026-12-20)

*Mindy Institute study 4. Draft, not yet reviewed for publication. Method fixed in advance in [`plan.md`](plan.md).*

## What to do differently

1. **Don't read a forecast's planned award quarter as the date the incumbent's work ends.** In this sample it usually
   wasn't. Of the 166 forecasts we could decide under the plan's rule, the incumbent contract was still set to run more
   than 3 months past the planned quarter in 81 (a median of 9 months past). In 30 it had already ended more than
   3 months before the planned quarter; 27 stayed ended (a median of 14 months before), and 3 were revived and extended
   later. Only 55 were ending within 3 months of it.
2. **Look up the contract itself.** Its end date and its modification history (USAspending, free) tell you more about
   when the work is up than the forecast quarter does.
3. **When the contract really is ending at the planned quarter, expect the incumbent may be kept on.** Of those 55,
   11 were kept working past the planned quarter, a median of 8.5 months, 6 of them through an option exercise. That
   is a count, not a rate: the plan says to report counts only when fewer than 100 contracts are live at the planned
   quarter.
4. **Expect some forecasts to name no usable contract.** 98 of 400 contract numbers aren't in USAspending at all.

## What we found

Sample: 400 forecasts from five publishers (239 HHS, 104 Navy, 54 DOJ, 3 ONR) whose planned quarter ended before
2026-06-30, drawn by [`forecast-sample.sql`](forecast-sample.sql) (run read-only by Eric on 2026-12-19, results in
[`sample-results.md`](sample-results.md)). Each contract's full modification history came from USAspending's public
per-award download; [`outcome.py`](outcome.py) applies the plan's rule unchanged. Per-forecast results:
[`outcome.csv`](outcome.csv).

| Outcome (plan's rule) | Forecasts |
|---|---|
| Contract already set to run more than 3 months past the planned quarter | 81 |
| Contract ending within 3 months of the planned quarter, not extended past it | 44 |
| Contract ending within 3 months of the planned quarter, then kept on more than 30 days past it | 11 |
| Contract ended more than 3 months before the planned quarter, then extended more than 30 days past it | 3 |
| Contract had already ended more than 3 months before the planned quarter | 27 |
| Contract number not in USAspending | 98 |
| Contract number matches more than one award | 2 |
| Unknown: no end date in force on the planned quarter | 134 |
| **All** | **400** |

By publisher, kept on among contracts ending within 3 months of the planned quarter: HHS 7 of 28, Navy 2 of 24, DOJ 2
of 3, ONR 0 of 0.

**A note on the plan's labels.** The plan's "kept past plan" label covers any modification after the planned quarter
that moves the end date more than 30 days past it, so it also catches 3 contracts that had already ended 4 to 10 months
before the quarter and were later extended (`M0026424F0179`, `75H71124P00392`, `75H70519C00004`). Read literally, the
plan's headline (kept past plan among ran to plan plus kept past plan) is 14 of 58. Those 3 were not live at the
quarter, so the figures above report them separately: 11 of 55. Found in review (Codex, PR #3525).

**Why 134 are unknown.** 128 are indefinite-delivery vehicles and blanket purchase agreements. USAspending leaves
their period-of-performance end empty and records an ordering-period end instead, and the plan's rule reads only the
period-of-performance end. The other 6 started after their planned quarter, so no end date was in force on it.

**Why 98 aren't found.** 22 are card or placeholder entries (`PCARD...`, `CREDITCARD`, `VARIOUS...`). 44 are longer
than a single contract number, and many look like a parent vehicle number joined to an order number (for example
`N0017819D8844N0001421F3000`), which suggests the agency field or our normalization joins two numbers. The rest are
numbers USAspending doesn't have.

## Secondary look: the 128 vehicles (not in the plan)

This rule was chosen after seeing the data, so it is exploratory and not part of the headline. Reading the
ordering-period end in place of the period-of-performance end for the 128 vehicles gives: 83 already set to run past
the planned quarter, 27 ended before it, 12 ran to it, 6 kept past it. The same pattern as the main result: the
planned quarter mostly does not line up with the end of the incumbent vehicle.

## Secondary look: the joined contract numbers (not in the plan, 2026-12-20)

44 of the 98 not-found numbers are longer than one contract number. Splitting each into a parent vehicle and an order
number and looking up the order part in USAspending recovered an order for 26 (17 Navy, 5 HHS, 1 ONR among the 23
unambiguous ones). 3 matched more than one award, 2 had no end date in force on the planned quarter, and 18 were still
not found (several are free text, such as a note that "various contracts will be placed against this BAA").

Of the 21 recovered orders the rule could decide:

| Outcome | Orders |
|---|---|
| Ending within 3 months of the planned quarter, not extended past it | 10 |
| Ending within 3 months of the planned quarter, then kept on (15 months, by option) | 1 |
| Already set to run more than 3 months past the planned quarter | 2 |
| Ended more than 3 months before the planned quarter | 7 |
| Ended more than 3 months before, then extended later | 1 |

These orders track the planned quarter more closely than the main sample (11 of 21 ending within 3 months, against
55 of 166), but the group is small, mostly Navy, and the split is our reading of which number is the incumbent order.
They are not added to the headline: the split rule was chosen after seeing the data, and at least one recovered order
(`75H71124F80088`) also appears in the sample as its own forecast. Script: `split_numbers.py`; results: `split_numbers.csv` (with each planned quarter, so the kept-on order `N0042125F0038` and the ended-then-extended order `N0001920F0123` can be checked from the file alone). A failed USAspending lookup is now recorded as `lookup_failed`, never as not found. On the re-run no lookup failed and every outcome was the same, so the 18 are confirmed not found.

## How sure we are

- The rule was fixed and reviewed before the data was pulled ([`plan.md`](plan.md)), including the end-date-in-force
  correction from review (last recorded end, skipping ends dated before their own modification).
- Five publishers, mostly HHS and Navy. Not a statement about all agencies.
- Forecasts are overwritten in place, so the planned quarter is the one in our copy now, not necessarily the first one
  published. A publisher that moves its quarter later makes "kept past plan" look smaller, not larger.
- "Already set to run past the planned quarter" doesn't say the forecast was wrong. An agency can plan to award a
  follow-on well before the old contract ends. It says the forecast quarter is not the incumbent's end date.
- Kept past plan shows the incumbent kept working, not that the follow-on was late; a follow-on can be awarded and
  still need a transition period.

## What's left

- Decide whether the ordering-period end belongs in the rule for vehicles; if so, write it into a new plan version
  and re-run before quoting a combined number.
- A larger sample, if more than 100 live-at-quarter contracts are needed for a rate.
