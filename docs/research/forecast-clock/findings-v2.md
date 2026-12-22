# Study 4 v2: does the agency keep its own forecast quarter? Holdout findings (2026-12-22)

*Mindy Institute study 4, second run. Draft, not yet reviewed for publication. Rules frozen in advance in
[`plan-v2.md`](plan-v2.md) (Antigravity review 3: PASS). The headline comes from a fresh holdout of 400 forecasts that
no one had looked at; the original 400 are shown beside it as a check, labelled post hoc.*

## What to do differently

1. **Don't read a forecast's planned award quarter as the date the incumbent's work ends.** On the fresh holdout, for
   contracts (not vehicles), the incumbent was still set to run more than 3 months past the planned quarter in
   **93 of 190 (49%, 95% interval 42 to 56%)**, a median of 9.8 months past it. In **31 of 190 (16%, 12 to 22%)** it had
   already ended more than 3 months before (a median of 12.6 months). Only **66 of 190 (35%, 28 to 42%)** were ending
   within 3 months of the planned quarter. The original 400 give the same picture on every one of these rates
   (table below); by publisher, one of these three differs (HHS, ended before), and so does Navy's kept-on rate in
   point 3 (see the check below).
2. **Look up the contract itself.** Its end date and modification history (USAspending's per-award download, free) say
   more about when the work is up than the forecast quarter does.
3. **When the contract really is ending at the planned quarter, expect it may be kept on.** Of those 66, **15 (23%,
   14 to 34%)** were kept working more than 30 days past it, a median of 9.0 months; 5 of the 15 were option exercises.
   This is a *small sample* (fewer than 100), as the plan predicted, so read it as "about 1 in 4 or 5, give or take".
4. **Don't treat the overall split as uniform across publishers.** Only two publishers had enough decided contracts
   for a rate, and they looked different here. HHS contracts were already running past the planned quarter in 71 of
   115 (62%, 53 to 70%, full sample), against Navy's 16 of 64 (25%, 16 to 37%, small sample). Another 17 of Navy's 64
   (26.6%, 17.3 to 38.5%) had already ended more than 3 months before the quarter, so about half of Navy's still missed
   it. DOJ (9 decided) and ONR (2) are too small for rates. The two feeds also differ in fiscal-year mix (58 of Navy's
   64 are FY2026; 91 of HHS's 115 are FY2024 or FY2025). Treat this as a difference between HHS and Navy in this
   sample, not a rule about every agency.
5. **Treat IDIQs and BPAs separately.** Their only end date in USAspending is the ordering period, which is not when the
   work ends, and the forecast may name a parent vehicle for a single task order. Their numbers are below, apart.

## How this was run
- **Sample:** [`holdout-sample.sql`](holdout-sample.sql), run read-only on production by Eric on 2026-12-21 at 09:26Z,
  unmodified (SHA-256 of the output `79a47984…f0e3`, [`holdout.csv`](holdout.csv), 1,148 eligible numbers).
  [`outcome_v2.py`](outcome_v2.py) dropped every number in v1's [`sample.csv`](sample.csv) and took the next 400 in
  the seeded order: ranks 401 to 800. Drift since v1: 0 v1 numbers missing from the export, 0 ranked past 400.
- **Code frozen before the pull:** `outcome_v2.py` at commit `72b2c2b76`. It differs from the first frozen commit
  `14d9c7e1a` only by #3550, found by Codex and fixed before `holdout.csv` existed: two forecasts resolving to the
  same looked-up number (the cache file's name) could read a half-written cache file. The v1 outputs were byte-identical before and after that fix. No change was
  made before or during the holdout run.
- **Post-run change, reported as the plan requires:** #3601 fixes the two minor code notes on #3550 (a wasted wait after
  the last retry; test globals not restored). Both samples' outputs are byte-identical before and after.
- **One run, restarted:** the per-award downloads are slow (about 20 to 30 an hour), and background jobs here stop
  after 2 hours, so the same command at the same commit was restarted 8 times (the first restart was stopped by the
  environment with no output). Finished downloads are cached and reused; the final run did every lookup itself and
  wrote the outputs once. Outputs: [`outcome_v2_holdout.csv`](outcome_v2_holdout.csv),
  [`outcome_v2_holdout.json`](outcome_v2_holdout.json); original: [`outcome_v2_original.csv`](outcome_v2_original.csv).
- **Every forecast accounted for (400):** already running past plan 165, ran to plan 70, ended before plan 59, kept on
  20, ended then extended 1, not found 46, placeholder 17, ambiguous 12, unknown 8, overlap with v1 2. No lookup failed.
- Tables below are printed by [`report_v2.py`](report_v2.py) from the two JSON files.
- Medians are taken over each row's months rounded to 0.1, not over days; in two even-n cells (holdout HHS contracts
  ended before; original vehicles already running) this gives 0.1 month less than the median of days would. No
  headline median changes.

## Holdout vs original: the informal check
The plan's check (each sample's rate against the other's 95% interval) was run on every rate with an interval, overall
and by publisher: 21 comparable pairs, 4 flagged. That is about the 1 in 6 the plan expects by chance alone between two
samples with the same true rate, so it is an informal warning, not a finding.
- **Overall contracts:** every rate agrees.
- **Overall vehicles:** one flag. Within 3 months of the planned quarter: holdout 24 of 125, 19.2% [13.3, 27.0];
  original 17 of 130, 13.1% [8.3, 19.9]. 13.1% is just below the holdout's interval.
- **By publisher, three flags:**
  - HHS contracts, ended more than 3 months before Q (full sample in both): holdout 14 of 115, 12.2% [7.4, 19.4];
    original 21 of 110, 19.1% [12.8, 27.4].
  - Navy contracts, kept on at the quarter (small sample in both): holdout 8 of 31, 25.8% [13.7, 43.2]; original
    3 of 32, 9.4% [3.2, 24.2].
  - Navy vehicles, within 3 months of Q (small sample in both): holdout 11 of 40, 27.5% [16.1, 42.8]; original
    3 of 30, 10.0% [3.5, 25.6].
- The HHS vs Navy gap in "already running past the planned quarter" holds in both samples.

## Contracts (holdout): the headline

Decided: 190

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 93 of 190 = 48.9% [41.9, 56.0] (full sample) |
| Within 90 days of Q | 66 of 190 = 34.7% [28.3, 41.7] (full sample) |
| Ended more than 90 days before Q | 31 of 190 = 16.3% [11.7, 22.2] (full sample) |
| Median months, Q to E (already running) | 9.8 (n=93) |
| Median months, E to Q (ended before) | 12.6 (n=31) |
| Kept on at the quarter (of those within 90 days) | 15 of 66 = 22.7% [14.3, 34.2] (small sample) |
| Median months past Q of the kept-on moves | 9.0 (n=15) |
| Kept-on moves that were option exercises | 5 of 15 (counts only) |

### contracts: holdout vs original, all publishers

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 93 of 190 = 48.9% [41.9, 56.0] (full sample) | 84 of 187 = 44.9% [38.0, 52.1] (full sample) | consistent |
| Within 90 days of Q | 66 of 190 = 34.7% [28.3, 41.7] (full sample) | 66 of 187 = 35.3% [28.8, 42.4] (full sample) | consistent |
| Ended more than 90 days before Q | 31 of 190 = 16.3% [11.7, 22.2] (full sample) | 37 of 187 = 19.8% [14.7, 26.1] (full sample) | consistent |
| Kept on at the quarter | 15 of 66 = 22.7% [14.3, 34.2] (small sample) | 12 of 66 = 18.2% [10.7, 29.1] (small sample) | consistent |

### contracts: holdout by publisher

**DOJ**

Decided: 9

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 6 of 9 (counts only) |
| Within 90 days of Q | 3 of 9 (counts only) |
| Ended more than 90 days before Q | 0 of 9 (counts only) |
| Median months, Q to E (already running) | — (n=6, under 10) |
| Median months, E to Q (ended before) | — (n=0, under 10) |
| Kept on at the quarter (of those within 90 days) | 1 of 3 (counts only) |
| Median months past Q of the kept-on moves | — (n=1, under 10) |
| Kept-on moves that were option exercises | 0 of 1 (counts only) |

**HHS**

Decided: 115

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 71 of 115 = 61.7% [52.6, 70.1] (full sample) |
| Within 90 days of Q | 30 of 115 = 26.1% [18.9, 34.8] (full sample) |
| Ended more than 90 days before Q | 14 of 115 = 12.2% [7.4, 19.4] (full sample) |
| Median months, Q to E (already running) | 10.0 (n=71) |
| Median months, E to Q (ended before) | 12.8 (n=14) |
| Kept on at the quarter (of those within 90 days) | 5 of 30 = 16.7% [7.3, 33.6] (small sample) |
| Median months past Q of the kept-on moves | — (n=5, under 10) |
| Kept-on moves that were option exercises | 3 of 5 (counts only) |

**NAVY**

Decided: 64

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 16 of 64 = 25.0% [16.0, 36.8] (small sample) |
| Within 90 days of Q | 31 of 64 = 48.4% [36.6, 60.4] (small sample) |
| Ended more than 90 days before Q | 17 of 64 = 26.6% [17.3, 38.5] (small sample) |
| Median months, Q to E (already running) | 7.9 (n=16) |
| Median months, E to Q (ended before) | 12.6 (n=17) |
| Kept on at the quarter (of those within 90 days) | 8 of 31 = 25.8% [13.7, 43.2] (small sample) |
| Median months past Q of the kept-on moves | — (n=8, under 10) |
| Kept-on moves that were option exercises | 1 of 8 (counts only) |

**ONR**

Decided: 2

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 0 of 2 (counts only) |
| Within 90 days of Q | 2 of 2 (counts only) |
| Ended more than 90 days before Q | 0 of 2 (counts only) |
| Median months, Q to E (already running) | — (n=0, under 10) |
| Median months, E to Q (ended before) | — (n=0, under 10) |
| Kept on at the quarter (of those within 90 days) | 1 of 2 (counts only) |
| Median months past Q of the kept-on moves | — (n=1, under 10) |
| Kept-on moves that were option exercises | 1 of 1 (counts only) |

### contracts: holdout vs original, by publisher

**DOJ**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 6 of 9 (counts only) | 8 of 11 (counts only) | not compared (counts only) |
| Within 90 days of Q | 3 of 9 (counts only) | 3 of 11 (counts only) | not compared (counts only) |
| Ended more than 90 days before Q | 0 of 9 (counts only) | 0 of 11 (counts only) | not compared (counts only) |
| Kept on at the quarter | 1 of 3 (counts only) | 2 of 3 (counts only) | not compared (counts only) |

**HHS**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 71 of 115 = 61.7% [52.6, 70.1] (full sample) | 59 of 110 = 53.6% [44.4, 62.7] (full sample) | consistent |
| Within 90 days of Q | 30 of 115 = 26.1% [18.9, 34.8] (full sample) | 30 of 110 = 27.3% [19.8, 36.3] (full sample) | consistent |
| Ended more than 90 days before Q | 14 of 115 = 12.2% [7.4, 19.4] (full sample) | 21 of 110 = 19.1% [12.8, 27.4] (full sample) | FLAG: outside the other interval |
| Kept on at the quarter | 5 of 30 = 16.7% [7.3, 33.6] (small sample) | 7 of 30 = 23.3% [11.8, 40.9] (small sample) | consistent |

**NAVY**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 16 of 64 = 25.0% [16.0, 36.8] (small sample) | 17 of 65 = 26.2% [17.0, 38.0] (small sample) | consistent |
| Within 90 days of Q | 31 of 64 = 48.4% [36.6, 60.4] (small sample) | 32 of 65 = 49.2% [37.5, 61.1] (small sample) | consistent |
| Ended more than 90 days before Q | 17 of 64 = 26.6% [17.3, 38.5] (small sample) | 16 of 65 = 24.6% [15.8, 36.3] (small sample) | consistent |
| Kept on at the quarter | 8 of 31 = 25.8% [13.7, 43.2] (small sample) | 3 of 32 = 9.4% [3.2, 24.2] (small sample) | FLAG: outside the other interval |

**ONR**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 0 of 2 (counts only) | 0 of 1 (counts only) | not compared (counts only) |
| Within 90 days of Q | 2 of 2 (counts only) | 1 of 1 (counts only) | not compared (counts only) |
| Ended more than 90 days before Q | 0 of 2 (counts only) | 0 of 1 (counts only) | not compared (counts only) |
| Kept on at the quarter | 1 of 2 (counts only) | 0 of 1 (counts only) | not compared (counts only) |

### contracts: original (post hoc), all publishers and by publisher

**All**

Decided: 187

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 84 of 187 = 44.9% [38.0, 52.1] (full sample) |
| Within 90 days of Q | 66 of 187 = 35.3% [28.8, 42.4] (full sample) |
| Ended more than 90 days before Q | 37 of 187 = 19.8% [14.7, 26.1] (full sample) |
| Median months, Q to E (already running) | 9.0 (n=84) |
| Median months, E to Q (ended before) | 14.1 (n=37) |
| Kept on at the quarter (of those within 90 days) | 12 of 66 = 18.2% [10.7, 29.1] (small sample) |
| Median months past Q of the kept-on moves | 9.3 (n=12) |
| Kept-on moves that were option exercises | 7 of 12 (counts only) |

**DOJ**

Decided: 11

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 8 of 11 (counts only) |
| Within 90 days of Q | 3 of 11 (counts only) |
| Ended more than 90 days before Q | 0 of 11 (counts only) |
| Median months, Q to E (already running) | — (n=8, under 10) |
| Median months, E to Q (ended before) | — (n=0, under 10) |
| Kept on at the quarter (of those within 90 days) | 2 of 3 (counts only) |
| Median months past Q of the kept-on moves | — (n=2, under 10) |
| Kept-on moves that were option exercises | 1 of 2 (counts only) |

**HHS**

Decided: 110

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 59 of 110 = 53.6% [44.4, 62.7] (full sample) |
| Within 90 days of Q | 30 of 110 = 27.3% [19.8, 36.3] (full sample) |
| Ended more than 90 days before Q | 21 of 110 = 19.1% [12.8, 27.4] (full sample) |
| Median months, Q to E (already running) | 9.9 (n=59) |
| Median months, E to Q (ended before) | 14.0 (n=21) |
| Kept on at the quarter (of those within 90 days) | 7 of 30 = 23.3% [11.8, 40.9] (small sample) |
| Median months past Q of the kept-on moves | — (n=7, under 10) |
| Kept-on moves that were option exercises | 5 of 7 (counts only) |

**NAVY**

Decided: 65

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 17 of 65 = 26.2% [17.0, 38.0] (small sample) |
| Within 90 days of Q | 32 of 65 = 49.2% [37.5, 61.1] (small sample) |
| Ended more than 90 days before Q | 16 of 65 = 24.6% [15.8, 36.3] (small sample) |
| Median months, Q to E (already running) | 6.0 (n=17) |
| Median months, E to Q (ended before) | 14.9 (n=16) |
| Kept on at the quarter (of those within 90 days) | 3 of 32 = 9.4% [3.2, 24.2] (small sample) |
| Median months past Q of the kept-on moves | — (n=3, under 10) |
| Kept-on moves that were option exercises | 1 of 3 (counts only) |

**ONR**

Decided: 1

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 0 of 1 (counts only) |
| Within 90 days of Q | 1 of 1 (counts only) |
| Ended more than 90 days before Q | 0 of 1 (counts only) |
| Median months, Q to E (already running) | — (n=0, under 10) |
| Median months, E to Q (ended before) | — (n=0, under 10) |
| Kept on at the quarter (of those within 90 days) | 0 of 1 (counts only) |
| Median months past Q of the kept-on moves | — (n=0, under 10) |
| Kept-on moves that were option exercises | 0 of 0 (counts only) |

## Vehicles (holdout)

*A vehicle's ordering period ending is not its work ending, and a forecast may carry a parent vehicle's number for one task order, which inflates "already running". Not pooled with contracts.*

Decided: 125

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 72 of 125 = 57.6% [48.8, 65.9] (full sample) |
| Within 90 days of Q | 24 of 125 = 19.2% [13.3, 27.0] (full sample) |
| Ended more than 90 days before Q | 29 of 125 = 23.2% [16.7, 31.3] (full sample) |
| Median months, Q to E (already running) | 11.5 (n=72) |
| Median months, E to Q (ended before) | 12.6 (n=29) |
| Kept on at the quarter (of those within 90 days) | 5 of 24 (counts only) |
| Median months past Q of the kept-on moves | — (n=5, under 10) |
| Kept-on moves that were option exercises | 3 of 5 (counts only) |

### vehicles: holdout vs original, all publishers

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 72 of 125 = 57.6% [48.8, 65.9] (full sample) | 84 of 130 = 64.6% [56.1, 72.3] (full sample) | consistent |
| Within 90 days of Q | 24 of 125 = 19.2% [13.3, 27.0] (full sample) | 17 of 130 = 13.1% [8.3, 19.9] (full sample) | FLAG: outside the other interval |
| Ended more than 90 days before Q | 29 of 125 = 23.2% [16.7, 31.3] (full sample) | 29 of 130 = 22.3% [16.0, 30.2] (full sample) | consistent |
| Kept on at the quarter | 5 of 24 (counts only) | 5 of 17 (counts only) | not compared (counts only) |

### vehicles: holdout by publisher

**DOJ**

Decided: 26

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 19 of 26 (counts only) |
| Within 90 days of Q | 2 of 26 (counts only) |
| Ended more than 90 days before Q | 5 of 26 (counts only) |
| Median months, Q to E (already running) | 9.0 (n=19) |
| Median months, E to Q (ended before) | — (n=5, under 10) |
| Kept on at the quarter (of those within 90 days) | 1 of 2 (counts only) |
| Median months past Q of the kept-on moves | — (n=1, under 10) |
| Kept-on moves that were option exercises | 1 of 1 (counts only) |

**HHS**

Decided: 59

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 39 of 59 = 66.1% [53.4, 76.9] (small sample) |
| Within 90 days of Q | 11 of 59 = 18.6% [10.7, 30.4] (small sample) |
| Ended more than 90 days before Q | 9 of 59 = 15.3% [8.2, 26.5] (small sample) |
| Median months, Q to E (already running) | 9.0 (n=39) |
| Median months, E to Q (ended before) | — (n=9, under 10) |
| Kept on at the quarter (of those within 90 days) | 2 of 11 (counts only) |
| Median months past Q of the kept-on moves | — (n=2, under 10) |
| Kept-on moves that were option exercises | 1 of 2 (counts only) |

**NAVY**

Decided: 40

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 14 of 40 = 35.0% [22.1, 50.5] (small sample) |
| Within 90 days of Q | 11 of 40 = 27.5% [16.1, 42.8] (small sample) |
| Ended more than 90 days before Q | 15 of 40 = 37.5% [24.2, 53.0] (small sample) |
| Median months, Q to E (already running) | 33.1 (n=14) |
| Median months, E to Q (ended before) | 12.6 (n=15) |
| Kept on at the quarter (of those within 90 days) | 2 of 11 (counts only) |
| Median months past Q of the kept-on moves | — (n=2, under 10) |
| Kept-on moves that were option exercises | 1 of 2 (counts only) |

### vehicles: holdout vs original, by publisher

**DOJ**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 19 of 26 (counts only) | 24 of 34 = 70.6% [53.8, 83.2] (small sample) | not compared (counts only) |
| Within 90 days of Q | 2 of 26 (counts only) | 3 of 34 = 8.8% [3.0, 23.0] (small sample) | not compared (counts only) |
| Ended more than 90 days before Q | 5 of 26 (counts only) | 7 of 34 = 20.6% [10.3, 36.8] (small sample) | not compared (counts only) |
| Kept on at the quarter | 1 of 2 (counts only) | 2 of 3 (counts only) | not compared (counts only) |

**HHS**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 39 of 59 = 66.1% [53.4, 76.9] (small sample) | 48 of 65 = 73.8% [62.0, 83.0] (small sample) | consistent |
| Within 90 days of Q | 11 of 59 = 18.6% [10.7, 30.4] (small sample) | 10 of 65 = 15.4% [8.6, 26.1] (small sample) | consistent |
| Ended more than 90 days before Q | 9 of 59 = 15.3% [8.2, 26.5] (small sample) | 7 of 65 = 10.8% [5.3, 20.6] (small sample) | consistent |
| Kept on at the quarter | 2 of 11 (counts only) | 3 of 10 (counts only) | not compared (counts only) |

**NAVY**

| Measure | Holdout | Original (post hoc) | Check |
|---|---|---|---|
| Already running more than 90 days past Q | 14 of 40 = 35.0% [22.1, 50.5] (small sample) | 12 of 30 = 40.0% [24.6, 57.7] (small sample) | consistent |
| Within 90 days of Q | 11 of 40 = 27.5% [16.1, 42.8] (small sample) | 3 of 30 = 10.0% [3.5, 25.6] (small sample) | FLAG: outside the other interval |
| Ended more than 90 days before Q | 15 of 40 = 37.5% [24.2, 53.0] (small sample) | 15 of 30 = 50.0% [33.2, 66.8] (small sample) | consistent |
| Kept on at the quarter | 2 of 11 (counts only) | 0 of 3 (counts only) | not compared (counts only) |

### vehicles: original (post hoc), all publishers and by publisher

**All**

Decided: 130

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 84 of 130 = 64.6% [56.1, 72.3] (full sample) |
| Within 90 days of Q | 17 of 130 = 13.1% [8.3, 19.9] (full sample) |
| Ended more than 90 days before Q | 29 of 130 = 22.3% [16.0, 30.2] (full sample) |
| Median months, Q to E (already running) | 12.2 (n=84) |
| Median months, E to Q (ended before) | 8.0 (n=29) |
| Kept on at the quarter (of those within 90 days) | 5 of 17 (counts only) |
| Median months past Q of the kept-on moves | — (n=5, under 10) |
| Kept-on moves that were option exercises | 2 of 5 (counts only) |

**DOJ**

Decided: 34

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 24 of 34 = 70.6% [53.8, 83.2] (small sample) |
| Within 90 days of Q | 3 of 34 = 8.8% [3.0, 23.0] (small sample) |
| Ended more than 90 days before Q | 7 of 34 = 20.6% [10.3, 36.8] (small sample) |
| Median months, Q to E (already running) | 10.2 (n=24) |
| Median months, E to Q (ended before) | — (n=7, under 10) |
| Kept on at the quarter (of those within 90 days) | 2 of 3 (counts only) |
| Median months past Q of the kept-on moves | — (n=2, under 10) |
| Kept-on moves that were option exercises | 1 of 2 (counts only) |

**HHS**

Decided: 65

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 48 of 65 = 73.8% [62.0, 83.0] (small sample) |
| Within 90 days of Q | 10 of 65 = 15.4% [8.6, 26.1] (small sample) |
| Ended more than 90 days before Q | 7 of 65 = 10.8% [5.3, 20.6] (small sample) |
| Median months, Q to E (already running) | 16.4 (n=48) |
| Median months, E to Q (ended before) | — (n=7, under 10) |
| Kept on at the quarter (of those within 90 days) | 3 of 10 (counts only) |
| Median months past Q of the kept-on moves | — (n=3, under 10) |
| Kept-on moves that were option exercises | 1 of 3 (counts only) |

**NAVY**

Decided: 30

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 12 of 30 = 40.0% [24.6, 57.7] (small sample) |
| Within 90 days of Q | 3 of 30 = 10.0% [3.5, 25.6] (small sample) |
| Ended more than 90 days before Q | 15 of 30 = 50.0% [33.2, 66.8] (small sample) |
| Median months, Q to E (already running) | 23.6 (n=12) |
| Median months, E to Q (ended before) | 8.0 (n=15) |
| Kept on at the quarter (of those within 90 days) | 0 of 3 (counts only) |
| Median months past Q of the kept-on moves | — (n=0, under 10) |
| Kept-on moves that were option exercises | 0 of 0 (counts only) |

**ONR**

Decided: 1

| Measure | Result |
|---|---|
| Already running more than 90 days past Q | 0 of 1 (counts only) |
| Within 90 days of Q | 1 of 1 (counts only) |
| Ended more than 90 days before Q | 0 of 1 (counts only) |
| Median months, Q to E (already running) | — (n=0, under 10) |
| Median months, E to Q (ended before) | — (n=0, under 10) |
| Kept on at the quarter (of those within 90 days) | 0 of 1 (counts only) |
| Median months past Q of the kept-on moves | — (n=0, under 10) |
| Kept-on moves that were option exercises | 0 of 0 (counts only) |

## Data quality (holdout)

```
{
 "awards_shared_within_sample": 1,
 "eligible_numbers_in_export": 1148,
 "forecasts": 400,
 "found_by": {
  "as_given": 292,
  "split_head": 3,
  "split_tail": 30
 },
 "kind": {
  "contract": 199,
  "vehicle": 126
 },
 "outcomes": {
  "already_running_past_plan": 165,
  "ambiguous": 12,
  "ended_before_plan": 59,
  "ended_then_extended": 1,
  "kept_on": 20,
  "not_found": 46,
  "placeholder": 17,
  "ran_to_plan": 70,
  "unknown": 8,
  "v1_overlap": 2
 },
 "v1_numbers_missing_from_export": 0,
 "v1_numbers_ranked_past_400": 0,
 "v1_overlap": 2
}
```

## Data quality (original, post hoc)

```
{
 "awards_shared_within_sample": 1,
 "forecasts": 400,
 "found_by": {
  "as_given": 299,
  "split_head": 3,
  "split_tail": 23
 },
 "kind": {
  "contract": 195,
  "vehicle": 130
 },
 "outcomes": {
  "already_running_past_plan": 168,
  "ambiguous": 5,
  "ended_before_plan": 61,
  "ended_then_extended": 5,
  "kept_on": 17,
  "not_found": 42,
  "placeholder": 28,
  "ran_to_plan": 66,
  "unknown": 8
 }
}
```

## What this cannot say
- Whether a follow-on was awarded on time. For contracts, "kept on" shows only that the incumbent kept working.
- Forecasts are overwritten in place, so the planned quarter is the one in our copy today, not necessarily the first
  one published.
- Five publishers, mostly HHS and Navy; the DOJ, ONR and NRL cells are tiny or empty. Not a statement about all
  agencies.
- 85 of the 400 are outside every rate: placeholder, not-found and ambiguous numbers (75), unknown end dates (8) and
  awards already in v1 (2), leaving 315 decided (190 contracts, 125 vehicles). The 75 are counted in the USAspending
  gaps study (ledger row 10).

## Still to do
- Eric's call on publishing.

## Review record
- Max (Grok): PASS WITH NITS on #3600; PASS on #3601 (post-run code change, outputs byte-identical).
- Antigravity (Gemini) against the frozen plan, at `39f1d8af`: code and numbers PASS (every count, share, interval and
  median recomputed independently from the CSVs); NEEDS CHANGES on four reporting points, all fixed here: intervals on
  the ledger's publisher rates, exact figures and intervals in the vehicle flag, the by-publisher check and the
  original's tables added, and the publisher wording narrowed to what the tables support.
