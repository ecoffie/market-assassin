-- ROLLBACK for supabase/migrations/20260921_gao_attribution_preserved_source_error.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -f, or the SQL editor) ONLY if the forward migration must be reverted.
--
-- What it restores: public.agency_intelligence_attribution exactly as
-- 20260920_agency_attribution_evidence.sql defines it (the only earlier definition), i.e. without the
-- appended `repairability` column. No table row is read, written or deleted.
--
-- Why it drops and re-creates instead of CREATE OR REPLACE: Postgres cannot remove a column from a view
-- with CREATE OR REPLACE VIEW. public.agency_intelligence_agency_safe (20260921_agency_intelligence_agency_safe.sql)
-- reads the attribution view, so it is dropped first and re-created unchanged afterwards. DROP is never
-- CASCADE: if production has any OTHER object built on either view, the DROP fails, the transaction
-- rolls back, and nothing changes. Find that object before retrying; do not add CASCADE.
--
-- Privileges: a re-created view gets default privileges, which on Supabase include anon and authenticated.
-- The REVOKE/GRANT below re-applies 20261115_anon_exposed_objects_service_only.sql for both views, so
-- neither becomes reachable with the public anon key.
--
-- One transaction: if any statement fails, nothing changes and the ledger row stays.
-- Rerunnable: running it twice leaves the same result.
-- Afterwards the ledger row is gone, so `npm run migrate` sees 20260921_gao_attribution_preserved_source_error.sql
-- as pending again.

BEGIN;

DROP VIEW IF EXISTS public.agency_intelligence_agency_safe;
DROP VIEW IF EXISTS public.agency_intelligence_attribution;

-- Verbatim from 20260920_agency_attribution_evidence.sql.
CREATE VIEW public.agency_intelligence_attribution AS
WITH r AS (
  SELECT
    ai.id,
    ai.agency_name,
    ai.title,
    ai.source_url,
    regexp_replace(ai.source_url, '^.*/', '') AS source_document_id,
    btrim(split_part(ai.title, ':', 1))       AS title_prefix
  FROM public.agency_intelligence ai
  WHERE ai.intelligence_type = 'gao_high_risk'
),
doc_counts AS (
  SELECT r.source_document_id,
         count(*)                     AS rows_for_document,
         count(DISTINCT r.agency_name) AS agencies_for_document
  FROM r
  GROUP BY r.source_document_id
),
f AS (
  SELECT r.*,
    (r.title_prefix ~* '^(department|u\.s\.|office of|national|federal|general services|social security|environmental|small business|nuclear|securities|internal revenue)')
      AS title_names_an_agency,
    (r.agency_name IN ('General Government', 'Department of the', 'Department of Health',
                       'Department of Veterans', 'for Agency', 'Governing Agency'))
      AS stored_agency_is_artifact,
    d.rows_for_document,
    d.agencies_for_document
  FROM r
  JOIN doc_counts d ON d.source_document_id = r.source_document_id
)
SELECT
  f.id,
  f.source_document_id,
  f.agency_name,
  f.title_prefix,
  f.title,
  f.source_url,
  f.rows_for_document,
  f.agencies_for_document,
  f.stored_agency_is_artifact,
  CASE
    WHEN f.stored_agency_is_artifact                       THEN 'artifact_agency'
    WHEN f.title_names_an_agency
         AND lower(f.title_prefix) <> lower(f.agency_name) THEN 'unsupported_by_title'
    WHEN f.title_names_an_agency                           THEN 'corroborated_by_title'
    ELSE 'no_title_evidence'
  END AS attribution_evidence
FROM f;

COMMENT ON VIEW public.agency_intelligence_attribution IS
  'Evidence classification for legacy GAO agency attribution. Repairs NOTHING: every row keeps its stored agency. unsupported_by_title means the title does not corroborate the stored agency, NOT that the agency is wrong — a GAO report may legitimately cover several agencies. Rows with no agency-shaped title prefix are no_title_evidence, never a guess.';

-- Verbatim from 20260921_agency_intelligence_agency_safe.sql (unchanged by the forward migration).
CREATE VIEW public.agency_intelligence_agency_safe AS
SELECT
  ai.*,
  att.attribution_evidence
FROM public.agency_intelligence ai
LEFT JOIN public.agency_intelligence_attribution att ON att.id = ai.id
WHERE
  ai.intelligence_type <> 'gao_high_risk'
  OR att.attribution_evidence IN ('corroborated_by_title', 'no_title_evidence');

COMMENT ON VIEW public.agency_intelligence_agency_safe IS
  'AGENCY-SPECIFIC customer read boundary for agency_intelligence. Excludes GAO rows classified artifact_agency or unsupported_by_title (212 of 445). Deletes nothing — agency_intelligence keeps all 445 rows and non-agency-specific surfaces still read it directly. Rows carry attribution_evidence so no_title_evidence is never displayed as corroborated.';

-- Re-apply 20261115_anon_exposed_objects_service_only.sql for the two re-created views.
DO $$
DECLARE
  obj text;
BEGIN
  FOREACH obj IN ARRAY ARRAY['agency_intelligence_attribution', 'agency_intelligence_agency_safe'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', obj);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', obj);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', obj);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role', obj);
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20260921_gao_attribution_preserved_source_error.sql';
  END IF;
END $$;

COMMIT;
