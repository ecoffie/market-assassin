-- kb_rule_claims: lock table privileges to the service role (Agent 4, 2026-11-29).
-- RLS is already on with no client policies, so anon/authenticated read zero rows, but the table still answered
-- anon with a 200 and an empty list. Revoke the default grants the way pursuit_outcomes is locked
-- (20261129_pursuit_outcomes.sql). Idempotent: REVOKE/GRANT can be re-run; the guard skips a missing table.
-- Apply only with: npm run migrate -- --go --only 20261129_kb_rule_claims_revoke.sql

DO $$
BEGIN
  IF to_regclass('public.kb_rule_claims') IS NOT NULL THEN
    ALTER TABLE public.kb_rule_claims ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.kb_rule_claims FROM PUBLIC, anon, authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kb_rule_claims TO service_role;
  END IF;
END
$$;
