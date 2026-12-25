/**
 * READ-ONLY. Before/after count for "a finished signup lands on a question" (Eric, 2026-12-24).
 *
 *   npx tsx scripts/report-signup-landing.mts --change 2027-01-10T00:00:00Z
 *
 * --change = the moment the change went live (its production deploy). Compares the 14 days before it with the
 * 14 days from it: finished signups, trials, trials that sent a chat message within 24 h, trials that paid by
 * day 14. Logic and definitions: src/lib/onboarding/signup-landing-report.ts.
 *
 * Every read binds its error and throws: a failed query is never a measured zero.
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import { createClient } from '@supabase/supabase-js';
import { landingReport, type ChatRow, type CompletionRow, type PurchaseRow, type TrialRow } from '../src/lib/onboarding/signup-landing-report';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const change = arg('--change');
if (!change || !Number.isFinite(Date.parse(change))) { console.error('usage: --change <ISO time the change went live>'); process.exit(2); }

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const DAY = 86_400_000;
const c = Date.parse(change);
const from = new Date(c - 14 * DAY).toISOString();
const until = new Date(c + 29 * DAY).toISOString(); // AFTER window + 14 days to mature + 1 day of chat

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function pageAll<T>(table: string, cols: string, tune: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await tune(sb.from(table).select(cols)).order('created_at').range(off, off + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data || []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const subs = await pageAll<{ customer_id: string | null; trial_start: string | null; livemode: boolean | null }>(
  'stripe_subscriptions', 'customer_id, trial_start, livemode, created_at',
  (q) => q.gte('trial_start', from).lt('trial_start', new Date(c + 14 * DAY).toISOString()));
const custIds = [...new Set(subs.map((s) => s.customer_id).filter((x): x is string => !!x))];
const emailByCustomer = new Map<string, string>();
for (let i = 0; i < custIds.length; i += 200) {
  // unranged-ok: at most 200 unique customer ids per batch, so at most 200 rows (under the 1,000-row cap).
  const { data, error } = await sb.from('stripe_customers').select('id, email').in('id', custIds.slice(i, i + 200));
  if (error) throw new Error(`stripe_customers: ${error.message}`);
  for (const r of data || []) emailByCustomer.set(r.id as string, String(r.email || '').toLowerCase());
}
const trials: TrialRow[] = subs
  .filter((s) => s.trial_start && s.livemode !== false && s.customer_id && emailByCustomer.get(s.customer_id))
  .map((s) => ({ email: emailByCustomer.get(s.customer_id!)!, customerId: s.customer_id, trialStart: s.trial_start! }));
const unmatched = subs.filter((s) => s.trial_start && !(s.customer_id && emailByCustomer.get(s.customer_id))).length;

const trialEmails = [...new Set(trials.map((t) => t.email))];
const chats: ChatRow[] = [];
for (let i = 0; i < trialEmails.length; i += 200) {
  const sessions = await pageAll<{ id: string; user_email: string }>('mindy_chat_sessions', 'id, user_email, created_at',
    (q) => q.in('user_email', trialEmails.slice(i, i + 200)).gte('updated_at', from));
  const emailBySession = new Map(sessions.map((s) => [s.id, s.user_email.toLowerCase()]));
  const ids = [...emailBySession.keys()];
  for (let j = 0; j < ids.length; j += 200) {
    const msgs = await pageAll<{ session_id: string; created_at: string }>('mindy_chat_messages', 'session_id, created_at',
      (q) => q.in('session_id', ids.slice(j, j + 200)).eq('role', 'user').gte('created_at', from).lt('created_at', until));
    for (const m of msgs) chats.push({ email: emailBySession.get(m.session_id)!, createdAt: m.created_at });
  }
}

const purchases = (await pageAll<{ user_email: string | null; stripe_customer_id: string | null; amount_cents: number | null; created_at: string }>(
  'purchases_canonical', 'user_email, stripe_customer_id, amount_cents, created_at',
  (q) => q.eq('status', 'completed').gte('created_at', from).lt('created_at', until)))
  .map<PurchaseRow>((p) => ({ email: p.user_email, customerId: p.stripe_customer_id, amountCents: p.amount_cents, createdAt: p.created_at }));

const completions = (await pageAll<{ user_email: string; created_at: string; metadata: Record<string, unknown> | null }>(
  'user_engagement', 'user_email, created_at, metadata',
  (q) => q.eq('event_type', 'onboarding_step').eq('metadata->>step', 'completion').eq('metadata->>status', 'success')
    .gte('created_at', from).lt('created_at', new Date(c + 14 * DAY).toISOString())))
  .map<CompletionRow>((r) => ({ email: r.user_email, createdAt: r.created_at }));

const r = landingReport(change, Date.now(), { trials, chats, purchases, completions });
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : 'n/a (no trials)');
for (const [label, w] of [['BEFORE', r.before], ['AFTER', r.after]] as const) {
  console.log(`\n${label}  ${w.from} → ${w.to}`);
  console.log(`  finished signup:            ${w.finishedSignup}`);
  console.log(`  trials started:             ${w.trials}`);
  console.log(`  asked in chat within 24 h:  ${w.askedDayOne} (${pct(w.askedDayOne, w.trials)})`);
  console.log(`  paid by day 14:             ${w.paidBy14} of ${w.trialsMatured} matured (${pct(w.paidBy14, w.trialsMatured)}); ${w.pending} still inside 14 days`);
}
console.log(`\ntrials with no matching customer email (excluded, not zero): ${unmatched}`);
console.log(r.revert === null ? '\nVerdict: AFTER window not complete yet.'
  : r.revert ? '\nVerdict: fewer finished signups after the change → REVERT.'
  : '\nVerdict: signups did not drop. If asking rose but paying did not, the answer is the problem, not the door.');
