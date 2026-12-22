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

-- Enabled scheduled jobs whose newest FINISHED run in the last 48 hours did not end with HTTP 200, and enabled jobs
-- with no run at all inside the silence window their own schedule allows. Registered and firing is not working: the
-- run's http_status is the signal.
--   In flight: a long job is fire-and-forget, so the dispatcher stores status 'dispatched' with http_status NULL and the
--   route closes the row itself later (src/lib/cron-self-report.ts). Such a run (or a 'running' one) is skipped while it
--   is younger than the job's own timeout_ms plus 15 minutes, so the last finished run still speaks. Past that it is
--   stuck, counts as the newest run, and fails (status is not 'success').
--   Silence window, from cron_expr (5 fields): month restricted = 400 days (a list or step = 100); else day-of-month
--   restricted = 35 (a "*/N" step = 2N+1, at least 3); else day-of-week restricted = 10; else daily or more often = 3.
--   A cron_expr that does not have five fields is reported as unparseable_schedule and fails: unknown is never silent-ok.
CREATE OR REPLACE FUNCTION verify.cron_job_health()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH newest AS (
    SELECT DISTINCT ON (r.job_name) r.job_name, r.status, r.http_status, r.started_at
    FROM public.cron_job_runs r
    JOIN public.cron_jobs j ON j.job_name = r.job_name
    WHERE r.started_at > now() - interval '48 hours'
      AND NOT (r.status IN ('running', 'dispatched') AND r.http_status IS NULL
               AND r.started_at > now() - (j.timeout_ms * interval '1 millisecond' + interval '15 minutes'))
    ORDER BY r.job_name, r.started_at DESC
  ), parsed AS (
    SELECT job_name,
           CASE WHEN btrim(cron_expr) ~ '^\S+(\s+\S+){4}$' THEN regexp_split_to_array(btrim(cron_expr), '\s+') END AS f
    FROM public.cron_jobs WHERE enabled
  ), enabled AS (
    SELECT job_name,
           CASE
             WHEN f IS NULL THEN NULL
             WHEN f[4] <> '*' THEN CASE WHEN f[4] ~ '[,/]' THEN 100 ELSE 400 END
             WHEN f[3] ~ '^\*/[0-9]+$' THEN greatest(3, 2 * substr(f[3], 3)::int + 1)
             WHEN f[3] <> '*' THEN 35
             WHEN f[5] <> '*' THEN 10
             ELSE 3
           END AS silence_days
    FROM parsed
  ), judged AS (
    SELECT e.job_name, e.silence_days, n.job_name IS NOT NULL AND (n.status <> 'success' OR n.http_status IS DISTINCT FROM 200) AS failing,
           e.silence_days IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM public.cron_job_runs r2
             WHERE r2.job_name = e.job_name AND r2.started_at > now() - e.silence_days * interval '1 day') AS silent
    FROM enabled e LEFT JOIN newest n ON n.job_name = e.job_name
  )
  SELECT 'cron_job_health',
         count(*) FILTER (WHERE failing OR silent OR silence_days IS NULL) = 0,
         jsonb_build_object(
           'enabled_jobs', count(*),
           'failing', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE failing), '[]'::jsonb),
           'silent', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE silent), '[]'::jsonb),
           'unparseable_schedule', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE silence_days IS NULL), '[]'::jsonb))
  FROM judged
$$;

-- Active curated and reference sources older than their stated refresh cadence allows. The cadence is read by its
-- leading word: daily 3 days, weekly 10, monthly 40, quarterly 120, annual 400. real-time and as-published have no
-- build schedule to be late against and are listed as unscheduled. A cadence that is none of these (or empty) is listed
-- as unsupported_cadence and FAILS: a source we cannot judge is never "fresh". A source with no build date is unknown,
-- reported as such, and fails. Sources whose freshness is measured from their own table, never from last_built
-- (TABLE_MEASURED_SOURCES in src/lib/data-sources/table-measured.ts), are skipped; the PGlite test keeps this list in step.
CREATE OR REPLACE FUNCTION verify.data_source_freshness()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH s AS (
    SELECT key, last_built, c,
           CASE
             WHEN c ~ '^daily\y' THEN 3
             WHEN c ~ '^weekly\y' THEN 10
             WHEN c ~ '^monthly\y' THEN 40
             WHEN c ~ '^quarterly\y' THEN 120
             WHEN c ~ '^(annual|annually|yearly)\y' THEN 400
           END AS max_age_days,
           c ~ '^(real-time|realtime|as-published)' AS unscheduled
    FROM (SELECT key, last_built, lower(btrim(coalesce(refresh_cadence, ''))) AS c
          FROM public.data_sources
          WHERE is_active AND category IN ('built_curated', 'reference')
            AND key NOT IN ('dodaac_directory')) d
  )
  SELECT 'data_source_freshness',
         count(*) FILTER (WHERE (max_age_days IS NOT NULL AND (last_built IS NULL OR current_date - last_built > max_age_days))
                             OR (max_age_days IS NULL AND NOT unscheduled)) = 0,
         jsonb_build_object(
           'stale', coalesce(jsonb_agg(key ORDER BY key) FILTER (WHERE max_age_days IS NOT NULL AND last_built IS NOT NULL AND current_date - last_built > max_age_days), '[]'::jsonb),
           'no_build_date', coalesce(jsonb_agg(key ORDER BY key) FILTER (WHERE max_age_days IS NOT NULL AND last_built IS NULL), '[]'::jsonb),
           'unsupported_cadence', coalesce(jsonb_agg(key ORDER BY key) FILTER (WHERE max_age_days IS NULL AND NOT unscheduled), '[]'::jsonb),
           'unscheduled', coalesce(jsonb_agg(key ORDER BY key) FILTER (WHERE unscheduled), '[]'::jsonb))
  FROM s
$$;

REVOKE ALL ON FUNCTION verify.briefing_dead_letter(), verify.cron_job_health(), verify.data_source_freshness() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION verify.briefing_dead_letter(), verify.cron_job_health(), verify.data_source_freshness() TO mindy_verifier;
