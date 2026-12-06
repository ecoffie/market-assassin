/**
 * Deterministic suite: Ask Mindy turn routing (intent + tools offered to the planner), the first trajectory step.
 * Pure: runs filterToolsForTurn over a fixed catalog slice. Gold cases: evals/cases/ask-mindy-routing.json.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { filterToolsForTurn } from '@/lib/chat/tool-selection';
import type { CaseOutcome, EvalCase, Suite } from '../types';
import { stableJson } from '../fingerprint';

export interface RoutingCase extends EvalCase {
  ask: string;
  prior?: string;
  expect: {
    intent?: string;
    openOnly?: boolean;
    marketResearch?: boolean;
    federalMarketProfile?: boolean;
    offered?: string[];
    not_offered?: string[];
    removed?: string[];
  };
}

interface Gold { catalog: string[]; cases: RoutingCase[] }

export function loadRoutingGold(root = process.cwd()): Gold {
  return JSON.parse(readFileSync(join(root, 'evals/cases/ask-mindy-routing.json'), 'utf8')) as Gold;
}

export function gradeRouting(c: RoutingCase, catalog: readonly string[]): CaseOutcome {
  const defs = catalog.map((name) => ({ function: { name } }));
  const r = filterToolsForTurn(defs, c.ask, c.prior ?? null);
  const offered = new Set(r.defs.map((d) => String(d.function.name)));
  const failures: string[] = [];
  const e = c.expect;
  if (e.intent !== undefined && r.intent !== e.intent) failures.push(`intent ${r.intent} (expected ${e.intent})`);
  for (const k of ['openOnly', 'marketResearch', 'federalMarketProfile'] as const) {
    if (e[k] !== undefined && r[k] !== e[k]) failures.push(`${k} ${r[k]} (expected ${e[k]})`);
  }
  for (const t of e.offered ?? []) if (!offered.has(t)) failures.push(`${t} not offered (expected offered)`);
  for (const t of e.not_offered ?? []) if (offered.has(t)) failures.push(`${t} offered (expected not offered)`);
  if (e.removed !== undefined && JSON.stringify([...r.removed].sort()) !== JSON.stringify([...e.removed].sort())) failures.push(`removed [${r.removed.join(',')}] (expected [${e.removed.join(',')}])`);
  const intentOk = e.intent === undefined || r.intent === e.intent;
  const toolsOk = !failures.some((f) => /offered/.test(f) || f.startsWith('removed'));
  return { id: c.id, pass: failures.length === 0, failures, axes: { intent: intentOk, tool_offer: toolsOk }, cost_usd: 0 };
}

export function askMindyRoutingSuite(root = process.cwd()): Suite<RoutingCase> {
  let gold: Gold | null = null;
  const g = () => (gold ??= loadRoutingGold(root));
  return {
    name: 'ask-mindy-routing',
    kind: 'deterministic',
    description: 'Ask Mindy turn routing: intent class and tools offered to the planner (filterToolsForTurn).',
    cases: () => g().cases,
    runCase: async (c) => gradeRouting(c, g().catalog),
    // Prompt = the turn text (+ the prior turn); tools = the catalog slice offered; pipeline = the router itself.
    fingerprint: () => ({
      prompts: Object.fromEntries(g().cases.map((c) => [c.id, stableJson({ ask: c.ask, prior: c.prior ?? null })])),
      tools: g().catalog,
      pipelineFiles: ['src/lib/chat/tool-selection.ts'],
    }),
  };
}
