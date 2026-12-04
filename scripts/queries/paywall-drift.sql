-- @title  Paywall migration drift check
-- @about  20260915_paywall_funnel_stages.sql: the ledger checksum (main's file = 96bdd06b95cf9d55; the PR-branch version = d5a4dfae1cda160f), the six columns it creates, that checkout_started_at was renamed away, and its index.
SELECT
  (SELECT checksum FROM schema_migrations WHERE version = '20260915_paywall_funnel_stages.sql') AS ledger_checksum,
  (SELECT string_agg(column_name || ' ' || data_type, ', ' ORDER BY column_name)
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'mcp_paywall_attempts'
       AND column_name IN ('offer_page_opened_at', 'checkout_clicked_at', 'stripe_session_at', 'payment_confirmed_at', 'credits_applied_at', 'stripe_session_id')) AS columns_present,
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'mcp_paywall_attempts' AND column_name = 'checkout_started_at') AS old_column_still_present,
  EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_paywall_paid_uncredited') AS index_present
