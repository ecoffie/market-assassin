-- Mindy Orbital status board (admin-only ops view at /admin/orbital).
-- One row per agent, work item or the morning batch. Written by agents / Release Bay through the admin-auth POST
-- /api/admin/orbital/status (or a script with the service role); read by the admin-auth GET /api/admin/orbital/state.
-- Internal ops text only: the API strips anything email-shaped on write and on read.
--
-- Idempotent. Service role only: RLS enabled AND forced (like the other ops tables) with a service_role policy;
-- anon / authenticated / PUBLIC have no grants.
-- NEVER approval evidence: anyone with admin auth can write a row here. Approvals live in the release controller's
-- records (scripts/release/record-approval.ts) and in Eric's word in the Release Bay chat, never in this table.
-- Apply ONLY with:  npm run migrate -- --go --only 20261129_orbital_status.sql   (needs Eric's explicit go)

CREATE TABLE IF NOT EXISTS public.orbital_status (
  key         text PRIMARY KEY,                       -- 'agent:design' · 'item:<id>' · 'batch'
  kind        text NOT NULL CHECK (kind IN ('agent', 'item', 'batch')),
  state       text,                                   -- agent: working | waiting | blocked | idle; item: a phase
  job         text CHECK (job IS NULL OR char_length(job) <= 500),
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,     -- small structured extras (item pr/title/phase, batch items)
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text                                    -- 'admin' or an agent key; never an email
);

CREATE INDEX IF NOT EXISTS idx_orbital_status_kind ON public.orbital_status (kind, updated_at DESC);

ALTER TABLE public.orbital_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orbital_status FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS orbital_status_service ON public.orbital_status;
CREATE POLICY orbital_status_service ON public.orbital_status
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.orbital_status FROM PUBLIC;
REVOKE ALL ON public.orbital_status FROM anon;
REVOKE ALL ON public.orbital_status FROM authenticated;
GRANT ALL ON public.orbital_status TO service_role;
