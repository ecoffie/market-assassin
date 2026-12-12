# DoD's blind spot: first results (2026-12-10)

Inputs: 3,000 war.gov "Contracts for <date>" announcements (2014-10-01 to 2026-12-04), parsed to 41,188 award
paragraphs with a contract number (`awards.csv.gz`), matched read-only against the BigQuery `awards` warehouse
(transaction grain) by Codex Local (#3158; outputs `bq-match.csv`, `bq-frontier.csv`, `bq-run.json` in draft PR #3161).
Scored with `scripts/dod-announcements/score.mts` -> `score.json`. Headline numbers below are reproduced by
`scripts/dod-announcements/headline.mts` -> `headline.json` (unit test `tests/unit/dod-announcements-headline.unit.test.ts`).
They are de-duplicated: first row per (contract number, amount), because war.gov reposts awards
(40,227 unique of 41,188 rows with a contract number). Every announcement appears in the match file once
(`missing_from_match_file` = 0).

## What the data shows

1. **Once DoD's data lands, the announcement and the public record agree.** FY2016-FY2025: 87-95% of announced awards
   have a warehouse transaction within 30 days of the announcement date, and for matched awards the nearest
   transaction is dated the same day (median 0 days; 96.3% within 7 days, n = 31,271; `headline.json`
   `matched_fy2016_2025_gap`). FY match rates (unique, visible/announced): FY2016 87.0%, FY2017 90.4, FY2018 90.9,
   FY2019 92.6, FY2020 93.5, FY2021 93.0, FY2022 93.3, FY2023 94.9, FY2024 95.2, FY2025 94.9, FY2026 75.9.
2. **The last three months are mostly not matched in the warehouse.** Of 911 unique announced awards with a contract
   number since 2026-09-01, 63 have a warehouse transaction within 30 days of the announcement date. **848 announced
   DoD awards have no warehouse match within that 30-day window** (warehouse snapshot 2026-12-07; the window is the
   rule, so this is not a claim that they are absent from the public record: 239 of the 848 have warehouse
   transactions outside the window, and 151 were announced after 2026-11-07, so their 30-day follow-up window was not
   complete at the snapshot; `headline.json` `since_window`). Visible / announced by announcement month: Jul 270/283 (95%),
   Aug 247/303 (82%), Sep 62/561 (11%), Oct 0/159, Nov 1/165 (0.6%), Dec 0/26 (to Dec 4); all in
   `headline.json` `by_month_2025_01_on`.
3. **It is DoD's posting delay, not a stale warehouse.** Live USAspending (spending_over_time, contracts, checked
   2026-12-10) shows DoD obligations of $44.4B in June, $46.1B in July, $32.8B in August, $2.9B in September and about
   $0 in October and November 2026, while VA shows $15.8B in September and $5.9B in October. The warehouse frontier
   (`bq-frontier.csv`) has the same shape: 377,894 DoD transactions in July, 314,650 in August, 26,884 in September,
   18 in October.

## Dollars with no warehouse match in 30 days (announced face value, not obligations)

Of the 848 unique awards since 2026-09-01 with no warehouse match within 30 days at the 2026-12-07 snapshot
(`headline.json` `since_window`; 5 of the 848 parse to amounts under $7.5M, so no universal dollar floor is claimed):

- **759 single-contract awards, $131,231,832,298 announced**: new 449 / $83,821,934,690; modification 211 /
  $36,386,251,734; order 99 / $11,023,645,874. This is announced value, not money obligated. An order that also names
  its parent vehicle (exactly one order plus one D/A/G vehicle number) is one award, not a shared ceiling
  (`isSharedCeiling`; Codex review on PR #3188 moved 80 such rows here).
- **89 multiple-award contracts**, reported as a row count only. A multiple-award ceiling is shared by every awardee
  (and can repeat under several primary contract numbers), so no ceiling total is computed or reported.

## For customers

Anyone tracking DoD through USAspending is about three months behind, and the gap opens over the fiscal year-end
surge. The daily announcement is a public same-day record of DoD awards (DoD announces awards at or above its reporting
threshold). Mindy reads it by
email (#3056, #3167) and has the 12-year archive.

## Caveats (must stay with any published number)

- **De-duplication rule.** Each (contract number, amount) pair is counted once across the archive, which removes war.gov reposts but would also merge two genuinely separate actions on the same contract for the same amount on different days; a row with a missing amount counts as $0 in dollar sums (Reviewer A, PR #3188).
- **Announced dollars are face value.** Reposts are removed (first (contract number, amount) pair kept) and
  multiple-award ceilings are excluded from sums, but one FY2022 paragraph still parses to $49 trillion: the dollar
  figures above are limited to the window since 2026-09-01, and any longer-range dollar sum needs an amount cap first.
- **FY2015 is a warehouse coverage gap, not a DoD delay** (FY2015: 133 of 3,222, 4.1%). The warehouse's transactions
  for these contracts start on 2015-10-01 (FY2016). Checked on live USAspending: FA880615C0001 (announced
  2014-11-06) has 824 warehouse transactions but the first is 2015-10-01, while USAspending shows its start date as
  2014-11-06; W912DS15C0004 (announced 2014-12-09, live start 2014-12-09) has its first warehouse action on
  2016-04-13; W909MY15C0027 (announced and live start 2015-09-02) first appears in the warehouse 2015-10-30.
  Exclude FY2015 from trend charts. FY2027 (October 2026 onward) is the same blind spot as the last three months.
- A match is by contract number plus a 30-day window around the announcement date; an unmatched award may post
  later under the same number, or under a different number.
- "Not visible" means no warehouse match within 30 days at the 2026-12-07 warehouse snapshot (live USAspending was
  checked 2026-12-10). The newest announcements (after 2026-11-07, 151 of the 848) had an incomplete 30-day window.

## Still to do before publishing

Charts (match rate by announcement month; delay curve), a re-run in about 90 days showing the Sep-Nov awards
arriving, the daily-arrival check of Mindy's own intake (production, Eric's go), and Eric's sign-off.
