-- migrate:no-transaction
-- Rollback for supabase/migrations/20261206_one_active_owner_team_per_email.sql: drops the optional unique index.
-- No data change. Kept OUTSIDE supabase/migrations/ on purpose (the runner applies every *.sql there).
DROP INDEX CONCURRENTLY IF EXISTS uq_mi_beta_team_members_one_active_owner_team;
