-- My Target List: save TOTAL SPEND and INCUMBENTS on a tracked office (2026-12-05).
--
-- The Start Tracking modal and the agency drawer's "+ Add" both show a Total Spend figure and an
-- Incumbents line, but user_target_list had no columns for them, so they were dropped at save time.
--
-- total_spending         The office's (or agency rollup row's) OWN total contract obligations, in
--                        dollars. NULL = unknown. Never 0-for-unknown and never the department total:
--                        on office rows of /api/app/target-market-research, metric_top_total is the
--                        sub-agency/department category total (the "$22.5B on every Army office" bug),
--                        so it is never saved. Only totalSpending with an own-total basis is saved
--                        (src/lib/target-list/spend-incumbents.ts).
-- total_spending_window  The window total_spending was measured over, e.g. 'FY2023–2025 (3 fiscal
--                        years)' (MARKET_SPEND_WINDOW_LABEL). NULL exactly when total_spending is NULL.
--                        The codes it was measured for are source_naics / source_psc on the same row.
-- incumbents             JSON array of {name, uei?, scope?, scope_name?}, at most 10 entries (enforced
--                        by the API, MAX_TARGET_INCUMBENTS). These are the largest primes matched by name
--                        at the SUB-AGENCY (or parent department), not at the office and not NAICS-scoped;
--                        scope/scope_name record that. NULL = none saved.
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
  ADD COLUMN IF NOT EXISTS incumbents JSONB NULL;

COMMENT ON COLUMN user_target_list.total_spending IS
  'Own total obligations of the tracked office/agency at save time, in dollars. NULL = unknown (never 0, never the department total). Window in total_spending_window; codes in source_naics/source_psc.';
COMMENT ON COLUMN user_target_list.total_spending_window IS
  'Spend window total_spending was measured over (MARKET_SPEND_WINDOW_LABEL). NULL when total_spending is NULL.';
COMMENT ON COLUMN user_target_list.incumbents IS
  'JSON array, max 10 (API-enforced): {name, uei?, scope?, scope_name?}. Largest primes matched at the sub-agency/department by name, not office- or NAICS-specific. NULL = none saved.';

NOTIFY pgrst, 'reload schema';
