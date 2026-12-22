/**
 * Which company made a model, and whether Mindy may call it.
 *
 * Eric, 2026-12-11: "we cannot use chinese models" "due to this being government contracts". Mindy may call models
 * only from these makers: OpenAI (gpt-oss on Groq included), Anthropic, Google, Meta, NVIDIA, Mistral, xAI. This is an
 * ALLOW-list: a model whose maker is not recognized is refused too, so a new lab's ID cannot slip through. Models from
 * Chinese makers (Qwen/Alibaba, DeepSeek, Zhipu/GLM, Moonshot/Kimi, MiniMax, Xiaomi/MiMo, and others) are refused by
 * name first, so an ID that ALSO names an allowed family (e.g. "deepseek-r1-distill-llama-70b") is still refused.
 *
 * Where it is enforced: every env override that model-table.ts resolves (resolveSlot), every Groq override
 * (groqModelFromEnv), callLLM's per-call openaiModel, and Ask Mindy's CHAT_ANSWER_FALLBACKS / CHAT_PLANNER_FALLBACKS.
 * A refused override fails CLOSED: it is logged and the code default is used; the refused model is never called.
 * Pure: no imports, so any module can use it without a cycle.
 */
export type ModelMaker = 'openai' | 'anthropic' | 'google' | 'meta' | 'nvidia' | 'mistral' | 'xai';

/** Chinese-origin makers and model families, matched against each part of an ID (split on / - _ . : and space). */
const REFUSED_PART = /^(qwen|qwq|alibaba|deepseek|glm|chatglm|zhipu|thudm|moonshot|kimi|minimax|abab|mimo|xiaomi|baichuan|doubao|bytedance|ernie|baidu|hunyuan|tencent|internlm|01-ai|yi)/;

const MAKERS: Array<[ModelMaker, RegExp]> = [
  ['openai', /^(openai\/)?(gpt-|chatgpt-|o\d|text-embedding-)/],
  ['anthropic', /^(anthropic\/)?claude-/],
  ['google', /^(google\/)?(gemini-|gemma)/],
  ['meta', /^(meta-llama\/|meta\/)?(llama|meta-llama)/],
  ['nvidia', /^(nvidia\/|.*nemotron)/],
  ['mistral', /^(mistralai\/)?(mistral|mixtral|codestral|ministral|magistral|devstral|pixtral)/],
  ['xai', /^(x-ai\/|xai\/)?grok-/],
];

function parts(id: string): string[] {
  return id.toLowerCase().split(/[/\-_.:\s]+/).filter(Boolean);
}

/** The refused family an ID names, or null. */
export function refusedFamily(id: string): string | null {
  for (const p of parts(id)) {
    const m = REFUSED_PART.exec(p);
    // 'yi' only as a whole part ("yi-large", "01-ai/yi-34b"), never as a prefix of an unrelated word.
    if (m && (m[1] !== 'yi' || p === 'yi')) return m[1];
  }
  return null;
}

/** The maker of an allowed model, or null when the ID is refused or its maker is not recognized. */
export function modelMaker(id: string): ModelMaker | null {
  const v = id.trim().toLowerCase();
  if (!v || refusedFamily(v)) return null;
  for (const [maker, re] of MAKERS) if (re.test(v)) return maker;
  return null;
}

export function isAllowedModel(id: string): boolean {
  return modelMaker(id) !== null;
}

/** Why an ID is refused (for the log line), or null when it is allowed. */
export function refusalReason(id: string): string | null {
  if (isAllowedModel(id)) return null;
  const fam = refusedFamily(id);
  return fam ? `Chinese-origin model family "${fam}"` : 'maker not on the allowed list';
}

/**
 * The override when it is allowed; otherwise logs the refusal and returns the fallback (the code default).
 * `source` names where the value came from (an env var or a call site), for the log.
 */
export function allowedOrDefault(value: string, fallback: string, source: string): string {
  const reason = refusalReason(value);
  if (!reason) return value;
  console.warn(`[model-guard] refused ${source}=${JSON.stringify(value)} (${reason}); using ${fallback}`);
  return fallback;
}

/**
 * Does this provider's API serve `id`? A Claude id sent to OpenAI returns 404 model_not_found (briefings, 2026-12:
 * BRIEFING_DAILY_PRIMARY_MODEL (retired 2026-12-22) named the Anthropic slot until 2026-06-29 and still held a Claude id). Anthropic serves
 * only Claude; OpenAI only its own unprefixed models (gpt-oss is open-weight, served by Groq as `openai/...`); xAI only
 * grok; Groq neither Claude, grok nor OpenAI's hosted (unprefixed) models.
 */
export function providerServesModel(provider: string, id: string): boolean {
  const maker = modelMaker(id);
  if (!maker) return false;
  const v = id.trim().toLowerCase();
  if (provider === 'anthropic') return maker === 'anthropic';
  if (provider === 'openai') return maker === 'openai' && !v.includes('/');
  if (provider === 'grok') return maker === 'xai';
  if (provider === 'groq') return maker !== 'anthropic' && maker !== 'xai' && !(maker === 'openai' && !v.includes('/'));
  return true;
}
