/**
 * Provision the scheduled Ask Mindy regression's TEST account (Agent 4 / Eric, 2026-11-29). Modeled on
 * scripts/provision-reviewer-account.ts. Run by Claude Local on the main checkout (.env.local).
 *
 *   npx tsx scripts/provision-regression-account.ts                      # dry run: what exists, what is missing
 *   npx tsx scripts/provision-regression-account.ts --go                 # create the auth user (no password is kept)
 *   npx tsx scripts/provision-regression-account.ts --mint-token         # print a 30-day session token for the env
 *
 * Rules:
 * - A DEDICATED account only (default regression@getmindy.ai). Refuses demo@getmindy.ai (must stay free for the
 *   Connectors Directory reviewers) and any address whose local part does not start with "regression".
 * - Never signs in and never prints a password: the auth user gets a random password that is thrown away. The
 *   cron route authenticates with a signed MI session token (createMIAuthSessionToken), minted here on request.
 * - Ask Mindy needs Pro. This script does NOT grant it: an access grant goes to Eric explicitly. The dry run says
 *   whether the account reads as Pro.
 * - Tokens expire after 30 days (SESSION_TTL_MS): re-mint monthly and replace ASK_MINDY_REGRESSION_TOKEN. The run
 *   reports HTTP 401 for every prompt once it lapses (ungraded → alert).
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';
import { createMIAuthSessionToken } from '../src/lib/two-factor-session';

const EMAIL = (process.argv.find((a) => a.includes('@')) || 'regression@getmindy.ai').trim().toLowerCase();
const GO = process.argv.includes('--go');
const MINT = process.argv.includes('--mint-token');

export function refuseReason(email: string): string | null {
  if (email === 'demo@getmindy.ai') return 'demo@getmindy.ai must stay free for the Connectors Directory reviewers';
  if (!/^regression[a-z0-9._+-]*@/.test(email)) return 'use a dedicated regression account (local part starting with "regression")';
  return null;
}

async function main() {
  const refuse = refuseReason(EMAIL);
  if (refuse) { console.error(`✗ ${EMAIL}: ${refuse}`); process.exit(1); }
  console.log(`\n=== Ask Mindy regression test account: ${EMAIL} ===`);
  console.log(GO ? 'mode: EXECUTE (create auth user)' : MINT ? 'mode: MINT TOKEN' : 'mode: DRY RUN (no writes)');

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: list, error: lErr } = await sb.auth.admin.listUsers({ perPage: 1000 });
  if (lErr) throw new Error(`listUsers failed: ${lErr.message}`);
  const existing = list.users.find((u) => (u.email || '').toLowerCase() === EMAIL);
  console.log(`  auth user     : ${existing ? `EXISTS (${existing.id})` : 'does not exist'}`);

  // Fail closed: a failed read is never reported as "free".
  const kvPro = await kv.get(`briefings:${EMAIL}`);
  // unranged-ok: one row by exact email (maybeSingle)
  const { data: prof, error: profErr } = await sb.from('user_profiles').select('access_briefings, access_team, tier').eq('email', EMAIL).maybeSingle();
  if (profErr) throw new Error(`user_profiles read failed: ${profErr.message}`);
  const isPro = Boolean(kvPro) || Boolean(prof?.access_briefings) || Boolean(prof?.access_team);
  console.log(`  access level  : ${isPro ? 'Pro ✓ (Ask Mindy available)' : 'free ← Ask Mindy needs Pro: Eric grants it explicitly (not this script)'}`);

  if (GO && !existing) {
    const { error } = await sb.auth.admin.createUser({ email: EMAIL, password: `R${randomBytes(24).toString('base64url')}`, email_confirm: true });
    if (error) throw new Error(`createUser failed: ${error.message}`);
    console.log('  ✓ auth user created (random password discarded; the account never signs in with a password)');
  }

  if (MINT) {
    if (!existing && !GO) { console.error('✗ create the account first (--go)'); process.exit(1); }
    const token = createMIAuthSessionToken(EMAIL);
    const exp = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    console.log('\n  Set in Vercel production env (after Eric\'s OK), never in the repo:');
    console.log(`    ASK_MINDY_REGRESSION_EMAIL=${EMAIL}`);
    console.log(`    ASK_MINDY_REGRESSION_TOKEN=${token}`);
    console.log(`    ASK_MINDY_TRACE_ACCOUNTS=${EMAIL}`);
    console.log(`  Token expires ${exp}: re-mint before then.\n`);
  } else if (!GO) {
    console.log(`\n  Next: --go to create it, Eric's Pro grant, then --mint-token.\n`);
  }
}

if (process.argv[1]?.endsWith('provision-regression-account.ts')) {
  main().catch((e) => { console.error(`\n✗ ${(e as Error).message}\n`); process.exit(1); });
}
