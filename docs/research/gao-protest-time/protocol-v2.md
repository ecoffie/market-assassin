# Study 5, v2 protocol: does a GAO protest buy the losing incumbent time?

**Registered 2026-12-11, before any v2 outcome was collected.** It was written after looking only at the data's shape:
- the GAO dataset's columns;
- how often decision texts name a solicitation number (most do) or a filing date (few do);
- whether USAspending's per-award download carries an end date on each action (it does).

The pilot's results (`findings.md`, 8 yes / 10 no / 20 unknown of 38) were known when this was written.

## Population (fixed)

- The **100 hand-verified incumbent protests** in `scripts/gao-incumbent-eval/labels.json`, drawn from the CC BY 4.0 dataset
  [KMisener90/GAO-Bid-Protest-Dataset](https://github.com/KMisener90/GAO-Bid-Protest-Dataset) at commit
  `fc0791030c6bcc2d4c4368a777ab58df4f198f6d` (CSV sha256 `6a7e01c4…8dda`).
- No case is added or dropped after collection.
- Every case ends as YES, NO, NOT AT RISK or UNDECIDABLE, with a written reason.
- If fewer than 50 cases are decidable, the result is reported as it stands. The population is not widened after the fact.

## Dates

- **D** = the decision's published date (dataset column).
- **F** = the protest filing date. Use the date stated in the decision text when it is a full date ("filed … on Month D, YYYY").
  Otherwise use D − 100 days, because GAO decides within 100 days of filing, so F ≥ D − 100. The row flags which source was used.
- **Window W** = [F, D + 180 days]: during the protest and the six months after the decision.

## Identifying the incumbent contract

Rules are applied in order:

1. **Office match (high).** A USAspending contract or IDV meets all of these:
   - its recipient name matches the protester's name (after normalising suffixes such as Inc. and LLC);
   - its PIID starts with the **office code of the solicitation the decision names** (the first 6 letters and digits of
     the RFP/RFQ number, e.g. `19AQMM` from `19AQMM24Q0080`, or `W91CRB` from `W91CRB-17-R-0001`);
   - it was live at F (start ≤ F, and end ≥ F − 30 days).
2. **Pilot match (medium).** The pilot's identification (`run.py`), kept only where the pilot already verified it: a complete PIID
   (9 or more characters) and a recipient name that matches the protester.
3. **Ties.** If several candidates qualify at the same level, take the one whose end date as of F falls soonest after F. If
   two candidates' end dates fall within 30 days of each other and they are different awards, the case is UNDECIDABLE
   ("ambiguous incumbent").

Task orders are the incumbent contract themselves (not their parent IDV).

## End date at filing

**E0** is the `period_of_performance_current_end_date` on the last action dated before F, taken from the award's full
transaction history (USAspending per-award download, `contract_transactions` file). If there is no earlier action, it is
the base award's end date.

## Outcomes

- **NOT AT RISK:** E0 > D + 180 days. The contract ran well past the protest anyway, so a protest could not buy time.
  Reported separately; not counted in the rate.
- **YES:** at least one of these happened in W:
  - an action set the current end date later than the latest end date before that action;
  - a new award went to the same recipient from the same office (same PIID office code), starting within 60 days of E0,
    and it is a bridge. A bridge means the description says bridge, extension, interim or continuation, or the award is
    ≤ 12 months and not competed.

  Each YES records its type: option exercise (action type "exercise an option"), a non-option extension modification
  (52.217-8 or other), or a bridge award. It also records the months added: the latest end date reached in W minus E0.
- **NO:** the full transaction history was read, no action in W moved the end date later, no bridge award was found,
  and E0 ≤ D + 180 days.
- **UNDECIDABLE:** no incumbent was identified, the incumbent is ambiguous, the history is unavailable or incomplete, or
  the actions in W are missing end dates. Every UNDECIDABLE row is kept with its reason; none are dropped.

## What is reported

- **Primary:** YES / (YES + NO) among decidable at-risk cases, reported **with and without option exercises**. A scheduled
  option is not time bought by a protest.
- Months added: the median and range over YES cases, by type.
- By GAO outcome (denied, sustained, dismissed): descriptive only. Sustained cases are too few to compare.
- Counts at every step: population, identified by each rule, NOT AT RISK, YES, NO, and UNDECIDABLE by reason.
- **Target:** at least 50 decidable cases (YES + NO). If the target is missed, that is stated plainly.

## Limits stated in advance

- Timing is not cause. An extension during a protest may have been planned anyway (agencies extend for many reasons),
  and the CICA stay is not visible in the data.
- F is an estimate for most cases.
- Name matching misses renamed or acquired firms. Those cases stay UNDECIDABLE; they are not matched by hand after the fact.
- The population skews to decided protests with a clearly named incumbent (85 of 100 denied).
