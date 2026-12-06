/**
 * Guarded ONE-TIME repair: remove Pro (and Team, for an ended Team subscription) from accounts whose Mindy app
 * subscription ENDED but who kept access, because the live webhook ignored cancellations until 2026-11-13. Since then
 * /api/stripe-webhook revokes on a terminal subscription (endAppAccessIfNoOtherSource), so this only clears the
 * backlog (measured 2026-11-07: 26 accounts). Taken from #1930; the plan-hash gate is new.
 *
 *   # 1) Dry run (default). Reads only. Prints COUNTS, the plan size and the plan hash; the account-level report
 *   #    goes to --out (a private directory OUTSIDE the repo).
 *   npx tsx --env-file=.env.local scripts/revoke-cancelled-app-tier.ts --out <private dir> [--exclude <file of emails>]
 *
 *   # 2) Execute exactly the plan Eric approved. The plan is rebuilt live; a different count or hash refuses.
 *   npx tsx --env-file=.env.local scripts/revoke-cancelled-app-tier.ts --out <dir> --go --expect-count=N --plan-hash=H
 *
 *   # 3) Post-removal verification (fresh process, so no resolver cache).
 *   npx tsx --env-file=.env.local scripts/revoke-cancelled-app-tier.ts --out <dir> --verify <dir>/provenance-<hash>.json
 *
 * ELIGIBLE only when, per account, ALL of:
 *   - every Stripe customer for the email was checked, and EVERY app-tier subscription is `canceled`, its `ended_at`
 *     is in the past AND its current_period_end is in the past: never cut anyone off inside a period they paid for.
 *     active / trialing / past_due / unpaid / incomplete / paused, or a cancel scheduled for later, is not eligible.
 *   - at least one app-tier subscription was actually paid and ended
 *   - exactly one user_profiles row
 *   - no alternative entitlement: staff, advocate, live prepaid, lifetime purchase or classification, legacy bundle,
 *     a MANUAL grant on record, a Team SEAT, an unexpired time-limited grant, Team access not paid by an ended Team
 *     subscription, or Pro via another purchase (the resolver's other sources)
 *   - every one of those checks was ESTABLISHED (any lookup error = not eligible)
 *   - not on the --exclude list
 *
 * --go: rebuilds the plan, refuses unless count and hash match, writes the PROVENANCE file (account ids, Stripe
 * customer and subscription ids, prior tier, Stripe status, ended_at, current_period_end, prior store state) for the
 * whole plan BEFORE the first write, then per account re-checks everything, writes, and re-reads the stores. It STOPS
 * at the first account that changed or did not clear. Safe to re-run: already-clear accounts are skipped.
 *
 * Nothing account-specific lives in this file (the repo is public). The console prints aggregates only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { kv } from '@vercel/kv';
import { createClient } from '@supabase/supabase-js';
import { verifyMIAccess } from '@/lib/api-auth';
import { appTierOfSubscription, appSubVerdict, applyRevoke, ciEmailPattern, gatherGuardFacts, planHash, revokeBlockReason, type AppSubVerdict, type PlanRow } from '@/lib/billing/revoke-app-tier-on-cancel';
// Repo root and symlink-safe containment from the script's OWN location (scripts/lib/private-path.js), never process.cwd().
const { isInside, REPO_ROOT } = createRequire(import.meta.url)('./lib/private-path.js') as { isInside: (t: string, r: string) => boolean; REPO_ROOT: string };

// ---------- args ----------
const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = arg('--out');
const EXCLUDE_FILE = arg('--exclude');
const eqArg = (name: string) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const EXPECT_COUNT = eqArg('--expect-count');
const PLAN_HASH = eqArg('--plan-hash');
const VERIFY_FILE = arg('--verify');
const GO = argv.includes('--go');
if (!OUT) throw new Error('--out <private dir outside the repo> is required');
// The plan, report, provenance and before/*.json files hold customer emails: refuse any --out inside this PUBLIC repo,
// however the script is invoked (Reviewer B on #2823).
if (isInside(OUT, REPO_ROOT)) throw new Error('--out must be OUTSIDE the repository (the report is account-level and private)');
if (GO && (!EXPECT_COUNT || !PLAN_HASH)) throw new Error('--go requires --expect-count=N and --plan-hash=H from an approved dry run');
fs.mkdirSync(path.join(OUT, 'before'), { recursive: true });

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const norm = (e: string | null | undefined) => (e || '').toLowerCase().trim();
const excluded = new Set(EXCLUDE_FILE ? fs.readFileSync(EXCLUDE_FILE, 'utf8').split('\n').map(norm).filter(Boolean) : []);


interface StripeState {
  complete: boolean;
  customerIds: string[];
  appSubs: Array<{ id: string; status: string; tier: string; endedAt: string | null; periodEnd: string | null; cancelAtPeriodEnd: boolean }>;
  verdict: AppSubVerdict | 'unknown';
  endedTier: 'pro' | 'team' | null;
}

// ---------- Stripe: every customer + every subscription for one email ----------
async function stripeState(email: string): Promise<StripeState> {
  const empty: StripeState = { complete: false, customerIds: [], appSubs: [], verdict: 'unknown', endedTier: null };
  try {
    // Same union as the webhook: exact list (consistent, case-sensitive) + search
    // (case-insensitive, eventually consistent).
    const [listed, searched] = await Promise.all([
      stripe.customers.list({ email, limit: 100 }),
      stripe.customers.search({ query: `email:'${email.replace(/'/g, "\\'")}'`, limit: 100 }),
    ]);
    if (listed.has_more || searched.has_more) return empty;
    const customers = { data: [...new Map([...listed.data, ...searched.data].map((c) => [c.id, c])).values()] };
    const appSubs: StripeState['appSubs'] = [];
    for (const c of customers.data) {
      for await (const s of stripe.subscriptions.list({ customer: c.id, status: 'all', limit: 100 })) {
        const tier = appTierOfSubscription(s);
        if (!tier) continue;
        const item = s.items.data[0] as unknown as { current_period_end?: number };
        const periodEnd = item?.current_period_end ?? (s as unknown as { current_period_end?: number }).current_period_end ?? null;
        appSubs.push({
          id: s.id, status: s.status, tier,
          endedAt: s.ended_at ? new Date(s.ended_at * 1000).toISOString() : null,
          periodEnd: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
          cancelAtPeriodEnd: !!s.cancel_at_period_end || !!s.cancel_at,
        });
      }
    }
    const { verdict, paidEnded } = appSubVerdict(appSubs, Date.now());
    const latest = [...paidEnded].sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
    return { complete: true, customerIds: customers.data.map((c) => c.id).sort(), appSubs, verdict, endedTier: (latest?.tier as 'pro' | 'team') ?? null };
  } catch (e) {
    console.error(`[cleanup] Stripe lookup failed: ${e instanceof Error ? e.message : String(e)}`);
    return empty;
  }
}

// ---------- raw store reads (no resolver cache) ----------
// One account's rows. More than one profile row is already "ambiguous ownership", so a
// small bound loses nothing; hitting it is reported as incomplete, never truncated silently.
const PER_ACCOUNT_ROW_LIMIT = 25;
async function readStores(email: string) {
  let kvValue: unknown = undefined; let kvOk = true;
  try { kvValue = await kv.get(`briefings:${email}`); } catch { kvOk = false; }
  // Case-insensitive exact (legacy rows can be mixed case). An email with `*` can't be matched exactly: incomplete.
  const pat = ciEmailPattern(email);
  const none = { data: [] as Array<Record<string, unknown>>, error: { message: 'email contains "*"' } };
  const same = (rows: Array<Record<string, unknown>> | null, col: string) => (rows ?? []).filter((r) => String(r[col] ?? '').toLowerCase().trim() === email);
  const prof = pat === null ? none : await sb.from('user_profiles').select('*').ilike('email', pat).limit(PER_ACCOUNT_ROW_LIMIT);
  const notif = pat === null ? none : await sb.from('user_notification_settings').select('user_email, briefings_enabled, paid_status, updated_at').ilike('user_email', pat).limit(PER_ACCOUNT_ROW_LIMIT);
  const cls = pat === null ? none : await sb.from('customer_classifications').select('email, briefings_access, has_active_subscription, updated_at').ilike('email', pat).limit(PER_ACCOUNT_ROW_LIMIT);
  const capped = [prof.data, notif.data, cls.data].some((d) => (d?.length ?? 0) >= PER_ACCOUNT_ROW_LIMIT);
  const ok = kvOk && !prof.error && !notif.error && !cls.error && !capped;
  prof.data = same(prof.data as Array<Record<string, unknown>>, 'email');
  notif.data = same(notif.data as Array<Record<string, unknown>>, 'user_email');
  cls.data = same(cls.data as Array<Record<string, unknown>>, 'email');
  const profiles = (prof.data ?? []) as Array<Record<string, unknown>>;
  return {
    ok,
    kvKey: kvValue != null && kvValue !== undefined,
    kvValue,
    profiles,
    notif: notif.data ?? [],
    classification: cls.data ?? [],
    errors: [!kvOk && 'kv', capped && 'row_limit_reached', prof.error?.message, notif.error?.message, cls.error?.message].filter(Boolean),
  };
}

type Stores = Awaited<ReturnType<typeof readStores>>;

// ---------- full per-account evaluation ----------
async function evaluate(email: string, opts: { resolver: boolean }) {
  const reasons: string[] = [];
  const [st, stores] = await Promise.all([stripeState(email), readStores(email)]);
  if (!st.complete) reasons.push('incomplete:stripe');
  if (!stores.ok) reasons.push(`incomplete:stores(${stores.errors.join(',')})`);
  if (excluded.has(email)) reasons.push('excluded_pending_review');
  if (st.complete && st.verdict !== 'paid_access_ended') reasons.push(`stripe:${st.verdict}`);
  if (stores.profiles.length !== 1) reasons.push(`ambiguous_ownership:profile_rows=${stores.profiles.length}`);

  const p = stores.profiles[0];
  if (p?.briefings_expires_at && Date.parse(String(p.briefings_expires_at)) > Date.now()) reasons.push('time_limited_grant_active');
  if (p?.access_team && st.endedTier !== 'team') reasons.push('team_access_from_other_source');

  const facts = await gatherGuardFacts(sb, stripe, email, null);
  const block = revokeBlockReason(facts);
  if (block) reasons.push(block.startsWith('guard_unknown') ? `incomplete:${block}` : block);

  let resolver: { tier: string; otherSources: string[] } | null = null;
  if (opts.resolver) {
    try {
      const r = await verifyMIAccess(email);
      const otherSources = Object.entries(r.sources ?? {}).filter(([k, v]) => v && k !== 'briefings').map(([k]) => k);
      resolver = { tier: r.tier, otherSources };
      if (otherSources.length) reasons.push(`pro_via_other_purchase:${otherSources.join('+')}`);
    } catch { reasons.push('incomplete:resolver'); }
  }

  const holds = stores.kvKey || stores.profiles.some((r) => r.access_briefings || r.access_team);
  return { email, eligible: reasons.length === 0 && holds, holds, reasons, stripe: st, stores, resolver };
}

const accountId = (e: string) => createHash('sha256').update(e).digest('hex').slice(0, 12);

// ---------- discovery ----------
async function discover(): Promise<{ candidates: string[]; holderKv: Set<string>; holderProfile: Set<string>; profileRows: number; appSubEmails: Set<string> }> {
  // 1) Every app-tier subscription in Stripe, all statuses.
  const appSubEmails = new Set<string>();
  for await (const s of stripe.subscriptions.list({ status: 'all', limit: 100, expand: ['data.customer'] })) {
    if (!appTierOfSubscription(s)) continue;
    const c = s.customer as Stripe.Customer | Stripe.DeletedCustomer;
    if (!('deleted' in c && c.deleted)) { const e = norm((c as Stripe.Customer).email); if (e) appSubEmails.add(e); }
  }
  // 2) Access holders: KV keys.
  const holderKv = new Set<string>();
  for await (const key of kv.scanIterator({ match: 'briefings:*', count: 1000 })) {
    const e = norm(String(key).slice('briefings:'.length));
    if (e.includes('@')) holderKv.add(e);
  }
  // 3) Access holders: profile flags (paginated past the 1,000-row cap).
  const holderProfile = new Set<string>(); let profileRows = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('user_profiles').select('email').or('access_briefings.eq.true,access_team.eq.true').range(from, from + 999);
    if (error) throw new Error(`user_profiles scan failed: ${error.message}`);
    for (const r of data ?? []) { profileRows++; holderProfile.add(norm(r.email)); }
    if (!data || data.length < 1000) break;
  }
  const candidates = [...new Set([...holderKv, ...holderProfile])].filter((e) => appSubEmails.has(e)).sort();
  return { candidates, holderKv, holderProfile, profileRows, appSubEmails };
}

function tally(rows: Array<{ eligible: boolean; reasons: string[] }>) {
  const t: Record<string, number> = {};
  for (const r of rows) for (const x of r.eligible ? ['ELIGIBLE'] : r.reasons) { const k = x.replace(/=\d+$/, '=N'); t[k] = (t[k] ?? 0) + 1; }
  return t;
}

// ---------- plan ----------
type Evaluated = Awaited<ReturnType<typeof evaluate>>;

const planRowOf = (r: Evaluated): PlanRow => ({
  email: r.email,
  account: accountId(r.email),
  customerIds: r.stripe.customerIds,
  subIds: r.stripe.appSubs.map((s) => s.id).sort(),
  tier: r.stripe.endedTier as 'pro' | 'team',
});

/** What the provenance file records per account: ids, prior tier, Stripe status and period end, prior stores. */
function provenanceOf(r: Evaluated) {
  return {
    account: accountId(r.email),
    email: r.email,
    tier_to_clear: r.stripe.endedTier,
    stripe: r.stripe.appSubs.map((s) => ({ id: s.id, status: s.status, tier: s.tier, ended_at: s.endedAt, current_period_end: s.periodEnd })),
    customer_ids: r.stripe.customerIds,
    prior: {
      kv_briefings_key: r.stores.kvKey,
      profile: r.stores.profiles.map((p) => ({ access_briefings: p.access_briefings ?? null, access_team: p.access_team ?? null, briefings_expires_at: p.briefings_expires_at ?? null })),
      notification_settings: r.stores.notif,
      classification: r.stores.classification,
    },
  };
}

async function buildPlan() {
  const d = await discover();
  const rows: Evaluated[] = [];
  for (const email of d.candidates) rows.push(await evaluate(email, { resolver: true }));
  const eligible = rows.filter((r) => r.eligible);
  const plan = eligible.map(planRowOf);
  return { d, rows, eligible, plan, hash: planHash(plan) };
}

// ---------- modes ----------
async function dryRun() {
  const { d, rows, eligible, plan, hash } = await buildPlan();
  fs.writeFileSync(path.join(OUT!, 'dry-run-report.json'), JSON.stringify({ at: new Date().toISOString(), plan_hash: hash, rows }, null, 2));
  fs.writeFileSync(path.join(OUT!, `plan-${hash}.json`), JSON.stringify({ plan_hash: hash, accounts: eligible.map(provenanceOf) }, null, 2));
  console.log(JSON.stringify({
    mode: 'DRY RUN (no writes)',
    discovery: {
      stripe_app_tier_emails: d.appSubEmails.size,
      kv_briefings_keys: d.holderKv.size,
      profile_rows_with_access: d.profileRows,
      unique_profile_emails_with_access: d.holderProfile.size,
      candidates_unique_accounts: d.candidates.length,
    },
    outcome: tally(rows),
    plan_count: plan.length,
    plan_hash: hash,
    plan_by_tier: { pro: plan.filter((p) => p.tier === 'pro').length, team: plan.filter((p) => p.tier === 'team').length },
    next: `after Eric approves: --go --expect-count=${plan.length} --plan-hash=${hash}`,
  }, null, 2));
}

async function execute() {
  const { eligible, plan, hash } = await buildPlan();
  if (String(plan.length) !== EXPECT_COUNT || hash !== PLAN_HASH) {
    throw new Error(`REFUSED: live plan is ${plan.length} accounts / ${hash}; approved was ${EXPECT_COUNT} / ${PLAN_HASH}. Nothing written. Re-run the dry run and get the new hash approved.`);
  }
  // Provenance for the WHOLE plan, before the first write. Never overwritten.
  const prov = path.join(OUT!, `provenance-${hash}.json`);
  if (!fs.existsSync(prov)) fs.writeFileSync(prov, JSON.stringify({ plan_hash: hash, written_at: new Date().toISOString(), accounts: eligible.map(provenanceOf) }, null, 2));

  const log = path.join(OUT!, `applied-${hash}.jsonl`);
  let done = 0, skipped = 0;
  for (const a of plan) {
    // Re-check EVERYTHING right before the write (stores, Stripe, every alternative entitlement, the resolver).
    const ev = await evaluate(a.email, { resolver: true });
    if (!ev.holds) { skipped++; fs.appendFileSync(log, JSON.stringify({ account: a.account, result: 'already_clear', at: new Date().toISOString() }) + '\n'); continue; }
    const now = planRowOf(ev);
    if (JSON.stringify(now.customerIds) !== JSON.stringify(a.customerIds) || JSON.stringify(now.subIds) !== JSON.stringify(a.subIds)) {
      throw new Error(`STOP ${a.account}: Stripe customer/subscription ids changed since the plan`);
    }
    if (!ev.eligible) throw new Error(`STOP ${a.account}: no longer eligible: ${ev.reasons.join(', ')}`);

    const snap = path.join(OUT!, 'before', `${a.account}.json`);
    if (!fs.existsSync(snap)) fs.writeFileSync(snap, JSON.stringify({ at: new Date().toISOString(), ...provenanceOf(ev) }, null, 2));

    const failures = await applyRevoke(sb, a.email, a.tier, (ev.stores.profiles[0]?.id as string | undefined) ?? null);
    const after: Stores = await readStores(a.email);
    const clear = after.ok && !after.kvKey && after.profiles.every((p) => !p.access_briefings && (a.tier !== 'team' || !p.access_team));
    fs.appendFileSync(log, JSON.stringify({ account: a.account, result: clear && !failures.length ? 'revoked' : 'FAILED', failures, at: new Date().toISOString() }) + '\n');
    if (!clear || failures.length) throw new Error(`STOP ${a.account}: write incomplete: ${failures.join('; ') || 'store still grants access'}`);
    done++;
  }
  console.log(JSON.stringify({ mode: 'EXECUTED', plan_hash: hash, revoked: done, already_clear: skipped, provenance: prov }, null, 2));
  // ALWAYS verify, in a FRESH process (no 30 s resolver cache from this one). Its exit code is this run's exit code.
  const v = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--out', OUT!, '--verify', prov], { stdio: 'inherit', env: process.env });
  if (v.status !== 0) { console.error('VERIFY FAILED: see verify.json in --out'); process.exit(v.status ?? 1); }
}

async function verify() {
  const file: { accounts: Array<{ email: string; account: string }> } = JSON.parse(fs.readFileSync(VERIFY_FILE!, 'utf8'));
  const out = [];
  for (const a of file.accounts) {
    const r = await verifyMIAccess(norm(a.email)); // fresh process: no 30s access cache
    out.push({ account: a.account, tier: r.tier, briefings: !!r.sources?.briefings, pass: r.tier === 'free' && !r.sources?.briefings });
  }
  fs.writeFileSync(path.join(OUT!, 'verify.json'), JSON.stringify(out, null, 2));
  const failed = out.filter((x) => !x.pass).length;
  console.log(JSON.stringify({ mode: 'VERIFY', checked: out.length, pass: out.length - failed, fail: failed }, null, 2));
  if (failed) process.exit(1);
}

(VERIFY_FILE ? verify() : GO ? execute() : dryRun()).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
