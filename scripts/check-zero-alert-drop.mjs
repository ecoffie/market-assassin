#!/usr/bin/env node
/**
 * Did the set-aside fix (PR #332) actually drop the daily-alerts zero count?
 *
 * ── The bug it's checking ────────────────────────────────────────────────────
 * `businessTypeToSetAside` mapped 'Small Business' -> 'SBP', which is the PARTIAL
 * Small Business Set-Aside (36 active notices) — not 'SBA', Total Small Business
 * Set-Aside (8,824 active). A 245x error. The filter also had no null branch, so
 * it excluded UNRESTRICTED work (the largest pool) too. Net effect: a user's own
 * certification HID the work reserved for them.
 *
 * A customer was skipped daily for six days with "no_new_or_active_opportunities"
 * while their profile matched live opportunities. Fixed + extracted to src/lib/market/set-aside-eligibility.ts;
 * all 5 copies of the map converted.
 *
 * ── Why this is a script and not a memory ───────────────────────────────────
 * It was a session-only scheduled wakeup, which dies when the session does.
 * The check outlives the session that wrote it.
 *
 * Usage:  node scripts/check-zero-alert-drop.mjs
 *         node scripts/check-zero-alert-drop.mjs 2026-07-19   (a specific day)
 *         node scripts/check-zero-alert-drop.mjs --email=customer@example.com [YYYY-MM-DD]
 *             (also show one user's last 3 alert_log rows, matched case-insensitively, even on a day
 *             with no rows yet; either argument order; no address is kept in the repo)
 *
 * The logic lives in scripts/lib/zero-alert-check.mjs (tested in tests/unit/check-zero-alert-drop.test.ts).
 */
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { runZeroAlertCheck } from './lib/zero-alert-check.mjs';

dotenv.config({ path: '.env.local', quiet: true });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('✗ missing Supabase env. Run: vercel env pull .env.local');
  process.exit(1);
}

runZeroAlertCheck({ sb: createClient(url, key), argv: process.argv.slice(2) })
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error('✗', e.message);
    process.exit(1);
  });
