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
 * - v2: the award the model names is looked up on public USAspending before the decision stands (verifyNamedAward). It must
 *   exist; it must not be a bridge or stopgap (description says BRIDGE; or <= 12 months and not competed; or $0 obligated over a
 *   period already ended); a `kept` award must belong to the incumbent (UEI, parent UEI or name) and a `lost` award to someone
 *   else, consistent with the named winner. v1 failed its held-out mark on exactly this: a 6-month sole-source bridge read as kept.
 * - The prompt is the T4 web-arm prompt (followon-find.ts, same version), so the T4 numbers describe the same question.
 */
import { findPrompt, FIND_PROMPT_VERSION, normPiid, parseFindAnswer, sameCompany, type FindAnswer } from '../evals/incumbent/followon-find';
import type { FollowOnParentRecord } from './followon-match';

export const FOLLOWON_WEB_FALLBACK_VERSION = 'followon-web-fallback-v2';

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
  lookup: AwardLookup,
): Promise<WebFallbackResult> {
  if (finderOutcome === 'kept' || finderOutcome === 'lost') {
    throw new FinderDecisionError(`finder already decided ${finderOutcome} for ${parent.piid}; the web fallback never overwrites a finder decision`);
  }
  const { system, user } = webFallbackPrompt(parent);
  const r = await caller.call({ system, user, maxTokens: 16000, temperature: 0 });
  return verifyNamedAward(parent, decideFromAnswer(parent, parseFindAnswer(r.text)), lookup);
}

/** The public record of the award the model named (from USAspending). */
export interface NamedAwardFacts {
  piid: string;
  recipient_name: string | null;
  recipient_uei: string | null;
  recipient_parent_uei: string | null;
  start: string | null;
  end: string | null;
  total_obligation: number | null;
  description: string | null;
  /** USAspending extent_competed description, e.g. "NOT COMPETED", "FULL AND OPEN COMPETITION". */
  extent_competed: string | null;
}
/** Look up an award by PIID. null = not found. Throws on a lookup failure (the caller decides; a failure is never "not found"). */
export type AwardLookup = (piid: string) => Promise<NamedAwardFacts | null>;

const DAY = 86_400_000;
const NOT_COMPETED = /NOT COMPETED|NOT AVAILABLE FOR COMPETITION|SOLE SOURCE|ONLY ONE SOURCE/i;

/** Pure: why this award cannot be the follow-on that settles kept/lost, or null when it can. */
export function interimAwardReason(a: NamedAwardFacts, now: Date, call: 'kept' | 'lost' = 'kept'): string | null {
  if (/\bBRIDGE\b/i.test(a.description ?? '')) return 'named award is a bridge (description)';
  const s = a.start ? Date.parse(a.start) : NaN, e = a.end ? Date.parse(a.end) : NaN;
  const short = Number.isFinite(s) && Number.isFinite(e) && e - s <= 366 * DAY;
  // A short sole-source award to the INCUMBENT is a bridge/extension. To another firm it can be a real follow-on (e.g. an 8(a)
  // sole source), so this rule only holds back a `kept` call (tuned on the 109 set: it dropped a right `lost` call).
  if (call === 'kept' && short && NOT_COMPETED.test(a.extent_competed ?? '')) return 'named award is a short non-competed award (bridge or extension)';
  if (a.total_obligation !== null && a.total_obligation <= 0 && Number.isFinite(e) && e < now.getTime()) return 'named award ended with nothing obligated (stopgap or cancelled)';
  return null;
}

// Company names on press pages and on the record differ in small ways (FACILITY vs FACILITIES). Compare with plural endings
// dropped; the shared sameCompany (used by the T4 grader) is left unchanged.
const singular = (n: string | null) => (n ?? '').toUpperCase().replace(/[^A-Z0-9& ]/g, ' ').split(/\s+/).map((w) => (w.length > 3 && /IES$/.test(w) ? w.slice(0, -3) + 'Y' : w.length > 3 && /[^S]S$/.test(w) ? w.slice(0, -1) : w)).join(' ');
export const sameFirm = (a: string | null, b: string | null) => sameCompany(a, b) || sameCompany(singular(a), singular(b));

const isIncumbent = (parent: FollowOnParentRecord, a: NamedAwardFacts) => {
  const ueis = new Set([parent.incumbent_uei, parent.incumbent_parent_uei].filter(Boolean));
  return (!!a.recipient_uei && ueis.has(a.recipient_uei)) || (!!a.recipient_parent_uei && ueis.has(a.recipient_parent_uei)) || sameFirm(a.recipient_name, parent.incumbent_name);
};

/**
 * v2 check: a decision stands only if the award the model named is on USAspending, is not a bridge or stopgap, and its
 * recipient agrees with the call. A `lost` call with no named award has nothing to verify and stays unknown. A lookup
 * failure stays unknown too (never a decision on an unchecked award).
 */
export async function verifyNamedAward(parent: FollowOnParentRecord, r: WebFallbackResult, lookup: AwardLookup, now = new Date()): Promise<WebFallbackResult> {
  if (r.outcome === 'unknown') return r;
  const held = (why: string): WebFallbackResult => ({ ...r, outcome: 'unknown', reasons: [...r.reasons, why] });
  if (!r.followon_piid) return held('no named award to verify');
  let a: NamedAwardFacts | null;
  try { a = await lookup(r.followon_piid); } catch (err) { return held(`award lookup failed: ${(err as Error).message.slice(0, 120)}`); }
  if (!a) return held('named award not found on USAspending');
  const interim = interimAwardReason(a, now, r.outcome);
  if (interim) return held(interim);
  const ps = parent.period_of_performance_start ? Date.parse(parent.period_of_performance_start) : NaN, as = a.start ? Date.parse(a.start) : NaN;
  if (Number.isFinite(ps) && Number.isFinite(as) && as <= ps) return held('named award started before the parent did');
  const mine = isIncumbent(parent, a);
  if (r.outcome === 'kept' && !mine) return held(`kept, but the named award belongs to ${a.recipient_name ?? 'someone else'}`);
  if (r.outcome === 'lost') {
    if (mine) return held('lost, but the named award belongs to the incumbent');
    if (r.winner && a.recipient_name && !sameFirm(r.winner, a.recipient_name)) return held(`lost, but the named award belongs to ${a.recipient_name}, not ${r.winner}`);
  }
  return { ...r, winner: a.recipient_name ?? r.winner, reasons: [...r.reasons, 'named award verified on USAspending'] };
}

/**
 * The award number as USAspending stores it: the first PIID-shaped token, separators removed. Models write "FA8604-26-C-B024"
 * or "75D30126D21689 (initial task order 75D30126F00001)"; USAspending's award_ids filter matches only the bare number.
 * (Found on the post-cutoff scored run, after it was scored; that result stands as run.)
 */
export function cleanPiid(raw: string): string {
  const first = raw.trim().split(/\s+|[(,;]/)[0] ?? '';
  return first.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Public USAspending lookup by PIID (contracts and IDVs). */
export function usaspendingAwardLookup(fetchImpl: typeof fetch = fetch, api = 'https://api.usaspending.gov/api/v2'): AwardLookup {
  // spending_by_award takes one award-type group per request: contracts first, then IDVs (a named follow-on is often an IDV).
  const GROUPS = [['A', 'B', 'C', 'D'], ['IDV_A', 'IDV_B', 'IDV_B_A', 'IDV_B_B', 'IDV_B_C', 'IDV_C', 'IDV_D', 'IDV_E']];
  return async (rawPiid) => {
    const piid = cleanPiid(rawPiid);
    if (!piid) return null;
    let row: any = null;
    for (const codes of GROUPS) {
      const res = await fetchImpl(`${api}/search/spending_by_award/`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filters: { award_ids: [piid], award_type_codes: codes },
          fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Start Date', 'End Date', 'Award Amount', 'Description', 'generated_internal_id'],
          limit: 10,
        }),
      });
      if (!res.ok) throw new Error(`USAspending search HTTP ${res.status}`);
      row = ((await res.json()) as any).results?.find((x: any) => normPiid(x['Award ID']) === normPiid(piid)) ?? null;
      if (row) break;
    }
    if (!row) return null;
    const d = await fetchImpl(`${api}/awards/${encodeURIComponent(row.generated_internal_id)}/`);
    if (!d.ok) throw new Error(`USAspending award HTTP ${d.status}`);
    const a = (await d.json()) as any;
    return {
      piid: row['Award ID'], recipient_name: row['Recipient Name'] ?? null, recipient_uei: row['Recipient UEI'] ?? null,
      recipient_parent_uei: a?.recipient?.parent_recipient_uei ?? null, start: row['Start Date'] ?? null, end: row['End Date'] ?? null,
      total_obligation: typeof a?.total_obligation === 'number' ? a.total_obligation : null, description: row.Description ?? null,
      extent_competed: a?.latest_transaction_contract_data?.extent_competed_description ?? null,
    };
  };
}
