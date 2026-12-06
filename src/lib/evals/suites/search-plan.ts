/**
 * Deterministic suite: what the canonical discovery planner understands from a customer's words (the first part of the
 * planned `search` suite, docs/agents/evals-first.md). Pure: buildDiscoveryPlan (src/lib/discovery) under MCP_POLICY
 * with a fixed clock. No DB, no model.
 *
 * Gold cases (evals/cases/search-plan.json) are CLAIMS about meaning, not snapshots: the buyer and region are resolved,
 * the capability words are the required concepts, and filler a host passes through ("I sell", "where's the money",
 * "help me") never becomes a required concept (a required filler word silently drops every record that lacks it).
 * Byte-identical plan snapshots stay in src/lib/discovery/__fixtures__/golden-plans.json; this suite may hold cases
 * that fail today, recorded in the baseline as the gap to close.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDiscoveryPlan, contextFor, type DiscoveryInput, type DiscoveryPlan } from '@/lib/discovery/plan';
import { MCP_POLICY } from '@/lib/discovery/policy';
import type { CaseOutcome, EvalCase, Suite } from '../types';

export interface SearchPlanExpect {
  status?: DiscoveryPlan['status'];
  /** Resolved buyers (as requested / alias key), exact set, case-insensitive. */
  buyers?: string[];
  /** Two-letter states, exact set. */
  states?: string[];
  set_asides?: string[];
  horizon_hint?: 'recompete' | 'forecast' | null;
  /** `-term` exclusions, exact set. */
  exclusions?: string[];
  /** Concept labels that must be ELIGIBLE (they admit a record) in some alternative. */
  required?: string[];
  /** Words that must NOT be eligible concepts in any alternative (rank-only is fine). */
  not_required?: string[];
  /** Number of OR alternatives the matcher builds. */
  alternatives?: number;
}

export interface SearchPlanCase extends EvalCase { input: DiscoveryInput; expect: SearchPlanExpect }

/** A fixed clock: assertions never depend on the date, and the plan stays reproducible. */
const CTX = contextFor(new Date('2025-01-10T00:00:00Z'));

const norm = (xs: readonly string[]) => [...new Set(xs.map((x) => x.trim().toLowerCase()))].sort();
const sameSet = (a: readonly string[], b: readonly string[]) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

export function gradeSearchPlan(c: SearchPlanCase, plan: DiscoveryPlan = buildDiscoveryPlan(c.input, MCP_POLICY, CTX)): CaseOutcome {
  const e = c.expect;
  const axes: Record<string, boolean> = {};
  const failures: string[] = [];
  const check = (axis: string, ok: boolean, why: string) => { axes[axis] = ok; if (!ok) failures.push(`${axis}: ${why}`); };
  const eligible = plan.matcher.alternatives.flatMap((a) => a.eligible.map((k) => k.label.toLowerCase()));
  const show = (xs: readonly string[]) => `[${xs.join(', ')}]`;

  if (e.status !== undefined) check('status', plan.status === e.status, `expected ${e.status}, got ${plan.status}`);
  if (e.buyers) { const got = plan.buyers.map((b) => b.requested); check('buyers', sameSet(got, e.buyers), `expected ${show(e.buyers)}, got ${show(got)}`); }
  if (e.states) check('states', sameSet(plan.states, e.states), `expected ${show(e.states)}, got ${show(plan.states)}`);
  if (e.set_asides) check('set_asides', sameSet(plan.setAsides, e.set_asides), `expected ${show(e.set_asides)}, got ${show(plan.setAsides)}`);
  if (e.horizon_hint !== undefined) check('horizon_hint', plan.intent.horizonHint === e.horizon_hint, `expected ${e.horizon_hint}, got ${plan.intent.horizonHint}`);
  if (e.exclusions) { const got = plan.intent.exclusions.map((x) => x.term); check('exclusions', sameSet(got, e.exclusions), `expected ${show(e.exclusions)}, got ${show(got)}`); }
  if (e.required?.length) {
    const miss = e.required.filter((w) => !eligible.includes(w.toLowerCase()));
    check('required', !miss.length, `not a required concept: ${show(miss)} (eligible ${show(eligible)})`);
  }
  if (e.not_required?.length) {
    const hit = e.not_required.filter((w) => eligible.includes(w.toLowerCase()));
    check('filler', !hit.length, `filler is a required concept: ${show(hit)} (eligible ${show(eligible)})`);
  }
  if (e.alternatives !== undefined) check('alternatives', plan.matcher.alternatives.length === e.alternatives, `expected ${e.alternatives}, got ${plan.matcher.alternatives.length}`);
  return { id: c.id, pass: failures.length === 0, axes, failures, cost_usd: 0 };
}

export function searchPlanSuite(root = process.cwd()): Suite<SearchPlanCase> {
  let cases: SearchPlanCase[] | null = null;
  const all = () => (cases ??= (JSON.parse(readFileSync(join(root, 'evals/cases/search-plan.json'), 'utf8')) as { cases: SearchPlanCase[] }).cases);
  return {
    name: 'search-plan',
    kind: 'deterministic',
    description: 'Canonical discovery planner meaning for customer phrasings: buyer, region, set-aside, required concepts, no filler as a required concept.',
    cases: all,
    runCase: async (c) => gradeSearchPlan(c),
    // No model, no tools: the planner version is the only input beyond the code SHA.
    fingerprintInputs: () => ({ prompts: { discovery_plan_version: String(buildDiscoveryPlan({ query: '' }, MCP_POLICY, CTX).version) }, tools: null, models: [] }),
  };
}
