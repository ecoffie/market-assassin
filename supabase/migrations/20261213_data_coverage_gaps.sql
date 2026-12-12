-- Data coverage gap log (Phase 1 of docs/PLAN-data-coverage-loop.md, 2026-12-12).
--
-- Records DEMAND for data Mindy does not hold, so the coverage loop works on what customers actually ask for.
-- Every object is ADDITIVE and idempotent. Nothing reads these tables on a customer path; the logger
-- (src/lib/coverage/log-gap.ts) is fire-and-forget and writes nothing until this migration is applied.
--
-- PRIVACY: no user identity, ever. A row is a daily COUNTER keyed by what was missing, never by who asked.
-- The token is normalized and screened by the logger (emails / long strings are redacted before they arrive);
-- the function below enforces the same bounds so a direct call cannot store free text either.

-- 1 · Daily demand counters.
CREATE TABLE IF NOT EXISTS data_coverage_gaps (
  day          DATE        NOT NULL,
  domain       TEXT        NOT NULL CHECK (domain ~ '^[a-z_]{1,32}$'),        -- 'forecast' first; later lanes plug in
  gap_kind     TEXT        NOT NULL CHECK (gap_kind ~ '^[a-z_]{1,32}$'),      -- e.g. 'agency'
  token        TEXT        NOT NULL CHECK (char_length(token) BETWEEN 1 AND 80),
  reason       TEXT        NOT NULL CHECK (reason ~ '^[a-z_]{1,48}$'),        -- e.g. unresolved_publisher
  surface      TEXT        NOT NULL CHECK (surface ~ '^[a-z_]{1,32}$'),       -- e.g. mcp, api_forecasts, maps, find
  hits         INTEGER     NOT NULL DEFAULT 0 CHECK (hits >= 0),
  first_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day, domain, gap_kind, token, reason, surface)
);
CREATE INDEX IF NOT EXISTS idx_data_coverage_gaps_token ON data_coverage_gaps (domain, gap_kind, token);

-- 2 · Bureau census snapshots (written by the Phase-2 census cron; created now so one migration serves Phase 1+2).
--     One row per (snapshot, source_agency, bureau). `rows` is a measured count at taken_at — provenance for
--     identity-gap anchors and auditedRows, replacing the manual measurement relay.
CREATE TABLE IF NOT EXISTS data_coverage_census (
  taken_at       TIMESTAMPTZ NOT NULL,
  domain         TEXT        NOT NULL CHECK (domain ~ '^[a-z_]{1,32}$'),
  source_agency  TEXT        NOT NULL,
  bureau         TEXT        NOT NULL,          -- '' when the source row has no bureau (never NULL, so the PK holds)
  rows           INTEGER     NOT NULL CHECK (rows >= 0),
  PRIMARY KEY (taken_at, domain, source_agency, bureau)
);

-- 3 · Backlog view: a token is a candidate once it has hits on >= 3 distinct days in the last 30 (plan §2.5).
CREATE OR REPLACE VIEW coverage_gap_backlog AS
SELECT domain, gap_kind, token, reason,
       COUNT(DISTINCT day)                         AS days_seen_30d,
       SUM(hits)                                   AS hits_30d,
       ARRAY_AGG(DISTINCT surface ORDER BY surface) AS surfaces,
       MIN(first_seen)                             AS first_seen,
       MAX(last_seen)                              AS last_seen,
       COUNT(DISTINCT day) >= 3                    AS is_candidate
FROM data_coverage_gaps
WHERE day >= CURRENT_DATE - 30
GROUP BY domain, gap_kind, token, reason;

-- 4 · The ONLY write path: a parameterised increment. Takes values, never SQL text (standing rule).
--     SECURITY INVOKER: callers need their own grant; only service_role gets EXECUTE below.
CREATE OR REPLACE FUNCTION log_coverage_gap(
  p_domain TEXT, p_gap_kind TEXT, p_token TEXT, p_reason TEXT, p_surface TEXT, p_hits INTEGER DEFAULT 1
) RETURNS VOID
LANGUAGE sql
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.data_coverage_gaps AS g (day, domain, gap_kind, token, reason, surface, hits)
  VALUES ((NOW() AT TIME ZONE 'UTC')::date, p_domain, p_gap_kind, p_token, p_reason, p_surface, LEAST(GREATEST(p_hits, 1), 100))
  ON CONFLICT (day, domain, gap_kind, token, reason, surface)
  DO UPDATE SET hits = g.hits + EXCLUDED.hits, last_seen = NOW();
$$;

-- 5 · Service-role / owner only. RLS blocks anon/authenticated; the REVOKEs remove Supabase's default grants.
ALTER TABLE data_coverage_gaps   ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_coverage_census ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON data_coverage_gaps, data_coverage_census, coverage_gap_backlog FROM anon, authenticated;
REVOKE ALL ON FUNCTION log_coverage_gap(TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION log_coverage_gap(TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) TO service_role;
-- Explicit, so the invoker function works even where Supabase's default privileges were changed.
GRANT SELECT, INSERT, UPDATE ON data_coverage_gaps   TO service_role;
GRANT SELECT, INSERT         ON data_coverage_census TO service_role;
GRANT SELECT                 ON coverage_gap_backlog TO service_role;
