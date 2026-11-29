#!/usr/bin/env -S npx tsx
/**
 * Search depth replay (Agent 4 / Eric, 2026-11-29): the 35-set Section A prompts (plumbing, C1-C8) through the REAL
 * ranking code (orderLookupCandidates from src/mcp/tools/expiring-contracts.ts) over a recorded production candidate
 * set (scripts/fixtures/search-depth-plumbing-238220.json: 926 of the 936 national 238220 contracts in the 18-month
 * window, public federal records).
 *
 *   OLD (main): the list is the first `limit` (50) rows by end date; the 50 lookups are ordered within that list.
 *   NEW (this branch): every matching row is ranked on stored signals; the top 50 are looked up.
 *
 * Each prompt applies the filters the competition playbook passes (agency, value, window). Reported per path:
 *   - the end-date span of the looked-up candidates, and how many sit past the first 50 by end date;
 *   - the top 10 of the lookup order per prompt, and RECURRENCE: contracts in the top 10 of 6+ of the 8 prompts.
 * It does not call any model or API and does not claim answer text; it shows which contracts each path can rank.
 *
 *   npx tsx scripts/search-depth-replay.ts [--md <file>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { orderLookupCandidates, COMPETITION_LOOKUP_CAP } from '../src/mcp/tools/expiring-contracts';

type Row = {
  contract_id: string; piid: string; awarding_agency: string | null; awarding_sub_agency: string | null; place_of_performance_state: string | null;
  period_of_performance_current_end: string; total_obligation: number | null; potential_total_value: number | null; award_kind: string;
  set_aside_type: string | null; live_offers: number | null; live_class: string | null;
};
const fx = JSON.parse(readFileSync(join(process.cwd(), 'scripts/fixtures/search-depth-plumbing-238220.json'), 'utf8')) as { rows: Row[]; source: string };
const AS_OF = '2026-11-28';
const addMonths = (iso: string, m: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };

/** Section A (Agent 4's 35-set): the filters each prompt carries through the playbook's get_expiring_contracts call. */
const SECTION_A: Array<{ id: string; prompt: string; filter: (r: Row) => boolean }> = [
  { id: 'C1', prompt: 'Which plumbing contracts have the least competition?', filter: () => true },
  { id: 'C2', prompt: '…coming up for recompete in the next 12 months', filter: (r) => r.period_of_performance_current_end <= addMonths(AS_OF, 12) },
  { id: 'C3', prompt: "I'm a small plumbing company. Where would I face the fewest bidders?", filter: () => true },
  { id: 'C4', prompt: '…got only one or two offers last time', filter: () => true },
  { id: 'C5', prompt: '…at the VA', filter: (r) => /veterans affairs/i.test(`${r.awarding_agency} ${r.awarding_sub_agency}`) },
  { id: 'C6', prompt: '…on military bases', filter: (r) => /defense|army|navy|air force|marine/i.test(`${r.awarding_agency} ${r.awarding_sub_agency}`) },
  { id: 'C7', prompt: '…under $250,000', filter: (r) => (r.total_obligation ?? Infinity) <= 250_000 },
  { id: 'C8', prompt: '…sole source or one bidder last time; which can a small business compete for', filter: () => true },
];
const LIMIT = 50;

const byEnd = (a: Row, b: Row) => a.period_of_performance_current_end.localeCompare(b.period_of_performance_current_end) || a.contract_id.localeCompare(b.contract_id);
const forRank = (r: Row) => ({ ...r, number_of_offers: null as number | null }); // stored offers: 0% filled today
/** Projection for Agent 3's stored offers (#2643 + backfill): the recorded per-award counts where we have them. */
const forRankFilled = (r: Row) => ({ ...r, number_of_offers: r.live_offers });

function run(path: 'old' | 'new' | 'filled') {
  return SECTION_A.map((p) => {
    const matching = fx.rows.filter(p.filter).sort(byEnd);
    const firstPage = matching.slice(0, LIMIT);
    const firstIds = new Set(firstPage.map((r) => r.contract_id));
    const ranked = orderLookupCandidates((path === 'old' ? firstPage : matching).map(path === 'filled' ? forRankFilled : forRank));
    const looked = ranked.slice(0, COMPETITION_LOOKUP_CAP);
    const lookedRows = looked.map((id) => matching.find((r) => r.contract_id === id)!);
    const ends = lookedRows.map((r) => r.period_of_performance_current_end).sort();
    return {
      id: p.id, matching: matching.length, ranked: path === 'old' ? firstPage.length : matching.length,
      looked_up: looked.length, past_first_page: looked.filter((id) => !firstIds.has(id)).length,
      end_span: ends.length ? `${ends[0]} → ${ends[ends.length - 1]}` : '–',
      set_aside_in_top10: lookedRows.slice(0, 10).filter((r) => r.set_aside_type && !/full/i.test(r.set_aside_type)).length,
      low_offers_in_top10: lookedRows.slice(0, 10).filter((r) => r.live_offers != null && r.live_offers >= 1 && r.live_offers <= 2).length,
      top10: looked.slice(0, 10).map((id) => matching.find((r) => r.contract_id === id)!.piid),
    };
  });
}

function recurrence(rows: ReturnType<typeof run>) {
  const n = new Map<string, number>();
  for (const r of rows) for (const piid of r.top10) n.set(piid, (n.get(piid) ?? 0) + 1);
  return [...n.entries()].filter(([, c]) => c >= 6).sort((a, b) => b[1] - a[1]);
}

const out: string[] = [`# Search depth replay: Section A (plumbing, C1-C8)`, '', `Candidate set: ${fx.source}`, ''];
const TITLES = {
  old: 'OLD (main): first 50 by end date, lookups ordered within them',
  new: 'NEW (this branch): whole matching set ranked on stored signals, top 50 looked up',
  filled: 'PROJECTION: NEW once offers are stored (recorded per-award counts on the rows that have them, standing in for #2643)',
} as const;
const filledShare = fx.rows.filter((r) => r.live_offers != null).length;
for (const path of ['old', 'new', 'filled'] as const) {
  const rows = run(path);
  out.push(`## ${TITLES[path]}`, '');
  if (path === 'filled') out.push(`Offer counts present on ${filledShare} of ${fx.rows.length} rows in this projection.`, '');
  out.push('| Prompt | Matching | Ranked | Looked up | Past the first 50 by end | Looked-up end dates | Set-aside rows in top 10 | 1-2 recorded offers in top 10 |', '|---|---|---|---|---|---|---|---|');
  for (const r of rows) out.push(`| ${r.id} | ${r.matching} | ${r.ranked} | ${r.looked_up} | ${r.past_first_page} | ${r.end_span} | ${r.set_aside_in_top10} | ${r.low_offers_in_top10} |`);
  const rec = recurrence(rows);
  out.push('', `Contracts in the top 10 of 6+ of the 8 prompts: **${rec.length}**${rec.length ? ` (${rec.map(([p, c]) => `${p} ×${c}`).join(', ')})` : ''}`, '');
}
out.push('Notes: C1, C3, C4 and C8 carry the same filters, so either path gives them the same candidates; what differs between those four is the answer step (offer counts from the lookups), which this replay does not simulate.');
const md = out.join('\n');
console.log(md);
const i = process.argv.indexOf('--md');
if (i > -1 && process.argv[i + 1]) writeFileSync(process.argv[i + 1], `${md}\n`);
