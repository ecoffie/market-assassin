# DoD's blind spot: first results (2026-12-10)

Inputs: 3,000 war.gov "Contracts for <date>" announcements (2014-10-01 to 2026-12-04), parsed to 41,188 award
paragraphs with a contract number (`awards.csv.gz`), matched read-only against the BigQuery `awards` warehouse
(transaction grain) by Codex Local (#3158; outputs `bq-match.csv`, `bq-frontier.csv`, `bq-run.json` in draft PR #3161).
Scored with `scripts/dod-announcements/score.mts` -> `score.json`. Every announcement appears in the match file once
(`missing_from_match_file` = 0).

## What the data shows

1. **Once DoD's data lands, the announcement and the public record agree.** FY2016-FY2025: 87-95% of announced awards
   have a warehouse transaction within 30 days of the announcement date, and for matched awards the nearest
   transaction is dated the same day (median 0 days; 95.6% within 7 days, n = 34,296).
2. **The last three months are nearly invisible in the public record.** Of 1,015 announced awards with a contract
   number since 2026-09-01, 69 have a transaction within 30 days in the warehouse: **946 announced DoD awards
   (each $7.5M or more) are not yet visible**. Match rate by announcement month: Jul 95%, Aug 82%, Sep 10%, Oct 0%,
   Nov 0.6%, Dec 0% (to Dec 4).
3. **It is DoD's posting delay, not a stale warehouse.** Live USAspending (spending_over_time, contracts, checked
   2026-12-10) shows DoD obligations of $44.4B in June, $46.1B in July, $32.8B in August, $2.9B in September and about
   $0 in October and November 2026, while VA shows $15.8B in September and $5.9B in October. The warehouse frontier
   (`bq-frontier.csv`) has the same shape: 377,894 DoD transactions in July, 314,650 in August, 26,884 in September,
   18 in October.

## For customers

Anyone tracking DoD through USAspending is about three months behind, and the gap opens over the fiscal year-end
surge. The daily announcement is the only public same-day record of DoD awards of $7.5M or more. Mindy reads it by
email (#3056, #3167) and has the 12-year archive.

## Caveats (must stay with any published number)

- **Announced dollar totals are not usable as-is.** One FY2022 paragraph parses to $49 trillion, and multiple-award
  ceilings repeat across announcements (MDA SHIELD's $151B appears twice). Publish counts and matched obligations,
  not summed announced values, until amounts are de-duplicated and capped.
- **FY2015 matches only 4.1%** although 90% of its contracts are known to the warehouse: the warehouse's FY2015
  transactions look incomplete. Leave FY2015 out of trend charts until explained.
- A match is by contract number plus a 30-day window around the announcement date; an unmatched award may post
  later under the same number, or under a different number.
- "Not yet visible" is measured on 2026-12-07 (warehouse) and 2026-12-10 (live USAspending).

## Still to do before publishing

Charts (match rate by announcement month; delay curve), a re-run in about 90 days showing the Sep-Nov awards
arriving, the daily-arrival check of Mindy's own intake (production, Eric's go), and Eric's sign-off.
