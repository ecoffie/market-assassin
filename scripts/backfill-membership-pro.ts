/**
 * One-time catch-up for the $99 Pro Member plan → Mindy Pro link (src/lib/billing/membership-pro.ts).
 * The webhook grants on each paid membership invoice, so every member is covered by their next charge; this
 * grants the current ones now. Dry run by default (reads Stripe + profiles only).
 *
 *   npx tsx scripts/backfill-membership-pro.ts                    # preview: who would be granted
 *   npx tsx scripts/backfill-membership-pro.ts --go               # grant Pro (no email) to active members without it
 *   npx tsx scripts/backfill-membership-pro.ts --go --restamp a@b.com,c@d.com
 *       also re-records Pro for these members as granted BY THE LINK, so it ends with their membership
 *       (use for members someone granted Pro by hand because of their membership).
 *
 * Active = Stripe status active / trialing on the two ruled products. Never emails anyone. Prints counts, and
 * emails only to the local terminal.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });
import Stripe from 'stripe';
import { MEMBERSHIP_PRO_PRODUCTS } from '../src/lib/billing/app-subscription-end';
import { MEMBERSHIP_GRANT_ACTOR, readProState } from '../src/lib/billing/membership-pro';
import { applyMemberGrant } from '../src/lib/admin/member-grants';
import { createClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';

const go = process.argv.includes('--go');
const restampArg = process.argv[process.argv.indexOf('--restamp') + 1];
const restamp = new Set(process.argv.includes('--restamp') && restampArg ? restampArg.split(',').map((e) => e.toLowerCase().trim()) : []);

async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY not set');
  const stripe = new Stripe(key);
  const members = new Map<string, string>(); // email → subscription id
  for (const product of MEMBERSHIP_PRO_PRODUCTS) {
    for await (const price of stripe.prices.list({ product, limit: 100 })) {
      for (const status of ['active', 'trialing'] as const) {
        for await (const sub of stripe.subscriptions.list({ price: price.id, status, limit: 100, expand: ['data.customer'] })) {
          const c = sub.customer as Stripe.Customer | Stripe.DeletedCustomer;
          const email = !('deleted' in c && c.deleted) && (c as Stripe.Customer).email ? (c as Stripe.Customer).email!.toLowerCase().trim() : null;
          if (email && !members.has(email)) members.set(email, sub.id);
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

  const results: Array<{ email: string; ok: boolean; error?: string }> = [];
  if (go) {
    for (const email of [...toGrant, ...toRestamp]) {
      const r = await applyMemberGrant({
        targetEmail: email, actorEmail: MEMBERSHIP_GRANT_ACTOR, tier: 'pro', action: 'grant', sendWelcome: false,
        grantSource: 'stripe', note: `$99 Pro Member plan ${members.get(email)} (catch-up)`, accessSource: 'membership',
      });
      results.push({ email, ok: r.success, error: r.error });
    }
  }

  console.log(JSON.stringify({
    mode: go ? 'GO' : 'dry-run',
    activeMembers: members.size,
    alreadyPro: alreadyPro.length,
    toGrant,
    statusUnknownSkipped: unknown,
    toRestamp,
    restampNotActiveMember: restampNotMember,
    results: go ? results : undefined,
  }, null, 2));
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
