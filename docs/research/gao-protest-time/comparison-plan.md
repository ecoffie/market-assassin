# Study 5 comparison group: plan (frozen before any control is pulled)

Status: **draft, for independent review (Antigravity) before anything runs.** $0: public USAspending data only.

## Question
16 of 33 protested incumbent contracts kept working past their end date other than a routine option year
(`end_dates.csv`). Is that more than contracts nobody protested? Without this, 48% is a description, not an effect.

## Controls
For each of the 33 protested contracts that were running at the estimated filing date, pick **3** unprotested contracts:
- same awarding sub-agency and same award type (definitive contract, delivery/task order, purchase order);
- total obligation within a factor of 2 (half to double);
- current end date, as of the matching date, within 90 days of the protested contract's `end_before_filing`;
- recipient is not a protester in the loaded GAO decisions dataset (the full KMisener90 set, not just the 100 labels)
  within 2 years of that end date, and is not the protested contract's own recipient;
- chosen at random among eligible candidates: order by md5(award id + protested b_number), take the first 3. No
  candidate is looked at before it is picked.
Candidates come from USAspending `search/spending_by_award` (filters: agency, award type, amount range, time period).
If fewer than 3 qualify, widen the end-date window to 180 days, then the amount band to 4x; every widening is logged.

## Pseudo filing date
A control has no protest, so it gets the same lead time: control filing date = control `end_before` minus
(protested `end_before_filing` minus protested `filing_date_est`). Controls ending before that date are dropped
(the protested side dropped 5 the same way).

## Measurement
Exactly the `end_dates.py` rule, unchanged: first end-date move within 365 days of the (pseudo) filing date; FPDS
action type G = option, otherwise extension; plus the same bridge-award search as `run.py` (`search_after`), so a
bridge on either side is found the same way. Outcome per contract: **kept working** = extension, short option
(6 months or less) or bridge award.

## Pass mark (fixed now)
- Report kept-working share for protested (16/33) and controls (x/~99), and the difference with a 95% bootstrap
  interval resampling matched sets (protested contract plus its controls).
- Say "protested incumbents were kept on more often" only if the interval excludes 0. Otherwise report "no
  difference detected" and the interval. With 33 matched sets the smallest difference this can detect is roughly
  25 percentage points; smaller real effects will read as "no difference detected".
- Secondary, reported but not used for the claim: extensions only (excluding short options), and the timing of the
  first move.

## What this still cannot say
Matching on agency, type, size and end date does not make controls identical: a protested contract was already being
recompeted, and many controls may not be. A recompete in progress alone can cause bridges. If time allows, a second
control arm restricted to controls whose follow-on was awarded within 12 months (a recompete was happening) is the
fairer comparison; it is reported separately and not used for the frozen claim.

## Files (when run)
`comparison.py` (pull and match controls, cached), `comparison.csv` (one row per control with its matched b_number and
every widening), results appended to `findings.md`.
