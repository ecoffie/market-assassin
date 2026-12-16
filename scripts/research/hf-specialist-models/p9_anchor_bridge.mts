#!/usr/bin/env npx tsx
/**
 * P9 Anchor Bridge: executes Mindy's REAL TypeScript `buildDiscoveryPlan`, `gradeSearchPlan`,
 * `compileIntent`, and `harness-replay` (`claimViolations`, `keywordsNarrowedByCaller`)
 * for Arm (a) baseline and PM1/PM3 verification ($0, offline).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildDiscoveryPlan, contextFor } from '../../../src/lib/discovery/plan';
import { MCP_POLICY } from '../../../src/lib/discovery/policy';
import { gradeSearchPlan, type SearchPlanCase } from '../../../src/lib/evals/suites/search-plan';
import { compileIntent } from '../../../src/lib/chat/intent-compiler';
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

interface BridgeIn {
  search_plan_cases?: SearchPlanCase[];
  extract_cases?: Array<{ id: string; ask: string; prior?: string | null }>;
  replay_traces?: Array<{ file: string; trace_path: string; p9_naics?: string[] }>;
}

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('usage: p9_anchor_bridge.mts <in.json> <out.json>');
  process.exit(2);
}

const doc = JSON.parse(readFileSync(inPath, 'utf8')) as BridgeIn;
const CTX = contextFor(new Date('2025-01-10T00:00:00Z'));

// 1. Run real gradeSearchPlan on evals/cases/search-plan.json
const spOut: Array<Record<string, unknown>> = [];
for (const c of doc.search_plan_cases ?? []) {
  const t0 = performance.now();
  const plan = buildDiscoveryPlan(c.input, MCP_POLICY, CTX);
  const res = gradeSearchPlan(c, plan);
  const ms = performance.now() - t0;
  spOut.push({
    id: c.id,
    held_out: Boolean(c.held_out),
    pass: res.pass,
    failures: res.failures,
    ms,
  });
}

// 2. Run real compileIntent + buildDiscoveryPlan on all extract_cases
const extOut: Record<string, unknown> = {};
for (const c of doc.extract_cases ?? []) {
  const t0 = performance.now();
  const intent = compileIntent(c.ask, new Date('2026-12-15T00:00:00Z'));
  const plan = buildDiscoveryPlan({ query: c.ask }, MCP_POLICY, CTX);
  const ms = performance.now() - t0;
  const eligible = [...new Set(plan.matcher.alternatives.flatMap((a) => a.eligible.map((k) => k.label.toLowerCase())))];
  extOut[c.id] = {
    buyers: plan.buyers.map((b) => b.requested),
    agencyPhrases: intent.agencyPhrases,
    officePhrases: intent.officePhrases,
    states: [...new Set([...plan.states, ...intent.explicitStates])],
    impliedStates: intent.impliedStates,
    setAsides: plan.setAsides,
    windowMonths: intent.windowMonths,
    sinceDate: intent.sinceDate,
    capabilityCodes: intent.capabilityCodes,
    eligibleQueryTerms: eligible,
    horizonHint: plan.intent.horizonHint,
    ms,
  };
}

// 3. Replay saved Haiku + harness traces through real claimViolations + keywordsNarrowedByCaller
const answerOnly = (v: string) =>
  [NONE_IN_LIST, DATA_DATE, ROUNDED, KEYWORD_STYLE, P2_STYLE, UNCITED].some((p) => v.startsWith(p));
const repOut: Array<Record<string, unknown>> = [];
for (const item of doc.replay_traces ?? []) {
  const t = JSON.parse(readFileSync(item.trace_path, 'utf8')) as SavedTrace;
  const htype = requirementsForV2(t.ask).type;
  const calls = (t.tools ?? []).map((c) => ({
    tool: c.tool,
    result_excerpt: c.result_excerpt ?? '',
    is_error: c.status !== 'success',
  }));
  const cut = (t.tools ?? []).some((c) => c.truncated);
  const all = claimViolations(t.ask, htype, t.answer ?? '', calls, { today: new Date(t.at) });
  const violations = cut ? all.filter(answerOnly) : all;
  const anchorNarrowed = htype === 'keywords' && keywordsNarrowedByCaller(
    t.ask,
    calls.filter((c) => c.tool === 'derive_company_keywords' && !c.is_error).map((c) => c.result_excerpt),
  );
  // Check whether P9 would ever trigger keywordsNarrowedByCaller (only if P9 invented an untyped NAICS)
  const p9Untyped = (item.p9_naics ?? []).filter((code) => !t.ask.includes(code));
  repOut.push({
    file: item.file,
    case_id: t.case_id,
    anchor_violations_n: violations.length,
    anchor_keywords_narrowed: anchorNarrowed,
    p9_untyped_naics: p9Untyped,
    regression: p9Untyped.length > 0,
  });
}

writeFileSync(outPath, JSON.stringify({ search_plan: spOut, extract: extOut, replay: repOut }, null, 2));
