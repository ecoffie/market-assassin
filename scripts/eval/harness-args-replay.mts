#!/usr/bin/env npx tsx
/**
 * Offline, $0: replays saved Haiku + harness traces through dropUntypedCodes (src/lib/ask-mindy/harness/args.ts) and
 * reports which tool calls would lose a NAICS/PSC code, and whether those calls came back empty in the saved run.
 * Evidence grows the way the route builds it: the question first, then each successful tool result from an EARLIER
 * round. Calls in one round run in parallel (route.ts Promise.all), so a sibling's result never authorizes a code.
 * A trace whose calls carry no `round` cannot show those boundaries: it is replayed both ways (results visible to
 * the next call, and visible to no later call) and the report gives the range. (History, profile and attached files
 * are not in saved traces, so this over-counts drops on follow-ups.)
 *
 *   npx tsx scripts/eval/harness-args-replay.mts <trace-dir> [<trace-dir> ...] [--exclude-cases=B1,B3,B5,B7] [--json]
 *   Trace dirs are walked recursively. --exclude-cases drops cases whose codes may come from an attached file
 *   the replay can't see (e.g. capability statements), matching B1 or any suite prefix like bench:B1.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { customerTypedCodes, dropUntypedCodes } from '../../src/lib/ask-mindy/harness/args';
import { interpretCapabilityNaics } from '../../src/lib/market/capability-naics';

interface SavedTrace {
  case_id: string;
  run: number;
  ask: string;
  tools: Array<{ tool: string; status: string; args?: unknown; result_excerpt?: string; round?: number; truncated?: boolean; result_chars?: number }>;
  verdict?: { pass?: boolean };
}

/** uncertain: an earlier result the call could see was truncated in the trace, so the full result may have held the code. */
/** call = the call's index in the trace, so the low and high replays of one call line up. */
export interface ArgsReplayRow { file: string; call: number; case_id: string; pass: boolean | null; tool: string; dropped: string[]; empty_result: boolean; uncertain: boolean }

const EMPTY = /"(total|count|total_count|returned|results_count)"\s*:\s*0\b|"(results|records|awards|items|rows)"\s*:\s*\[\s*\]|no (results|records|awards) (found|matched)/i;

const cut = (c: SavedTrace['tools'][number]): boolean =>
  !!c.truncated || (typeof c.result_chars === 'number' && c.result_chars > (c.result_excerpt ?? '').length);

type Boundary = 'rounds' | 'sequential' | 'none';

function replayWith(file: string, t: SavedTrace, boundary: Boundary): { withArgs: number; rows: ArgsReplayRow[] } {
  // Same typed-code extraction as the route.
  const fromAsk = customerTypedCodes(t.ask);
  const typed = { naics: [...interpretCapabilityNaics(t.ask).typedCodes, ...fromAsk.naics], psc: fromAsk.psc };
  const evidence: string[] = [t.ask];
  let pending: string[] = [];
  let pendingCut = false, seenCut = false;
  let round: number | undefined;
  const rows: ArgsReplayRow[] = [];
  let withArgs = 0;
  for (const [call, c] of t.tools.entries()) {
    if (boundary === 'rounds' && c.round !== round) { evidence.push(...pending); pending = []; seenCut ||= pendingCut; pendingCut = false; round = c.round; }
    const args = typeof c.args === 'string' ? (() => { try { return JSON.parse(c.args as string); } catch { return null; } })() : c.args;
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      withArgs++;
      const { dropped } = dropUntypedCodes(args as Record<string, unknown>, typed, evidence.join('\n'));
      if (dropped.length) rows.push({ file, call, case_id: t.case_id, pass: t.verdict?.pass ?? null, tool: c.tool, dropped, empty_result: EMPTY.test(c.result_excerpt ?? ''), uncertain: seenCut });
    }
    if (c.status === 'success' && c.result_excerpt) {
      if (boundary === 'sequential') { evidence.push(c.result_excerpt); seenCut ||= cut(c); }
      else if (boundary === 'rounds') { pending.push(c.result_excerpt); pendingCut ||= cut(c); }
    }
  }
  return { withArgs, rows };
}

/**
 * rows = drops with round boundaries respected when the trace records them; without rounds, the lower bound
 * (every earlier result visible). rowsUpper = drops if no earlier result was visible (only set without rounds).
 */
export function replayTrace(file: string, t: SavedTrace): { calls: number; withArgs: number; rows: ArgsReplayRow[]; rowsUpper: ArgsReplayRow[]; hasRounds: boolean } {
  const hasRounds = t.tools.length > 0 && t.tools.every((c) => typeof c.round === 'number');
  const main = replayWith(file, t, hasRounds ? 'rounds' : 'sequential');
  const upper = hasRounds ? main.rows : replayWith(file, t, 'none').rows;
  return { calls: t.tools.length, withArgs: main.withArgs, rows: main.rows, rowsUpper: upper, hasRounds };
}

/** Every *.json under dir, any depth (runs keep traces in <run>/<suite>/traces/<arm>/). */
export function listTraceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listTraceFiles(p));
    else if (name.endsWith('.json')) out.push(p);
  }
  return out;
}

/** True when caseId names one of the excluded ids, bare or with a suite prefix (B1 matches bench:B1). */
export function caseExcluded(caseId: string | undefined, excluded: string[]): boolean {
  if (!caseId || !excluded.length) return false;
  return excluded.some((x) => caseId === x || caseId.endsWith(`:${x}`));
}

function main(argv: string[]): number {
  const dirs = argv.filter((a) => !a.startsWith('--'));
  const excl = argv.find((a) => a.startsWith('--exclude-cases='));
  const excluded = excl ? excl.slice('--exclude-cases='.length).split(',').map((x) => x.trim()).filter(Boolean) : [];
  if (!dirs.length) { console.error('usage: harness-args-replay.mts <trace-dir> [...] [--exclude-cases=B1,B3] [--json]'); return 2; }
  let calls = 0, withArgs = 0, traces = 0, noRounds = 0, skipped = 0;
  const rows: ArgsReplayRow[] = [];
  const rowsUpper: ArgsReplayRow[] = [];
  for (const dir of dirs) {
    for (const f of listTraceFiles(dir)) {
      let t: SavedTrace;
      try { t = JSON.parse(readFileSync(f, 'utf8')) as SavedTrace; } catch { continue; }
      if (!Array.isArray(t.tools) || typeof t.ask !== 'string') continue;
      if (caseExcluded(t.case_id, excluded)) { skipped++; continue; }
      traces++;
      const r = replayTrace(f, t);
      calls += r.calls; withArgs += r.withArgs; rows.push(...r.rows); rowsUpper.push(...r.rowsUpper);
      if (!r.hasRounds && r.calls > 1) noRounds++;
    }
  }
  if (skipped) console.log(`skipped ${skipped} traces of excluded cases (${excluded.join(', ')})`);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ traces, skipped_excluded: skipped, calls, calls_with_args: withArgs, traces_without_rounds: noRounds, changed: rows, changed_if_no_earlier_results: rowsUpper }, null, 2));
    return 0;
  }
  const uncertain = rows.filter((r) => r.uncertain).length;
  const empty = rows.filter((r) => r.empty_result).length;
  const emptyUpper = rowsUpper.filter((r) => r.empty_result).length;
  const range = (a: number, b: number) => (a === b ? `${a}` : `${a}-${b}`);
  console.log(`traces ${traces} · tool calls ${calls} (args saved on ${withArgs}) · calls that would lose a code ${range(rows.length, rowsUpper.length)} · of those, empty in the saved run ${range(empty, emptyUpper)}`);
  if (uncertain) console.log(`${uncertain} of the low count follow a truncated earlier result: the full result may have held the code, so those are uncertain, not confirmed.`);
  if (noRounds) console.log(`${noRounds} multi-call traces have no round numbers: parallel calls can't be told apart, so counts are a range (low = every earlier result visible, high = none).`);
  for (const r of rowsUpper) {
    const sure = rows.some((x) => x.file === r.file && x.call === r.call);
    console.log(`${r.pass === null ? '?' : r.pass ? 'PASS' : 'FAIL'}  ${r.case_id}  ${r.tool}  ${r.dropped.join(' ')}${r.empty_result ? '  (empty)' : ''}${sure ? '' : '  (only if run in parallel)'}${r.uncertain ? '  (uncertain: earlier result truncated)' : ''}`);
  }
  if (withArgs === 0) console.log('No saved args in these traces: nothing to replay.');
  return 0;
}

if (process.argv[1]?.endsWith('harness-args-replay.mts')) process.exit(main(process.argv.slice(2)));
