#!/usr/bin/env npx tsx
/**
 * P10 Anchor Replay Bridge: replays saved Haiku + harness traces through Mindy's REAL TypeScript
 * `claimViolations` + `requirementsForV2` (`scripts/eval/harness-replay.mts`) with P10's re-ranked
 * (and optionally pruned) tool `result_excerpt` payloads swapped in ($0, 0 new paid calls).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { claimViolations } from '../../../src/lib/ask-mindy/harness/index';
import { DATA_DATE, KEYWORD_STYLE, NONE_IN_LIST, ROUNDED } from '../../../src/lib/ask-mindy/harness/checks';
import { P2_STYLE, UNCITED, requirementsForV2 } from '../../../src/lib/ask-mindy/harness/requirements';

interface SavedTrace {
  case_id: string;
  run: number;
  at: string;
  ask: string;
  answer: string;
  tools: Array<{ tool: string; status: string; result_excerpt?: string; truncated?: boolean }>;
  verdict?: { pass?: boolean; failures?: string[] };
}

interface ReplayItem {
  file: string;
  trace_path: string;
  /** Map from tool index (string) -> replaced result_excerpt JSON string */
  replaced_excerpts: Record<string, string>;
}

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: p10_anchor_bridge.mts <in.json> <out.json>');
  process.exit(2);
}

const items = JSON.parse(readFileSync(inPath, 'utf8')) as ReplayItem[];
const answerOnly = (v: string) =>
  [NONE_IN_LIST, DATA_DATE, ROUNDED, KEYWORD_STYLE, P2_STYLE, UNCITED].some((p) => v.startsWith(p));

const out: Array<Record<string, unknown>> = [];
for (const item of items) {
  const t = JSON.parse(readFileSync(item.trace_path, 'utf8')) as SavedTrace;
  const htype = requirementsForV2(t.ask).type;
  const cut = (t.tools ?? []).some((c) => c.truncated);

  const origCalls = (t.tools ?? []).map((c) => ({
    tool: c.tool,
    result_excerpt: c.result_excerpt ?? '',
    is_error: c.status !== 'success',
  }));
  const modCalls = (t.tools ?? []).map((c, idx) => ({
    tool: c.tool,
    result_excerpt: item.replaced_excerpts[String(idx)] ?? c.result_excerpt ?? '',
    is_error: c.status !== 'success',
  }));

  const origAll = claimViolations(t.ask, htype, t.answer ?? '', origCalls, { today: new Date(t.at) });
  const modAll = claimViolations(t.ask, htype, t.answer ?? '', modCalls, { today: new Date(t.at) });
  const origV = cut ? origAll.filter(answerOnly) : origAll;
  const modV = cut ? modAll.filter(answerOnly) : modAll;
  const newViolations = modV.filter((v) => !origV.includes(v));

  out.push({
    file: item.file,
    case_id: t.case_id,
    run: t.run,
    anchor_violations: origV,
    candidate_violations: modV,
    new_violations: newViolations,
  });
}

writeFileSync(outPath, JSON.stringify(out, null, 2));
