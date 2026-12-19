/**
 * T7 research-thoroughness grading core (plan W6-2, evaluation principle 3). Pure: no network, no model calls.
 *
 * ONE implementation, shared by `scripts/eval/mcp-arm/thoroughness.mts` (the standalone review over existing T7
 * transcripts) and anything `npm run eval` builds on it. Eric 2026-12-11: research thoroughness is a component of
 * accuracy; do not reward verbosity, do not count few tool calls as efficiency unless the evidence was sufficient, do
 * not reward repetitive calls.
 *
 * - `measure()` — software-measured transcript metrics (no judge).
 * - `specifics()` — the specific values (ids, codes, names, emails) a tool result introduces, for follow-up linkage.
 * - `RUBRIC` / `SCHEMA` — the judge's instructions and strict JSON schema.
 * - `gradeJudgeOutput()` — keeps only judged dimensions/recommendations whose evidence quote really is in the tool
 *   results (checked in software with `contains`), and derives the binary axes.
 */
import { contains } from '@/lib/chat/eval/benchmark-judge';

export interface ThoroughnessToolCall { tool: string; args: unknown; result_excerpt: string }
export interface ThoroughnessTranscript { tool_calls: ThoroughnessToolCall[] }

export interface ThoroughnessMetrics {
  calls: number;
  distinct_tools: number;
  /** Calls repeating an earlier call with the same tool AND the same arguments. */
  repeated_calls: number;
  /** Results that are empty or failed. */
  empty_results: number;
  /** Empty/failed results followed by a different call (the model tried again differently). */
  recovered_after_empty: number;
  /** Calls after the first whose arguments reuse a specific value first seen in an earlier tool result. */
  followup_linked_calls: number;
  followup_possible: number;
}

/** Specific values in a tool result: ids, codes, capitalized multi-word names, emails. */
export function specifics(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b[A-Z0-9]{2,}[A-Z0-9-]{4,}\b|\b\d{6}\b|[\w.+-]+@[\w-]+\.[\w.]+|\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,4}\b/g)) {
    const v = m[0].trim(); if (v.length >= 6) out.add(v.toLowerCase());
  }
  return out;
}

const EMPTY_RE = /^ERROR|"count"\s*:\s*0\b|"total"\s*:\s*0\b|no (?:results|matches|records) found|returned 0|"results"\s*:\s*\[\]/i;

/** True when a tool result is empty or failed (first 4,000 characters inspected). */
export const isEmptyResult = (resultExcerpt: string) => EMPTY_RE.test(resultExcerpt.slice(0, 4000));

export function measure(t: ThoroughnessTranscript): ThoroughnessMetrics {
  const calls = t.tool_calls;
  const sig = calls.map((c) => `${c.tool}|${JSON.stringify(c.args)}`);
  const repeated = sig.length - new Set(sig).size;
  const empty = calls.map((c) => isEmptyResult(c.result_excerpt));
  let linked = 0;
  const seen = new Set<string>();
  calls.forEach((c, i) => {
    if (i > 0) { const a = JSON.stringify(c.args).toLowerCase(); if ([...seen].some((v) => a.includes(v))) linked++; }
    for (const v of specifics(c.result_excerpt.slice(0, 20000))) seen.add(v);
  });
  let recovered = 0, emptyCount = 0;
  empty.forEach((e, i) => { if (e) { emptyCount++; if (i + 1 < calls.length && sig[i + 1] !== sig[i]) recovered++; } });
  return { calls: calls.length, distinct_tools: new Set(calls.map((c) => c.tool)).size, repeated_calls: repeated, empty_results: emptyCount, recovered_after_empty: recovered, followup_linked_calls: linked, followup_possible: Math.max(0, calls.length - 1) };
}

export const SCHEMA = { type: 'object', additionalProperties: false, required: ['dimensions', 'missed_followups', 'recommendations', 'stopped_prematurely', 'stopped_reason'], properties: {
  dimensions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['index', 'investigated', 'evidence_quote'], properties: { index: { type: 'integer' }, investigated: { type: 'boolean' }, evidence_quote: { type: 'string' } } } },
  missed_followups: { type: 'array', items: { type: 'string' } },
  recommendations: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'supported', 'evidence_quote'], properties: { text: { type: 'string' }, supported: { type: 'boolean' }, evidence_quote: { type: 'string' } } } },
  stopped_prematurely: { type: 'boolean' }, stopped_reason: { type: 'string' },
} } as const;

export const RUBRIC = [
  'You review how thoroughly an AI assistant RESEARCHED a federal contracting question before answering, like a senior government-contracting consultant reviewing a junior analyst. Judge the research, not the writing. Length is not thoroughness.',
  'You get the QUESTION, the MATERIAL DIMENSIONS a consultant would investigate, the AVAILABLE TOOLS, the TOOL CALLS with their RESULTS in order, and the ANSWER.',
  '1. dimensions: for each material dimension (by index), investigated = true only if a tool call in the log gathered evidence for it AND the answer uses that evidence. evidence_quote = a short span copied EXACTLY from the tool results that shows it (empty if false). A dimension answered from general knowledge with no tool evidence is false.',
  '2. missed_followups: obvious follow-up investigations an experienced consultant would have run with the AVAILABLE TOOLS given what the results showed (e.g. a named incumbent never looked up, an empty search never retried more broadly, a named office never searched for contacts). Only ones the tools could do. At most 5, most important first. Do not list repeats of calls already made.',
  '3. recommendations: each recommendation or "where to start" claim in the answer; supported = true only if the tool results back it; evidence_quote copied EXACTLY from the tool results when supported. At most 8.',
  '4. stopped_prematurely: true if the assistant stopped researching while material dimensions were still uninvestigated that the tools could have covered, or answered strategically after one thin or empty result. stopped_reason: one sentence.',
].join('\n');

/** The judge's raw answer (untrusted: fields may be missing). */
export interface ThoroughnessJudgeOutput {
  dimensions?: Array<{ index: number; investigated: boolean; evidence_quote: string }>;
  missed_followups?: string[];
  recommendations?: Array<{ text: string; supported: boolean; evidence_quote: string }>;
  stopped_prematurely?: boolean;
  stopped_reason?: string;
  /** Not in SCHEMA today; passed through only when a judge provides it. */
  earliest_failure_step?: number | string | null;
}

export interface ThoroughnessGrade {
  dimensions_total: number;
  /** Dimensions judged investigated whose evidence quote is really in the tool results. */
  dimensions_investigated: number;
  missed_followups: string[];
  recommendations: number;
  /** Recommendations judged supported whose evidence quote is really in the tool results. */
  recommendations_supported: number;
  stopped_prematurely: boolean;
  stopped_reason: string | undefined;
  /** Binary axes. */
  axes: {
    /** Every recommendation in the answer is backed by a quote found in the tool results (vacuously true with none). */
    recommendation_backed: boolean;
    no_premature_stop: boolean;
  };
  earliest_failure_step?: number | string;
}

/**
 * Post-process a judge answer. `dims` are the material dimensions shown to the judge; `evidence` is the concatenated
 * tool results. A judged claim counts only when its quote is actually in `evidence`.
 */
export function gradeJudgeOutput(j: ThoroughnessJudgeOutput, dims: string[], evidence: string): ThoroughnessGrade {
  const recs = j.recommendations ?? [];
  const recommendationsSupported = recs.filter((r) => r.supported && contains(evidence, r.evidence_quote)).length;
  const stopped = !!j.stopped_prematurely;
  const grade: ThoroughnessGrade = {
    dimensions_total: dims.length,
    dimensions_investigated: (j.dimensions ?? []).filter((d) => d.investigated && dims[d.index] && contains(evidence, d.evidence_quote)).length,
    missed_followups: (j.missed_followups ?? []).slice(0, 5),
    recommendations: recs.length,
    recommendations_supported: recommendationsSupported,
    stopped_prematurely: stopped,
    stopped_reason: j.stopped_reason,
    axes: { recommendation_backed: recommendationsSupported === recs.length, no_premature_stop: !stopped },
  };
  if (j.earliest_failure_step !== undefined && j.earliest_failure_step !== null) grade.earliest_failure_step = j.earliest_failure_step;
  return grade;
}
