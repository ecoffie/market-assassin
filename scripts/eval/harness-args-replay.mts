#!/usr/bin/env npx tsx
/**
 * Offline, $0: replays saved Haiku + harness traces through dropUntypedCodes (src/lib/ask-mindy/harness/args.ts) and
 * reports which tool calls would lose a NAICS/PSC code, and whether those calls came back empty in the saved run.
 * Evidence grows the way the route builds it: the question first, then each earlier successful tool result.
 * (History, profile and attached files are not in saved traces, so this over-counts drops on follow-ups.)
 *
 *   npx tsx scripts/eval/harness-args-replay.mts <trace-dir> [<trace-dir> ...] [--json]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { customerTypedCodes, dropUntypedCodes } from '../../src/lib/ask-mindy/harness/args';
import { interpretCapabilityNaics } from '../../src/lib/market/capability-naics';

interface SavedTrace {
  case_id: string;
  run: number;
  ask: string;
  tools: Array<{ tool: string; status: string; args?: unknown; result_excerpt?: string }>;
  verdict?: { pass?: boolean };
}

export interface ArgsReplayRow { file: string; case_id: string; pass: boolean | null; tool: string; dropped: string[]; empty_result: boolean }

const EMPTY = /"(total|count|total_count|returned|results_count)"\s*:\s*0\b|"(results|records|awards|items|rows)"\s*:\s*\[\s*\]|no (results|records|awards) (found|matched)/i;

export function replayTrace(file: string, t: SavedTrace): { calls: number; withArgs: number; rows: ArgsReplayRow[] } {
  // Same typed-code extraction as the route.
  const fromAsk = customerTypedCodes(t.ask);
  const typed = { naics: [...interpretCapabilityNaics(t.ask).typedCodes, ...fromAsk.naics], psc: fromAsk.psc };
  const evidence: string[] = [t.ask];
  const rows: ArgsReplayRow[] = [];
  let withArgs = 0;
  for (const c of t.tools) {
    const args = typeof c.args === 'string' ? (() => { try { return JSON.parse(c.args as string); } catch { return null; } })() : c.args;
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      withArgs++;
      const { dropped } = dropUntypedCodes(args as Record<string, unknown>, typed, evidence.join('\n'));
      if (dropped.length) rows.push({ file, case_id: t.case_id, pass: t.verdict?.pass ?? null, tool: c.tool, dropped, empty_result: EMPTY.test(c.result_excerpt ?? '') });
    }
    if (c.status === 'success' && c.result_excerpt) evidence.push(c.result_excerpt);
  }
  return { calls: t.tools.length, withArgs, rows };
}

function main(argv: string[]): number {
  const dirs = argv.filter((a) => !a.startsWith('--'));
  if (!dirs.length) { console.error('usage: harness-args-replay.mts <trace-dir> [...] [--json]'); return 2; }
  let calls = 0, withArgs = 0, traces = 0;
  const rows: ArgsReplayRow[] = [];
  for (const dir of dirs) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      let t: SavedTrace;
      try { t = JSON.parse(readFileSync(join(dir, f), 'utf8')) as SavedTrace; } catch { continue; }
      if (!Array.isArray(t.tools) || typeof t.ask !== 'string') continue;
      traces++;
      const r = replayTrace(join(dir, f), t);
      calls += r.calls; withArgs += r.withArgs; rows.push(...r.rows);
    }
  }
  if (argv.includes('--json')) { console.log(JSON.stringify({ traces, calls, calls_with_args: withArgs, changed: rows }, null, 2)); return 0; }
  const empty = rows.filter((r) => r.empty_result).length;
  console.log(`traces ${traces} · tool calls ${calls} (args saved on ${withArgs}) · calls that would lose a code ${rows.length} · of those, empty in the saved run ${empty}`);
  for (const r of rows) console.log(`${r.pass === null ? '?' : r.pass ? 'PASS' : 'FAIL'}  ${r.case_id}  ${r.tool}  ${r.dropped.join(' ')}${r.empty_result ? '  (empty)' : ''}`);
  if (withArgs === 0) console.log('No saved args in these traces: nothing to replay.');
  return 0;
}

if (process.argv[1]?.endsWith('harness-args-replay.mts')) process.exit(main(process.argv.slice(2)));
