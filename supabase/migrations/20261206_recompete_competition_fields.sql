-- Stored competition fields on recompete_opportunities (2026-12-06), filled from the BigQuery award warehouse's
-- competition columns (#2643) by scripts/enrich-recompete-competition.ts (dry-run by default).
-- Consumer: Agent 1's recompete ranking reads competition_class + number_of_offers instead of a live lookup.
--
-- ⛔ NOT APPLIED. Apply only with Eric's approval: npm run migrate -- --go --only 20261206_recompete_competition_fields.sql
-- Idempotent. Adds columns + one bounded-update RPC; writes no data.
--
-- Meaning (identical to the live competition object, src/lib/opportunities/competition-facts.ts):
--   competition_class            'competed' | 'not_competed' | 'unknown' (classifyCompetition). NULL = not yet checked.
--   number_of_offers             offers on the award record; NULL = not reported (never 0 for unknown). Existing column.
--   competition_type             the classifier's label ("Competed · 8(a)", "Not competed", ...). Existing column.
--   order_fair_opportunity       FPDS fair-opportunity text for an order, NULL when the code is absent.
--   order_competed_among_holders true = fair opportunity given among the vehicle's holders; false = an exception; NULL = no code.
--   competition_fields_source    'bq_awards_competition' on a warehouse match; NULL when unmatched (stays honest-unknown).
--   competition_checked_at       resumability stamp; a failed lookup never stamps.
-- set_aside_type is the raw sync field and is NOT touched (set_aside_enriched already carries the filled value).

ALTER TABLE recompete_opportunities
  ADD COLUMN IF NOT EXISTS competition_class            text,
  ADD COLUMN IF NOT EXISTS order_fair_opportunity       text,
  ADD COLUMN IF NOT EXISTS order_competed_among_holders boolean,
  ADD COLUMN IF NOT EXISTS competition_fields_source    text,
  ADD COLUMN IF NOT EXISTS competition_checked_at       timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recompete_competition_class_check' AND conrelid = 'public.recompete_opportunities'::regclass) THEN
    ALTER TABLE recompete_opportunities
      ADD CONSTRAINT recompete_competition_class_check
      CHECK (competition_class IS NULL OR competition_class IN ('competed', 'not_competed', 'unknown'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_recompete_competition_unchecked
  ON recompete_opportunities (competition_checked_at)
  WHERE quality_flag IS NULL;

-- One set-based UPDATE per batch. Touches ONLY the competition columns of rows whose contract_id is in the
-- batch (a plain upsert would try to INSERT). number_of_offers / competition_type are only overwritten when the
-- warehouse matched (source not null); an unmatched row just gets its checked stamp.
CREATE OR REPLACE FUNCTION bulk_update_recompete_competition(rows jsonb)
RETURNS integer
LANGUAGE sql
SECURITY INVOKER
AS $$
  WITH r AS (
    SELECT * FROM jsonb_to_recordset(rows) AS x(
      contract_id text, competition_class text, number_of_offers integer, competition_type text,
      order_fair_opportunity text, order_competed_among_holders boolean,
      competition_fields_source text, competition_checked_at timestamptz)
  ), u AS (
    UPDATE recompete_opportunities t SET
      competition_class            = r.competition_class,
      number_of_offers             = CASE WHEN r.competition_fields_source IS NOT NULL THEN r.number_of_offers ELSE t.number_of_offers END,
      competition_type             = CASE WHEN r.competition_fields_source IS NOT NULL THEN r.competition_type ELSE t.competition_type END,
      order_fair_opportunity       = r.order_fair_opportunity,
      order_competed_among_holders = r.order_competed_among_holders,
      competition_fields_source    = r.competition_fields_source,
      competition_checked_at       = r.competition_checked_at
    FROM r
    WHERE t.contract_id = r.contract_id
    RETURNING 1
  )
  SELECT count(*)::integer FROM u;
$$;

REVOKE ALL ON FUNCTION bulk_update_recompete_competition(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bulk_update_recompete_competition(jsonb) TO service_role;
-- recompete_opportunities itself is an existing table: its client grants are out of scope here (the lock-down pass,
-- scripts/verify-migration.ts --inventory). This file adds columns only.
