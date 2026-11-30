/**
 * DRY RUN ONLY. Infer UEIs for paying customers who have none, from the company name / domain / state we already hold
 * (logic and classes: src/lib/identity/uei-name-resolve.ts). Writes NOTHING to the database.
 *
 *   npx tsx scripts/resolve-customer-ueis.ts                          # counts + plan hash on stdout
 *   npx tsx scripts/resolve-customer-ueis.ts --out /tmp/uei-plan.json # also the full plan + confirm queue (has emails)
 *
 * Paying customers = the customer-health loader (active/trialing/past_due/unpaid Stripe subscriptions + lifetime Mindy
 * purchases, comp/test accounts excluded). UEI on file = user_identity_profile.uei.
 * Lookups read ONLY our sam_entities mirror (cache-first, CLAUDE.md rule 6): never a live SAM call.
 *
 * stdout carries counts and the plan hash only: no names, emails or UEIs. The --out file does carry emails and must
 * stay on the executor's machine; the script refuses a path inside this repository.
 * The later write (EXACT rows only, uei_source='inferred_name_match') is a separate, unbuilt step that needs Eric's OK
 * on this exact plan hash.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPathInside } from '../src/lib/fs/path-inside';
import { createClient } from '@supabase/supabase-js';
import { loadCustomerHealthData } from '../src/lib/customer-health/load';
import { resolveCompanyUei } from '../src/lib/identity/uei-mirror';
import { buildWritePlan, businessDomain, canonicalJson, hostOf, type NameSource, type UeiResolution } from '../src/lib/identity/uei-name-resolve';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };

interface VaultRow { user_email: string; uei: string | null; legal_name: string | null; dba: string | null; hq_state: string | null; website: string | null; contact_email: string | null }

async function main() {
  const out = arg('--out');
  if (out) {
    // The repository root comes from THIS script's location, never process.cwd(): run from anywhere, a path into the
    // public repo is still refused (Reviewer B on #2810).
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    if (isPathInside(out, repoRoot)) throw new Error('--out must be OUTSIDE the repository (the file holds customer emails)');
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('missing Supabase env');
  const db = createClient(url, key);

  const health = await loadCustomerHealthData(db);
  const customers = health.customers;
  // Every Vault row, keyed by the LOWERCASED email. An exact-match `.in()` on lowercased customer emails missed
  // mixed-case rows, which would make a customer who entered a UEI look UEI-less (Reviewer B on #2810). Two rows that
  // fold to one email: the one with a UEI wins, so an entered UEI is never overlooked.
  const vault = new Map<string, VaultRow>();
  let caseCollisions = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('user_identity_profile')
      .select('user_email, uei, legal_name, dba, hq_state, website, contact_email')
      .order('user_email')
      .range(from, from + 999);
    // A failed read must stop the run: a missing Vault row would look like "no UEI" and pull a customer into the plan.
    if (error) throw new Error(`user_identity_profile read failed: ${error.message}`);
    for (const r of (data ?? []) as VaultRow[]) {
      const k = String(r.user_email ?? '').toLowerCase().trim();
      const prev = vault.get(k);
      if (prev) caseCollisions++;
      if (!prev || (!String(prev.uei ?? '').trim() && String(r.uei ?? '').trim())) vault.set(k, r);
    }
    if ((data ?? []).length < 1000) break;
  }

  const withUei = customers.filter((c) => String(vault.get(c.email)?.uei ?? '').trim());
  const todo = customers.filter((c) => !String(vault.get(c.email)?.uei ?? '').trim());

  const results: Array<{ user_email: string; existing_uei: string | null; resolution: UeiResolution }> = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < todo.length) {
      const c = todo[next++];
      const v = vault.get(c.email);
      const names: Array<{ value: string; source: NameSource }> = [];
      if (v?.legal_name?.trim()) names.push({ value: v.legal_name, source: 'vault_legal_name' });
      if (v?.dba?.trim()) names.push({ value: v.dba, source: 'vault_dba' });
      if (c.name?.trim()) names.push({ value: c.name, source: 'stripe_customer_name' });
      const domains = [businessDomain(c.email), businessDomain(v?.contact_email), hostOf(v?.website)].filter((d): d is string => !!d);
      const resolution = await resolveCompanyUei({ names, domains, state: v?.hq_state ?? null });
      results.push({ user_email: c.email, existing_uei: v?.uei ?? null, resolution });
    }
  }));

  const plan = buildWritePlan(results);
  const planHash = createHash('sha256').update(canonicalJson(plan)).digest('hex').slice(0, 12);
  const byClass: Record<string, number> = { EXACT: 0, LIKELY: 0, AMBIGUOUS: 0, NONE: 0, UNAVAILABLE: 0 };
  const byReason: Record<string, number> = {};
  for (const r of results) {
    byClass[r.resolution.class]++;
    const reason = r.resolution.reason.replace(/:.*$/, '');
    byReason[`${r.resolution.class}:${reason}`] = (byReason[`${r.resolution.class}:${reason}`] ?? 0) + 1;
  }

  console.log(JSON.stringify({
    dryRun: true,
    payingCustomers: customers.length,
    excludedAccounts: health.excludedAccounts,
    subscriptionsWithoutEmail: health.subscriptionsWithoutEmail,
    withUeiOnFile: withUei.length,
    vaultEmailCaseCollisions: caseCollisions,
    resolved: results.length,
    byClass,
    byReason,
    nameQueries: results.reduce((a, r) => a + r.resolution.lookups.name_queries, 0),
    websiteQueries: results.reduce((a, r) => a + r.resolution.lookups.website_queries, 0),
    liveSamCalls: 0,
    plan: { rows: plan.length, uei_source: 'inferred_name_match', hash: planHash },
  }, null, 2));

  if (out) {
    const confirmQueue = results
      .filter((r) => r.resolution.class === 'LIKELY' || r.resolution.class === 'AMBIGUOUS')
      .map((r) => ({ user_email: r.user_email, class: r.resolution.class, uei: r.resolution.uei, reason: r.resolution.reason, candidates: r.resolution.candidates }))
      .sort((a, b) => a.user_email.localeCompare(b.user_email));
    writeFileSync(out, `${JSON.stringify({ planHash, plan, confirmQueue }, null, 2)}\n`, { mode: 0o600 });
    console.error(`plan written to ${out} (contains customer emails: keep it off the repo)`);
  }
}

main().catch((e) => { console.error('resolve FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
