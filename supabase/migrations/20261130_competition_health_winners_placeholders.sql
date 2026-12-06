-- Competition Health: placeholder awardee names are not winners (JOB 48, 2026-11-30). NOT APPLIED.
-- Apply only after Eric's go:  npm run migrate -- --go --only 20261130_competition_health_winners_placeholders.sql
--
-- Measured live: "See List" (an award notice that names no single awardee) was counted as a WINNER with $9B, inflating
-- distinct winners and the top-3 concentration. Placeholder names are now excluded from the window AND from the prior
-- history used for first-time winners. The pattern is mirrored in src/lib/analytics/competition-health.ts
-- (PLACEHOLDER_AWARDEE_RE) and a test pins the two to the same list.
--
-- Same signature, same grants (CREATE OR REPLACE keeps them); read-only (STABLE, SELECT only). Idempotent.
CREATE OR REPLACE FUNCTION public.competition_health_winners(
  p_department text,
  p_since timestamptz,
  p_until timestamptz,
  p_top int DEFAULT 6
)
RETURNS TABLE(
  awards bigint,
  distinct_winners bigint,
  awards_with_amount bigint,
  total_dollars numeric,
  top3_dollars numeric,
  first_time_winners bigint,
  lookback_start timestamptz,
  top_winners jsonb
)
LANGUAGE sql
STABLE
SECURITY INVOKER          -- runs with the caller's rights; only service_role may call it (below),
                          -- and service_role already reads both tables. No definer escalation needed.
SET search_path TO 'public'
AS $function$
  WITH win AS (
    SELECT trim(awardee_name) AS name, award_amount AS amt
    FROM sam_opportunities
    WHERE department = p_department
      AND notice_type = 'Award Notice'
      AND awardee_name IS NOT NULL AND trim(awardee_name) <> ''
      AND lower(regexp_replace(trim(awardee_name), '[.:]+$', '')) !~ '^(see (list|attached|attachment|below|award list|awards list)|various( awardees| vendors)?|multiple( awardees| vendors| awards)?|tbd|n/?a|none|unknown|to be determined)$'
      AND posted_date >= p_since AND posted_date < p_until
  ), per_vendor AS (
    SELECT name,
           count(*)::bigint AS awards,
           coalesce(sum(amt) FILTER (WHERE amt > 0), 0) AS total
    FROM win
    GROUP BY name
  ), ranked AS (
    SELECT per_vendor.*, row_number() OVER (ORDER BY total DESC, name) AS rk FROM per_vendor
  ), prior AS (
    SELECT DISTINCT trim(awardee_name) AS name
    FROM sam_opportunities
    WHERE department = p_department
      AND notice_type = 'Award Notice'
      AND awardee_name IS NOT NULL AND trim(awardee_name) <> ''
      AND lower(regexp_replace(trim(awardee_name), '[.:]+$', '')) !~ '^(see (list|attached|attachment|below|award list|awards list)|various( awardees| vendors)?|multiple( awardees| vendors| awards)?|tbd|n/?a|none|unknown|to be determined)$'
      AND posted_date < p_since
  )
  SELECT
    (SELECT count(*) FROM win)::bigint,
    (SELECT count(*) FROM per_vendor)::bigint,
    (SELECT count(*) FROM win WHERE amt > 0)::bigint,
    (SELECT coalesce(sum(total), 0) FROM per_vendor),
    (SELECT coalesce(sum(total), 0) FROM ranked WHERE rk <= 3),
    (SELECT count(*) FROM per_vendor v WHERE NOT EXISTS (SELECT 1 FROM prior p WHERE p.name = v.name))::bigint,
    (SELECT min(posted_date) FROM sam_opportunities
       WHERE department = p_department AND notice_type = 'Award Notice'),
    coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'total', total, 'awards', awards) ORDER BY rk)
              FROM ranked WHERE rk <= greatest(p_top, 0)), '[]'::jsonb);
$function$;

REVOKE ALL ON FUNCTION public.competition_health_winners(text, timestamptz, timestamptz, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_health_winners(text, timestamptz, timestamptz, int) TO service_role;

NOTIFY pgrst, 'reload schema';
