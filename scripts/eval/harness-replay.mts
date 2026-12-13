/**
 * Offline replay of saved Ask Mindy traces through the CURRENT harness code (no model calls, no network, no cost).
 *
 *   npx tsx scripts/eval/harness-replay.mts <traces-dir> [--only <substring>] [--json]
 *
 * <traces-dir> is a runner trace folder (<out>/traces/<config>/), one <case>.runN.json per answer, as written by
 * `npm run eval -- --suite ask-mindy`. For each saved answer it prints:
 *   - the question type the harness routes it to now (requirementsForV2),
 *   - the verdict the runner saved, and
 *   - every claim-check violation the current harness raises on that FINAL answer (claimViolations).
 * A failed run whose cause now raises a violation would get the claim-fix rewrite; a passed run that now raises one
 * would get an extra rewrite (watch these: each is a regression risk). Method: docs/agents/harness-improvement-loop.md.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimViolations } from '../../src/lib/ask-mindy/harness/index';
import { DATA_DATE, KEYWORD_STYLE, NONE_IN_LIST, ROUNDED, keywordsNarrowedByCaller } from '../../src/lib/ask-mindy/harness/checks';
import { P2_STYLE, UNCITED, requirementsForV2 } from '../../src/lib/ask-mindy/harness/requirements';

interface SavedTrace {
  case_id: string; run: number; at: string; ask: string; answer: string;
  tools: Array<{ tool: string; status: string; result_excerpt?: string; truncated?: boolean }>;
  verdict?: { pass?: boolean; failures?: string[] };
}

export interface ReplayRow { file: string; case_id: string; run: number; type: string; saved_pass: boolean | null; saved_failures: string[]; violations: string[]; unverifiable: string[]; loop: string[] }

export function replayTrace(t: SavedTrace, file = ''): ReplayRow {
  const type = requirementsForV2(t.ask).type;
  const calls = t.tools.map((c) => ({ tool: c.tool, result_excerpt: c.result_excerpt ?? '', is_error: c.status !== 'success' }));
  const all = claimViolations(t.ask, type, t.answer ?? '', calls, { today: new Date(t.at) });
  // A saved result cut at the trace limit is not the full result the live harness checked: a violation that says
  // something is missing from the evidence cannot be proven from it (Codex review of #3411). Only checks that read the
  // answer alone stay definitive.
  const cut = t.tools.some((c) => c.truncated);
  const answerOnly = (v: string) => [NONE_IN_LIST, DATA_DATE, ROUNDED, KEYWORD_STYLE, P2_STYLE, UNCITED].some((p) => v.startsWith(p));
  const violations = cut ? all.filter(answerOnly) : all;
  const unverifiable = cut ? all.filter((v) => !answerOnly(v)) : [];
  // In-loop steps the current harness would add before the answer (they change the tool calls, so only flagged here).
  const loop: string[] = [];
  if (type === 'keywords' && keywordsNarrowedByCaller(t.ask, calls.filter((c) => c.tool === 'derive_company_keywords' && !c.is_error).map((c) => c.result_excerpt))) loop.push('keyword retry without the caller NAICS');
  if (type === 'first_value' && calls.some((c) => c.tool !== 'find_opportunities')) loop.push(`first value now offers only find_opportunities (saved run called ${[...new Set(calls.map((c) => c.tool))].join(', ')})`);
  return { loop, file, case_id: t.case_id, run: t.run, type, saved_pass: t.verdict?.pass ?? null, saved_failures: t.verdict?.failures ?? [], violations, unverifiable };
}

function main(argv: string[]): number {
  const dir = argv[0];
  if (!dir) { console.error('usage: harness-replay.mts <traces-dir> [--only <substring>] [--json]'); return 2; }
  const oi = argv.indexOf('--only');
  const only = oi >= 0 ? argv[oi + 1] : '';
  const rows: ReplayRow[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    if (only && !f.includes(only)) continue;
    rows.push(replayTrace(JSON.parse(readFileSync(join(dir, f), 'utf8')) as SavedTrace, f));
  }
  if (argv.includes('--json')) { console.log(JSON.stringify(rows, null, 2)); return 0; }
  for (const r of rows) {
    const acted = r.violations.length + r.loop.length;
    // A null verdict is an ungraded run (timeout, missing model identity, grading skipped or failed): not a pass.
    const mark = r.saved_pass === false ? (acted ? 'FAIL→flagged' : 'FAIL→MISSED ')
      : r.saved_pass === true ? (acted ? 'pass→flagged' : 'pass        ')
      : (acted ? 'ungraded→flg' : 'ungraded    ');
    console.log(`${mark}  ${r.file.padEnd(52)} ${r.type.padEnd(22)} ${r.violations.length}`);
    if (r.saved_pass === false) for (const f of r.saved_failures) console.log(`      saved: ${f.slice(0, 150)}`);
    for (const v of r.violations) console.log(`      now:   ${v.slice(0, 200)}`);
    for (const v of r.unverifiable) console.log(`      cut:   ${v.slice(0, 200)} (evidence cut in the trace; not counted)`);
    for (const v of r.loop) console.log(`      loop:  ${v}`);
  }
  const acted = (xs: ReplayRow[]) => xs.filter((r) => r.violations.length + r.loop.length).length;
  const failed = rows.filter((r) => r.saved_pass === false), passed = rows.filter((r) => r.saved_pass === true);
  const ungraded = rows.filter((r) => r.saved_pass !== true && r.saved_pass !== false);
  console.log(`\nfailed runs flagged ${acted(failed)}/${failed.length}; passed runs flagged ${acted(passed)}/${passed.length}${ungraded.length ? `; ungraded runs (not counted) ${ungraded.length}` : ''}`);
  const cut = rows.filter((r) => r.unverifiable.length).length;
  if (cut) console.log(`runs with evidence cut in the trace (evidence checks not counted): ${cut}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
