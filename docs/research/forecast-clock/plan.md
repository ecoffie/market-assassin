# Study 4: does the agency keep its own forecast quarter? (plan, frozen before data is pulled)

Status: **draft, for independent review (Antigravity) before anything runs.** Public USAspending data plus one
read-only production export (forecast rows Mindy already holds, which agencies publish). $0, no model calls.

## What is already known (issue #3150, candidate 2, measured 2026-12-07)
- Planned award dates are almost never filled: 64 of 37,738 forecast rows. Five publishers (Navy, HHS, DOJ, ONR, NRL)
  give a fiscal year and quarter for 4,108 incumbent-named forecasts; 1,917 planned quarters have already ended.
- Joined to `recompete_opportunities`, the planned quarter is more than 90 days **before** the contract's current end
  date in 39% of matched cases. That can mean the end date was extended after the forecast, or that the forecast was
  stale; a single snapshot cannot separate the two.
- Pull A (BigQuery modification history for a 400-forecast sample) was written on #3150 but never run.

## Question
When an agency forecast names an incumbent contract and gives a planned award quarter that has passed, did the agency
award on time, or keep the incumbent working past the planned quarter? If agencies routinely miss their own quarter
and extend, "the forecast says Q2" is a worse clock than it looks, and a challenger should plan for the bridge.

## Data
1. **Sample (one read-only production query, run by Eric):** `forecast-sample.sql` in this folder. It reproduces the
   #3150 sample rule: forecasts from Navy, HHS, DOJ, ONR, NRL with an incumbent contract number and a fiscal year and
   quarter whose end is before 2026-06-30 (at least 5 months ago, so the outcome can be seen); one row per normalized
   contract number, seeded order md5(contract number || publisher), first 400. Output columns are public values only:
   publisher, normalized contract number, fiscal year, quarter, computed planned quarter end, forecast created_at.
2. **Outcome (public, no production access):** for each contract number, the full USAspending modification history via
   the per-award download (`POST /api/v2/download/contract/`, the method `docs/research/gao-protest-time/end_dates.py`
   uses), which carries the end date recorded on every modification.

## Rule (fixed now)
For each contract, with Q = planned quarter end. "The end date in force on Q" is the last non-empty end date recorded on or
before Q, in transaction order (action date, then modification number), not the largest one: a modification can shorten
or correct an earlier end date. A row whose end date is earlier than its own action date is skipped (a modification
cannot set an end in the past; such rows restate an old date at closeout or are recording errors). Transaction order
is action date, then modification number compared as a number ('9' before '10'), then end date for rows tied on
both, so the last row is the same on every run.
- **not_found**: no USAspending award for the number (credit-card and placeholder numbers like `CREDITCARD`,
  `PCARD...` are expected here and counted, not dropped).
- **ended_before_plan**: the end date in force on Q, read from the history, is more than 90 days before Q, and no
  later modification moved it: the contract ran out before the planned award (forecast stale, or a gap).
- **ran_to_plan**: the end date in force on Q is within 90 days of Q and no modification dated after Q moved it
  later: consistent with an on-time award.
- **kept_past_plan**: a modification dated after Q moved the end date more than 30 days past Q. Recorded: how far
  past (months), and whether the move was an option exercise (FPDS action type G) or another action.
- **already_running_past_plan**: on Q the end date in force was already more than 90 days after Q (the forecast named
  a contract that was never ending in that quarter).
Headline: share kept_past_plan among contracts that were live at Q (ran_to_plan + kept_past_plan), with a 95%
interval, by publisher. Reported, not tuned. If fewer than 100 contracts are live at Q, the study says so and reports
counts only.

## What this cannot say
- Whether a follow-on was awarded on time. Kept_past_plan only shows the incumbent kept working; a follow-on can be
  awarded and still need a transition period. Matching follow-ons is study 3's job and is not attempted here.
- Forecasts are overwritten in place, so Q is the quarter in our copy today, not necessarily the first one published.
  A publisher that moves its quarter later makes kept_past_plan look smaller, not larger.
- Five publishers, mostly HHS and Navy. Not a statement about all agencies.

## Files (when run)
`forecast-sample.sql` (read-only, Eric runs), `outcome.py` (downloads and rule, cached), `outcome.csv`, `findings.md`.
