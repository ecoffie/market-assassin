/**
 * Reference answers for the benchmark judge, taken from a saved arm's traces (standard chat top-models run,
 * 2026-12-16). The judge grades missed decision-critical facts only against a baseline transcript
 * (tests/fixtures/claude-mcp-baseline/baseline/<id>.json, loadBaseline); none is recorded in the repo, so without one
 * missed_facts is never graded. This turns one arm's run (Fable 5.2, the bar) into those transcripts, in a LOCAL
 * checkout only: they hold tool excerpts and are never committed.
 *
 * Per question: a run whose answer is not empty and whose deterministic gates passed, preferring one that passed the
 * judge too, then the lowest run number. A question with
 * no such run gets no transcript, so its missed_facts stays ungraded (never a pass).
 */
import type { CaseTrace } from '@/lib/evals/case-trace';

export interface BaselineTranscript {
  id: string; prompt_set_version: number; run_date: string; claude_model: string | null; connector: string;
  source: { config: string; run: number }; answer: string;
  tool_calls: Array<{ tool: string; args: unknown; result_excerpt: string }>;
}

export function baselinesFromTraces(traces: CaseTrace[], o: { promptSetVersion: number; config: string }): { baselines: BaselineTranscript[]; missing: string[] } {
  const byId = new Map<string, CaseTrace[]>();
  for (const t of traces) {
    if (!t.case_id.startsWith('bench:') || t.config !== o.config) continue;
    const id = t.case_id.slice('bench:'.length);
    byId.set(id, [...(byId.get(id) ?? []), t]);
  }
  const baselines: BaselineTranscript[] = [];
  const missing: string[] = [];
  for (const [id, runs] of [...byId].sort(([a], [b]) => a.localeCompare(b))) {
    // A run that passed every gate (deterministic and the judge's invented-entity check) comes first; then one that
    // passed the deterministic gates only. Lowest run number breaks ties (Neon nit on #3500).
    const rank = (t: CaseTrace) => (t.verdict.pass === true ? 0 : 1);
    const pick = runs.filter((t) => t.verdict.axes?.deterministic === true && t.answer.trim() !== '').sort((a, b) => rank(a) - rank(b) || a.run - b.run)[0];
    if (!pick) { missing.push(id); continue; }
    baselines.push({
      id, prompt_set_version: o.promptSetVersion, run_date: pick.at.slice(0, 10), claude_model: pick.answer_model,
      connector: `standard chat preview, staging arm ${o.config}`, source: { config: o.config, run: pick.run }, answer: pick.answer,
      tool_calls: pick.tools.map((c) => ({ tool: c.tool, args: c.args, result_excerpt: c.result_excerpt })),
    });
  }
  return { baselines, missing };
}
