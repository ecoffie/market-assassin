/**
 * T4 helper: fetch the USAspending `date_signed` of every follow-on named in a decisions file, so the post-cutoff
 * rule ("a follow-on signed before the cutoff makes the case EXCLUDED") uses the signing date, not the start date.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/incumbent-eval/followon-dates.mts --out-dir out/postcutoff-wide \
 *     [--decisions decisions.tsv] [--cutoff 2026-07-01]
 *
 * Reads <out-dir>/<decisions> (8-field labeller lines, field 3 = follow-on PIID) and <out-dir>/candidates.json.
 * Follow-ons not in the candidate lists (found by lookup.mts) are resolved by an award-ID search.
 * Writes <out-dir>/followon-dates.json ({piid: {date_signed, start, recipient, uei, amount, id} | {error}}), keeping
 * entries already there, and prints KEPT/LOST counts before/after the cutoff. Public USAspending API only.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arg, OUT_DIR } from './common.mjs';

const API = 'https://api.usaspending.gov/api/v2';
const cutoff = arg('cutoff') ?? '2026-07-01';
const decisionsPath = join(OUT_DIR, arg('decisions') ?? 'decisions.tsv');
const outPath = join(OUT_DIR, 'followon-dates.json');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function json(url: string, body?: unknown): Promise<any> {
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
      if (res.ok) return res.json();
      if (res.status === 404 || res.status === 400) return null;
    } catch { /* retry */ }
    await sleep(1500 * 2 ** i);
  }
  return null;
}

const rows = readFileSync(decisionsPath, 'utf8').trim().split('\n').map((l) => l.split('|'));
const cands: Record<string, any[]> = JSON.parse(readFileSync(join(OUT_DIR, 'candidates.json'), 'utf8'));
const byPiid = new Map<string, any>();
for (const list of Object.values(cands)) for (const c of list) byPiid.set(c.piid, c);
const out: Record<string, any> = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : {};

for (const r of rows) {
  const f = r[2];
  if (!f || out[f]?.date_signed) continue;
  let c = byPiid.get(f);
  if (!c) {
    const s = await json(`${API}/search/spending_by_award/`, {
      filters: { award_type_codes: ['A', 'B', 'C', 'D'], keywords: [f] },
      fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Start Date', 'Award Amount', 'generated_internal_id'], limit: 10, page: 1,
    });
    const m = (s?.results ?? []).find((x: any) => x['Award ID'] === f);
    if (m) c = { id: m.generated_internal_id, start: m['Start Date'], recipient: m['Recipient Name'], uei: m['Recipient UEI'], amount: m['Award Amount'] };
  }
  if (!c) { out[f] = { error: 'award not found' }; continue; }
  const a = await json(`${API}/awards/${encodeURIComponent(c.id)}/`);
  out[f] = a ? { date_signed: a.date_signed ?? null, start: c.start, recipient: c.recipient, uei: c.uei, amount: c.amount, id: c.id } : { error: 'detail fetch failed' };
  await sleep(300);
}
writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n');

const tally: Record<string, number> = {};
for (const r of rows) {
  if (!r[2] || (r[1] !== 'KEPT' && r[1] !== 'LOST')) continue;
  const d = out[r[2]]?.date_signed;
  const k = `${r[1]} ${d == null ? 'unknown date' : d >= cutoff ? `signed >= ${cutoff}` : `signed < ${cutoff}`}`;
  tally[k] = (tally[k] ?? 0) + 1;
}
const errors = Object.values(out).filter((x: any) => x.error).length;
console.log(`${Object.keys(out).length} follow-ons, ${errors} unresolved (never counted as post-cutoff)`);
console.log(tally);
