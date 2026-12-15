/**
 * Longest output per answering model and step (planner / answer), from the chat route's preview `trace_usage` events.
 * Pure: no network, no model calls.
 *
 * Why: model-table.params.unit.test.ts (#3331) refuses a new slot default until model-output-ceilings.json records the
 * new model's MEASURED longest output at or under the ceiling the job sends, with evidence. The Ask Mindy eval runs
 * Eric already does on a preview (`npm run eval -- --suite ask-mindy --configs current,terra-low …`) print that number,
 * so no extra paid run is needed:
 *
 *   longest output planner gpt-6.1-terra: 812 tokens over 40 turns; ceiling 1024
 *
 * Rules:
 *  - Unknown is never 0: a turn of that model whose step reported no usage (or a planner without per-call `calls`, from
 *    a preview older than src/lib/chat/output-call-trace.ts) makes that model's longest unknown. A turn with no
 *    trace_usage at all cannot be attributed to a model, so it makes EVERY longest unknown.
 *  - A research turn's `answer.usage` is the SUM of its model requests: its longest comes from `answer.requests` (one
 *    observation per request), and without that list it is unknown, never the sum.
 *  - The ceiling is the one the route SENT on each call (`max_tokens` in the trace), never assumed. Calls with
 *    different ceilings (planner 1024, 4096 with create_document, 8192 for FMP) are reported per ceiling.
 *  - A call that stopped at its ceiling (finish_reason 'length', Anthropic stop_reason 'max_tokens') is flagged with
 *    its case id: its true output length is unknown (only that it reached the ceiling).
 */
import { normalizeUsage } from '@/lib/llm/usage-normalize';

export type OutputStep = 'planner' | 'answer';

export interface TracedTurn {
  /** Case id (e.g. r10:R1), used to name the turns that hit a ceiling. */
  id: string;
  /** The turn's trace_usage events (the last one is the turn's final report, as in turnUsage). */
  events: ReadonlyArray<Record<string, unknown>>;
}

export interface LongestOutputRow {
  step: OutputStep;
  model: string;
  /** Longest completion_tokens of one call. null = unknown (a turn without usage, or an untraced turn in the run). */
  longest_tokens: number | null;
  /** Longest over the MEASURED calls only (null = none measured). Not the evidence when longest_tokens is unknown. */
  longest_measured_tokens: number | null;
  /** Turns in which this model ran this step. */
  turns: number;
  /** Turns of this model whose step output was not measured. */
  unmeasured_turns: number;
  /** Planner turns traced without per-call output (preview predates output-call-trace). Counted in unmeasured_turns. */
  calls_not_traced_turns: number;
  /** The one ceiling every call sent; null when calls sent different ceilings or a call's ceiling is not in the trace. */
  ceiling_tokens: number | null;
  /** Each distinct ceiling sent, with the longest output at it (null = unknown at that ceiling). */
  by_ceiling: Array<{ ceiling_tokens: number; longest_tokens: number | null; calls: number }>;
  /** Calls whose ceiling is not in the trace. */
  ceiling_unknown_calls: number;
  /** Turns answered by a fallback model (answer step only). */
  fallback_turns: number;
  /** Calls that stopped at their ceiling. */
  ceiling_hits: Array<{ id: string; ceiling_tokens: number | null }>;
}

export interface LongestOutputReport {
  rows: LongestOutputRow[];
  /** Turns with no trace_usage event: their model is unknown, so every row's longest is unknown. */
  untraced_turns: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isHit = (fr: unknown) => fr === 'length' || fr === 'max_tokens';

/**
 * research-mode.ts RESEARCH_ENGINE_NOTICE (kept as a literal so this module stays pure; a test pins them equal). A
 * research turn's `answer.usage` sums every model request of the turn.
 */
export const RESEARCH_ENGINE_NOTICE = 'engine:research_mode';

/** Same rule as turnUsage: no usage, or usage with no tokens at all, is unmeasured (null), never 0. */
function measuredOutput(usage: unknown): number | null {
  const u = normalizeUsage(usage);
  return u && (u.prompt_tokens || 0) + (u.completion_tokens || 0) > 0 ? (u.completion_tokens || 0) : null;
}

interface Obs { turn: number; id: string; tokens: number | null; ceiling: number | null; hit: boolean; untracedCalls: boolean }

export function longestOutputs(turns: readonly TracedTurn[]): LongestOutputReport {
  const groups = new Map<string, { step: OutputStep; model: string; obs: Obs[]; fallbackTurns: Set<number> }>();
  const add = (step: OutputStep, model: string, o: Obs, fallback = false) => {
    const k = `${step}\u0000${model}`;
    const g = groups.get(k) ?? { step, model, obs: [], fallbackTurns: new Set<number>() };
    g.obs.push(o);
    if (fallback) g.fallbackTurns.add(o.turn);
    groups.set(k, g);
  };
  let untraced = 0;
  turns.forEach((t, turn) => {
    const e = t.events.length ? t.events[t.events.length - 1] : null;
    if (!e) { untraced++; return; }
    const planner = e.planner as Record<string, unknown> | null | undefined;
    const plannerModel = planner && typeof planner === 'object' && typeof planner.model === 'string' && planner.model ? planner.model : null;
    // A planner with model null still lists its calls when no attempt succeeded (a cut-off call is a ceiling hit).
    if (planner && typeof planner === 'object' && (plannerModel || Array.isArray(planner.calls))) {
      if (Array.isArray(planner.calls)) {
        for (const c of planner.calls as Array<Record<string, unknown>>) {
          const model = typeof c?.model === 'string' && c.model ? c.model : plannerModel;
          if (!model) continue;
          add('planner', model, { turn, id: t.id, tokens: num(c?.completion_tokens), ceiling: num(c?.max_tokens), hit: isHit(c?.finish_reason), untracedCalls: false });
        }
      } else if (plannerModel) {
        add('planner', plannerModel, { turn, id: t.id, tokens: null, ceiling: null, hit: false, untracedCalls: true });
      }
    }
    const answer = e.answer as Record<string, unknown> | null | undefined;
    if (answer && typeof answer === 'object' && typeof answer.model === 'string' && answer.model) {
      const fallback = answer.fallback === true;
      if (Array.isArray(answer.requests) && answer.requests.length) {
        // One observation per model request (a research turn's loop steps and rewrites): its own output, never the sum.
        for (const r of answer.requests as unknown[]) add('answer', answer.model, { turn, id: t.id, tokens: measuredOutput(r), ceiling: null, hit: false, untracedCalls: false }, fallback);
      } else if (Array.isArray(e.notices) && (e.notices as unknown[]).includes(RESEARCH_ENGINE_NOTICE)) {
        // A research turn without a complete per-request list: `usage` is the SUM of several requests, so no single
        // request's output is known (Codex on #3409). Unknown, never the sum.
        add('answer', answer.model, { turn, id: t.id, tokens: null, ceiling: null, hit: isHit(answer.finish_reason), untracedCalls: false }, fallback);
      } else {
        add('answer', answer.model, { turn, id: t.id, tokens: measuredOutput(answer.usage), ceiling: num(answer.max_tokens), hit: isHit(answer.finish_reason), untracedCalls: false }, fallback);
      }
    }
  });

  const longest = (obs: Obs[]): number | null => (untraced || obs.some((o) => o.tokens === null) ? null : Math.max(...obs.map((o) => o.tokens as number)));
  const measured = (obs: Obs[]): number | null => { const v = obs.map((o) => o.tokens).filter((x): x is number => x !== null); return v.length ? Math.max(...v) : null; };
  const rows = [...groups.values()].map((g): LongestOutputRow => {
    const ceilings = [...new Set(g.obs.map((o) => o.ceiling).filter((c): c is number => c !== null))].sort((a, b) => a - b);
    const ceilingUnknown = g.obs.filter((o) => o.ceiling === null).length;
    return {
      step: g.step, model: g.model,
      longest_tokens: longest(g.obs),
      longest_measured_tokens: measured(g.obs),
      turns: new Set(g.obs.map((o) => o.turn)).size,
      unmeasured_turns: new Set(g.obs.filter((o) => o.tokens === null).map((o) => o.turn)).size,
      calls_not_traced_turns: new Set(g.obs.filter((o) => o.untracedCalls).map((o) => o.turn)).size,
      ceiling_tokens: ceilings.length === 1 && !ceilingUnknown ? ceilings[0] : null,
      by_ceiling: ceilings.map((c) => { const at = g.obs.filter((o) => o.ceiling === c); return { ceiling_tokens: c, longest_tokens: longest(at), calls: at.length }; }),
      ceiling_unknown_calls: ceilingUnknown,
      fallback_turns: g.fallbackTurns.size,
      ceiling_hits: g.obs.filter((o) => o.hit).map((o) => ({ id: o.id, ceiling_tokens: o.ceiling })),
    };
  }).sort((a, b) => (a.step === b.step ? a.model.localeCompare(b.model) : a.step === 'planner' ? -1 : 1));
  return { rows, untraced_turns: untraced };
}

const tok = (n: number | null) => (n === null ? 'unknown' : `${n} tokens`);

/** One printed line per row: `longest output <step> <model>: N tokens over K turns; ceiling C`, then any caveats. */
export function longestOutputLines(r: LongestOutputReport): string[] {
  const lines = r.rows.map((row) => {
    const ceiling = row.ceiling_tokens !== null ? `${row.ceiling_tokens}`
      : !row.by_ceiling.length ? 'unknown'
      : `${row.by_ceiling.map((b) => b.ceiling_tokens).join('/')}${row.ceiling_unknown_calls ? '/unknown' : ''} (${row.by_ceiling.map((b) => `longest ${b.longest_tokens ?? 'unknown'} at ${b.ceiling_tokens}`).join(', ')})`;
    const notes: string[] = [];
    if (row.longest_tokens === null && row.longest_measured_tokens !== null) notes.push(`longest measured ${row.longest_measured_tokens} (not complete)`);
    if (row.unmeasured_turns) notes.push(`${row.unmeasured_turns} turn(s) without usage${row.calls_not_traced_turns ? ` (${row.calls_not_traced_turns} planner without per-call trace: preview predates it)` : ''}`);
    if (row.fallback_turns) notes.push(`${row.fallback_turns} answered as fallback`);
    if (row.ceiling_hits.length) notes.push(`${row.ceiling_hits.length} stopped at the ceiling: ${row.ceiling_hits.map((h) => h.id).join(', ')}`);
    return `longest output ${row.step} ${row.model}: ${tok(row.longest_tokens)} over ${row.turns} turns; ceiling ${ceiling}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
  });
  if (r.untraced_turns) lines.push(`longest output: ${r.untraced_turns} turn(s) without trace_usage (model unknown), so every longest is unknown`);
  return lines;
}
