/**
 * DRY RUN, READ ONLY: list Mindy app subscriptions that are duplicate free trials on the same email (the people who
 * would be charged twice when both trials end). Nothing is cancelled, changed or contacted. Stripe list/retrieve only.
 *
 * Eric's rule (2026-11-30): never cancel automatically. The admin team calls each person and asks which subscription
 * to keep; this script only identifies them. Different emails are separate customers and are not linked.
 *
 * Output:
 *   stdout: counts and subscription / customer ids only (no emails), safe to paste into a PR or channel.
 *   --out-private <name.json>: the call list WITH emails, written ONLY under $MINDY_PRIVATE_DIR (outside the repo).
 *
 *   npx tsx scripts/list-duplicate-trials.ts
 *   MINDY_PRIVATE_DIR=~/mindy-private npx tsx scripts/list-duplicate-trials.ts --out-private duplicate-trials.json
 */
import { config as loadEnv } from 'dotenv';
import Stripe from 'stripe';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { isMindyAppSubscription } from '../src/lib/billing/app-subscription-end';
import { listSubscriptionsForPerson } from '../src/lib/billing/access-end-sources';
import { duplicateTrialPairs } from '../src/lib/billing/duplicate-trial-guard';

loadEnv({ path: '.env.local' });

const outIdx = process.argv.indexOf('--out-private');
const outName = outIdx > -1 ? process.argv[outIdx + 1] : null;
const key = (process.env.STRIPE_SECRET_KEY || '').trim();
if (!key) { console.error('STRIPE_SECRET_KEY is not set (.env.local).'); process.exit(2); }
const stripe = new Stripe(key);

const day = (t: number | null | undefined) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : null);

async function main() {
  // Every live Mindy app trial; the person's other subscriptions are then read per email (both spellings, all customers).
  const byEmail = new Map<string, Stripe.Subscription>();
  let trials = 0;
  let noEmail = 0;
  for await (const s of stripe.subscriptions.list({ status: 'trialing', limit: 100, expand: ['data.customer'] })) {
    if (!isMindyAppSubscription(s)) continue;
    trials++;
    const c = s.customer as Stripe.Customer | Stripe.DeletedCustomer;
    const email = c && !c.deleted && c.email ? c.email.trim() : '';
    if (!email) { noEmail++; continue; }
    if (!byEmail.has(email.toLowerCase())) byEmail.set(email.toLowerCase(), s);
  }

  const rows: Array<{ email: string; duplicate: string; duplicate_customer: string; duplicate_trial_end: string | null; original: string; original_customer: string; original_status: string; original_trial_end: string | null }> = [];
  const failed: string[] = [];
  for (const [email, seed] of byEmail) {
    let subs: Stripe.Subscription[];
    try {
      subs = await listSubscriptionsForPerson(stripe, { endedSub: seed, emails: [email] });
    } catch (e) {
      failed.push(seed.id); // unknown, never "no duplicate"
      console.error(`check failed for ${seed.id}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    for (const { duplicate, original } of duplicateTrialPairs(subs)) {
      const d = duplicate as Stripe.Subscription;
      const o = original as Stripe.Subscription;
      rows.push({
        email,
        duplicate: d.id, duplicate_customer: String(typeof d.customer === 'string' ? d.customer : d.customer?.id), duplicate_trial_end: day(d.trial_end),
        original: o.id, original_customer: String(typeof o.customer === 'string' ? o.customer : o.customer?.id), original_status: o.status, original_trial_end: day(o.trial_end),
      });
    }
  }

  const people = new Set(rows.map((r) => r.email)).size;
  console.log(`Live Mindy app trials: ${trials} (${noEmail} with no customer email, not checked)`);
  console.log(`Emails checked: ${byEmail.size} · checks failed (unknown): ${failed.length}`);
  console.log(`People with a duplicate: ${people} · duplicate subscriptions: ${rows.length}`);
  for (const r of rows) {
    console.log(`  duplicate ${r.duplicate} (${r.duplicate_customer}, trial ends ${r.duplicate_trial_end}) · original ${r.original} (${r.original_customer}, ${r.original_status}, trial ends ${r.original_trial_end})`);
  }
  if (failed.length) console.log(`  unknown (check failed): ${failed.join(', ')}`);

  if (outName) {
    const { privatePath } = createRequire(import.meta.url)('./lib/private-path.js');
    const file = privatePath(outName);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ generated_at: new Date().toISOString(), rows, unknown: failed }, null, 2)}\n`);
    console.log(`Call list (with emails) written to the private dir: ${file}`);
  }
  if (failed.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
