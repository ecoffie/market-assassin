/**
 * P4d bar to beat: Mindy's own code checks (main), replayed on the same archived answers as the built checker.
 *
 *   names   = the name-family checks: nameViolations + groundingViolations (offices, people, acronyms)
 *             + unsupportedIds + ungroundedVehicles, grounded on tool results + question + attachment (as claimViolations)
 *   all     = every claimViolations finding (figures, wording, style too): what the claim-fix rewrite would get
 * An answer is FLAGGED when the set is non-empty. Label = the pooled judge listed at least one invented entity.
 *
 *   npx tsx scripts/research/hf-specialist-models/p4d_baseline.mts IN.jsonl OUT.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { claimViolations } from '../../../src/lib/ask-mindy/harness/index';
import { nameViolations } from '../../../src/lib/ask-mindy/harness/names';
import { groundingViolations } from '../../../src/lib/ask-mindy/harness/grounding';
import { unsupportedIds, ungroundedVehicles } from '../../../src/lib/ask-mindy/harness/checks';
import { requirementsForV2 } from '../../../src/lib/ask-mindy/harness/requirements';

type Row = { key: string; prompt_id: string; question: string; attachments: string; answer: string;
  calls: { tool: string; result_excerpt: string }[]; judge_invented: string[] };

const [inFile, outFile] = process.argv.slice(2);
const rows: Row[] = readFileSync(inFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const TODAY = new Date('2026-12-11T12:00:00Z'); // run date of the archived answers

function score(flag: (r: Row) => string[]) {
  let tp = 0, fp = 0, fn = 0, tn = 0; const per: Record<string, string[]> = {};
  for (const r of rows) {
    const f = flag(r); per[r.key] = f;
    const pos = f.length > 0, inv = r.judge_invented.length > 0;
    if (pos && inv) tp++; else if (pos) fp++; else if (inv) fn++; else tn++;
  }
  return { tp, fp, fn, tn, recall: tp / (tp + fn), fpr: fp / (fp + tn), per };
}

const t0 = Date.now();
const names = score((r) => {
  const ev = r.calls.map((c) => c.result_excerpt).join('\n');
  const own = `${r.attachments}\n${r.question}\n`;
  const g = `${ev}\n${own}`;
  return [...nameViolations(r.answer, g), ...groundingViolations(r.answer, g), ...unsupportedIds(r.answer, ev, own), ...ungroundedVehicles(r.answer, g)];
});
const all = score((r) => claimViolations(r.question, requirementsForV2(r.question).type, r.answer,
  r.calls.map((c) => ({ ...c, is_error: false })) as never, { attachments: r.attachments, today: TODAY }));
const ms = (Date.now() - t0) / rows.length / 2;
const summary = (s: ReturnType<typeof score>) => ({ tp: s.tp, fp: s.fp, fn: s.fn, tn: s.tn, recall: +s.recall.toFixed(3), fpr: +s.fpr.toFixed(3) });
writeFileSync(outFile, JSON.stringify({ n: rows.length, ms_per_answer: +ms.toFixed(1), names: summary(names), all: summary(all),
  per_answer: Object.fromEntries(rows.map((r) => [r.key, { judge_invented: r.judge_invented, names: names.per[r.key], all: all.per[r.key] }])) }, null, 1));
console.log(JSON.stringify({ n: rows.length, ms_per_answer: ms, names: summary(names), all: summary(all) }));
