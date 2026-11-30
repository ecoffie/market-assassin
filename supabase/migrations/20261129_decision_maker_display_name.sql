-- Decision Makers — a DISPLAY name per identity (additive, view-only).
--
-- WHY. decision_maker_identities.latest_observed_name is simply the newest stored name, and stored names
-- include phone numbers ("Telephone: …"), names fused to a DSN number, and whole paragraphs of filing
-- instructions. Measured 2026-11-29 (JOB 27): 2,965 government_buyer emails carry more than one distinct
-- name. So the newest value is often the worst one to show.
--
-- WHAT. display_name = the MOST FREQUENT stored name that passes a conservative cleanliness test, or NULL
-- when none does. NULL means "no presentable name established", never "this person has no name".
-- Name is still DISPLAY ONLY and never an identity key (see 20260920_decision_maker_identity.sql).
--
-- NOTHING IS MUTATED. federal_contacts is untouched; this replaces the view with the same columns plus one
-- appended column (CREATE OR REPLACE VIEW only allows appending). Rollback: re-run the 20260920 view
-- definition. Idempotent.

-- ── 1. Cleanliness test: reject, never repair ───────────────────────────────
-- A name is presentable only if it looks like a name. Anything doubtful returns NULL: a missing display
-- name is safer than a phone number or a paragraph shown as a person's name.
CREATE OR REPLACE FUNCTION public.decision_maker_clean_name(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN n IS NULL OR n = '' THEN NULL
    WHEN length(n) > 60 THEN NULL                              -- paragraphs / instructions
    WHEN n ~ '[0-9]' THEN NULL                                 -- phone, DSN, fax, extension fused in
    WHEN n ~ '[@:/\\|<>{}\[\]#=_]' THEN NULL                   -- emails, "Telephone:", URLs, markup
    WHEN n ~* '(^|\s)(telephone|phone|tel|fax|email|e-mail|dsn|ext|contact|contracting|officer|specialist|office|mailbox|procurement|attn|see|n/a|none|tbd|unknown)(\s|$|\.|,)' THEN NULL
    WHEN array_length(regexp_split_to_array(n, '\s+'), 1) > 5 THEN NULL
    WHEN length(regexp_replace(n, '[^[:alpha:]]', '', 'g')) < 2 THEN NULL
    ELSE n
  END
  FROM (SELECT btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')) AS n) s;
$$;

COMMENT ON FUNCTION public.decision_maker_clean_name(text) IS
  'Display-name cleanliness test: returns the trimmed name when it plausibly is a person''s name, else NULL. Rejects digits, contact labels, emails/URLs, >5 words and >60 chars. Never repairs a value.';

-- ── 2. Identity view, same columns + display_name (appended) ────────────────
CREATE OR REPLACE VIEW public.decision_maker_identities AS
SELECT
  lower(btrim(fc.contact_email))                       AS identity_email,
  public.decision_maker_email_kind(fc.contact_email)   AS identity_kind,
  count(*)                                             AS observation_count,
  count(DISTINCT fc.department_ind_agency)             AS agency_count,
  count(DISTINCT fc.solicitation_number)               AS solicitation_count,
  min(fc.posted_date)                                  AS first_seen_posted,
  max(fc.posted_date)                                  AS last_seen_posted,
  max(fc.imported_at)                                  AS last_observed_at,
  -- Display only. NEVER an identity key.
  (array_agg(fc.contact_fullname ORDER BY fc.imported_at DESC)
     FILTER (WHERE fc.contact_fullname IS NOT NULL AND btrim(fc.contact_fullname) <> ''))[1]
                                                       AS latest_observed_name,
  (array_agg(fc.contact_title ORDER BY fc.imported_at DESC)
     FILTER (WHERE fc.contact_title IS NOT NULL AND btrim(fc.contact_title) <> ''))[1]
                                                       AS latest_observed_title,
  -- Most frequent CLEAN name (mode() ignores NULLs; ties resolve to the first in sort order, so the
  -- result is deterministic). NULL when no observation carries a presentable name.
  mode() WITHIN GROUP (ORDER BY public.decision_maker_clean_name(fc.contact_fullname))
                                                       AS display_name
FROM public.federal_contacts fc
WHERE fc.contact_kind = 'government_buyer'
  AND fc.contact_email IS NOT NULL
  AND btrim(fc.contact_email) <> ''
GROUP BY 1, 2;

COMMENT ON VIEW public.decision_maker_identities IS
  'One row per distinct government contact email. identity_kind is person|role_mailbox|unknown. display_name is the most frequent clean stored name or NULL; latest_observed_name is kept unchanged. Vendor POCs are excluded: all carry no email.';

-- ── 3. Keep it service-only (20261115), stated explicitly ──────────────────
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON TABLE public.decision_maker_identities FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.decision_maker_identities FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.decision_maker_identities FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT ON TABLE public.decision_maker_identities TO service_role';
  END IF;
END $$;

-- Verification (read-only):
--   SELECT count(*) FILTER (WHERE display_name IS NOT NULL), count(*) FROM decision_maker_identities;
--   SELECT count(*) FROM decision_maker_identities WHERE display_name ~ '[0-9]';   -- expect 0
