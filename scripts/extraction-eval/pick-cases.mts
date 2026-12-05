/**
 * Extraction eval STEP 1: pick solicitations for the gold set. READ-ONLY.
 *
 * PUBLIC SOURCE ONLY (Reviewer B / Release Bay on #2992): candidates are a seeded random sample of public SAM notices
 * from `sam_opportunities` (our cache of SAM.gov, rule 6: no live SAM call), never anything that depends on which
 * notices customers saved, pursued or uploaded. `selection-source.unit.test.ts` fails if any extraction-eval file
 * reads a customer table.
 *
 * Rule: notice types that carry bidder obligations, posted in the last DAYS days, with SAM attachments listed; ordered
 * by sha256(SEED + notice_id) (a reproducible random sample) and spread round-robin across (type x NAICS sector).
 * Package size is checked in step 2 (snapshot.mts skips packages outside 10K-400K characters), so this picks
 * OVERSAMPLE x N candidates.
 *
 *   npx tsx --env-file=.env.local scripts/extraction-eval/pick-cases.mts                 # N=30, SEED=extraction-eval-v1
 *   N=40 SEED=v2 DAYS=180 npx tsx --env-file=.env.local scripts/extraction-eval/pick-cases.mts
 *
 * Writes scripts/extraction-eval/cases.json (git-ignored: a working list, not gold). Re-running keeps any notice that
 * already has a gold file, so reviewed work is never dropped.
 */
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, goldPath, readJson, writeJson } from './common.mjs';
import { PUBLIC_SAMPLE_SOURCE, type GoldSelection } from '../../src/lib/evals/extraction/gold';

const N = parseInt(process.env.N || '30', 10);
const OVERSAMPLE = 2;
const SEED = process.env.SEED || 'extraction-eval-v1';
const DAYS = parseInt(process.env.DAYS || '365', 10);
/** Notice types that carry bidder obligations. Sources sought / RFIs mostly don't. */
const TYPES = ['Combined Synopsis/Solicitation', 'Solicitation', 'Presolicitation'];

interface Case { notice_id: string; label: string; notice_type: string | null; naics: string | null; selection: GoldSelection }

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const since = new Date(Date.now() - DAYS * 86_400_000).toISOString().slice(0, 10);
const rule = `sam_opportunities: notice_type in (${TYPES.join(' / ')}), posted since ${since}, attachments listed; ordered by sha256(seed + notice_id); spread by type x NAICS sector`;
const selection: GoldSelection = { source: PUBLIC_SAMPLE_SOURCE, rule, seed: SEED };

// 1. Public SAM notices that list attachments. Paged and bounded (each page < PostgREST's 1,000-row cap).
const pool: Array<Omit<Case, 'selection'> & { key: string }> = [];
for (let page = 0; page < 50; page++) {
  const { data, error } = await sb
    .from('sam_opportunities')
    .select('notice_id, title, notice_type, naics_code, attachments')
    .in('notice_type', TYPES)
    .gte('posted_date', since)
    .neq('attachments', '[]')
    .order('notice_id')
    .range(page * 500, page * 500 + 499);
  if (error) throw new Error(`sam_opportunities: ${error.message}`);
  for (const r of data ?? []) {
    if (!r.notice_id || !Array.isArray(r.attachments) || !r.attachments.length) continue;
    pool.push({ notice_id: r.notice_id, label: (r.title || r.notice_id).slice(0, 90), notice_type: r.notice_type, naics: r.naics_code, key: createHash('sha256').update(SEED + r.notice_id).digest('hex') });
  }
  if ((data ?? []).length < 500) break;
}
console.log(`${pool.length} public notices with attachments since ${since}`);

// 2. Keep cases that already have gold, then round-robin across (type, NAICS sector) in seeded-random order.
const casesPath = join(ROOT, 'cases.json');
const previous = existsSync(casesPath) ? readJson<{ cases: Case[] }>(casesPath).cases : [];
const keep = previous.filter((c) => existsSync(goldPath(c.notice_id)));
const chosen = new Map<string, Case>(keep.map((c) => [c.notice_id, c]));
const buckets = new Map<string, typeof pool>();
for (const c of pool.sort((a, b) => a.key.localeCompare(b.key))) {
  if (chosen.has(c.notice_id)) continue;
  const k = `${c.notice_type}|${(c.naics || '??').slice(0, 2)}`;
  buckets.set(k, [...(buckets.get(k) ?? []), c]);
}
const want = N * OVERSAMPLE;
const keys = [...buckets.keys()].sort();
for (let round = 0; chosen.size < want && keys.some((k) => buckets.get(k)!.length > round); round++) {
  for (const k of keys) {
    if (chosen.size >= want) break;
    const c = buckets.get(k)![round];
    if (c) chosen.set(c.notice_id, { notice_id: c.notice_id, label: c.label, notice_type: c.notice_type, naics: c.naics, selection });
  }
}

const cases = [...chosen.values()];
writeJson(casesPath, { picked_at: new Date().toISOString(), target: N, rule, seed: SEED, cases });
console.log(`wrote ${cases.length} candidates (${keep.length} kept for existing gold; target ${N} after the size check) to ${casesPath}`);
const byType = cases.reduce<Record<string, number>>((m, c) => ({ ...m, [c.notice_type ?? '?']: (m[c.notice_type ?? '?'] ?? 0) + 1 }), {});
console.log(byType);
