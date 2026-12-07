# Mindy Institute study: DoD contract announcements vs USAspending

**Status:** collecting data (2026-12-07). **Owner:** GovCon-Bench session. Becomes an Institute paper
(`src/content/institute/`) once the numbers are in; publishing is Eric's call.

## Question
DoD announces every award of $7.5M and up on war.gov, usually the same business day. The same awards reach
USAspending later. How much later, and how much is missing in between? Any tool built only on USAspending is blind
for that gap. Mindy reads the announcements directly (inbound intake, in quarantine since 2026-12-07).

## What we measure (FY2015 to now)
1. **Delay:** days from announcement to the first USAspending transaction for the same contract number
   (median and distribution; by year, by military department, by contract type).
2. **Coverage over time:** share of announced contracts present in USAspending 30 / 90 / 180 / 365 days later, and
   share never matched (with the reason when known: classified, number typo, order under an IDV, not yet posted).
3. **Value:** announced amount (often a ceiling) vs dollars obligated in USAspending.
4. **Recent blind spot:** for the last 12 months, the dollars announced but not yet in USAspending, by month.

Unknown is never zero: an unmatched contract is reported as unmatched, never as a zero-dollar award.

## Data
- `raw/FY<yyyy>.jsonl.gz`: war.gov announcement text, one entry per paragraph, from
  `scripts/dod-announcements/fetch-war-gov.mts` (run on a normal machine; war.gov blocks cloud IPs).
- Contract numbers, companies, amounts and service extracted by `scripts/dod-announcements/parse.mts` (planned).
- USAspending side: one read-only query on `market-assasin.usaspending.awards` (FY2015+), run by Codex Local with
  the read-only service account, dry run first, 10 GB byte cap, same procedure as GovCon-Bench T6.

## Charts (planned)
- Delay distribution (histogram of days, one bar per week) with the median marked.
- Coverage curve: % of announced contracts visible in USAspending by days since announcement, one line per year.
- Monthly bars, last 12 months: dollars announced vs dollars visible in USAspending today.
