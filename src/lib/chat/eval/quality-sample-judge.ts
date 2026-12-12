/** The quality sample's judge: a model from another family than the answering model (#3288's judge, evidence-only). */
import { isOpenRouterJudge, judgeBenchmark, openRouterJudgeClient } from './benchmark-judge';
import type { JudgeFn } from './quality-sample';

/** Model family, for the "judge is never the answering family" rule. */
export function modelFamily(model: string | null | undefined): string {
  const m = (model || '').toLowerCase();
  if (/claude|anthropic/.test(m)) return 'anthropic';
  if (/gpt|openai|\bo\d/.test(m)) return 'openai';
  if (/gemini|gemma|google/.test(m)) return 'google';
  if (/grok|x-ai|xai/.test(m)) return 'xai';
  if (/llama|meta/.test(m)) return 'meta';
  if (/mistral|ministral/.test(m)) return 'mistral';
  return m.split('/')[0] || 'unknown';
}

export function judgeFor(judgeModel: string | undefined): JudgeFn | null {
  if (!judgeModel) return null;
  return async ({ answer, evidence, answeringModel }) => {
    if (modelFamily(answeringModel) === modelFamily(judgeModel)) throw new Error(`judge ${judgeModel} is the answering model's family`);
    // Customer (free-plan) content goes only to no-training providers: an OpenRouter model with data collection denied.
    if (!isOpenRouterJudge(judgeModel)) throw new Error(`judge ${judgeModel} is not an OpenRouter <maker>/<model>: data collection cannot be denied`);
    const r = await judgeBenchmark({ ask: { answer, evidence }, baseline: null }, { model: judgeModel, answeringModel, client: openRouterJudgeClient(undefined, fetch, { dataCollection: 'deny' }) });
    return { invented_entities: r.invented_entities, model: r.model };
  };
}

