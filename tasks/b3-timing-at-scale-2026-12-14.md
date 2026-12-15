# B3: recompete timing at scale, on verified links (issue #3148)

Starts when the #3153 re-link is written and read back. Until then the follow-on links are not verified, and #3148's first
Step 1 showed why that matters: the legacy links measured overlapping awards, not replacements (447 of 466 started before the
predecessor ended).

The scorer is `scripts/incumbent-eval/timing-history.mts`. `--cohort <csv>` scores a list of links instead of the T4 hand
labels. With the 82 hand-checked cases fed through `--cohort`, it gives the same table as the labels path (90 days: median +1,
83% within 90 days; 180 days: +32, 66%; 365 days: +154, 35%), and unchanged output without `--cohort`.

## 1. Cohort export (read-only, production Supabase)

Only links whose `data_source` is in `VERIFIED_FOLLOW_ON_SOURCES` (`src/lib/recompete/unverified-follow-on.ts`). A PIID is not an
award key: a predecessor PIID that matches more than one stored award is excluded and counted, never guessed.

```sql
BEGIN READ ONLY;
WITH f AS (
  SELECT predecessor_piid, piid AS followon_piid, incumbent_uei AS followon_uei, period_of_performance_start AS followon_start
  FROM recompete_opportunities
  WHERE predecessor_piid IS NOT NULL AND data_source = ANY(:verified_sources)
), p AS (
  SELECT piid, min(contract_id) AS predecessor_award_id, min(incumbent_uei) AS predecessor_uei, count(*) AS n
  FROM recompete_opportunities WHERE piid IN (SELECT predecessor_piid FROM f) GROUP BY piid
)
SELECT p.predecessor_award_id, f.predecessor_piid, f.followon_piid, f.followon_start,
       CASE WHEN f.followon_uei IS NULL OR p.predecessor_uei IS NULL THEN 'UNKNOWN'
            WHEN f.followon_uei = p.predecessor_uei THEN 'KEPT' ELSE 'LOST' END AS outcome,
       CASE WHEN p.piid IS NULL THEN 'predecessor not stored' WHEN p.n > 1 THEN 'predecessor PIID ambiguous' END AS excluded
FROM f LEFT JOIN p ON p.piid = f.predecessor_piid;
ROLLBACK;
```

Keep rows with `excluded` empty in `cohort.csv`; report the excluded counts by reason. Check that `predecessor_award_id` is the
USAspending award key (`CONT_AWD_…`) the warehouse uses; if the stored id is a different form, map it before step 2.

## 2. Modification history (read-only BigQuery, dry run first, 10 GB cap)

```sql
SELECT award_id, piid, mod_number, action_date, pop_end_date, TRUE AS in_list
FROM `market-assasin.usaspending.awards`
WHERE award_id IN UNNEST(@award_ids)
```

Same procedure as #3143: `--dry_run` first, then `--maximum_bytes_billed=10000000000`. Save as `bq-mods.csv`.

## 3. Score

```bash
npx tsx scripts/incumbent-eval/timing-history.mts --out-dir <dir> --cohort cohort.csv --bq bq-mods.csv
```

Post the table on #3148 (n per row, not-measurable counts, kept and lost medians). If the direction differs from the
82-contract result, say so and stop: the product copy (#3217, #3224) changes only if the larger result holds or the copy is
re-worded to match it.

## Who runs what

- Step 1: Data Core or Eric's local session (this cloud session has no production read).
- Step 2: Eric's local executor or Codex Local with the read-only BigQuery reader.
- Step 3: anyone; free, no model.
