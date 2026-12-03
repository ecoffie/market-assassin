-- ROLLBACK for supabase/migrations/20261122_market_reports_share_controls.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -f, or the SQL editor) ONLY if the forward migration must be reverted.
--
-- One transaction: if any statement fails, nothing is dropped and the ledger row stays.
--
-- COST of running this:
--   - Existing reports lose nothing. The table, its rows and every other column are untouched; nothing is deleted.
--   - Links revoked after the forward migration was applied become LIVE AGAIN. The revocation is lost, so a
--     report an owner switched off is reachable by anyone who still holds its link.
--   - Expiries set after the forward migration was applied are lost, so those links NEVER expire (the 90-day
--     default for new links and any owner extension both disappear).
-- OPERATOR: before running it, EXPORT the revoked ids (save the output somewhere durable; it is the only record
-- of which links were switched off once revoked_at is dropped):
--   select id from market_reports where revoked_at is not null;
-- and afterwards RE-REVOKE or DELETE those reports by hand, because their links are live again the moment this
-- commits. Owners can be told from the same list.
--
-- The deployed code tolerates this rollback: with the columns absent, every link reads as live, new reports
-- are saved without an expiry, and the owner revoke and extend routes answer 503 `unavailable`
-- (src/lib/market/report-store.ts, `missingLinkColumns`).
--
-- Afterwards the ledger row is gone, so `npm run migrate` sees the migration as pending again.

BEGIN;

DROP INDEX IF EXISTS public.market_reports_owner_active_idx;

ALTER TABLE public.market_reports DROP COLUMN IF EXISTS revoked_at;
ALTER TABLE public.market_reports DROP COLUMN IF EXISTS expires_at;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261122_market_reports_share_controls.sql';
  END IF;
END $$;

COMMIT;
