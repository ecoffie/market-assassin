-- Operator-only rollback for 20261206_recompete_competition_fields.sql.
-- Stop the backfill first. The five added columns and their values are removed.
-- Existing offers and competition type columns are retained. If a backfill ran,
-- restoring their prior values requires a separate pre-backfill snapshot.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.bulk_update_recompete_competition(jsonb);
DROP INDEX IF EXISTS public.idx_recompete_competition_unchecked;
ALTER TABLE IF EXISTS public.recompete_opportunities
  DROP CONSTRAINT IF EXISTS recompete_competition_class_check,
  DROP COLUMN IF EXISTS competition_class,
  DROP COLUMN IF EXISTS order_fair_opportunity,
  DROP COLUMN IF EXISTS order_competed_among_holders,
  DROP COLUMN IF EXISTS competition_fields_source,
  DROP COLUMN IF EXISTS competition_checked_at;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261206_recompete_competition_fields.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
