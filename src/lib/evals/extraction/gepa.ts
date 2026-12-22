/**
 * Loop 2 patch step for Suite B (docs/agents/harness-improvement-loop.md, "Step 3"): the pieces the GEPA runner
 * (scripts/extraction-eval/gepa/optimize.py) needs from the TypeScript side.
 *
 * GEPA mutates ONE instruction: the compliance-matrix extraction system prompt. Everything after the model stays the
 * production pipeline (windows, truth gate, merge, scorer), so a candidate's score is the instruction's, nothing else.
 *
 *   withInstruction — swap the system prompt in each extraction call, only where production sends SYSTEM_PROMPT
 *                     (the amendment prompt is a different instruction and is never touched).
 *   caseMetric      — the deterministic score GEPA maximises, in [0, 1]. Never a judge.
 *   caseFeedback    — the plain-text trace the reflection model reads: which anchors were missed, which got the wrong
 *                     category, what the truth gate withheld. Public SAM text only (gold anchors are public).
 *   replaceSystemPrompt — write a winning instruction into compliance-matrix.ts, so the normal before/after suite runs
 *                     and the keep-or-drop gate (patch-gate.ts) decide. GEPA never opens a PR on its own score.
 */
import { EXTRACTION_PROMPTS, type ExtractionModelCall } from '@/lib/proposal/compliance-matrix';
import type { CaseScore } from './score';
import type { ModelSpec } from './model-client';
import { effectiveMaxTokens } from './model-client';
import type { GoldFile } from './gold';

/** Calls carrying production's main extraction instruction get `instruction` instead; every other call is unchanged. */
export function withInstruction(call: ExtractionModelCall, instruction: string): ExtractionModelCall {
  return (req) => call(req.system === EXTRACTION_PROMPTS.system ? { ...req, system: instruction } : req);
}

/**
 * Per case, in [0, 1]:  (found anchors, each worth 1 with the reviewer's category and 0.5 with another)
 *                       / anchors  ×  (1 − invented share)  ×  (windows ok / windows planned).
 * So a candidate wins by finding more real obligations, labelling them right and inventing fewer rows, and loses
 * every window that failed or returned unusable JSON. An unknown invented share (no rows at all) counts as 0 credit
 * for that factor only when nothing was found; it is never read as "no inventions".
 */
export function caseMetric(s: CaseScore): number {
  if (!s.anchors_total) return 0;
  const found = s.anchors.reduce((a, x) => a + (x.found ? (x.category_match ? 1 : 0.5) : 0), 0) / s.anchors_total;
  const clean = s.invented_share == null ? (found > 0 ? 1 : 0) : 1 - s.invented_share;
  const windows = s.windows_planned ? s.windows_ok / s.windows_planned : 0;
  const v = found * clean * windows;
  return Math.round(v * 10000) / 10000;
}

/**
 * A hard spend cap for one evaluation. Every call reserves its worst case (prompt at ~3 chars per token, the full
 * maxTokens out) before it is sent, so concurrent windows (production runs up to 16) can never overshoot the cap. Each
 * finished call's measured cost replaces its reservation exactly once, through a shared cursor over `stats`. Under a
 * budget, a model without a price, or any call with no measured cost (a failure or timeout included, since the provider
 * may still bill it), refuses further calls: unknown is never $0.
 */
export function cappedCall(
  inner: ExtractionModelCall,
  stats: ReadonlyArray<{ ok: boolean; cost_usd: number | null }>,
  spec: Pick<ModelSpec, 'price_in_per_m' | 'price_out_per_m' | 'max_tokens'>,
  budget: number | null,
): { call: ExtractionModelCall; spent: () => number; unmeasured: () => boolean } {
  let spent = 0, reserved = 0, unmeasured = false, cursor = stats.length;
  const drain = () => {
    while (cursor < stats.length) {
      const s = stats[cursor++];
      if (s.cost_usd != null) spent += s.cost_usd;
      // A failed or timed-out request may still have reached the provider and been billed: unknown, never $0.
      else unmeasured = true;
    }
  };
  const call: ExtractionModelCall = async (req) => {
    let hold = 0;
    if (budget != null) {
      if (unmeasured) throw new Error('budget: a call had no measured cost, refusing more');
      if (spec.price_in_per_m == null || spec.price_out_per_m == null) throw new Error('budget: the model has no price, so its spend cannot be capped');
      hold = (((req.system.length + req.user.length) / 3) * spec.price_in_per_m + effectiveMaxTokens(spec, req.maxTokens) * spec.price_out_per_m) / 1_000_000;
      if (spent + reserved + hold > budget) throw new Error('budget reached: call not sent');
      reserved += hold;
    }
    try {
      return await inner(req);
    } finally {
      reserved -= hold;
      drain();
    }
  };
  return { call, spent: () => spent, unmeasured: () => unmeasured };
}

const MAX_LISTED = 8;

/** What the reflection model reads for one case. Short, factual, and only public solicitation text. */
export function caseFeedback(s: CaseScore, gold: Pick<GoldFile, 'anchors'>): string {
  const byId = new Map(gold.anchors.map((a) => [a.id, a]));
  const missed = s.anchors.filter((a) => !a.found);
  const wrongCat = s.anchors.filter((a) => a.found && !a.category_match);
  const lines = [
    `Score ${caseMetric(s)}. Found ${s.anchors_found} of ${s.anchors_total} required obligations; ${wrongCat.length} found with the wrong category.`,
    `Rows kept by the quote check: ${s.rows_verified}; withheld as not supported by the document: ${s.rows_withheld}` +
      (Object.keys(s.withheld_by_reason).length ? ` (${Object.entries(s.withheld_by_reason).map(([k, v]) => `${k} ${v}`).join(', ')})` : '') + '.',
    `Extraction windows usable: ${s.windows_ok} of ${s.windows_planned}.`,
  ];
  if (missed.length) {
    lines.push(`Missed obligations (category, sentence):`);
    for (const a of missed.slice(0, MAX_LISTED)) lines.push(`- [${a.category}] ${byId.get(a.id)?.sentence ?? a.id}`);
    if (missed.length > MAX_LISTED) lines.push(`- ... and ${missed.length - MAX_LISTED} more`);
  }
  if (wrongCat.length) {
    lines.push(`Wrong category (expected -> returned):`);
    for (const a of wrongCat.slice(0, MAX_LISTED)) lines.push(`- ${a.category} -> ${a.categories_returned.join('/') || 'none'}: ${byId.get(a.id)?.sentence ?? a.id}`);
  }
  return lines.join('\n');
}

const SYSTEM_PROMPT_RE = /const SYSTEM_PROMPT = `([\s\S]*?)`;\n/;

/** Escape text for a JS template literal. */
const asTemplate = (s: string) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');

/** compliance-matrix.ts source with SYSTEM_PROMPT replaced by `instruction`. Throws when the constant is not found once. */
export function replaceSystemPrompt(source: string, instruction: string): string {
  const matches = source.match(new RegExp(SYSTEM_PROMPT_RE.source, 'g'));
  if (!matches || matches.length !== 1) throw new Error('compliance-matrix.ts: expected exactly one `const SYSTEM_PROMPT = `...`;`');
  if (!instruction.trim()) throw new Error('empty instruction');
  return source.replace(SYSTEM_PROMPT_RE, () => `const SYSTEM_PROMPT = \`${asTemplate(instruction)}\`;\n`);
}

/** Model vendors the loop never uses (Eric, 2026-12-12: no Chinese models). Matched on the OpenRouter-style id. */
const REFUSED_VENDORS = /^(?:[\w-]+\/)?(?:qwen|deepseek|moonshotai|moonshot|kimi|z-ai|zhipu|thudm|glm|baichuan|minimax|01-ai|yi|xiaomi|baidu|tencent|bytedance|stepfun|internlm|alibaba)[/-]/i;
/** The reflection model must be Claude, GPT or Gemini (harness-improvement-loop.md, Step 3). */
const REFLECTION_VENDORS = /^(?:anthropic|openai|google)\//i;

export function modelErrors(role: 'student' | 'reflection', id: string): string[] {
  const e: string[] = [];
  if (REFUSED_VENDORS.test(id)) e.push(`${role} model ${id}: vendor not allowed in loop 2`);
  if (role === 'reflection' && !REFLECTION_VENDORS.test(id)) e.push(`reflection model ${id}: must be anthropic/, openai/ or google/`);
  return e;
}
