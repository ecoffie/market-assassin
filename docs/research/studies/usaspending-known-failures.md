# What USAspending gets wrong: the failures we have already measured

*Mindy Institute study 10. Draft, 2026-12-21. Not yet reviewed for publication. A living list: each entry is
something our own studies or benchmarks found, with the number and the file it came from. Nothing here is general
knowledge or guesswork; where an entry is not yet settled, it says so.*

## What to do differently

1. **Don't read a vehicle's end date as a contract end date.** IDIQs and BPAs have no period-of-performance end in
   USAspending, only an ordering-period end (128 of 400 forecast incumbents in Study 4). An ordering period ending
   does not mean the work ends.
2. **Don't treat the latest end date as the history.** The award API returns only the current end date; the per-award
   transaction download keeps the end date on every modification. Use the download for anything about extensions.
3. **Don't trust a single record, its NAICS and PSC codes least of all.** About 1 FY2026 record in 10 had an error
   of some kind in our samples. Where we broke the errors down, a wrong NAICS or PSC code was the most common kind (17 of
   28): milk coded as "oils and fats", an ambulance contract coded as a support service.
4. **Don't count DoD's last four months.** DoD awards reach USAspending about four months late, longer than the usual
   90 days. A DoD market looks like it collapsed in the most recent months when it did not.
5. **Don't use a parent-company total for revenue.** Querying by the parent-level recipient drops transactions
   recorded before the parent link existed: one company's FY2024 total came out 17% low.
6. **Don't expect USAspending to tell you who won the follow-on.** Follow-on contracts aren't linked to the contract
   they replace, and 39% of the recompetes we confirmed by hand went to a task order, a split, or an affiliate under a
   different company ID.
7. **Check the place of performance before mapping work.** Several records give the vendor's home office instead of
   the work site (a federal prison in New Jersey recorded at the vendor's town).

## The failures

Each entry: what is wrong, how big, how we know, and where the number comes from. The first four tables are about the
records themselves: the data agencies report to FPDS, as USAspending publishes it. "How the API behaves" is about how
USAspending serves those records. We don't assign fault within the record tables (see "How sure we are").

### Dates

| Failure | Measured | How we know | Source |
|---|---|---|---|
| Vehicles (IDIQs, BPAs) have no contract end date, only an ordering-period end | 128 of 400 forecast incumbents | per-award download, Study 4 | [`forecast-clock/findings.md`](../forecast-clock/findings.md) |
| The award API returns only the latest end date, not the end date at each modification | 20 of 38 GAO cases were undecidable until we used the per-award download | Study 5 | [`gao-protest-time/findings.md`](../gao-protest-time/findings.md) |
| End dates recorded earlier than the modification that records them (an end set in the past) | 53 of 1,779 modification rows | count in the cached histories; some may be closeout restatements, not errors, and the data can't tell which | [`gao-protest-time/findings.md`](../gao-protest-time/findings.md), `end_dates.py` |
| An end date with no modification behind it (one transaction stating a 2024 end; both end fields read 2025-09-22) | 1 hand-adjudicated case | hand check | `tasks/mindy-record-error-fixes-2026-12-06.md` |
| A start date a year early | found by the independent audit; not counted | blind relabel | `docs/benchmarks/GOVCON-BENCH-LEDGER.md` |
| DoD awards published about 4 months late, not the usual 90 days | live USAspending showed 11,142 DoD transactions for August 2026, about 3% of a normal DoD month; DoD obligations $2.9B in September and about $0 in October and November 2026, against $44.4B in June | live API, 2026-11-29 and 2026-12-10; cause not established | `tasks/awards-dod-publication-lag-2026-11-29.md`, [`dod-announcements/findings.md`](../dod-announcements/findings.md) |

### Codes and places

| Failure | Measured | How we know | Source |
|---|---|---|---|
| Record errors of any kind (code, recipient, place, date, offers) | about 1 FY2026 record in 10: ~151 estimated errors in 1,500 random records (held-out sample, 34 errors among 148 labelled); ~113 in 942 (fresh sample) | held-out labels drafted by a model and adjudicated, **not** independently audited; fresh labels audited blind by a model from another family (agreement 73 of 74; 61 of 64 on a third sample, fresh v3); not yet human-final | `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, ledger row 7 |
| Wrong NAICS or PSC code (the most common kind where we broke errors down) | 17 of 28 confirmed errors in the T3 tuning sample; the share is not yet measured on the held-out or fresh samples | labelled by models and checked by hand; not independently audited | `tasks/mindy-record-error-fixes-2026-12-06.md`, `docs/benchmarks/GOVCON-BENCH-LEDGER.md` |
| Place of performance is the vendor's office, not the work site (FCI Fort Dix recorded as Red Bank, NJ; FCI Pekin, IL as Mansfield, TX) | examples, not a rate | hand check | `tasks/mindy-record-error-fixes-2026-12-06.md` |

### Companies and amounts

| Failure | Measured | How we know | Source |
|---|---|---|---|
| A parent-level recipient query drops transactions from before the parent link existed | Cole Engineering FY2024: $89,406,657.66 (31 transactions) by parent id vs $107,598,563.25 (52) by UEI; 21 transactions, $18,191,905.59 (17%), missing | live API comparison, 2026-11-29 | `tasks/usaspending-live-vs-warehouse-audit-2026-11-29.md` |
| One company split across several parent records that differ only by legal suffix (`lockheed-martin-corp` vs `lockheed-martin-corporation`) | found in an audit of the top 40 by spend | audit, 2026-06-07 | `tasks/TODO-contractor-parent-uei-rollup.md` |
| Placeholder recipients instead of a company ("MISCELLANEOUS FOREIGN AWARDEES", "GPC ... CONSOLIDATED REPORTING") | 7 of 28 confirmed errors in one sample | hand-labelled | `tasks/mindy-record-error-fixes-2026-12-06.md` |
| A placeholder offer count (999 offers on one order) | 1 example | hand-labelled | same |
| An award whose ID is literally "FBI" (one modification, ended 2013) | 1 example | inspection, Study 4 | [`forecast-clock/outcome.csv`](../forecast-clock/outcome.csv) |

### Missing links

| Failure | Measured | How we know | Source |
|---|---|---|---|
| Follow-on contracts aren't linked to the contract they replace | 43 of 109 hand-confirmed recompetes (39%) went to a task order, a split, or an affiliate or joint venture under another company ID | hand labelling, GovCon-Bench | `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, ledger row 3 |
| Bridge and stopgap awards look exactly like follow-ons ($0-obligated stopgaps, sole-source "bridge" awards) | examples | hand labelling | `docs/benchmarks/GOVCON-BENCH-LEDGER.md` |

These are correct records, but they mislead anyone matching a contract to its replacement.

### How the API behaves

| Behaviour | Source |
|---|---|
| `generated_unique_award_id` is null in vehicle search results; `generated_internal_id` must be used | `docs/agents/data-sources.md` |
| Keyword search matches the exact phrase, so a long phrase can return nothing | `docs/DATA-SOURCES-REGISTRY.md` |
| Award search needs award type codes and can't mix contracts and vehicles in one call | `docs/DATA-SOURCES-REGISTRY.md` |
| The bulk download is slow (several minutes per award) and throttles parallel requests | Study 4 run, 2026-12-19 to 2026-12-20 |

These are limits to design around, not errors in the data.

## Inputs that don't line up with USAspending (not USAspending's fault)

- **Agency forecasts name contracts USAspending doesn't have.** 98 of 400 contract numbers (Study 4). Of those, 22
  are card or placeholder entries (`PCARD...`, `CREDITCARD`, `VARIOUS...`); counting every entry with no digit at all
  (office and company names such as `FBI`, `BOP`, `SAXMANONELLC`) gives 27. 44 join a vehicle number and an order
  number; splitting them recovered an order for 26, and 18 are confirmed not in USAspending.
- **Agency forecasts almost never fill the planned award date.** 64 of 37,738 forecast rows (ledger row 4).
- **GAO decisions cite only solicitation numbers.** Of 59 checked, 43 cite a solicitation and none cites a findable
  contract number (Study 5), so a protest can't be joined to the incumbent contract.

## What we got wrong ourselves, and fixed or flagged

A list of USAspending's failures has to be honest about ours. These looked like USAspending problems at first but
turned out to be in our own copy or our own reading:

- **Potential end dates.** The recompete-timing paper draft said no public dataset keeps the potential end date on
  every modification. The per-award download does: 194 of the 324 histories behind Study 4's original sample fill
  it (the awards in `forecast-clock/outcome_v2_original.csv`), and in 104 it changes from one modification to the
  next (`forecast-clock/potential_end_check.py check`, from the committed
  `forecast-clock/potential_end_extract.csv.gz`). An earlier count here, 194 of 322 and 103, was taken on a slightly
  different set of cached files. Corrected in the draft on 2026-12-21.
- **DoD gaps in our warehouse.** About 1.2 million DoD transactions from 2026-01-25 to 2026-05-03 were missing
  because of our own load window, not USAspending (`tasks/idv-vehicle-foundation/README.md`). An August window skip
  lost 2,217 rows, and 140 duplicate transactions counted $38,462,048.71 twice
  (`tasks/usaspending-live-vs-warehouse-audit-2026-11-29.md`).
- **Recompete set-aside always empty.** It is NULL on all 132,312 recompete rows. The note blames both the endpoint
  and our sync; not settled (`tasks/setaside-enrichment-scope-2026-07-29.md`).
- **Our stored follow-on links.** About 84% of 1,650 were wrong (ledger row 3).

## How sure we are

- Every count above is from our own studies, with the file it came from. Most are small samples or single examples.
  Only the overall record-error rate, the DoD lag, the vehicle end dates and the unlinked follow-ons have counts large
  enough to quote as rates. The share of errors that are wrong codes is from one sample of 28.
- The record-error counts rest on model-made labels. Only the fresh and fresh v3 samples were audited by a model from
  another family; the held-out sample behind the ~151 estimate was not. No sample is human-final yet.
- We don't say whose fault a record failure is. An agency's reporting error and a USAspending processing error look
  the same from outside.
- Not yet measured, so not listed: how far DoD's announced contract values differ from the public record (planned in
  `docs/research/dod-announcements/README.md`).

## What's left

- A person reviews the record-error labels (ledger row 7) before the record-error rate is quoted.
- Have a model from another family audit the held-out sample, and measure the share of wrong codes on it.
- Measure the share of end dates set in the past that are closeout restatements rather than errors.
- Measure announced DoD values against USAspending obligations.
- Add each new failure here as studies find it, with its number and source.
