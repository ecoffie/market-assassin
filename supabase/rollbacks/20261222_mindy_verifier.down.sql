-- Rollback of 20261222_mindy_verifier.sql. Removes the verify functions, the schema and the role. No data is touched.
DROP FUNCTION IF EXISTS verify.briefing_dead_letter();
DROP FUNCTION IF EXISTS verify.cron_job_health();
DROP FUNCTION IF EXISTS verify.data_source_freshness();
DROP SCHEMA IF EXISTS verify;
DROP ROLE IF EXISTS mindy_verifier;
