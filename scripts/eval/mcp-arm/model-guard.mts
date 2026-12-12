/**
 * Benchmark runners may call only models Mindy itself may call (src/lib/llm/model-makers.ts, #3251).
 * Eric, 2026-12-11: "we cannot use chinese models" "due to this being government contracts".
 * Bedrock writes IDs as "<vendor>.<model>" (e.g. "openai.gpt-oss-120b-1:0"); that prefix is read as "<vendor>/" first.
 * A refused system stops the run before any request is sent.
 */
import { refusalReason } from '../../../src/lib/llm/model-makers';

export const benchmarkModelId = (id: string) => id.trim().replace(/^([a-z][a-z0-9-]*)\.(?=[a-z])/i, '$1/');

export function assertAllowedSystems(systems: Array<{ id: string; model: string }>): void {
  const refused = systems.map((s) => ({ s, why: refusalReason(benchmarkModelId(s.model)) })).filter((x) => x.why);
  if (refused.length) throw new Error(`refused by the model-maker guard: ${refused.map((x) => `${x.s.id} (${x.s.model}: ${x.why})`).join('; ')}`);
}
