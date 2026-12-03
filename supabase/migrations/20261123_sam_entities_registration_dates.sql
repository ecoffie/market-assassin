-- NOT APPLIED. Needs Eric's approval in his own words on the PR + independent review, then, in
-- this order (the importer upserts these columns, so it must not run before this file):
--   1. npm run migrate -- --go --only 20261123_sam_entities_registration_dates.sql,20261123_sam_entities_registration_dates_index.sql
--   2. verify the four columns and the index exist (and the index is valid) on the live DB
--   3. a separate approved run of scripts/import-sam-entity-extract.mjs fills them
-- Rollback: supabase/rollbacks/20261123_sam_entities_registration_dates.down.sql
--
-- SAM registration dates on sam_entities — so Mindy can list businesses that are NEW to SAM.gov.
--
-- The public entity extract already carries these fields (src/lib/sam/entity-extract-layout.ts):
--   idx 24 initialRegistrationDate  — first time the entity ever registered (the "new" signal)
--   idx 7  registrationDate         — date of the current registration (renewals move it)
--   idx 10 activationDate           — date the current registration went active
-- scripts/import-sam-entity-extract.mjs parsed and discarded them. It now writes them
-- (and purpose_of_registration, added by 20260824_sam_purpose_of_registration.sql, which this
-- migration also ensures exists).
--
-- ⚠️ ADDITIVE ONLY. No existing count changes. NULL = unknown / not yet backfilled — never
-- "old" and never "new". Rows fill on the next extract import.

-- Locks: ADD COLUMN of a nullable column with no default is a catalog-only change (no table
-- rewrite, no scan), but it needs a brief ACCESS EXCLUSIVE lock. lock_timeout makes it fail fast
-- (and roll back, applying nothing) instead of queueing every reader behind a long-running query.
-- If it times out, re-run off-peak.
SET LOCAL lock_timeout = '5s';

ALTER TABLE sam_entities
  ADD COLUMN IF NOT EXISTS purpose_of_registration text,
  ADD COLUMN IF NOT EXISTS initial_registration_date date,
  ADD COLUMN IF NOT EXISTS sam_registration_date date,
  ADD COLUMN IF NOT EXISTS sam_activation_date date;

COMMENT ON COLUMN sam_entities.initial_registration_date IS
  'SAM initialRegistrationDate (extract idx 24): first-ever SAM registration. NULL = unknown/not backfilled.';
COMMENT ON COLUMN sam_entities.sam_registration_date IS
  'SAM registrationDate (extract idx 7): date of the current registration; renewals move it. NULL = unknown.';
COMMENT ON COLUMN sam_entities.sam_activation_date IS
  'SAM activationDate (extract idx 10): date the current registration went active. NULL = unknown.';

-- The index is in 20261123_sam_entities_registration_dates_index.sql, built CONCURRENTLY outside a
-- transaction so it never blocks writes on sam_entities.
