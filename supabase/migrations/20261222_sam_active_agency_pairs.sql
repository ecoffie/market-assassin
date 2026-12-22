-- Distinct (department, sub_tier) pairs among ACTIVE SAM notices (Map "my profile" agency boundary, issue #3564).
-- ADDITIVE, READ-ONLY and idempotent; apply with --only. No table changes, no data written.
--
-- Why: the Map's "my profile" scope must be bounded by the customer's CONFIRMED agencies exactly as the alert
-- boundary decides it (compileProfileAgencies, src/lib/alerts/agency-match.ts). The app runs that matcher over the
-- real (department, sub_tier) pairs and sends the accepted ones to the database as exact values. PostgREST cannot
-- SELECT DISTINCT, so without this view the app would page every active row (~77,000) to find the pairs.
-- Measured on production 2026-12-22 (read only): 172 distinct pairs, 62 departments, 150 sub-tiers, 10,334 chars.
--
-- SECURITY INVOKER (Postgres 15+): a reader needs its OWN SELECT on sam_opportunities, so the view can never widen
-- access past the table's RLS and grants. Only service_role (the server) may read it; PUBLIC, anon and authenticated
-- hold nothing.

CREATE OR REPLACE VIEW sam_active_agency_pairs WITH (security_invoker = true) AS
SELECT department, sub_tier, count(*)::integer AS active_notices
FROM sam_opportunities
WHERE active = true
GROUP BY department, sub_tier;

COMMENT ON VIEW sam_active_agency_pairs IS
  'Distinct (department, sub_tier) among active sam_opportunities. Read by the Map''s confirmed-agency boundary (src/lib/opportunities/profile-agency-boundary.ts). Read-only.';

REVOKE ALL ON sam_active_agency_pairs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON sam_active_agency_pairs TO service_role;

-- PostgREST reads the view only after its schema cache reloads (until then: PGRST205, read as 'not deployed').
NOTIFY pgrst, 'reload schema';
