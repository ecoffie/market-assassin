-- Growth agents, Phase 1 (Stop the bleeding): the work queue that Hermes agents on the ops Mac mini read and write
-- through /api/admin/growth-agents. Plan: "Mindy $1M MRR Autonomous Growth Blueprint", guardrails 1-5.
--
-- Every object is ADDITIVE and idempotent. Nothing on a customer path reads these tables. The Stripe webhook hook
-- (src/lib/growth-agents/stripe-hook.ts) writes nothing unless GROWTH_AGENT_QUEUE='on', and no email is sent unless
-- a workflow's mode allows it AND GROWTH_AGENT_SEND='on' (two independent switches).
--
-- PRIVACY: facts hold only what a recovery email needs (first name, plan label, amount due, recent feature use).
-- No card data, ever.

-- 1 · The queue. One row = one message to draft, check and maybe send.
CREATE TABLE IF NOT EXISTS growth_agent_queue (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workflow         TEXT        NOT NULL CHECK (workflow IN ('recovery', 'expansion', 'content')),
  stage            TEXT        NOT NULL CHECK (stage ~ '^[a-z0-9_]{1,32}$'),   -- dunning_day0 | dunning_day3 | dunning_day7 | inactive_14d | ...
  customer_email   TEXT,                                                       -- null for content rows
  stripe_customer  TEXT,                                                       -- cus_..., null for content rows
  source_event_id  TEXT UNIQUE,                                                -- Stripe evt_... or sweep:<key>; durable idempotency
  facts            JSONB       NOT NULL DEFAULT '{}'::jsonb,                   -- everything the writer may use
  draft            TEXT,
  checker_notes    TEXT,
  status           TEXT        NOT NULL DEFAULT 'new' CHECK (status IN (
                     'new', 'drafted', 'spec_passed', 'ready',
                     'shadow_logged', 'awaiting_approval', 'approved', 'sent',
                     'rejected', 'suppressed', 'blocked', 'closed')),
  attempts         INTEGER     NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_growth_agent_queue_status ON growth_agent_queue (workflow, status);
CREATE INDEX IF NOT EXISTS idx_growth_agent_queue_customer ON growth_agent_queue (customer_email, workflow, created_at DESC);
-- At most one OPEN row per customer, workflow and stage: a second webhook or sweep can never queue a duplicate email.
CREATE UNIQUE INDEX IF NOT EXISTS uq_growth_agent_queue_open_stage
  ON growth_agent_queue (workflow, customer_email, stage)
  WHERE status IN ('new', 'drafted', 'spec_passed', 'ready', 'awaiting_approval', 'approved');

-- 2 · Every automated message that actually went out (the 72-hour gate reads this).
CREATE TABLE IF NOT EXISTS growth_agent_outreach_log (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_email  TEXT        NOT NULL,
  workflow        TEXT        NOT NULL,
  stage           TEXT        NOT NULL,
  queue_id        BIGINT      REFERENCES growth_agent_queue(id) ON DELETE SET NULL,
  sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_growth_agent_outreach_recent ON growth_agent_outreach_log (customer_email, sent_at DESC);

-- 3 · Manual holds: "do not contact this person" (open support conversation, a complaint, a VIP). Set by humans.
CREATE TABLE IF NOT EXISTS growth_agent_holds (
  customer_email  TEXT        PRIMARY KEY,                                     -- stored trimmed + lower-case (trigger below)
  reason          TEXT        NOT NULL,
  until           TIMESTAMPTZ,                                                 -- null = until removed
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Holds and the outreach log are typed or written by hand and by code: one key per person, normalized on write.
-- A hold typed as ' Dana@Example.com' must still stop email to dana@example.com.
CREATE OR REPLACE FUNCTION growth_agent_normalize_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.customer_email := lower(btrim(NEW.customer_email));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_growth_agent_holds_normalize ON growth_agent_holds;
CREATE TRIGGER trg_growth_agent_holds_normalize BEFORE INSERT OR UPDATE OF customer_email ON growth_agent_holds
  FOR EACH ROW EXECUTE FUNCTION growth_agent_normalize_email();
DROP TRIGGER IF EXISTS trg_growth_agent_outreach_normalize ON growth_agent_outreach_log;
CREATE TRIGGER trg_growth_agent_outreach_normalize BEFORE INSERT OR UPDATE OF customer_email ON growth_agent_outreach_log
  FOR EACH ROW EXECUTE FUNCTION growth_agent_normalize_email();

-- 4 · Trust level per workflow (guardrail 4) and the circuit breaker (guardrail 5). Agents never change `mode`;
--     only a human does (SQL or Supabase dashboard). The breaker may set it to 'paused'.
CREATE TABLE IF NOT EXISTS growth_agent_workflow_state (
  workflow              TEXT        PRIMARY KEY CHECK (workflow IN ('recovery', 'expansion', 'content')),
  mode                  TEXT        NOT NULL DEFAULT 'shadow' CHECK (mode IN ('shadow', 'copilot', 'autonomous', 'paused')),
  consecutive_failures  INTEGER     NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  approvals             INTEGER     NOT NULL DEFAULT 0 CHECK (approvals >= 0),
  rejections            INTEGER     NOT NULL DEFAULT 0 CHECK (rejections >= 0),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO growth_agent_workflow_state (workflow) VALUES ('recovery'), ('expansion'), ('content')
ON CONFLICT (workflow) DO NOTHING;

-- 5 · The global suppression gate (guardrail 3). Blocks automated outreach when the person got an automated email in
--     the last 72 hours or is on hold; blocks everything except recovery when they are past due.
--     `p_past_due` is passed in by the caller from a LIVE Stripe read (guardrail 2), not from a cached column.
CREATE OR REPLACE FUNCTION growth_agent_can_contact(p_email TEXT, p_workflow TEXT, p_past_due BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    -- Both sides normalized on read too (rows written before the trigger, or by a path that bypasses it).
    NOT EXISTS (SELECT 1 FROM public.growth_agent_outreach_log
                WHERE lower(btrim(customer_email)) = lower(btrim(p_email)) AND sent_at > NOW() - INTERVAL '72 hours')
    AND NOT EXISTS (SELECT 1 FROM public.growth_agent_holds
                    WHERE lower(btrim(customer_email)) = lower(btrim(p_email)) AND (until IS NULL OR until > NOW()))
    AND (p_workflow = 'recovery' OR NOT COALESCE(p_past_due, TRUE));   -- unknown past-due state blocks (fail closed)
$$;

-- 6 · Service role only.
ALTER TABLE growth_agent_queue          ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth_agent_outreach_log   ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth_agent_holds          ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth_agent_workflow_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON growth_agent_queue, growth_agent_outreach_log, growth_agent_holds, growth_agent_workflow_state FROM anon, authenticated;
REVOKE ALL ON FUNCTION growth_agent_can_contact(TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION growth_agent_normalize_email() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth_agent_can_contact(TEXT, TEXT, BOOLEAN) TO service_role;
GRANT SELECT, INSERT, UPDATE ON growth_agent_queue, growth_agent_outreach_log, growth_agent_holds, growth_agent_workflow_state TO service_role;
GRANT DELETE ON growth_agent_holds TO service_role;
