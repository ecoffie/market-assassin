-- Read-only customer-outcome verifier (Eric approved the access configuration on 2026-12-22).
-- NOT applied by agents. Eric applies it with: npm run migrate -- --go --only 20261222_mindy_verifier.sql
--
-- mindy_verifier can call the functions in schema `verify` and nothing else of ours: no table, no view, no write.
-- Each function has a fixed body and no arguments, and returns check_name / pass / detail, with counts and keys
-- only: never an email, a name or free text. The functions run as their owner (SECURITY DEFINER), so row-level
-- security cannot turn "unreadable" into a false 0. The role has NO password: nobody can log in until Eric sets one
-- out of band (never in this public repo). Before enabling, run scripts/verifier/exposure-check.sql.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mindy_verifier') THEN
    CREATE ROLE mindy_verifier LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 2;
  END IF;
END $$;
ALTER ROLE mindy_verifier SET statement_timeout = '10s';
ALTER ROLE mindy_verifier SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE mindy_verifier SET default_transaction_read_only = on;  -- defence in depth; privileges are the boundary

CREATE SCHEMA IF NOT EXISTS verify;
REVOKE ALL ON SCHEMA verify FROM PUBLIC;
GRANT USAGE ON SCHEMA verify TO mindy_verifier;

-- Briefings that failed for good in the last 24 hours, or are still waiting after a day.
CREATE OR REPLACE FUNCTION verify.briefing_dead_letter()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT 'briefing_dead_letter',
         count(*) FILTER (WHERE status = 'exhausted' AND created_at > now() - interval '24 hours') = 0
           AND count(*) FILTER (WHERE status IN ('pending', 'retrying') AND created_at < now() - interval '24 hours') = 0,
         jsonb_build_object(
           'exhausted_24h', count(*) FILTER (WHERE status = 'exhausted' AND created_at > now() - interval '24 hours'),
           'stuck_over_24h', count(*) FILTER (WHERE status IN ('pending', 'retrying') AND created_at < now() - interval '24 hours'))
  FROM public.briefing_dead_letter
$$;

-- Enabled scheduled jobs whose newest run in the last 48 hours did not finish with HTTP 200, and enabled jobs with
-- no run at all in 7 days. Registered and firing is not working: the run's http_status is the signal.
CREATE OR REPLACE FUNCTION verify.cron_job_health()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH newest AS (
    SELECT DISTINCT ON (r.job_name) r.job_name, r.status, r.http_status, r.started_at
    FROM public.cron_job_runs r
    WHERE r.started_at > now() - interval '48 hours' AND r.status <> 'running'
    ORDER BY r.job_name, r.started_at DESC
  ), enabled AS (SELECT job_name FROM public.cron_jobs WHERE enabled)
  SELECT 'cron_job_health',
         count(*) FILTER (WHERE n.job_name IS NOT NULL AND (n.status <> 'success' OR n.http_status IS DISTINCT FROM 200)) = 0
           AND count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.cron_job_runs r2 WHERE r2.job_name = e.job_name AND r2.started_at > now() - interval '7 days')) = 0,
         jsonb_build_object(
           'enabled_jobs', count(*),
           'failing', coalesce(jsonb_agg(e.job_name ORDER BY e.job_name) FILTER (WHERE n.job_name IS NOT NULL AND (n.status <> 'success' OR n.http_status IS DISTINCT FROM 200)), '[]'::jsonb),
           'silent_7d', coalesce(jsonb_agg(e.job_name ORDER BY e.job_name) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.cron_job_runs r2 WHERE r2.job_name = e.job_name AND r2.started_at > now() - interval '7 days')), '[]'::jsonb))
  FROM enabled e LEFT JOIN newest n ON n.job_name = e.job_name
$$;

-- Active curated and reference sources older than their stated refresh cadence allows. A source with no build date
-- is unknown, reported as such, and fails: unknown is never "fresh".
CREATE OR REPLACE FUNCTION verify.data_source_freshness()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH s AS (
    SELECT key, last_built,
           CASE refresh_cadence WHEN 'quarterly' THEN 120 WHEN 'annual' THEN 400 ELSE NULL END AS max_age_days
    FROM public.data_sources
    WHERE is_active AND category IN ('built_curated', 'reference')
  )
  SELECT 'data_source_freshness',
         count(*) FILTER (WHERE max_age_days IS NOT NULL AND (last_built IS NULL OR current_date - last_built > max_age_days)) = 0,
         jsonb_build_object(
           'stale', coalesce(jsonb_agg(key ORDER BY key) FILTER (WHERE max_age_days IS NOT NULL AND last_built IS NOT NULL AND current_date - last_built > max_age_days), '[]'::jsonb),
           'no_build_date', coalesce(jsonb_agg(key ORDER BY key) FILTER (WHERE max_age_days IS NOT NULL AND last_built IS NULL), '[]'::jsonb))
  FROM s
$$;

REVOKE ALL ON FUNCTION verify.briefing_dead_letter(), verify.cron_job_health(), verify.data_source_freshness() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION verify.briefing_dead_letter(), verify.cron_job_health(), verify.data_source_freshness() TO mindy_verifier;
