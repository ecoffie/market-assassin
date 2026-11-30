/**
 * READ-ONLY audit of every active alert profile (logic: src/lib/alerts/profile-audit.ts). Writes nothing, sends nothing,
 * contacts no one, makes no live SAM call.
 *
 *   npx tsx scripts/alert-profile-audit.ts                      # counts per problem class, paid vs free
 *   npx tsx scripts/alert-profile-audit.ts --examples 10        # + up to N de-identified examples per class
 *
 * Inputs (all read-only):
 *   user_notification_settings   active + alerts_enabled profiles (NAICS, keywords)
 *   customer-health loader       paid = an active paying subscription or lifetime Mindy purchase
 *   alert_log                    the last 4 weekly cycles per profile (28 days)
 *   email_provider_sends/events  sends, opens, clicks, bounces in the same 28 days (any Mindy email type)
 *   email_suppressions           suppressed addresses
 *   user_identity_profile → sam_entities   UEI and its registered NAICS / PSC (mirror, cache-first)
 *   sam_opportunities            per-code notice counts (a code with none on record = no activity)
 *   src/lib/discovery            the canonical plan for keyword text (saved-search Open is not migrated yet)
 *
 * NOT measured in this version: breadth. alert_log stores the count AFTER the 5/15 cap, so it can never show "hundreds a
 * week"; breadth is reported as unmeasured for every profile rather than guessed.
 *
 * Output: counts only, plus examples with NAICS codes and counts. No names, emails or keyword text.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { createClient } from '@supabase/supabase-js';
import { PG_MAX_ROWS } from '../src/lib/paged-read';
import { loadCustomerHealthData } from '../src/lib/customer-health/load';
import { NAICS_2022_MERGES } from '../src/lib/mrr/naics-2022-crosswalk';
import { buildDiscoveryPlan, DAILY_ALERT_POLICY } from '../src/lib/discovery';
import {
  auditProfile, deidentifiedExample, PROBLEM_CLASSES, summarize, type ProfileAuditInput, type WeeklyRun,
} from '../src/lib/alerts/profile-audit';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const EXAMPLES = Math.min(25, Math.max(0, Number(arg('--examples') ?? 0)));
const WINDOW_DAYS = 28;
const lc = (e: unknown) => String(e ?? '').toLowerCase().trim();

/** Every row, page by page, each query ranged explicitly. A failed page or a cap stops the run (never a partial count). */
async function pageAll<T>(
  label: string,
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  maxRows = 500_000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PG_MAX_ROWS) {
    const { data, error } = await page(from, from + PG_MAX_ROWS - 1);
    // A partial read would undercount problems and present the rest as healthy: stop instead.
    if (error) throw new Error(`${label} read failed: ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < PG_MAX_ROWS) return out;
    if (out.length >= maxRows) throw new Error(`${label} read stopped at ${maxRows} rows; the set is larger`);
  }
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('missing Supabase env');
  const db = createClient(url, key);
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
  const sinceIso = since.toISOString();

  type Profile = { user_email: string; naics_codes: string[] | null; keywords: string[] | null };
  const profiles = await pageAll<Profile>('user_notification_settings', (from, to) => db
    .from('user_notification_settings')
    .select('user_email, naics_codes, keywords').eq('is_active', true).eq('alerts_enabled', true).order('user_email').range(from, to));

  const paid = new Set((await loadCustomerHealthData(db)).customers.map((c) => lc(c.email)));

  type LogRow = { user_email: string; alert_date: string; delivery_status: string; opportunities_count: number | null; error_message: string | null };
  const logs = await pageAll<LogRow>('alert_log', (from, to) => db
    .from('alert_log')
    .select('user_email, alert_date, delivery_status, opportunities_count, error_message')
    .eq('alert_type', 'weekly').gte('alert_date', sinceIso.slice(0, 10)).order('id').range(from, to), 400_000);
  const runsBy = new Map<string, WeeklyRun[]>();
  for (const r of logs) {
    const status = r.delivery_status === 'sent' || r.delivery_status === 'skipped' || r.delivery_status === 'failed' ? r.delivery_status : null;
    if (!status) continue;
    const k = lc(r.user_email);
    (runsBy.get(k) ?? runsBy.set(k, []).get(k)!).push({ alertDate: r.alert_date, status, count: r.opportunities_count, error: r.error_message });
  }

  // Engagement: a failed read leaves engagement null (unmeasured) for everyone, never "0 opens".
  let engagement: Map<string, { sends: number; opens: number; clicks: number; bounces: number }> | null = new Map();
  try {
    const sends = await pageAll<{ user_email: string | null }>('email_provider_sends', (from, to) => db
    .from('email_provider_sends')
      .select('user_email').gte('sent_at', sinceIso).order('id').range(from, to), 1_000_000);
    const events = await pageAll<{ user_email: string | null; event_type: string }>('email_provider_events', (from, to) => db
    .from('email_provider_events')
      .select('user_email, event_type').gte('created_at', sinceIso).order('id').range(from, to), 2_000_000);
    const get = (e: string) => engagement!.get(e) ?? engagement!.set(e, { sends: 0, opens: 0, clicks: 0, bounces: 0 }).get(e)!;
    for (const s of sends) if (s.user_email) get(lc(s.user_email)).sends++;
    for (const ev of events) {
      if (!ev.user_email) continue;
      const t = ev.event_type.toLowerCase();
      if (t.includes('open')) get(lc(ev.user_email)).opens++;
      else if (t.includes('click')) get(lc(ev.user_email)).clicks++;
      else if (t.includes('bounce')) get(lc(ev.user_email)).bounces++;
    }
  } catch (e) {
    console.error('engagement unmeasured:', e instanceof Error ? e.message : e);
    engagement = null;
  }

  let suppressed: Set<string> | null = null;
  try {
    suppressed = new Set((await pageAll<{ user_email: string }>('email_suppressions', (from, to) => db
    .from('email_suppressions')
      .select('user_email').order('user_email').range(from, to))).map((r) => lc(r.user_email)));
  } catch (e) { console.error('suppression unmeasured:', e instanceof Error ? e.message : e); }

  const emails = profiles.map((p) => lc(p.user_email));
  // Every Vault row keyed by the LOWERCASED email (as in #2810). An exact-match `.in()` on lowercased emails missed
  // mixed-case rows and over-counted no_uei (Reviewer B on #2840). Profiles are already lowercased via lc().
  const wanted = new Set(emails);
  const ueiBy = new Map<string, string>();
  const vaultRows = await pageAll<{ user_email: string; uei: string | null }>('user_identity_profile', (from, to) => db
    .from('user_identity_profile').select('user_email, uei').order('user_email').range(from, to));
  for (const r of vaultRows) {
    const k = lc(r.user_email);
    if (wanted.has(k) && String(r.uei ?? '').trim()) ueiBy.set(k, String(r.uei).trim().toUpperCase());
  }
  const regBy = new Map<string, { naics: string[]; psc: string[] }>();
  const ueis = [...new Set(ueiBy.values())];
  for (let i = 0; i < ueis.length; i += 200) {
    const { data, error } = await db.from('sam_entities').select('uei, naics_codes, psc_codes').in('uei', ueis.slice(i, i + 200))
      .order('uei').range(0, 999);
    if (error) throw new Error(`sam_entities read failed: ${error.message}`);
    for (const r of data ?? []) regBy.set(String(r.uei), { naics: r.naics_codes ?? [], psc: r.psc_codes ?? [] });
  }

  // NAICS activity: exact head-count per distinct 6-digit code. A failed count leaves activity unmeasured overall.
  const codes = [...new Set(profiles.flatMap((p) => (p.naics_codes ?? []).map((c) => String(c).trim())).filter((c) => /^\d{6}$/.test(c)))];
  let noActivity: string[] | null = [];
  const counts = await pool(codes, 8, async (c) => {
    const { count, error } = await db.from('sam_opportunities').select('id', { count: 'exact', head: true }).eq('naics_code', c);
    return error || count == null ? null : count;
  });
  if (counts.some((n) => n == null)) noActivity = null;
  else noActivity = codes.filter((_, i) => counts[i] === 0);

  const rows = profiles.map((pr) => {
    const email = lc(pr.user_email);
    const keywords = (pr.keywords ?? []).filter((k) => String(k).trim());
    const naics = (pr.naics_codes ?? []).map((c) => String(c).trim()).filter(Boolean);
    let canonical: ProfileAuditInput['canonical'] = null;
    if (!naics.length && keywords.length) {
      try {
        const plan = buildDiscoveryPlan({ query: keywords.join(' ') }, DAILY_ALERT_POLICY);
        canonical = { status: plan.status, naics: plan.naics, psc: plan.psc, terms: plan.expansion.direct.terms };
      } catch { canonical = null; }
    }
    const runs = (runsBy.get(email) ?? []).sort((a, b) => b.alertDate.localeCompare(a.alertDate)).slice(0, 4);
    const uei = ueiBy.get(email);
    const input: ProfileAuditInput = {
      paid: paid.has(email), naics, keywords, runs,
      weeklyMatchesUncapped: null,
      naicsWithoutActivity: noActivity,
      retiredNaics: NAICS_2022_MERGES,
      canonical,
      engagement: engagement ? (engagement.get(email) ?? { sends: 0, opens: 0, clicks: 0, bounces: 0 }) : null,
      suppressed: suppressed ? suppressed.has(email) : null,
      // UEI on file but the registration is not in the mirror → empty lists (not a disagreement).
      registered: uei ? (regBy.get(uei) ?? { naics: [], psc: [] }) : null,
    };
    return { input, audit: auditProfile(input) };
  });

  const summary = summarize(rows.map((r) => ({ paid: r.input.paid, audit: r.audit })));
  const examples: Record<string, unknown[]> = {};
  if (EXAMPLES) {
    for (const c of PROBLEM_CLASSES) {
      examples[c] = rows.filter((r) => r.audit.problems.includes(c)).slice(0, EXAMPLES).map((r) => deidentifiedExample(r.input, r.audit));
    }
  }
  console.log(JSON.stringify({
    readOnly: true, windowDays: WINDOW_DAYS, generatedAt: new Date().toISOString(),
    inputs: { profiles: profiles.length, weeklyLogRows: logs.length, distinctNaics: codes.length, naicsActivityMeasured: noActivity != null,
      engagementMeasured: engagement != null, suppressionMeasured: suppressed != null, profilesWithUei: ueiBy.size, registrationsInMirror: regBy.size },
    notes: ['breadth is unmeasured: alert_log stores the count after the 5/15 cap', 'engagement counts any Mindy email in the window, not only alert emails'],
    summary,
    ...(EXAMPLES ? { examples } : {}),
  }, null, 2));
}

main().catch((e) => { console.error('audit FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
