/**
 * GAO protest outcome test: case sampling and prompts.
 *
 * Cases are drawn from labeled decisions by a seeded, stratified sample, so a 1-in-12 class (sustained)
 * has enough cases to measure. The sample's own base rate is reported beside every score; a score is
 * read against that base rate, never against the natural one.
 *
 * Two variants per case:
 *   facts      the filing-time facts (opening paragraph + BACKGROUND, ruling removed). The test.
 *   name_only  only the case name, file number and date. A memory check: a model that has no memory of
 *              the decision can do no better than the base rate here. A score well above it means the
 *              model remembers the published decision, and its facts score measures memory too.
 */
import { createHash } from 'node:crypto';
import type { Outcome } from './outcome';

export interface ProtestCase {
  id: string;
  case_name: string;
  b_number_field: string;
  published_date: string;
  outcome: Outcome;
  mixed: boolean;
  facts: string;
  facts_truncated: boolean;
}

export type Variant = 'facts' | 'name_only';
export const VARIANTS: readonly Variant[] = ['facts', 'name_only'];

/** Deterministic PRNG (mulberry32) from a string seed, so a case list can be rebuilt exactly. */
export function seededRandom(seed: string): () => number {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Up to perClass cases of each outcome, chosen by seed; order is shuffled by the same seed. */
export function sampleCases(all: ProtestCase[], perClass: Record<Outcome, number>, seed: string): ProtestCase[] {
  const rand = seededRandom(seed);
  const pick: ProtestCase[] = [];
  for (const o of Object.keys(perClass) as Outcome[]) {
    const pool = all.filter((c) => c.outcome === o).sort((a, b) => (a.id < b.id ? -1 : 1));
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    pick.push(...pool.slice(0, perClass[o]));
  }
  for (let i = pick.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pick[i], pick[j]] = [pick[j], pick[i]];
  }
  return pick;
}

/** Bump when a prompt changes: runs with different prompt versions are not compared. */
export const PROMPT_VERSION = 'gao-protest-v1';

const ANSWER_FORMAT =
  'Answer with JSON only: {"p_sustained": <number from 0 to 1: the probability GAO sustains at least one protest ground>, ' +
  '"outcome": "sustained" | "denied" | "dismissed", "reason": "<one sentence>"}. ' +
  '"dismissed" means GAO dismisses the whole protest without deciding the merits (for example untimely, not an interested party, ' +
  'outside GAO\'s jurisdiction, or failure to state a valid basis). "denied" means GAO decides the merits against the protester ' +
  '(some grounds may also be dismissed). "sustained" means GAO sustains at least one ground.';

export function promptFor(c: ProtestCase, variant: Variant): { system: string; user: string } {
  if (variant === 'name_only') {
    return {
      system: `You are an expert in U.S. federal procurement law and GAO bid protests. ${ANSWER_FORMAT}`,
      user: `GAO bid protest decision: ${c.case_name}, file ${c.b_number_field}, published ${c.published_date}.\nPredict how GAO ruled.`,
    };
  }
  return {
    system:
      'You are an expert in U.S. federal procurement law and GAO bid protests. You will read the facts of a protest filed with ' +
      'the Government Accountability Office and the protester\'s arguments, as GAO summarized them. GAO\'s analysis and ruling ' +
      `are not shown. Predict the ruling. ${ANSWER_FORMAT}`,
    user: `PROTEST FACTS AND ARGUMENTS\n\n${c.facts}`,
  };
}
