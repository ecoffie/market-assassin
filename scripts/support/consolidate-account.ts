/**
 * Consolidate one customer's two Mindy accounts into one (support repair).
 *
 *   npx tsx scripts/support/consolidate-account.ts --from <old email> --to <kept email>          # dry run
 *   npx tsx scripts/support/consolidate-account.ts --from <old email> --to <kept email> --go     # writes
 *
 * Emails are arguments, never committed (this repo is public). A rollback inventory of
 * every row touched is written OUTSIDE the repo (--rollback-dir, default ~/docs/support).
 *
 * Order (each step is idempotent: it selects by the source email, so a re-run resumes):
 *   0. Guards: both accounts exist; the destination holds an active entitling Stripe
 *      subscription; the source holds none (so nobody is billed twice).
 *   1. Pro ON for the destination (profile flag + KV), verified before anything else.
 *   2. Settings: destination keeps its NAICS/PSC/keywords; source values are added.
 *   3. Watchlist: saved searches + their daily snapshots move (same ids, same history).
 *   4. Vault: Storage objects are COPIED to the destination prefix and verified first,
 *      then rows move with re-keyed paths. Source objects are kept.
 *   5. Pipeline: rows move into the destination's personal workspace; documents and
 *      change-log rows follow. created_by/updated_by/is_archived are untouched.
 *   6. Pro OFF for the source, only after 1-5 verify.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { grantBriefingsAccess, hasBriefingsAccess, revokeBriefingsAccessBothSides } from '../../src/lib/briefings/access';
import { isEntitling } from '../../src/lib/billing/paid-entitlement';
import { mergeList, norm, planPipelineRow, rekeyStoragePath } from '../../src/lib/support/account-consolidation';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const FROM = norm(arg('--from') ?? '');
const TO = norm(arg('--to') ?? '');
const GO = process.argv.includes('--go');
const ROLLBACK_DIR = arg('--rollback-dir') ?? path.join(os.homedir(), 'docs', 'support');
const BUCKET = 'vault-assets';
if (!FROM.includes('@') || !TO.includes('@') || FROM === TO) {
  console.error('Usage: --from <old email> --to <kept email> [--go] [--rollback-dir <dir>]');
  process.exit(1);
}

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const log = (step: string, detail: unknown) => console.log(JSON.stringify({ step, mode: GO ? 'go' : 'dry', ...((typeof detail === 'object' && detail) || { detail }) }));
const rollback: Record<string, unknown> = { from: FROM, to: TO, at: new Date().toISOString() };

async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}
const rows = <T>(table: string, cols: string, col: string, email: string) =>
  must<T[]>(sb.from(table).select(cols).eq(col, email).range(0, 999) as unknown as PromiseLike<{ data: T[]; error: { message: string } | null }>, `read ${table}`);

async function stripeEntitled(email: string): Promise<boolean> {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
  const customers = await stripe.customers.list({ email, limit: 100 });
  for (const c of customers.data) {
    const subs = await stripe.subscriptions.list({ customer: c.id, status: 'active', limit: 100 });
    for (const s of subs.data) for (const item of s.items.data) {
      const productId = typeof item.price.product === 'string' ? item.price.product : item.price.product.id;
      const product = await stripe.products.retrieve(productId);
      const interval = (item.price.recurring?.interval ?? 'once') as 'month' | 'year' | 'once';
      if (isEntitling({ productName: product?.name ?? '', amount: (item.price.unit_amount ?? 0) / 100, interval })) return true;
    }
  }
  return false;
}

async function proFlag(email: string): Promise<boolean> {
  const p = await must<{ access_briefings: boolean } | null>(sb.from('user_profiles').select('access_briefings').eq('email', email).maybeSingle(), 'read profile');
  return !!p?.access_briefings;
}

async function main() {
  // 0. Guards
  for (const e of [FROM, TO]) {
    const p = await must<{ email: string } | null>(sb.from('user_profiles').select('email').eq('email', e).maybeSingle(), 'read profile');
    if (!p) throw new Error(`no app profile for ${e === FROM ? 'source' : 'destination'}`);
  }
  const [toPaid, fromPaid] = await Promise.all([stripeEntitled(TO), stripeEntitled(FROM)]);
  log('0-guards', { destinationPaid: toPaid, sourcePaid: fromPaid });
  if (!toPaid) throw new Error('destination has no active entitling Stripe subscription: refusing');
  if (fromPaid) throw new Error('source also has an active entitling subscription: resolve billing first');

  // 1. Pro ON for destination
  rollback.pro = { toBefore: await proFlag(TO), fromBefore: await proFlag(FROM) };
  log('1-pro-on', { destinationProBefore: (rollback.pro as { toBefore: boolean }).toBefore });
  if (GO) {
    await must(sb.from('user_profiles').update({ access_briefings: true, updated_at: new Date().toISOString() }).eq('email', TO), 'grant profile');
    if (!(await grantBriefingsAccess(TO))) throw new Error('KV grant failed');
    if (!(await proFlag(TO)) || !(await hasBriefingsAccess(TO))) throw new Error('destination Pro did not verify');
  }

  // 2. Settings
  type NS = { id: string; naics_codes: string[] | null; psc_codes: string[] | null; keywords: string[] | null };
  const [src] = await rows<NS>('user_notification_settings', 'id, naics_codes, psc_codes, keywords', 'user_email', FROM);
  const [dst] = await rows<NS>('user_notification_settings', 'id, naics_codes, psc_codes, keywords', 'user_email', TO);
  if (!dst) throw new Error('destination has no notification settings row');
  const merged = {
    naics_codes: mergeList(dst.naics_codes, src?.naics_codes),
    psc_codes: mergeList(dst.psc_codes, src?.psc_codes),
    keywords: mergeList(dst.keywords, src?.keywords),
  };
  rollback.settings = dst;
  log('2-settings', { naics: [dst.naics_codes?.length ?? 0, merged.naics_codes.length], psc: [dst.psc_codes?.length ?? 0, merged.psc_codes.length], keywords: [dst.keywords?.length ?? 0, merged.keywords.length] });
  if (GO) await must(sb.from('user_notification_settings').update({ ...merged, updated_at: new Date().toISOString() }).eq('id', dst.id), 'merge settings');

  // 3. Watchlist
  const searches = await rows<{ id: string }>('saved_searches', 'id', 'user_email', FROM);
  const snaps = await rows<{ id: string }>('daily_saved_search_snapshots', 'id', 'user_email', FROM);
  rollback.watchlist = { searches: searches.map((r) => r.id), snapshots: snaps.map((r) => r.id) };
  log('3-watchlist', { searches: searches.length, snapshots: snaps.length });
  if (GO) {
    await must(sb.from('saved_searches').update({ user_email: TO }).eq('user_email', FROM), 'move searches');
    await must(sb.from('daily_saved_search_snapshots').update({ user_email: TO }).eq('user_email', FROM), 'move snapshots');
  }

  // 4. Vault
  const docs = await rows<{ id: string; storage_path: string | null }>('user_boilerplate_docs', 'id, storage_path', 'user_email', FROM);
  const team = await rows<{ id: string; resume_storage_path: string | null }>('user_team_members', 'id, resume_storage_path', 'user_email', FROM);
  const copies = [
    ...docs.map((d) => ({ table: 'user_boilerplate_docs', col: 'storage_path', id: d.id, src: d.storage_path })),
    ...team.map((t) => ({ table: 'user_team_members', col: 'resume_storage_path', id: t.id, src: t.resume_storage_path })),
  ].filter((c) => c.src).map((c) => ({ ...c, dst: rekeyStoragePath(c.src, FROM, TO) }));
  const foreign = copies.filter((c) => !c.dst);
  if (foreign.length) throw new Error(`${foreign.length} Vault paths are outside the source prefix: refusing`);
  const counts = {
    identity: (await rows('user_identity_profile', 'user_email', 'user_email', FROM)).length,
    pastPerformance: (await rows('user_past_performance', 'id', 'user_email', FROM)).length,
    capabilities: (await rows('user_capabilities_library', 'id', 'user_email', FROM)).length,
    teamMembers: team.length, myDocuments: docs.length, storageObjects: copies.length,
  };
  const destIdentity = await rows('user_identity_profile', 'user_email', 'user_email', TO);
  if (counts.identity && destIdentity.length) throw new Error('both accounts have an identity profile: merge by hand');
  rollback.vault = { paths: copies.map(({ table, id, src }) => ({ table, id, src })) };
  log('4-vault', counts);
  if (GO) {
    const store = sb.storage.from(BUCKET);
    for (const c of copies) {
      const { data: there } = await store.exists(c.dst!);
      if (!there) {
        const { error } = await store.copy(c.src!, c.dst!);
        if (error) throw new Error(`copy failed for ${c.table}/${c.id}: ${error.message}`);
      }
      const [{ data: a }, { data: b }] = await Promise.all([store.info(c.src!), store.info(c.dst!)]);
      if (!a || !b || a.size !== b.size) throw new Error(`copy did not verify for ${c.table}/${c.id}`);
    }
    for (const c of copies) await must(sb.from(c.table).update({ [c.col]: c.dst }).eq('id', c.id), `re-key ${c.table}`);
    for (const t of ['user_identity_profile', 'user_past_performance', 'user_capabilities_library', 'user_team_members', 'user_boilerplate_docs']) {
      await must(sb.from(t).update({ user_email: TO }).eq('user_email', FROM), `move ${t}`);
    }
  }

  // 5. Pipeline
  const pipe = await rows<{ id: string; user_email: string; owner_email: string | null; workspace_id: string | null }>('user_pipeline', 'id, user_email, owner_email, workspace_id', 'user_email', FROM);
  const patches = pipe.map((r) => planPipelineRow(r, FROM, TO)); // throws before any write if a row is not ours
  const pipeIds = pipe.map((r) => r.id);
  const pdocs = pipeIds.length ? await must<{ id: string }[]>(sb.from('pursuit_documents').select('id').in('pipeline_id', pipeIds).eq('user_email', FROM).range(0, 999) as unknown as PromiseLike<{ data: { id: string }[]; error: { message: string } | null }>, 'read pursuit docs') : [];
  const changes = await rows<{ id: string }>('pursuit_change_log', 'id', 'user_email', FROM);
  rollback.pipeline = { rows: pipe, documents: pdocs.map((d) => d.id), changes: changes.map((c) => c.id) };
  log('5-pipeline', { rows: pipe.length, intoWorkspace: patches.filter((p) => p.workspace_id).length, legacyNoWorkspace: patches.filter((p) => !p.workspace_id).length, documents: pdocs.length, changes: changes.length });
  if (GO) {
    for (const p of patches) await must(sb.from('user_pipeline').update({ user_email: p.user_email, owner_email: p.owner_email, workspace_id: p.workspace_id }).eq('id', p.id).eq('user_email', FROM), 'move pipeline row');
    if (pipeIds.length) await must(sb.from('pursuit_documents').update({ user_email: TO }).in('pipeline_id', pipeIds).eq('user_email', FROM), 'move pursuit docs');
    await must(sb.from('pursuit_change_log').update({ user_email: TO }).eq('user_email', FROM), 'move change log');
  }

  // Verify 2-5 before switching the source off
  if (GO) {
    const left = {
      searches: (await rows('saved_searches', 'id', 'user_email', FROM)).length,
      pipeline: (await rows('user_pipeline', 'id', 'user_email', FROM)).length,
      vaultDocs: (await rows('user_boilerplate_docs', 'id', 'user_email', FROM)).length,
      team: (await rows('user_team_members', 'id', 'user_email', FROM)).length,
    };
    const got = {
      searches: (await rows('saved_searches', 'id', 'user_email', TO)).length,
      pipeline: (await rows('user_pipeline', 'id', 'user_email', TO)).length,
    };
    log('verify', { leftOnSource: left, onDestination: got });
    if (Object.values(left).some((n) => n !== 0)) throw new Error('rows remain on the source: NOT switching source Pro off');
  }

  // 6. Pro OFF for source
  log('6-pro-off-source', { sourceProBefore: (rollback.pro as { fromBefore: boolean }).fromBefore });
  if (GO) {
    const r = await revokeBriefingsAccessBothSides(FROM);
    if (!r.ok) throw new Error(`source revoke incomplete: ${r.failures.join('; ')}`);
    log('final', { destinationPro: await hasBriefingsAccess(TO), sourcePro: await hasBriefingsAccess(FROM) });
  }
}

main()
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => {
    if (!GO) return;
    fs.mkdirSync(ROLLBACK_DIR, { recursive: true });
    const file = path.join(ROLLBACK_DIR, `consolidation-rollback-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(rollback, null, 2));
    console.log(JSON.stringify({ rollbackInventory: file }));
  });
