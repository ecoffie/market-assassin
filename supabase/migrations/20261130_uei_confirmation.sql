-- "Is this your company?" UEI confirmation (Eric's UEI-for-everyone task, 2026-11-30). NOT APPLIED by this PR:
-- apply only with Eric's OK, as `npm run migrate -- --go --only 20261130_uei_confirmation.sql`.
--
-- Adds provenance and memory to user_identity_profile.uei:
--   uei_source        where the UEI came from: user_entered (the owner confirmed or typed it) | sam | inferred_name_match
--                     (a resolver match nobody confirmed; never set by the confirm flow) | admin | NULL = unknown
--   uei_evidence      the resolver candidate the owner confirmed (legal name, city/state, how it was found), so a
--                     confirmation can be audited later; NULL when the UEI was typed or predates this column
--   uei_confirmed_at  when the owner confirmed it
--   uei_rejected      UEIs the owner said "Not us" to; never offered to them again
--
-- NO BACKFILL. Existing UEIs keep uei_source NULL (unknown): nothing proves how they were set. Idempotent, data-preserving.

ALTER TABLE public.user_identity_profile
  ADD COLUMN IF NOT EXISTS uei_source TEXT,
  ADD COLUMN IF NOT EXISTS uei_evidence JSONB,
  ADD COLUMN IF NOT EXISTS uei_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS uei_rejected TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_identity_profile_uei_source_chk') THEN
    ALTER TABLE public.user_identity_profile
      ADD CONSTRAINT user_identity_profile_uei_source_chk
      CHECK (uei_source IS NULL OR uei_source IN ('user_entered', 'sam', 'inferred_name_match', 'admin'));
  END IF;
END $$;

COMMENT ON COLUMN public.user_identity_profile.uei_source IS
  'Provenance of uei: user_entered | sam | inferred_name_match | admin | NULL = unknown (never inferred for old rows).';
COMMENT ON COLUMN public.user_identity_profile.uei_rejected IS
  'UEIs the owner rejected ("Not us") in the confirm flow; never suggested to them again.';
