-- @title  Outcome-loop coverage
-- @about  Who the pursuit outcome loop can resolve: pursuit owners and how many have a well-formed profile UEI (the only way to say "won"); pursuits with a notice id and with a resolvable solicitation number (tasks/PRD-pursuit-outcome-loop.md §9).
WITH owners AS (
  SELECT DISTINCT lower(user_email) AS e FROM user_pipeline WHERE user_email IS NOT NULL AND user_email <> ''
), uei AS (
  SELECT DISTINCT lower(user_email) AS e FROM user_identity_profile WHERE upper(trim(uei)) ~ '^[A-Z0-9]{12}$'
), pursuits AS (
  SELECT p.id, p.notice_id, s.solicitation_number
  FROM user_pipeline p
  LEFT JOIN sam_opportunities s ON s.notice_id = p.notice_id
)
SELECT
  (SELECT count(*) FROM owners)                                      AS pursuit_owners,
  (SELECT count(*) FROM owners o JOIN uei u ON u.e = o.e)            AS owners_with_uei,
  (SELECT count(*) FROM pursuits)                                    AS pursuits,
  (SELECT count(*) FROM pursuits WHERE notice_id IS NOT NULL)        AS with_notice_id,
  (SELECT count(*) FROM pursuits WHERE NULLIF(trim(solicitation_number), '') IS NOT NULL) AS with_solicitation_number,
  (SELECT count(DISTINCT solicitation_number) FROM pursuits WHERE NULLIF(trim(solicitation_number), '') IS NOT NULL) AS distinct_solicitation_numbers
