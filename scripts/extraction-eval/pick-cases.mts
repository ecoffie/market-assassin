/**
 * Extraction eval STEP 1: pick solicitations for the gold set. READ-ONLY.
 *
 * Reads only what Mindy already holds (cache first, rule 6): notices whose SAM
 * attachments are already extracted in pursuit_documents. No live SAM call.
 * Picks a spread across notice types and industry sectors, preferring packages of
 * a size the extractor actually sees in production (10K to 400K characters).
 *
 *   npx tsx --env-file=.env.local scripts/extraction-eval/pick-cases.mts          # 30 cases
 *   N=40 npx tsx --env-file=.env.local scripts/extraction-eval/pick-cases.mts
 *
 * Writes scripts/extraction-eval/cases.json. Re-running replaces it, but keeps any
 * notice that already has a gold file, so reviewed work is never dropped.
 */
import { createClient } from '@supabase/supabase-js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, goldPath, readJson, writeJson } from './common.mjs';

const N = parseInt(process.env.N || '30', 10);
const MIN_CHARS = 10_000;
const MAX_CHARS = 400_000;
/** Notice types that carry bidder obligations. Sources sought / RFIs mostly don't. */
const TYPES = ['Combined Synopsis/Solicitation', 'Solicitation', 'Presolicitation'];

interface Case { notice_id: string; label: string; notice_type: string | null; naics: string | null; chars: number }

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// 1. Notices with extracted attachment text, summed per notice.
const chars = new Map<string, number>();
for (let page = 0; page < 10; page++) {
  const { data, error } = await sb
    .from('pursuit_documents')
    .select('notice_id, char_count')
    .eq('doc_source', 'sam_public')
    .gt('char_count', 1000)
    .order('notice_id')
    .range(page * 1000, page * 1000 + 999);
  if (error) throw new Error(`pursuit_documents: ${error.message}`);
  for (const r of data ?? []) if (r.notice_id) chars.set(r.notice_id, (chars.get(r.notice_id) ?? 0) + (r.char_count ?? 0));
  if ((data ?? []).length < 1000) break;
}
const sized = [...chars.entries()].filter(([, c]) => c >= MIN_CHARS && c <= MAX_CHARS);
console.log(`${chars.size} notices with extracted attachments; ${sized.length} in ${MIN_CHARS}-${MAX_CHARS} chars`);

// 2. Their notice type and NAICS.
const meta = new Map<string, { title: string | null; notice_type: string | null; naics_code: string | null }>();
for (let i = 0; i < sized.length; i += 200) {
  const ids = sized.slice(i, i + 200).map(([id]) => id);
  const { data, error } = await sb.from('sam_opportunities').select('notice_id, title, notice_type, naics_code').in('notice_id', ids);
  if (error) throw new Error(`sam_opportunities: ${error.message}`);
  for (const r of data ?? []) meta.set(r.notice_id, r);
}

const pool: Case[] = sized
  .map(([id, c]) => ({ id, c, m: meta.get(id) }))
  .filter((x) => x.m && TYPES.includes(x.m.notice_type ?? ''))
  .map((x) => ({ notice_id: x.id, label: (x.m!.title || x.id).slice(0, 90), notice_type: x.m!.notice_type, naics: x.m!.naics_code, chars: x.c }));

// 3. Keep cases that already have gold, then round-robin across (type, NAICS sector).
const casesPath = join(ROOT, 'cases.json');
const previous = existsSync(casesPath) ? readJson<{ cases: Case[] }>(casesPath).cases : [];
const keep = previous.filter((c) => existsSync(goldPath(c.notice_id)));
const chosen = new Map(keep.map((c) => [c.notice_id, c]));
const buckets = new Map<string, Case[]>();
for (const c of pool.sort((a, b) => a.notice_id.localeCompare(b.notice_id))) {
  if (chosen.has(c.notice_id)) continue;
  const key = `${c.notice_type}|${(c.naics || '??').slice(0, 2)}`;
  buckets.set(key, [...(buckets.get(key) ?? []), c]);
}
const keys = [...buckets.keys()].sort();
for (let round = 0; chosen.size < N && keys.some((k) => buckets.get(k)!.length > round); round++) {
  for (const k of keys) {
    if (chosen.size >= N) break;
    const c = buckets.get(k)![round];
    if (c) chosen.set(c.notice_id, c);
  }
}

const cases = [...chosen.values()];
writeJson(casesPath, { picked_at: new Date().toISOString(), rule: `types ${TYPES.join(' / ')}; ${MIN_CHARS}-${MAX_CHARS} chars; spread by type x NAICS sector`, cases });
console.log(`wrote ${cases.length} cases (${keep.length} kept for existing gold) to ${casesPath}`);
const byType = cases.reduce<Record<string, number>>((m, c) => ({ ...m, [c.notice_type ?? '?']: (m[c.notice_type ?? '?'] ?? 0) + 1 }), {});
console.log(byType);
