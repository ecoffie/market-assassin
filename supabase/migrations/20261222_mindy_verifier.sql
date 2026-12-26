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

-- Every function pins `search_path = pg_catalog, pg_temp`. PostgreSQL searches pg_temp FIRST for relations and types
-- unless it is named, so a search_path without it lets the caller shadow a type name the body resolves at run time
-- (`CREATE DOMAIN pg_temp.jsonb ... CHECK (pg_temp.exfil(VALUE))`) and run code as the function owner. Naming it last
-- closes that. The bodies therefore qualify every table (public.*) and rely on nothing but pg_catalog.

-- Briefings that failed for good in the last 24 hours, or are still waiting after a day. An exhausted row's clock is
-- its last retry (complete_briefing_retry stamps last_retry_at when it exhausts the row), falling back to created_at.
CREATE OR REPLACE FUNCTION verify.briefing_dead_letter()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT 'briefing_dead_letter',
         count(*) FILTER (WHERE status = 'exhausted' AND coalesce(last_retry_at, created_at) > now() - interval '24 hours') = 0
           AND count(*) FILTER (WHERE status IN ('pending', 'retrying') AND created_at < now() - interval '24 hours') = 0,
         jsonb_build_object(
           'exhausted_24h', count(*) FILTER (WHERE status = 'exhausted' AND coalesce(last_retry_at, created_at) > now() - interval '24 hours'),
           'stuck_over_24h', count(*) FILTER (WHERE status IN ('pending', 'retrying') AND created_at < now() - interval '24 hours'))
  FROM public.briefing_dead_letter
$$;

-- Enabled scheduled jobs whose newest JUDGED run inside the job's own schedule window did not succeed, and enabled
-- jobs with no run at all inside that window. Registered and firing is not working: the run's status and http_status
-- are the signal. The window comes from cron_expr (below); a failure older than 48 hours therefore still fails until a
-- later run succeeds, and a job whose only recent run is a failure cannot read as healthy by being quiet.
--   Healthy newest run: status 'success' with a 2xx http_status (the dispatcher's own res.ok), or a 'continuing' 202
--   handoff (src/lib/cron-self-report.ts: a multi-window job passed work to its next window on purpose). A handoff
--   that no later window followed is stuck once it is older than timeout_ms + 60 minutes (the watchdog's
--   STUCK_HANDOFF_MARGIN_MS) and fails: a stall is never disguised as a handoff.
--   In flight: a long job (timeout_ms > 55 s) is fire-and-forget, so the dispatcher stores status 'dispatched' with
--   http_status NULL and only a route that calls reportCronOutcome closes the row later. A 'running' or 'dispatched'
--   row with http_status NULL younger than timeout_ms + 15 minutes is skipped, so the last finished run still speaks.
--   Past that, a 'running' row is stuck (the dispatcher rewrites it within seconds) and fails. A 'dispatched' row is
--   stuck, and fails, only for a job PROVEN to self-report (src/lib/cron/unclosed-runs.ts): an earlier run of the same
--   job reached a terminal status after the 12 s ack window (duration_ms >= 12000). For every other long job
--   'dispatched' is the permanent healthy record of each run, so it is skipped, never judged; a job with runs but no
--   judgeable run is listed as no_finished_run (information, not a failure).
--   Silence window, from cron_expr (5 fields, the dispatcher's grammar: numbers, a-b, lists, */n and a-b/n):
--   month restricted = 31 days x the longest gap between its months + 30 (one month = 402, Jan+Jul = 216, quarterly = 123);
--   else day-of-month restricted = 35 (a "*/N" step = 2N+1, at least 3, at most 35); else day-of-week restricted = 10;
--   else daily or more often = 3. An expression that is not a valid 5-field cron (wrong field count, out-of-range value,
--   zero step, step over 999) is reported as unparseable_schedule and fails: unknown is never silent-ok.
-- One weekly cycle spans two cron_jobs rows: Sunday weekly-alerts ends its last window ('continuing', 202) and hands off to
-- Monday weekly-alerts-mon, which drains the cycle. weekly-alerts does not run again for a week, so its newest row stays
-- 'continuing' all week. Once a LATER weekly-alerts-mon run exists, that handoff happened and weekly-alerts-mon's own newest
-- row governs completion, failure and a stuck handoff. With no later Monday run it fails once timeout_ms + 60 minutes pass.
CREATE OR REPLACE FUNCTION verify.cron_job_health()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH rx AS (
    SELECT '^(\*|%1$s(-%1$s)?)(/[1-9][0-9]{0,2})?(,(\*|%1$s(-%1$s)?)(/[1-9][0-9]{0,2})?)*$' AS fmt
  ), parsed AS (
    SELECT job_name, timeout_ms,
           CASE WHEN btrim(cron_expr) ~ '^\S+(\s+\S+){4}$' THEN regexp_split_to_array(btrim(cron_expr), '\s+') END AS raw
    FROM public.cron_jobs WHERE enabled
  ), valid AS (
    SELECT p.job_name, p.timeout_ms,
           CASE WHEN p.raw[1] ~ format(rx.fmt, '(0?[0-9]|[1-5][0-9])')
                 AND p.raw[2] ~ format(rx.fmt, '(0?[0-9]|1[0-9]|2[0-3])')
                 AND p.raw[3] ~ format(rx.fmt, '(0?[1-9]|[12][0-9]|3[01])')
                 AND p.raw[4] ~ format(rx.fmt, '(0?[1-9]|1[0-2])')
                 AND p.raw[5] ~ format(rx.fmt, '[0-6]')
                THEN p.raw END AS f
    FROM parsed p CROSS JOIN rx
  ), month_parts AS (
    SELECT v.job_name, split_part(part, '/', 1) AS rp, nullif(split_part(part, '/', 2), '')::int AS st
    FROM valid v CROSS JOIN LATERAL unnest(string_to_array(v.f[4], ',')) AS part
    WHERE v.f[4] <> '*'
  ), months AS (
    SELECT DISTINCT mp.job_name, g AS month
    FROM month_parts mp
    CROSS JOIN LATERAL generate_series(
      CASE WHEN mp.rp = '*' THEN 1 WHEN mp.rp LIKE '%-%' THEN split_part(mp.rp, '-', 1)::int ELSE mp.rp::int END,
      CASE WHEN mp.rp = '*' THEN 12 WHEN mp.rp LIKE '%-%' THEN split_part(mp.rp, '-', 2)::int
           WHEN mp.st IS NOT NULL THEN 12 ELSE mp.rp::int END,
      coalesce(mp.st, 1)) AS g
    WHERE g BETWEEN 1 AND 12
  ), month_gap AS (
    SELECT job_name, max(gap) AS gap
    FROM (SELECT job_name,
                 month - coalesce(lag(month) OVER (PARTITION BY job_name ORDER BY month),
                                  max(month) OVER (PARTITION BY job_name) - 12) AS gap
          FROM months) q
    GROUP BY job_name
  ), enabled AS (
    SELECT v.job_name, v.timeout_ms,
           CASE
             WHEN v.f IS NULL THEN NULL
             WHEN v.f[4] <> '*' AND g.gap IS NULL THEN NULL
             WHEN v.f[4] <> '*' AND g.gap > 1 THEN g.gap * 31 + 30
             WHEN v.f[3] ~ '^\*/[0-9]+$' THEN least(35, greatest(3, 2 * substr(v.f[3], 3)::int + 1))
             WHEN v.f[3] <> '*' THEN 35
             WHEN v.f[5] <> '*' THEN 10
             ELSE 3
           END AS silence_days
    FROM valid v LEFT JOIN month_gap g ON g.job_name = v.job_name
  ), judged AS (
    SELECT e.job_name, e.silence_days,
           n.job_name IS NOT NULL AND NOT coalesce(
             (n.status = 'success' AND n.http_status BETWEEN 200 AND 299)
             OR (n.status = 'continuing' AND n.http_status = 202
                 AND n.started_at > now() - (e.timeout_ms * interval '1 millisecond' + interval '60 minutes'))
             OR (n.status = 'continuing' AND n.http_status = 202 AND e.job_name = 'weekly-alerts'
                 AND EXISTS (SELECT 1 FROM public.cron_job_runs m
                             WHERE m.job_name = 'weekly-alerts-mon' AND m.started_at > n.started_at)), false) AS failing,
           e.silence_days IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM public.cron_job_runs r2
             WHERE r2.job_name = e.job_name AND r2.started_at > now() - e.silence_days * interval '1 day') AS silent,
           e.silence_days IS NOT NULL AND n.job_name IS NULL AND EXISTS (
             SELECT 1 FROM public.cron_job_runs r3
             WHERE r3.job_name = e.job_name AND r3.started_at > now() - e.silence_days * interval '1 day') AS no_finished_run
    FROM enabled e
    LEFT JOIN LATERAL (
      SELECT min(x.started_at) AS first_at
      FROM public.cron_job_runs x
      WHERE e.timeout_ms > 55000 AND e.silence_days IS NOT NULL AND x.job_name = e.job_name
        AND x.status IN ('success', 'error', 'partial', 'continuing') AND x.duration_ms >= 12000
        AND x.started_at > now() - (e.silence_days + 7) * interval '1 day'
    ) ev ON true
    LEFT JOIN LATERAL (
      SELECT r.job_name, r.status, r.http_status, r.started_at
      FROM public.cron_job_runs r
      WHERE r.job_name = e.job_name AND e.silence_days IS NOT NULL
        AND r.started_at > now() - e.silence_days * interval '1 day'
        AND NOT (r.status IN ('running', 'dispatched') AND r.http_status IS NULL
                 AND r.started_at > now() - (e.timeout_ms * interval '1 millisecond' + interval '15 minutes'))
        AND NOT (r.status = 'dispatched' AND r.http_status IS NULL
                 AND NOT coalesce(ev.first_at < r.started_at, false))
      ORDER BY r.started_at DESC, r.id DESC
      LIMIT 1
    ) n ON true
  )
  SELECT 'cron_job_health',
         count(*) FILTER (WHERE failing OR silent OR silence_days IS NULL) = 0,
         jsonb_build_object(
           'enabled_jobs', count(*),
           'failing', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE failing), '[]'::jsonb),
           'silent', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE silent), '[]'::jsonb),
           'unparseable_schedule', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE silence_days IS NULL), '[]'::jsonb),
           'no_finished_run', coalesce(jsonb_agg(job_name ORDER BY job_name) FILTER (WHERE no_finished_run), '[]'::jsonb))
  FROM judged
$$;

-- Active curated and reference sources older than their stated refresh cadence allows. The cadence is read by its
-- leading word: daily 3 days, weekly 10, monthly 40, quarterly 120, annual 400. real-time and as-published have no
-- build schedule to be late against and are listed as unscheduled. A cadence that is none of these (or empty) is listed
-- as unsupported_cadence and FAILS: a source we cannot judge is never "fresh". A source with no build date is unknown,
-- reported as such, and fails. Sources whose freshness is NOT measured from data_sources.last_built are skipped, because
-- their stamp is null or stale by design and check-data-freshness never judges it either:
--   dodaac_directory                                   measured from its own table (TABLE_MEASURED_SOURCES)
--   federal_events_catalog                             measured from the catalog file's lastFullReview (CATALOG_KEY); the
--                                                      row's last_built is only the date it was created
--   decision_makers, strategic_intelligence,           datasets whose clocks live on data_source_instances; their
--   research_multisite                                 last_built is never stamped (null), so the route skips them (`!last_built`)
-- The PGlite test keeps this list in step with those sources.
CREATE OR REPLACE FUNCTION verify.data_source_freshness()
RETURNS TABLE (check_name text, pass boolean, detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH s AS (
    SELECT key, last_built, c,
           CASE
             WHEN c ~ '^daily\y' THEN 3
             WHEN c ~ '^weekly\y' THEN 10
             WHEN c ~ '^monthly\y' THEN 40
             WHEN c ~ '^quarterly\y' THEN 120
             WHEN c ~ '^(annual|annually|yearly)\y' THEN 400
           END AS max_age_days,
           c ~ '^(real-time|realtime|as-published)\y' AS unscheduled
    FROM (SELECT key, last_built, lower(btrim(coalesce(refresh_cadence, ''))) AS c
          FROM public.data_sources
          WHERE is_active AND category IN ('built_curated', 'reference')
            AND key NOT IN ('dodaac_directory', 'federal_events_catalog',
                            'decision_makers', 'strategic_intelligence', 'research_multisite')) d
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
