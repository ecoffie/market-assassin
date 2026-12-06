-- migrate:no-transaction
-- ── mi_beta_team_members: at most ONE active owner membership in a provisioned team workspace per email.
--
-- OPTIONAL HARDENING (not required by the code). Team provisioning (src/lib/app/workspace.ts provisionTeamWorkspace)
-- already converges idempotently when two upgrades for the same buyer race (convergeBuyerTeams: the earliest active
-- team-<id> owner membership wins, the buyer's records move to it, a duplicate owner row nobody joined is removed).
-- This index makes the duplicate impossible at the database: the second insert fails instead of being repaired later.
--
-- Scope: only provisioned team workspaces (team-<id>, never a domain or an email-keyed workspace), role owner, status
-- active. Other memberships (members, invited rows, personal and legacy workspaces) are untouched.
--
-- Pre-check (read-only, 2026-12-06): 4 active owner rows in team-<id> workspaces; 0 emails with more than one, so the
-- index builds without conflict today. Re-check immediately before applying:
--   SELECT user_email, count(*) FROM mi_beta_team_members
--   WHERE role = 'owner' AND status = 'active' AND workspace_id ~ '^team-[^.@]+$'
--   GROUP BY user_email HAVING count(*) > 1;
--
-- Apply ONLY with Eric's approval, as: npm run migrate -- --go --only 20261206_one_active_owner_team_per_email.sql
-- Rollback: supabase/rollbacks/20261206_one_active_owner_team_per_email.down.sql (drops the index; no data change).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_mi_beta_team_members_one_active_owner_team
  ON mi_beta_team_members (user_email)
  WHERE role = 'owner' AND status = 'active' AND workspace_id ~ '^team-[^.@]+$';
