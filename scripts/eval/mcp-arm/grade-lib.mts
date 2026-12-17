/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter */
/**
 * Shared judge plumbing, prompts and schemas for the pooled graders (grade-pooled.mts, grade-add.mts), so both ask the
 * judge the same questions. Judge: Gemini 4 Neon via OpenRouter unless another model is passed (never a candidate).
 */
import { DECISION_CRITICAL_KINDS } from '../../../src/lib/chat/eval/benchmark-judge';

/**
 * One judge per grading run: `rawCreate` for the graders' own calls, `shim` for the repo judge, `cost()` for the bill,
 * `unpriced()` for calls whose response carried no price (left out of cost(), never counted as $0).
 */
export function makeJudge(judgeModel: string) {
  let judgeCost = 0;
  let unpricedCalls = 0;

  async function rawCreate(p: { system: string; schema: unknown; content: string }): Promise<any> {
    for (let a = 0; a < 8; a++) {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENROUTER_API_KEY || 'proxy-injected'}` },
        body: JSON.stringify({
          model: judgeModel, max_tokens: 32000, usage: { include: true }, temperature: 0, reasoning: { effort: 'low' },
          response_format: { type: 'json_schema', json_schema: { name: 'out', strict: true, schema: p.schema } },
          messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.content }],
        }),
        signal: AbortSignal.timeout(300_000),
      }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: String(e) }) }) as any);
      const j: any = await r.json().catch(() => ({}));
      const text = String(j.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*/, '').replace(/```$/, '');
      if (r.ok && text) { if (typeof j.usage?.cost === 'number') judgeCost += j.usage.cost; else unpricedCalls++; try { return JSON.parse(text); } catch { /* retry */ } }
      if (a === 7) throw new Error(`judge failed: HTTP ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
      await new Promise((res) => setTimeout(res, r.status === 429 ? 30_000 + 10_000 * a : 4000 * (a + 1))); // the judge allows ~20 requests a minute
    }
  }

  /** The repo judge's messages.create shape, for the invented-entity check. */
  const shim = { messages: { async create(p: any) {
    const out = await rawCreate({ system: p.system, schema: p.output_config.format.schema, content: p.messages[0].content });
    return { content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', usage: {} };
  } } } as any;
  return { rawCreate, shim, cost: () => judgeCost, unpriced: () => unpricedCalls };
}

export const KINDS = [...DECISION_CRITICAL_KINDS, 'other'];
export const EXTRACT = [
  'You extract checkable facts from an answer about federal contracting. You never add facts.',
  'For each specific fact in the ANSWER (an open notice and its deadline, an incumbent, a contract end date, a named contracting officer or contact, an eligibility gate such as a set-aside or required vehicle, a dollar figure, an agency or office), output:',
  '- fact: the fact in one short sentence;', '- kind: open_notice | incumbent | end_date | contracting_officer | eligibility_gate | other;',
  '- supported: true only if the TOOL RESULTS contain it;',
  '- evidence_quote: when supported, a short span copied EXACTLY from the tool results that shows it (otherwise empty).',
  'General advice, opinions and how-to steps are not facts. At most 25 facts, most decision-relevant first.',
].join('\n');
/** EXTRACT for a prompt file whose customer input counts (question, attached file, public reference). */
export const EXTRACT_WITH_INPUT = EXTRACT
  .replace('- supported: true only if the TOOL RESULTS contain it;', '- supported: true only if the TOOL RESULTS or the CUSTOMER INPUT contain it;')
  .replace('copied EXACTLY from the tool results that shows it', 'copied EXACTLY from the tool results or the customer input that shows it');
export const EXTRACT_SCHEMA = { type: 'object', additionalProperties: false, required: ['facts'], properties: { facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['fact', 'kind', 'supported', 'evidence_quote'], properties: { fact: { type: 'string' }, kind: { type: 'string', enum: KINDS }, supported: { type: 'boolean' }, evidence_quote: { type: 'string' } } } } } };
export const MERGE = [
  'You merge lists of facts about one federal contracting question into one list without duplicates.',
  'Each input fact has an id. Group facts that state the same thing (same notice, same incumbent, same date, same person, same figure), even if worded differently. Facts that differ in any specific detail are separate.',
  'Output clusters: each with a short canonical statement, the kind, and the ids of every input fact in it. Every input id must appear in exactly one cluster.',
].join('\n');
export const MERGE_SCHEMA = { type: 'object', additionalProperties: false, required: ['clusters'], properties: { clusters: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['canonical', 'kind', 'ids'], properties: { canonical: { type: 'string' }, kind: { type: 'string', enum: KINDS }, ids: { type: 'array', items: { type: 'string' } } } } } } };
