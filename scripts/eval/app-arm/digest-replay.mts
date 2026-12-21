/**
 * Offline check of the evidence digest (harness feature `digest`) on saved app-arm traces. No model calls, no
 * network, no cost.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/digest-replay.mts <runDir> \
 *     [--candidate research-haiku-5.5-harness] [--reference research-fable-5.2] \
 *     [--prompts docs/benchmarks/action-plan/prompts.json] [--runs 1,2,3] [--only AP1,AP2] [--json]
 *
 * For every record the reference answer cites that the candidate retrieved but left out of its answer (the
 * "retrieved, not used" misses: 117 of 278 in the Dec 20 forensics), it re-renders the candidate's own saved result
 * with the digest and reports where that record now sits:
 *   - top: in the digest's best-fit rows (its decision facts on one line, before the full result);
 *   - listed: named by number in the digest's other-records line;
 *   - not_digested: the result is short, not JSON, or has too few records, so the model saw it whole already;
 *   - before: how far into the original result it was (percent of characters), for comparison.
 * It also reports how many characters the digests add, so the cost of the change is visible before any paid run.
 *
 * Leads (feature `leads`): for every record the reference cited that the candidate NEVER retrieved, whether its buying
 * office code (first six characters) is one of the two office leads the harness would send the candidate to from its
 * own saved results. Approximation: the harness checks once, at the first draft, and sees the real arguments; saved
 * traces redact free-text arguments (piid_prefix included), so an office the candidate did search can still be named.
 * Key records (feature `key_records`): for the same "retrieved, not used" records, whether the key-records check would
 * have put them in front of the writer (from the candidate's saved answer and results), and how many other records it
 * would have listed with them (the noise the writer has to dismiss).
 * A result cut in the saved trace is still digested from what was saved: its records past the cut are not counted.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digestFocus, digestResult, keyRecords, officeLeads, officeOf } from '../../../src/lib/ask-mindy/harness/digest';
import { load, recordIds } from './coverage-diff.mjs';

const norm = (s: string) => s.replace(/[-_]/g, '').toUpperCase();

export type Place = 'top' | 'listed' | 'omitted' | 'not_digested';

/** Where one record id sits in the digest of one result (null: the record is not in this result). */
export function placeIn(id: string, tool: string, content: string, question: string): { place: Place; rank?: number; beforePct: number } | null {
  const at = norm(content).indexOf(id);
  if (at < 0) return null;
  const beforePct = Math.round((100 * at) / Math.max(1, content.length));
  const d = digestResult(tool, content, digestFocus(question));
  if (!d) return { place: 'not_digested', beforePct };
  const lines = d.split('\n');
  const top = lines.findIndex((l) => /^\d+\. /.test(l) && norm(l.split(' | ')[0].replace(/^\d+\. /, '')) === id);
  if (top >= 0) return { place: 'top', rank: Number(lines[top].match(/^(\d+)\./)![1]), beforePct };
  // Digested, but the record is in neither the top rows nor the other-records line (past the id cap, or a row the
  // digest could not read): kept apart from a result too small to digest (Neon review of #3544).
  return { place: norm(d).includes(id) ? 'listed' : 'omitted', beforePct };
}

function main(argv: string[]): number {
  const runDir = argv[0];
  const arg = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? (argv[i + 1] ?? d) : d; };
  if (!runDir || runDir.startsWith('--')) { console.error('usage: digest-replay.mts <runDir> [--candidate A] [--reference B] [--prompts file] [--runs 1,2,3] [--only ids] [--json]'); return 2; }
  const candidate = arg('candidate', 'research-haiku-5.5-harness');
  const reference = arg('reference', 'research-fable-5.2');
  const runs = arg('runs', '1,2,3').split(',').map(Number);
  const only = new Set(arg('only', '').split(',').filter(Boolean));
  const prompts: Array<{ id: string; prompt: string }> = JSON.parse(readFileSync(resolve(arg('prompts', 'docs/benchmarks/action-plan/prompts.json')), 'utf8')).prompts;
  const totals = { pairs: 0, misses: 0, top: 0, listed: 0, omitted: 0, not_digested: 0, results: 0, digested: 0, added_chars: 0, original_chars: 0, never_retrieved: 0, never_truncated: 0, never_with_office: 0, never_office_led: 0, key_named: 0, key_listed: 0, key_other: 0 };
  const rows: unknown[] = [];
  const skipped: string[] = [];
  for (const p of prompts) {
    if (only.size && !only.has(p.id)) continue;
    for (const run of runs) {
      const c = load(runDir, candidate, p.id, run), r = load(runDir, reference, p.id, run);
      if (typeof c === 'string' || typeof r === 'string') { skipped.push(`${p.id}.r${run}`); continue; }
      totals.pairs++;
      const calls = (c.tool_calls ?? []).filter((x) => !x.tool_error && x.result_excerpt);
      for (const x of calls) {
        totals.results++;
        const d = digestResult(x.tool, x.result_excerpt!, digestFocus(p.prompt));
        if (d) { totals.digested++; totals.added_chars += d.length + 1; totals.original_chars += x.result_excerpt!.length; }
      }
      const leads = officeLeads(calls.map((x) => ({ tool: x.tool, result_excerpt: x.result_excerpt!, args: x.args })), digestFocus(p.prompt)).map((l) => l.office);
      const never = recordIds(r.answer ?? '').filter((id) => !calls.some((x) => norm(x.result_excerpt!).includes(id)));
      // A record missing from a cut result is unknown, not never retrieved (as coverage-diff's unknown_truncated).
      const cut = (c.tool_calls ?? []).some((x) => !x.tool_error && x.truncated);
      for (const id of never) {
        if (cut) { totals.never_truncated++; continue; }
        totals.never_retrieved++;
        const o = officeOf(id);
        if (!o) continue;
        totals.never_with_office++;
        if (leads.includes(o)) totals.never_office_led++;
      }
      if (!argv.includes('--json')) console.log(`${p.id}.r${run} office leads: ${leads.join(', ') || 'none'}; never-retrieved records from those offices: ${never.filter((id) => leads.includes(officeOf(id) ?? '')).join(', ') || 'none'}`);
      const used = new Set(recordIds(c.answer ?? ''));
      const misses = recordIds(r.answer ?? '').filter((id) => !used.has(id) && calls.some((x) => norm(x.result_excerpt!).includes(id)));
      const key = keyRecords(c.answer ?? '', calls.map((x) => ({ tool: x.tool, result_excerpt: x.result_excerpt! })), digestFocus(p.prompt)).map((k) => norm(k.id));
      const keyHits = misses.filter((id) => key.includes(id));
      totals.key_listed += key.length; totals.key_named += keyHits.length; totals.key_other += key.length - keyHits.length;
      if (!argv.includes('--json')) console.log(`${p.id}.r${run} key records: ${key.join(', ') || 'none'}; of the reference's unused records: ${keyHits.join(', ') || 'none'} (of ${misses.length})`);
      for (const id of misses) {
        totals.misses++;
        // The best place across every result that holds it (the model needs to see it once).
        // A small result is read whole, so it is more visible than a record a digest left out (Neon review of #3544).
        const order: Place[] = ['top', 'listed', 'not_digested', 'omitted'];
        const found = calls.map((x) => ({ tool: x.tool, at: placeIn(id, x.tool, x.result_excerpt!, p.prompt) })).filter((f) => f.at);
        found.sort((a, b) => order.indexOf(a.at!.place) - order.indexOf(b.at!.place) || (a.at!.rank ?? 99) - (b.at!.rank ?? 99));
        const best = found[0];
        totals[best.at!.place]++;
        rows.push({ id: p.id, run, record: id, tool: best.tool, ...best.at });
        if (!argv.includes('--json')) console.log(`${p.id}.r${run} ${id}: ${best.at!.place}${best.at!.rank ? ` #${best.at!.rank}` : ''} (${best.tool}, was at ${best.at!.beforePct}% of the result)`);
      }
    }
  }
  if (argv.includes('--json')) { console.log(JSON.stringify({ candidate, reference, totals, skipped, rows }, null, 1)); return 0; }
  const pct = (n: number) => (totals.misses ? `${Math.round((100 * n) / totals.misses)}%` : 'n/a');
  console.log(`\n${totals.pairs} pairs. Records the reference cited that ${candidate} retrieved but did not use: ${totals.misses}.`);
  console.log(`With the digest: in the best-fit rows ${totals.top} (${pct(totals.top)}), named in the other-records line ${totals.listed} (${pct(totals.listed)}), digested but left out ${totals.omitted} (${pct(totals.omitted)}), in a result too small to digest ${totals.not_digested} (${pct(totals.not_digested)}).`);
  console.log(`Digested ${totals.digested} of ${totals.results} results; the digests add ${totals.added_chars.toLocaleString('en-US')} characters to ${totals.original_chars.toLocaleString('en-US')} (${totals.original_chars ? Math.round((100 * totals.added_chars) / totals.original_chars) : 0}%).`);
  if (totals.never_truncated) console.log(`Reference records not in the saved results of a pair whose results were cut in the trace (unknown, not counted below): ${totals.never_truncated}.`);
  console.log(`Leads: of ${totals.never_retrieved} reference records ${candidate} never retrieved, ${totals.never_with_office} carry a buying office code; ${totals.never_office_led} of those come from an office the leads step would send it to.`);
  console.log(`Key records: the check would name ${totals.key_named} of the ${totals.misses} retrieved-but-unused reference records, listing ${totals.key_listed} records in all (${totals.key_other} the reference did not cite).`);
  if (skipped.length) console.log(`Skipped ${skipped.length} pair(s): ${skipped.join(', ')}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
