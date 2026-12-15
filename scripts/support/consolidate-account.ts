/**
 * Consolidate one customer's two Mindy accounts into one (support repair). HIGH risk:
 * runs only with Eric's explicit OK after independent review.
 *
 *   # dry run: preflight + guards + plan, no writes, no manifest
 *   npx tsx scripts/support/consolidate-account.ts --from <old> --to <kept> --workspace <old's domain> --approval <support ref>
 *   # write: persists a private manifest FIRST, then runs
 *   ... --go
 *   # resume a failed run from its manifest (same plan, same ids; guards re-run)
 *   npx tsx scripts/support/consolidate-account.ts --resume <manifest.json> --go
 *
 * Emails are arguments, never committed (this repo is public). The manifest (original
 * values, exact ids, progress) is written outside the repo, mode 0600 in a 0700 folder.
 * Step logic, verification and retry rules: src/lib/support/account-consolidation.ts.
 */
import { config } from 'dotenv';
config({ path: '.env.local' });

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { grantBriefingsAccess, revokeBriefingsAccessBothSides } from '../../src/lib/briefings/access';
import { resolveAccessTriState } from '../../src/lib/access/resolve-access';
import { isEntitling } from '../../src/lib/billing/paid-entitlement';
import { getWorkspaceId } from '../../src/lib/app/workspace';
import { VAULT_STORAGE_BUCKET } from '../../src/lib/vault/vault-data';
import { acquireVaultWriteLease, captureVaultEpoch, vaultFenceRefusal } from '../../src/lib/vault/write-fence';
import {
  MAX_PLAN_IDS, mergeList, newManifest, norm, overlappingNotices, oversizedPlanLists, planPipelineRow, rekeyStoragePath, runConsolidation,
  type Db, type Entitlements, type Filter, type Manifest, type Plan, type PlannedFile, type VaultFence,
} from '../../src/lib/support/account-consolidation';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const GO = process.argv.includes('--go');
const RESUME = arg('--resume');
const DIR = arg('--manifest-dir') ?? path.join(os.homedir(), 'docs', 'support', 'consolidations');
const out = (o: Record<string, unknown>) => console.log(JSON.stringify({ mode: GO ? 'go' : 'dry', ...o }));

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
type Res<T> = PromiseLike<{ data: T | null; error: { message: string } | null }>;
async function must<T>(p: Res<T>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data as T;
}

// ─── Adapters ───────────────────────────────────────────────────────────────

function applyFilter<Q extends { eq(c: string, v: string): Q; in(c: string, v: string[]): Q; is(c: string, v: null): Q }>(q: Q, f: Filter): Q {
  for (const [k, v] of Object.entries(f.eq ?? {})) q = q.eq(k, v);
  for (const k of f.isNull ?? []) q = q.is(k, null);
  if (f.in) q = q.in(f.in.col, f.in.values);
  return q;
}
const db: Db = {
  async select<T>(table: string, cols: string, f: Filter) {
    if (f.in && f.in.values.length > 900) throw new Error('id list too long for one read');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return must<T[]>(applyFilter(sb.from(table).select(cols) as any, f).range(0, 999), `read ${table}`);
  },
  async update(table, patch, f) {
    if (!f.eq && !f.in) throw new Error('refusing an unfiltered update');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error, count } = await applyFilter(sb.from(table).update(patch, { count: 'exact' }) as any, f);
    if (error) throw new Error(`update ${table}: ${error.message}`);
    return count ?? 0;
  },
};

const entitlements: Entitlements = {
  async grant(email) {
    await must(sb.from('user_profiles').update({ access_briefings: true, updated_at: new Date().toISOString() }).eq('email', email).select('email'), 'grant profile');
    if (!(await grantBriefingsAccess(email))) throw new Error('KV grant failed');
  },
  async revoke(email) {
    const r = await revokeBriefingsAccessBothSides(email);
    if (!r.ok) throw new Error(`revoke incomplete: ${r.failures.join('; ')}`);
  },
  async level(email) {
    const r = await resolveAccessTriState(email);
    if (r.level === 'unknown') return 'unknown';
    if (r.level === 'free') return 'free';
    return r.source === 'trial' ? 'pro-trial' : 'pro-paid';
  },
};

const sha256 = (b: ArrayBuffer) => createHash('sha256').update(Buffer.from(b)).digest('hex');
// Not store.exists(): storage-js 2.90 reports a missing object as a StorageUnknownError with message '{}'
// (a body-less HEAD), indistinguishable from a real failure. List the folder and match the exact name instead.
async function objectExists(path: string): Promise<boolean> {
  const slash = path.lastIndexOf('/');
  const [dir, name] = [path.slice(0, slash), path.slice(slash + 1)];
  const { data: listing, error } = await sb.storage.from(VAULT_STORAGE_BUCKET).list(dir, { search: name, limit: 1000 });
  if (error || !listing) throw new Error(`exists check failed: ${error?.message ?? 'no listing'}`);
  return listing.some((o) => o.name === name);
}
const files = {
  exists: objectExists,
  async copyVerified(src: string, dst: string) {
    const store = sb.storage.from(VAULT_STORAGE_BUCKET);
    // A wrong "absent" is still safe: copy() refuses to overwrite, and both objects are digest-checked below.
    if (!(await objectExists(dst))) {
      const { error } = await store.copy(src, dst);
      if (error) throw new Error(`copy failed: ${error.message}`);
    }
    const [a, b] = await Promise.all([store.download(src), store.download(dst)]);
    if (a.error || b.error || !a.data || !b.data) throw new Error('download for digest failed');
    const [ha, hb] = [sha256(await a.data.arrayBuffer()), sha256(await b.data.arrayBuffer())];
    if (ha !== hb) throw new Error(`digest mismatch on copied object`);
    return { sha256: hb };
  },
};

function fenceFor(epoch: Awaited<ReturnType<typeof captureVaultEpoch>>): VaultFence {
  return async (owners, fn) => {
    const releases: Array<() => Promise<void>> = [];
    const releaseAll = async () => { for (const r of releases.reverse()) await r(); };
    for (const owner of [...owners].sort()) { // sorted, same as reKeyAccountEmail, so two movers cannot deadlock
      const lease = await acquireVaultWriteLease(owner, epoch);
      if (!lease.ok) { await releaseAll(); throw new Error(`Vault fence refused: ${vaultFenceRefusal(lease).error}`); }
      releases.push(lease.release);
    }
    try { return await fn(); } finally { await releaseAll(); }
  };
}

function manifestStore(file: string) {
  return {
    async save(m: Manifest) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeSync(fd, JSON.stringify(m, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
      fs.chmodSync(file, 0o600);
    },
  };
}

// ─── Guards ─────────────────────────────────────────────────────────────────

/** Billable = can still charge: anything but canceled / incomplete_expired. */
const BILLABLE = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']);

async function billing(email: string) {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { maxNetworkRetries: 2, timeout: 20000 });
  // Every customer record we know for this email: Stripe's own email match + our mirrors.
  const ids = new Set<string>();
  for (const c of await stripe.customers.list({ email, limit: 100 }).autoPagingToArray({ limit: 10000 })) ids.add(c.id);
  for (const r of await must<{ id: string }[]>(sb.from('stripe_customers').select('id').eq('email', email), 'read stripe_customers')) ids.add(r.id);
  for (const r of await must<{ customer_id: string | null }[]>(sb.from('customer_classifications').select('customer_id').eq('email', email), 'read classifications')) if (r.customer_id) ids.add(r.customer_id);
  const subs: Array<{ status: string; entitling: boolean }> = [];
  for (const id of ids) {
    const c = await stripe.customers.retrieve(id);
    if (c.deleted) continue;
    for (const s of await stripe.subscriptions.list({ customer: id, status: 'all', limit: 100 }).autoPagingToArray({ limit: 10000 })) {
      if (!BILLABLE.has(s.status)) continue;
      let entitling = false;
      for (const item of s.items.data) {
        const pid = typeof item.price.product === 'string' ? item.price.product : item.price.product.id;
        const product = await stripe.products.retrieve(pid);
        const interval = (item.price.recurring?.interval ?? 'once') as 'month' | 'year' | 'once';
        entitling ||= isEntitling({ productName: product.name, amount: (item.price.unit_amount ?? 0) / 100, interval });
      }
      subs.push({ status: s.status, entitling });
    }
  }
  return { customers: ids.size, billable: subs };
}

async function guards(plan: Pick<Plan, 'from' | 'to' | 'approvedWorkspace'>) {
  const { from, to, approvedWorkspace } = plan;
  for (const e of [from, to]) {
    const p = await must<{ email: string } | null>(sb.from('user_profiles').select('email').eq('email', e).maybeSingle(), 'read profile');
    if (!p) throw new Error('both accounts must have an app profile');
  }
  // The source's Pro must be one the revoke can remove (briefings flag + KV). resolveAccess also grants Pro from these
  // profile flags, which revokeBriefingsAccessBothSides leaves alone, so the run could never confirm pro-off.
  const OTHER_PRO = ['access_team', 'access_assassin_standard', 'access_assassin_premium', 'access_content_standard',
    'access_content_full_fix', 'access_hunter_pro', 'access_recompete', 'access_contractor_db'] as const;
  const srcFlags = await must<Record<string, boolean | null> | null>(
    sb.from('user_profiles').select(OTHER_PRO.join(', ')).eq('email', from).maybeSingle(), 'read source access flags');
  const held = OTHER_PRO.filter((k) => srcFlags?.[k]);
  if (held.length) throw new Error(`source holds Pro the script cannot revoke (${held.join(', ')}): handle by hand first`);
  // Pair: neither address may be a verified alias claimed by a third party.
  const claims = await must<{ owner_email: string }[]>(sb.from('account_linked_emails').select('owner_email').in('linked_email', [from, to]).not('verified_at', 'is', null), 'read linked emails');
  if (claims.some((c) => ![from, to].includes(norm(c.owner_email)))) throw new Error('an address is a verified alias of another account: refusing');

  // Workspace authority: the approved company workspace is the source's own domain, and the source is its
  // only active member; nobody else has Pipeline rows in it; it is not a coach-managed client workspace.
  if (approvedWorkspace) {
    if (approvedWorkspace !== getWorkspaceId(from)) throw new Error('--workspace is not the source account\'s domain workspace');
    const members = await must<{ user_email: string; status: string }[]>(sb.from('mi_beta_team_members').select('user_email, status').eq('workspace_id', approvedWorkspace), 'read members');
    const others = members.filter((m) => m.status === 'active' && norm(m.user_email) !== from);
    if (others.length) throw new Error(`workspace has ${others.length} other active member(s): refusing`);
    const foreign = await must<{ id: string }[]>(sb.from('user_pipeline').select('id').eq('workspace_id', approvedWorkspace).neq('user_email', from).limit(1), 'read workspace pipeline');
    if (foreign.length) throw new Error('workspace holds another user\'s Pipeline rows: refusing');
    const client = await must<{ workspace_id: string }[]>(sb.from('org_clients').select('workspace_id').eq('workspace_id', approvedWorkspace).limit(1), 'read org_clients');
    if (client.length) throw new Error('workspace is a coach-managed client workspace: refusing');
  }

  // Billing: destination holds exactly one billable entitling subscription; source holds none that can bill.
  const [dst, src] = await Promise.all([billing(to), billing(from)]);
  out({ step: 'guards', destination: { customers: dst.customers, billable: dst.billable }, source: { customers: src.customers, billable: src.billable } });
  if (dst.billable.filter((s) => s.entitling && s.status === 'active').length !== 1 || dst.billable.length !== 1) {
    throw new Error('destination must hold exactly one billable subscription, active and entitling: refusing');
  }
  if (src.billable.length) throw new Error('source holds a subscription that can still bill: resolve billing first');
}

// ─── Plan ───────────────────────────────────────────────────────────────────

const ids = async (table: string, email: string) =>
  (await must<{ id: string }[]>(sb.from(table).select('id').eq('user_email', email).range(0, 999), `read ${table}`)).map((r) => r.id);

async function buildPlan(from: string, to: string, approvedWorkspace: string | null, approval: string): Promise<Plan> {
  type NS = { id: string; naics_codes: string[] | null; psc_codes: string[] | null; keywords: string[] | null };
  const sel = 'id, naics_codes, psc_codes, keywords';
  const src = await must<NS | null>(sb.from('user_notification_settings').select(sel).eq('user_email', from).maybeSingle(), 'read settings');
  const dst = await must<NS | null>(sb.from('user_notification_settings').select(sel).eq('user_email', to).maybeSingle(), 'read settings');
  if (!dst) throw new Error('destination has no notification settings row');

  if ((await ids('user_business_profiles', to)).length) throw new Error('destination already has a business profile: merge by hand');
  const srcIdentity = await must<unknown[]>(sb.from('user_identity_profile').select('user_email').eq('user_email', from), 'read identity');
  const dstIdentity = await must<unknown[]>(sb.from('user_identity_profile').select('user_email').eq('user_email', to), 'read identity');
  if (srcIdentity.length && dstIdentity.length) throw new Error('both accounts have an identity profile: merge by hand');

  const team = await must<{ id: string; resume_storage_path: string | null }[]>(sb.from('user_team_members').select('id, resume_storage_path').eq('user_email', from).range(0, 999), 'read team');
  const docs = await must<{ id: string; storage_path: string | null }[]>(sb.from('user_boilerplate_docs').select('id, storage_path').eq('user_email', from).range(0, 999), 'read docs');
  const filesPlanned: PlannedFile[] = [];
  for (const t of team) if (t.resume_storage_path) filesPlanned.push({ table: 'user_team_members', col: 'resume_storage_path', id: t.id, src: t.resume_storage_path, dst: rekeyStoragePath(t.resume_storage_path, from, to) ?? '' });
  for (const d of docs) if (d.storage_path) filesPlanned.push({ table: 'user_boilerplate_docs', col: 'storage_path', id: d.id, src: d.storage_path, dst: rekeyStoragePath(d.storage_path, from, to) ?? '' });
  if (filesPlanned.some((f) => !f.dst)) throw new Error('a Vault path is outside the source prefix: refusing');

  const pipe = await must<Plan['pipeline']['original']>(sb.from('user_pipeline').select('id, user_email, owner_email, workspace_id').eq('user_email', from).range(0, 999), 'read pipeline');
  const srcNotices = await must<{ notice_id: string | null }[]>(sb.from('user_pipeline').select('notice_id').eq('user_email', from).range(0, 999), 'read source notices');
  const dstNotices = await must<{ notice_id: string | null }[]>(sb.from('user_pipeline').select('notice_id').eq('user_email', to).range(0, 999), 'read destination notices');
  if (dstNotices.length >= MAX_PLAN_IDS) throw new Error('destination pipeline too large to check for overlap: refusing');
  const overlap = overlappingNotices(srcNotices.map((r) => r.notice_id), dstNotices.map((r) => r.notice_id));
  if (overlap.length) throw new Error(`both accounts track ${overlap.length} of the same notices: merge those pursuits by hand`);
  const patches = pipe.map((r) => planPipelineRow(r, from, to, approvedWorkspace));
  const pipeIds = pipe.map((r) => r.id);
  const documents = pipeIds.length
    ? (await must<{ id: string }[]>(sb.from('pursuit_documents').select('id').in('pipeline_id', pipeIds).range(0, 999), 'read pursuit docs')).map((r) => r.id)
    : [];
  const foreignDocs = pipeIds.length ? await must<{ id: string }[]>(sb.from('pursuit_documents').select('id').in('pipeline_id', pipeIds).neq('user_email', from).limit(1), 'read pursuit docs') : [];
  if (foreignDocs.length) throw new Error('a pursuit document under these pursuits belongs to someone else: refusing');
  // Comment visibility follows the pursuit's owner and workspace members (comments route, rowsVisibleToCaller).
  // Moving a pursuit would hide the source's comments from the destination, so any comment means merge by hand.
  const comments = pipeIds.length ? await must<{ id: string }[]>(sb.from('mi_beta_comments').select('id').in('pipeline_id', pipeIds).limit(1), 'read comments') : [];
  if (comments.length) throw new Error('these pursuits have comments, which would be hidden after the move: merge by hand');

  const original = { id: dst.id, naics_codes: dst.naics_codes ?? [], psc_codes: dst.psc_codes ?? [], keywords: dst.keywords ?? [] };
  const lvl = async (e: string) => { const r = await resolveAccessTriState(e); return `${r.level}/${r.source}`; };
  const plan: Plan = {
    from, to, approval, approvedWorkspace,
    original: { destinationPro: await lvl(to), sourcePro: await lvl(from), settings: original },
    settings: {
      id: dst.id,
      naics_codes: mergeList(original.naics_codes, src?.naics_codes),
      psc_codes: mergeList(original.psc_codes, src?.psc_codes),
      keywords: mergeList(original.keywords, src?.keywords),
    },
    businessProfiles: await ids('user_business_profiles', from),
    watchlist: { searches: await ids('saved_searches', from), snapshots: await ids('daily_saved_search_snapshots', from) },
    vault: {
      identity: srcIdentity.length === 1,
      rows: {
        user_past_performance: await ids('user_past_performance', from),
        user_capabilities_library: await ids('user_capabilities_library', from),
        user_team_members: team.map((t) => t.id),
        user_boilerplate_docs: docs.map((d) => d.id),
      },
      files: filesPlanned,
    },
    pipeline: { original: pipe, patches, documents, changes: await ids('pursuit_change_log', from) },
  };
  const oversized = oversizedPlanLists(plan);
  if (oversized.length) throw new Error(`plan too large to move and verify safely (${oversized.join(', ')}): refusing`);
  return plan;
}

function summary(p: Plan) {
  return {
    approval: p.approval, workspace: p.approvedWorkspace, pro: p.original,
    settings: { naics: [p.original.settings.naics_codes.length, p.settings.naics_codes.length], psc: [p.original.settings.psc_codes.length, p.settings.psc_codes.length], keywords: [p.original.settings.keywords.length, p.settings.keywords.length] },
    businessProfiles: p.businessProfiles.length,
    watchlist: { searches: p.watchlist.searches.length, snapshots: p.watchlist.snapshots.length },
    vault: { identity: p.vault.identity, ...Object.fromEntries(Object.entries(p.vault.rows).map(([k, v]) => [k, v.length])), files: p.vault.files.length },
    pipeline: { rows: p.pipeline.patches.length, intoPersonalWorkspace: p.pipeline.patches.filter((x) => x.workspace_id).length, noWorkspace: p.pipeline.patches.filter((x) => !x.workspace_id).length, documents: p.pipeline.documents.length, changes: p.pipeline.changes.length },
  };
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  let manifest: Manifest;
  let file: string;
  if (RESUME) {
    file = path.resolve(RESUME);
    manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
    if (manifest.version !== 1) throw new Error('unknown manifest version');
    for (const k of ['--from', '--to', '--workspace', '--approval']) if (arg(k)) throw new Error(`${k} is fixed by the manifest on resume; do not pass it`);
    out({ step: 'resume', completed: Object.keys(manifest.progress), lastAttempt: manifest.attempts.at(-1) ?? null });
    const epoch = await captureVaultEpoch(manifest.plan.from, manifest.plan.to);
    await guards(manifest.plan);
    if (!GO) return out({ step: 'plan', ...summary(manifest.plan) });
    return finish(manifest, file, epoch);
  }

  const from = norm(arg('--from') ?? '');
  const to = norm(arg('--to') ?? '');
  const approvedWorkspace = arg('--workspace') ? norm(arg('--workspace')!) : null;
  const approval = (arg('--approval') ?? '').trim();
  if (!from.includes('@') || !to.includes('@') || from === to) throw new Error('need --from and --to (different emails)');
  if (!approval) throw new Error('need --approval <support reference> binding this pair');

  const epoch = await captureVaultEpoch(from, to); // before any slow work, as the fence contract requires
  await guards({ from, to, approvedWorkspace });
  const plan = await buildPlan(from, to, approvedWorkspace, approval);
  out({ step: 'plan', ...summary(plan) });
  if (!GO) return;

  manifest = newManifest(plan);
  const pair = createHash('sha256').update(`${from}|${to}`).digest('hex').slice(0, 12);
  file = path.join(DIR, `consolidation-${pair}-${Date.now()}.json`);
  await manifestStore(file).save(manifest); // persisted BEFORE the first write; a failure here stops the run
  out({ step: 'manifest', file });
  return finish(manifest, file, epoch);
}

async function finish(manifest: Manifest, file: string, epoch: Awaited<ReturnType<typeof captureVaultEpoch>>) {
  const result = await runConsolidation(manifest, {
    db, entitlements, files, fence: fenceFor(epoch), manifests: manifestStore(file),
    log: (step, detail) => out({ step, ...detail }),
  });
  out({ step: 'done', manifest: file, completed: Object.keys(result.progress) });
}

main().catch((e) => {
  console.error(JSON.stringify({ error: e instanceof Error ? e.message : String(e), resumeWith: '--resume <manifest> --go (if a manifest was written)' }));
  process.exitCode = 1;
});
