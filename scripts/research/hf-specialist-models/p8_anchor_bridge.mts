#!/usr/bin/env npx tsx
/**
 * P8 Anchor Bridge: executes Mindy's REAL TypeScript routing & harness-replay code
 * (`filterToolsForTurn`, `requirementsForV2`, `claimViolations`) for Arm (a) and PM3 Anchor Replay.
 *
 * Usage:
 *   npx tsx scripts/research/hf-specialist-models/p8_anchor_bridge.mts <input.json> <output.json>
 *
 * Input JSON:
 *   {
 *     "catalog": string[],
 *     "routing_cases": Array<{ id: string, ask: string, prior?: string }>,
 *     "replay_traces": Array<{
 *       file: string,
 *       trace_path: string,
 *       override_type?: string,
 *       offered_tools?: string[]
 *     }>
 *   }
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { filterToolsForTurn } from '../../../src/lib/chat/tool-selection';
import { claimViolations } from '../../../src/lib/ask-mindy/harness/index';
import { DATA_DATE, KEYWORD_STYLE, NONE_IN_LIST, ROUNDED, keywordsNarrowedByCaller } from '../../../src/lib/ask-mindy/harness/checks';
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

interface InputDoc {
  catalog: string[];
  routing_cases?: Array<{ id: string; ask: string; prior?: string | null }>;
  replay_traces?: Array<{
    file: string;
    trace_path: string;
    override_type?: string | null;
    offered_tools?: string[] | null;
  }>;
}

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: p8_anchor_bridge.mts <in.json> <out.json>');
  process.exit(2);
}

const doc = JSON.parse(readFileSync(inPath, 'utf8')) as InputDoc;
const defs = doc.catalog.map((name) => ({ function: { name } }));

const routingOut: Record<string, unknown> = {};
for (const c of doc.routing_cases ?? []) {
  const t0 = performance.now();
  const f = filterToolsForTurn(defs, c.ask, c.prior ?? null);
  const req = requirementsForV2(c.ask);
  const ms = performance.now() - t0;
  routingOut[c.id] = {
    intent: f.intent,
    openOnly: f.openOnly,
    marketResearch: f.marketResearch,
    federalMarketProfile: f.federalMarketProfile,
    offered: f.defs.map((d) => String(d.function.name)),
    removed: f.removed,
    harness_type: req.type,
    only_tools: req.type === 'first_value' ? ['find_opportunities'] : null,
    ms,
  };
}

const answerOnly = (v: string) =>
  [NONE_IN_LIST, DATA_DATE, ROUNDED, KEYWORD_STYLE, P2_STYLE, UNCITED].some((p) => v.startsWith(p));

const replayOut: Array<Record<string, unknown>> = [];
for (const item of doc.replay_traces ?? []) {
  const t = JSON.parse(readFileSync(item.trace_path, 'utf8')) as SavedTrace;
  const anchorType = requirementsForV2(t.ask).type;
  const effectiveType = item.override_type ?? anchorType;
  const calls = (t.tools ?? []).map((c) => ({
    tool: c.tool,
    result_excerpt: c.result_excerpt ?? '',
    is_error: c.status !== 'success',
  }));
  const cut = (t.tools ?? []).some((c) => c.truncated);
  const runChecks = (tp: string) => {
    const all = claimViolations(t.ask, tp, t.answer ?? '', calls, { today: new Date(t.at) });
    const violations = cut ? all.filter(answerOnly) : all;
    const loop: string[] = [];
    if (tp === 'keywords' && keywordsNarrowedByCaller(t.ask, calls.filter((c) => c.tool === 'derive_company_keywords' && !c.is_error).map((c) => c.result_excerpt))) {
      loop.push('keyword retry without the caller NAICS');
    }
    if (tp === 'first_value' && calls.some((c) => c.tool !== 'find_opportunities')) {
      loop.push(`first_value offers only find_opportunities (saved called ${[...new Set(calls.map((c) => c.tool))].join(', ')})`);
    }
    return { violations, loop };
  };
  const anchorRes = runChecks(anchorType);
  const candRes = runChecks(effectiveType);

  const calledTools = [...new Set(calls.map((c) => c.tool))];
  const offeredSet = item.offered_tools ? new Set(item.offered_tools) : null;
  const missingTools = offeredSet ? calledTools.filter((name) => !offeredSet.has(name)) : [];

  replayOut.push({
    file: item.file,
    case_id: t.case_id,
    run: t.run,
    saved_pass: t.verdict?.pass ?? null,
    anchor_type: anchorType,
    effective_type: effectiveType,
    anchor_violations: anchorRes.violations,
    candidate_violations: candRes.violations,
    anchor_loop: anchorRes.loop,
    candidate_loop: candRes.loop,
    called_tools: calledTools,
    missing_tools: missingTools,
  });
}

writeFileSync(outPath, JSON.stringify({ routing: routingOut, replay: replayOut }, null, 2));
