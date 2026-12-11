/**
 * Second step for the follow-on finder's UNKNOWN answers (plan B2 step 6): ask a web-search model who continued the work.
 *
 * NOT wired into any sync, cron or customer path. It exists for the eval (scripts/incumbent-eval/run-followon-web-fallback.mts)
 * until a reviewer decides whether it may ever feed anything.
 *
 * Rules:
 * - It runs only on a parent the finder could not decide (`unknown`, or `incomplete` when the candidate pool could not
 *   be read). It refuses a finder `kept`/`lost`: it never overwrites a finder decision.
 * - A model answer becomes a decision only when it is grounded and self-consistent; anything else stays `unknown`
 *   (unknown is never a guess):
 *     every decisive call needs an http(s) source URL;
 *     `kept` needs a named follow-on award number different from the parent, and a named winner (if any) must be the incumbent;
 *     `lost` needs a named winner that is not the incumbent.
 * - The prompt is the T4 web-arm prompt (followon-find.ts, same version), so the T4 numbers describe the same question.
 */
import { findPrompt, FIND_PROMPT_VERSION, normPiid, parseFindAnswer, sameCompany, type FindAnswer } from '../evals/incumbent/followon-find';
import type { FollowOnParentRecord } from './followon-match';

export const FOLLOWON_WEB_FALLBACK_VERSION = 'followon-web-fallback-v1';

export type FinderOutcome = 'kept' | 'lost' | 'unknown' | 'incomplete';

export interface WebFallbackResult {
  outcome: 'kept' | 'lost' | 'unknown';
  winner: string | null;
  followon_piid: string | null;
  source: string | null;
  /** Why the answer was accepted or held back as unknown. */
  reasons: string[];
  /** The parsed model answer, kept for audit even when it was held back. */
  answer: FindAnswer | null;
  version: string;
  prompt_version: string;
}

/** Anything that turns a system + user prompt into text (an OpenAI-compatible caller with web search, or a test stub). */
export interface TextCaller {
  call(req: { system: string; user: string; maxTokens: number; temperature: number }): Promise<{ text: string }>;
}

export class FinderDecisionError extends Error {}

const isUrl = (s: string | null) => !!s && /^https?:\/\/\S+$/i.test(s.trim());

export function webFallbackPrompt(parent: FollowOnParentRecord): { system: string; user: string } {
  return findPrompt({
    id: parent.piid,
    facts: {
      buyer: [parent.awarding_sub_agency, parent.awarding_office].filter(Boolean).join(' / ') || 'not reported',
      description: String(parent.description ?? 'not reported').slice(0, 500),
      psc: parent.psc_code,
      naics: parent.naics_code,
      start: parent.period_of_performance_start ?? 'not reported',
      end: parent.period_of_performance_current_end ?? 'not reported',
      incumbent: parent.incumbent_name ?? 'not reported',
      place_state: parent.place_of_performance_state,
    },
  });
}

/** Pure: turn a parsed model answer into a decision, or hold it back as unknown. */
export function decideFromAnswer(parent: FollowOnParentRecord, a: FindAnswer | null): WebFallbackResult {
  const base = { answer: a, version: FOLLOWON_WEB_FALLBACK_VERSION, prompt_version: FIND_PROMPT_VERSION };
  const unknown = (why: string): WebFallbackResult => ({
    ...base, outcome: 'unknown', winner: a?.winner ?? null, followon_piid: a?.followon_piid ?? null, source: a?.source ?? null, reasons: [why],
  });
  if (!a) return unknown('no parseable answer');
  if (a.incumbent_kept === null) return unknown('model could not tell');
  if (!isUrl(a.source)) return unknown('decisive call without a source URL');
  const incumbent = parent.incumbent_name;
  if (a.incumbent_kept) {
    if (!a.followon_piid) return unknown('kept without a named follow-on award');
    if (normPiid(a.followon_piid) === normPiid(parent.piid)) return unknown('named the parent itself as the follow-on');
    if (a.winner && !sameCompany(a.winner, incumbent)) return unknown(`kept, but the named winner (${a.winner}) is not the incumbent`);
    return { ...base, outcome: 'kept', winner: a.winner ?? incumbent, followon_piid: a.followon_piid, source: a.source, reasons: ['kept: follow-on award named with a source'] };
  }
  if (!a.winner) return unknown('lost without a named winner');
  if (sameCompany(a.winner, incumbent)) return unknown('lost, but the named winner is the incumbent');
  if (a.followon_piid && normPiid(a.followon_piid) === normPiid(parent.piid)) return unknown('named the parent itself as the follow-on');
  return { ...base, outcome: 'lost', winner: a.winner, followon_piid: a.followon_piid, source: a.source, reasons: ['lost: other winner named with a source'] };
}

/**
 * Run the fallback for one parent the finder could not decide. Throws FinderDecisionError when the finder already
 * decided (kept/lost): this step never overwrites a finder decision.
 */
export async function webFallbackForUnknown(
  parent: FollowOnParentRecord,
  finderOutcome: FinderOutcome,
  caller: TextCaller,
): Promise<WebFallbackResult> {
  if (finderOutcome === 'kept' || finderOutcome === 'lost') {
    throw new FinderDecisionError(`finder already decided ${finderOutcome} for ${parent.piid}; the web fallback never overwrites a finder decision`);
  }
  const { system, user } = webFallbackPrompt(parent);
  const r = await caller.call({ system, user, maxTokens: 16000, temperature: 0 });
  return decideFromAnswer(parent, parseFindAnswer(r.text));
}
