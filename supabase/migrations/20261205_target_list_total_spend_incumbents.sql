-- My Target List: save TOTAL SPEND and INCUMBENTS on a tracked target (2026-12-05).
--
-- The Start Tracking modal and the agency drawer's "+ Add" both show a Total Spend figure and an
-- Incumbents line, but user_target_list had no columns for them, so they were dropped at save time.
--
-- total_spending         An AUTHORITATIVE total contract obligation figure, in dollars, or NULL.
--                        Saved only for an agency/sub-agency rollup row whose total is the
--                        spending_by_category aggregate (basis 'agency_category'). OFFICE rows always
--                        save NULL: their figure comes from find-agencies' award sample (capped
--                        pagination), so it is not a complete office total, and their metric_top_total
--                        is the sub-agency/department total (the "$22.5B on every Army office" bug).
--                        NULL = unknown; never 0-for-unknown (src/lib/target-list/spend-incumbents.ts).
-- total_spending_window  The window total_spending was measured over, e.g. 'FY2023–2025 (3 fiscal
--                        years)' (MARKET_SPEND_WINDOW_LABEL).
-- total_spending_scope   What total_spending was measured for, server-derived by the Market Research
--                        route from the resolved market filter (never from form input), e.g.
--                        'NAICS 484230' or 'keyword "trucking"', plus any state / Exclude-DoD narrowing.
--                        At most 120 characters (API-enforced).
--                        The three total_spending* columns are all set or all NULL.
-- incumbents             JSON array of {name, uei?, matched_level, matched_name}, at most 10 entries (enforced
--                        by the API, MAX_TARGET_INCUMBENTS). These are the largest primes matched by name
--                        at the SUB-AGENCY (or parent department), not at the office and not NAICS-scoped;
--                        matched_level/matched_name record what the list ACTUALLY matched. NULL = none.
--
-- All four are written ONLY from a server-signed snapshot issued by /api/app/target-market-research
-- (src/lib/target-list/target-snapshot.ts); client-supplied values are ignored.
--
-- Additive, nullable, no defaults, idempotent: every existing target keeps NULL (renders nothing).
-- Access is unchanged: the table is read and written only by the service-role API routes
-- (/api/app/target-list, /api/app/triage), which scope every write to the verified caller. No RLS
-- policy or grant is created or altered here (none are defined in the checked-in migrations for this
-- table; live state was not read for this change).
--
-- Both routes tolerate these columns being absent (they retry the insert without them), so deploy
-- order does not matter.

-- Fail fast instead of queueing app traffic behind the ACCESS EXCLUSIVE lock.
SET LOCAL lock_timeout = '5s';

ALTER TABLE user_target_list
  ADD COLUMN IF NOT EXISTS total_spending NUMERIC NULL,
  ADD COLUMN IF NOT EXISTS total_spending_window TEXT NULL,
  ADD COLUMN IF NOT EXISTS total_spending_scope TEXT NULL,
  ADD COLUMN IF NOT EXISTS incumbents JSONB NULL;

COMMENT ON COLUMN user_target_list.total_spending IS
  'Authoritative (spending_by_category) total obligations of a tracked agency rollup at save time, in dollars. NULL = unknown or an office row (office figures are sampled). Never 0-for-unknown, never the department total for an office.';
COMMENT ON COLUMN user_target_list.total_spending_window IS
  'Spend window total_spending was measured over (MARKET_SPEND_WINDOW_LABEL). NULL when total_spending is NULL.';
COMMENT ON COLUMN user_target_list.total_spending_scope IS
  'Server-derived scope total_spending was measured for (e.g. NAICS 484230, keyword "trucking"), max 120 chars. NULL when total_spending is NULL.';
COMMENT ON COLUMN user_target_list.incumbents IS
  'JSON array, max 10 (API-enforced): {name, uei?, matched_level, matched_name}. Largest primes matched at the sub-agency/department by name, not office- or NAICS-specific. NULL = none saved.';

NOTIFY pgrst, 'reload schema';
