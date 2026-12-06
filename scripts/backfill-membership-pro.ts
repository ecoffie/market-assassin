/**
 * One-time catch-up for the $99 Pro Member plan → Mindy Pro link (src/lib/billing/membership-pro.ts).
 * Owner correction 2026-12-04: ONLY existing members are grandfathered: a membership subscription Stripe created
 * before MEMBERSHIP_PRO_GRANDFATHER_CUTOFF (membership-pro.ts). Others are listed as notGrandfatheredSkipped.
 * Owner decision 2026-12-04: grandfathered members get the FULL Pro package, like a $149 Pro subscriber
 * (app access + the monthly MCP credit allowance + the normal Pro welcome email); Pro ends with the membership.
 * The webhook grants on each paid membership invoice, so every member is covered by their next charge; this
 * grants the current ones now. Dry run by default (reads Stripe + profiles only, writes nothing, emails nobody).
 *
 *   npx tsx scripts/backfill-membership-pro.ts                    # preview: who would be granted what
 *   npx tsx scripts/backfill-membership-pro.ts --go               # grant Pro to active members without it, and
 *                                                                 # this month's Pro credit allowance to every
 *                                                                 # ACTIVE (paying) member. NO email.
 *   npx tsx scripts/backfill-membership-pro.ts --go --send-welcome
 *       also sends the normal Pro welcome email to each member this run moves from below Pro to Pro (once per
 *       membership subscription, shared claim with the webhook). OFF by default: contacting customers needs
 *       Eric's explicit instruction (CLAUDE.md rule 8). Never sent to members who already had Pro.
 *   npx tsx scripts/backfill-membership-pro.ts --go --restamp a@b.com,c@d.com
 *       also re-records Pro for these members as granted BY THE LINK, so it ends with their membership
 *       (use for members someone granted Pro by hand because of their membership). No welcome for them.
 *
 * Active = Stripe status active / trialing on the two ruled products. Credits follow the $149 rule: only a PAID
 * (status active) subscription earns the monthly allowance, on the key pro:<email>:<YYYY-MM> shared with the
 * webhook and the daily grant-mcp-pro-credits cron, so a re-run, or a cron run first, never grants a month twice.
 * Prints counts, and emails only to the local terminal.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });
import Stripe from 'stripe';
import { MEMBERSHIP_PRO_PRODUCTS } from '../src/lib/billing/app-subscription-end';
import {
  MEMBERSHIP_GRANT_ACTOR, MEMBERSHIP_PRO_GRANDFATHER_CUTOFF, claimMembershipWelcome, membershipGrandfatherStatus, membershipWelcomeKey,
  readProState,
} from '../src/lib/billing/membership-pro';
import { applyMemberGrant } from '../src/lib/admin/member-grants';
import { grantMembershipProAllowance } from '../src/lib/mcp/app-tier-subscription';
import { createClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';

const go = process.argv.includes('--go');
const sendWelcomeFlag = process.argv.includes('--send-welcome');
const restampArg = process.argv[process.argv.indexOf('--restamp') + 1];
const restamp = new Set(process.argv.includes('--restamp') && restampArg ? restampArg.split(',').map((e) => e.toLowerCase().trim()) : []);

async function main() {
  if (sendWelcomeFlag && !go) throw new Error('--send-welcome needs --go (a dry run never emails)');
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY not set');
  const stripe = new Stripe(key);
  const members = new Map<string, { subId: string; status: 'active' | 'trialing'; name: string | null }>();
  const notGrandfathered: Array<{ subscription: string; email: string | null; status: string }> = [];
  for (const product of MEMBERSHIP_PRO_PRODUCTS) {
    for await (const price of stripe.prices.list({ product, limit: 100 })) {
      for (const status of ['active', 'trialing'] as const) {
        for await (const sub of stripe.subscriptions.list({ price: price.id, status, limit: 100, expand: ['data.customer'] })) {
          const c = sub.customer as Stripe.Customer | Stripe.DeletedCustomer;
          const live = !('deleted' in c && c.deleted) ? (c as Stripe.Customer) : null;
          const email = live?.email ? live.email.toLowerCase().trim() : null;
          // An active membership wins over a trialing one for the same email (it is the one that earns credits).
          // GRANDFATHERED only (owner 2026-12-04): a subscription created on/after the cutoff, or with an unreadable
          // created date, is never caught up. Every current one should qualify; the rule is applied regardless.
          const gf = membershipGrandfatherStatus(sub);
          if (gf !== 'grandfathered') { notGrandfathered.push({ subscription: sub.id, email, status: gf }); continue; }
          const prev = email ? members.get(email) : undefined;
          if (email && (!prev || (prev.status === 'trialing' && status === 'active'))) {
            members.set(email, { subId: sub.id, status, name: live?.name ?? null });
          }
        }
      }
    }
  }

  const sbUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!sbUrl || !sbKey) throw new Error('Supabase env not set');
  const sb = createClient(sbUrl, sbKey, { auth: { persistSession: false } });

  // Strict: a failed read is UNKNOWN and is never granted (unknown is not "free").
  const toGrant: string[] = [];
  const alreadyPro: string[] = [];
  const unknown: string[] = [];
  for (const email of members.keys()) {
    const state = await readProState(email, {
      async readProfile(e) {
        const { data, error } = await sb.from('user_profiles').select('access_briefings, access_team').eq('email', e).limit(1).maybeSingle();
        if (error) throw new Error(error.message);
        return data;
      },
      readBriefingsKv: (e) => kv.get(`briefings:${e}`),
    });
    if (state === 'pro') alreadyPro.push(email);
    else if (state === 'below_pro') toGrant.push(email);
    else unknown.push(email);
  }
  const toRestamp = [...restamp].filter((e) => members.has(e) && alreadyPro.includes(e));
  const restampNotMember = [...restamp].filter((e) => !members.has(e));
  // Credits do not depend on the Pro state (as for a $149 subscriber), only on a PAID (active) membership.
  const creditCandidates = [...members.entries()].filter(([, m]) => m.status === 'active').map(([e]) => e);

  const results: Array<{ email: string; ok: boolean; welcomeSent: boolean; error?: string }> = [];
  const credits: Array<{ email: string; applied?: boolean; credits?: number; skipped?: string; error?: string }> = [];
  if (go) {
    for (const email of [...toGrant, ...toRestamp]) {
      const m = members.get(email)!;
      // Welcome only for a below-Pro → Pro grant, only with --send-welcome, once per subscription.
      const sendWelcome = sendWelcomeFlag && toGrant.includes(email)
        && await claimMembershipWelcome(m.subId, (k) => kv.set(k, 1, { nx: true, ex: 400 * 86400 }));
      const r = await applyMemberGrant({
        targetEmail: email, actorEmail: MEMBERSHIP_GRANT_ACTOR, tier: 'pro', action: 'grant', sendWelcome,
        customerName: m.name || undefined,
        grantSource: 'stripe', note: `$99 Pro Member plan ${m.subId} (catch-up)`, accessSource: 'membership',
      });
      if (!r.success && sendWelcome) await kv.del(membershipWelcomeKey(m.subId)).catch(() => undefined);
      results.push({ email, ok: r.success, welcomeSent: r.welcomeEmailSent, error: r.error });
    }
    for (const email of creditCandidates) {
      try {
        const c = await grantMembershipProAllowance(email, `membership catch-up ${members.get(email)!.subId}`);
        credits.push({ email, applied: c.applied, credits: c.credits, skipped: c.skipped, error: c.error });
      } catch (e) {
        credits.push({ email, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  console.log(JSON.stringify({
    mode: go ? 'GO' : 'dry-run',
    sendWelcome: sendWelcomeFlag,
    grandfatherCutoff: MEMBERSHIP_PRO_GRANDFATHER_CUTOFF,
    activeMembers: members.size,
    notGrandfatheredSkipped: notGrandfathered,
    alreadyPro: alreadyPro.length,
    toGrant,
    statusUnknownSkipped: unknown,
    toRestamp,
    restampNotActiveMember: restampNotMember,
    creditCandidates,
    results: go ? results : undefined,
    credits: go ? credits : undefined,
  }, null, 2));
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
