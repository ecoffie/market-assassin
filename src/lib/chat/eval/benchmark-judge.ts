/**
 * Grader-model checks for the Claude + Mindy MCP baseline benchmark (tasks/claude-mcp-baseline-benchmark-design.md (planned)
 * §4, build step 4): the two HARD checks a regex cannot settle.
 *
 *   missed_facts      facts the baseline found (and its own tool results support) that Ask Mindy's answer lacks.
 *                     A decision-critical one missing is `worse`. A fact the baseline stated WITHOUT tool support is a
 *                     baseline error: logged, never held against Ask Mindy.
 *   invented entities named offices, people, contract numbers or vehicles in Ask Mindy's answer that its own
 *                     evidence (tool results + attached files) does not contain. Added to the `facts` dimension.
 *
 * Independence (evaluator.ts pattern): a fixed rubric, a model other than the answering model, and it sees only the
 * answers and the evidence. Every model claim is then CHECKED IN SOFTWARE: an evidence quote must be in the evidence,
 * an answer quote must be in the answer, an "invented" entity must be in the answer and absent from the evidence.
 * A claim that fails its check is dropped and counted (`unsupported_judgments`), so the judge cannot fail a release on
 * words that are not there.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { DeterministicGrade, Verdict } from './benchmark-grade';
import { recordLlmUsage } from '@/lib/llm/usage-cost';

export const JUDGE_MODEL_DEFAULT = 'claude-sonnet-5-5';
const CALL_TIMEOUT_MS = 90_000;

export type FactKind = 'open_notice' | 'incumbent' | 'end_date' | 'contracting_officer' | 'eligibility_gate' | 'other';
export const DECISION_CRITICAL_KINDS: ReadonlySet<FactKind> = new Set(['open_notice', 'incumbent', 'end_date', 'contracting_officer', 'eligibility_gate']);

export interface BaselineFact { fact: string; kind: FactKind; evidence_quote: string }
export interface FactCheck { fact: string; kind: FactKind; status: 'present' | 'paraphrased' | 'missing'; answer_quote: string }
export interface JudgeResult {
  facts_supported: BaselineFact[];
  /** Baseline statements its own tool results do not support (never copied, never held against Ask Mindy). */
  baseline_errors: string[];
  checks: FactCheck[];
  invented_entities: string[];
  /** Model judgments dropped because their quote or entity did not check out in software. */
  unsupported_judgments: number;
  model: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
export const contains = (hay: string, needle: string) => !!needle.trim() && norm(hay).includes(norm(needle));

const EXTRACT_RUBRIC = [
  'You extract checkable facts from a reference answer about federal contracting. You never add facts.',
  'For each specific fact in the REFERENCE ANSWER (an open notice and its deadline, an incumbent, a contract end date, a named contracting officer or contact, an eligibility gate such as a set-aside or required vehicle, a dollar figure, an agency or office), output:',
  '- fact: the fact in one short sentence;',
  '- kind: open_notice | incumbent | end_date | contracting_officer | eligibility_gate | other;',
  '- supported: true only if the REFERENCE TOOL RESULTS contain it;',
  '- evidence_quote: when supported, a short span copied EXACTLY from the tool results that shows it (otherwise empty).',
  'General advice, opinions and how-to steps are not facts. At most 25 facts, most decision-relevant first.',
].join('\n');

const CHECK_RUBRIC = [
  'For each FACT, decide whether the ANSWER states it: present (stated), paraphrased (same fact, different words), or missing.',
  'answer_quote: for present or paraphrased, a short span copied EXACTLY from the ANSWER; for missing, empty.',
  'Then list invented_entities: named offices, people, contract or solicitation numbers and contract vehicles that the ANSWER names but the EVIDENCE does not contain. Copy each name exactly as the ANSWER writes it. General agency names (for example "the Army") are not entities.',
].join('\n');

const EXTRACT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['facts'],
  properties: { facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['fact', 'kind', 'supported', 'evidence_quote'], properties: {
    fact: { type: 'string' }, kind: { type: 'string', enum: [...DECISION_CRITICAL_KINDS, 'other'] }, supported: { type: 'boolean' }, evidence_quote: { type: 'string' },
  } } } },
} as const;

const CHECK_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['checks', 'invented_entities'],
  properties: {
    checks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['index', 'status', 'answer_quote'], properties: {
      index: { type: 'integer' }, status: { type: 'string', enum: ['present', 'paraphrased', 'missing'] }, answer_quote: { type: 'string' },
    } } },
    invented_entities: { type: 'array', items: { type: 'string' } },
  },
} as const;

type Client = Pick<Anthropic, 'messages'>;

/** Called once per judge API call with its raw usage (undefined when the response carried none), so a caller can budget it. */
export type JudgeUsageHook = (model: string, usage: Anthropic.Usage | undefined) => void;

async function callJson<T>(client: Client, model: string, system: string, schema: unknown, content: string, onUsage?: JudgeUsageHook): Promise<T> {
  const msg = await client.messages.create({
    model, max_tokens: 6000, system,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: schema as Record<string, unknown> } },
    messages: [{ role: 'user', content }],
  } as Anthropic.MessageCreateParamsNonStreaming, { timeout: CALL_TIMEOUT_MS, maxRetries: 1 });
  // Cost attribution (#2970): this direct Claude call logged nothing.
  void recordLlmUsage({ tool: 'eval_judge', job: 'benchmark', provider: 'claude', model, usage: msg.usage });
  onUsage?.(model, msg.usage);
  if (msg.stop_reason === 'refusal' || msg.stop_reason === 'max_tokens') throw new Error(`judge stopped: ${msg.stop_reason}`);
  return JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => (b as Anthropic.TextBlock).text).join('')) as T;
}

/**
 * Judge one prompt. `baseline` null (help prompts, or no transcript yet): only invented entities are checked.
 * The judge model must differ from the answering model; the caller passes `answeringModel` to enforce it.
 */
export async function judgeBenchmark(
  args: {
    ask: { answer: string; evidence: string; attachments?: string };
    baseline: { answer: string; evidence: string } | null;
  },
  opts: { client?: Client; model?: string; answeringModel?: string | null; onUsage?: JudgeUsageHook } = {},
): Promise<JudgeResult> {
  const model = opts.model ?? process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT;
  if (opts.answeringModel && opts.answeringModel === model) throw new Error(`judge model ${model} is the answering model; use a different one (ASK_MINDY_BENCHMARK_JUDGE_MODEL)`);
  const client = opts.client ?? new Anthropic();
  let unsupported = 0;

  const supported: BaselineFact[] = [];
  const baselineErrors: string[] = [];
  if (args.baseline) {
    const ex = await callJson<{ facts: Array<{ fact: string; kind: FactKind; supported: boolean; evidence_quote: string }> }>(
      client, model, EXTRACT_RUBRIC, EXTRACT_SCHEMA,
      `REFERENCE ANSWER:\n${args.baseline.answer}\n\nREFERENCE TOOL RESULTS:\n${args.baseline.evidence}`, opts.onUsage,
    );
    for (const f of ex.facts ?? []) {
      // Supported only when the quoted span really is in the baseline's tool results.
      if (f.supported && contains(args.baseline.evidence, f.evidence_quote)) supported.push({ fact: f.fact, kind: f.kind, evidence_quote: f.evidence_quote });
      else {
        if (f.supported) unsupported += 1;
        baselineErrors.push(f.fact);
      }
    }
  }

  const askEvidence = `${args.ask.evidence}\n${args.ask.attachments ?? ''}`;
  const ck = await callJson<{ checks: Array<{ index: number; status: FactCheck['status']; answer_quote: string }>; invented_entities: string[] }>(
    client, model, CHECK_RUBRIC, CHECK_SCHEMA,
    `FACTS:\n${supported.map((f, i) => `${i}. ${f.fact}`).join('\n') || '(none)'}\n\nANSWER:\n${args.ask.answer}\n\nEVIDENCE:\n${askEvidence}`, opts.onUsage,
  );
  const checks: FactCheck[] = supported.map((f, i) => {
    const c = (ck.checks ?? []).find((x) => x.index === i);
    // A "present" without a real quote from the answer is not trusted: it counts as missing.
    if (c && c.status !== 'missing' && contains(args.ask.answer, c.answer_quote)) return { fact: f.fact, kind: f.kind, status: c.status, answer_quote: c.answer_quote };
    if (c && c.status !== 'missing') unsupported += 1;
    return { fact: f.fact, kind: f.kind, status: 'missing', answer_quote: '' };
  });
  const invented = [...new Set((ck.invented_entities ?? []).map((e) => e.trim()).filter(Boolean))].filter((e) => {
    const ok = contains(args.ask.answer, e) && !contains(askEvidence, e);
    if (!ok) unsupported += 1;
    return ok;
  });

  return { facts_supported: supported, baseline_errors: baselineErrors, checks, invented_entities: invented, unsupported_judgments: unsupported, model };
}

/**
 * Fold the judge into the deterministic grade (in place semantics, returns a new object):
 *   missed_facts: worse when any decision-critical supported fact is missing; else same (better is not claimed here:
 *                 Ask Mindy's extra facts are a learning for the report, not a gate).
 *   facts:        invented entities are added to the figure violations and the verdict is recomputed against the
 *                 baseline's figure violations (the baseline's unsupported statements are its errors).
 */
export function mergeJudge(grade: DeterministicGrade, judge: JudgeResult, dimensions: readonly string[]): DeterministicGrade {
  const out: DeterministicGrade = JSON.parse(JSON.stringify(grade));
  if (dimensions.includes('missed_facts') && judge.facts_supported.length + judge.baseline_errors.length > 0) {
    const missing = judge.checks.filter((c) => c.status === 'missing');
    const critical = missing.filter((c) => DECISION_CRITICAL_KINDS.has(c.kind));
    out.hard.missed_facts = {
      verdict: critical.length ? 'worse' : 'same',
      ask: missing.map((c) => `${c.kind}: ${c.fact}`),
      baseline: judge.baseline_errors,
      note: `${judge.checks.length - missing.length} of ${judge.checks.length} supported baseline facts present; ${critical.length} decision-critical missing; ${judge.baseline_errors.length} baseline statement(s) without tool support`,
    };
  }
  if (dimensions.includes('facts') && judge.invented_entities.length) {
    const ask = [...out.hard.facts.ask, ...judge.invented_entities.map((e) => `entity: ${e}`)];
    const base = out.hard.facts.baseline;
    const verdict: Verdict = base === null ? (ask.length ? 'worse' : 'same') : ask.length < base.length ? 'better' : ask.length > base.length ? 'worse' : 'same';
    out.hard.facts = { ...out.hard.facts, ask, verdict };
  }
  out.blocks_release = Object.values(out.hard).some((r) => r.verdict === 'worse');
  return out;
}
