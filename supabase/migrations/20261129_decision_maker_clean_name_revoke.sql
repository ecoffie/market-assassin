-- decision_maker_clean_name() is service-only, like the identity views it serves (20261115 posture).
--
-- 20261129_decision_maker_display_name.sql created the function with Postgres's default EXECUTE grant to
-- PUBLIC, so PostgREST exposed it as an RPC to anon/authenticated. It is pure and harmless (string in,
-- string out), but nothing outside the service role calls it, so it should not be callable. Review B on
-- #2782. Idempotent; no data change.
DO $$
BEGIN
  IF to_regprocedure('public.decision_maker_clean_name(text)') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE 'REVOKE EXECUTE ON FUNCTION public.decision_maker_clean_name(text) FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.decision_maker_clean_name(text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.decision_maker_clean_name(text) FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.decision_maker_clean_name(text) TO service_role';
  END IF;
END $$;

-- Verification (read-only): expect anon=false, authenticated=false, service_role=true.
--   SELECT has_function_privilege('anon', 'public.decision_maker_clean_name(text)', 'EXECUTE'),
--          has_function_privilege('authenticated', 'public.decision_maker_clean_name(text)', 'EXECUTE'),
--          has_function_privilege('service_role', 'public.decision_maker_clean_name(text)', 'EXECUTE');
