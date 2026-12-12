/**
 * Incumbent retention test (T4), web arm: can a model WITH web search find the follow-on award and its winner?
 * Pure: no IO, no model calls.
 *
 * The prediction arm (retention.ts) keeps the web off because the outcomes are public. This arm asks the opposite
 * question on purpose: the answer is public, so how often does a web-enabled model actually find it? That is the job
 * Mindy's follow-on finder does (src/lib/recompete/find-followon.ts), which by design misses every loss.
 *
 * Graded against the hand labels in scripts/incumbent-eval/labels.json:
 * - keep call: the model's incumbent_kept matches KEPT/LOST (no answer counts as wrong, never dropped);
 * - winner: the named winner matches the labelled winner (LOST) or the incumbent / its labelled affiliate (KEPT);
 * - award number: the named follow-on PIID equals the labelled one (exact, separators ignored). A model may name the
 *   parent vehicle instead of the task order, so this is a strict floor.
 */
export const FIND_PROMPT_VERSION = 'incumbent-followon-find-v1';

export interface FindCase {
  id: string; // parent PIID
  kept: boolean;
  label_followon: string | null;
  label_winner: string | null; // labelled winner when it is not the incumbent's own UEI (LOST, or an affiliate/JV)
  facts: {
    buyer: string;
    description: string;
    psc: string | null;
    naics: string | null;
    start: string | null;
    end: string | null;
    incumbent: string;
    place_state: string | null;
  };
}

const FORMAT =
  'Answer with JSON only: {"found": <true if you found the follow-on award>, "followon_piid": "<award or task order number, or null>", ' +
  '"winner": "<company that won the follow-on, or null>", "incumbent_kept": <true if the incumbent or a company in its corporate family won it, ' +
  'false if another company did, null if you could not tell>, "source": "<URL you relied on, or null>"}.';

export function findPrompt(c: Pick<FindCase, 'id' | 'facts'>): { system: string; user: string } {
  const f = c.facts;
  return {
    system:
      'You are an expert in U.S. federal contracting. Use web search (USAspending.gov, SAM.gov, agency sites, contract announcements, ' +
      `trade press) to find the contract that continued this work after it ended, and who won it. Do not guess; if you cannot find it, say so. ${FORMAT}`,
    user: [
      `Contract: ${c.id}`,
      `Buyer: ${f.buyer}`,
      `Work: ${f.description}`,
      `PSC ${f.psc ?? 'not reported'} · NAICS ${f.naics ?? 'not reported'} · place of performance state ${f.place_state ?? 'not reported'}`,
      `Period of performance: ${f.start} to ${f.end}`,
      `Incumbent: ${f.incumbent}`,
      'Which award continued this work, and who won it?',
    ].join('\n'),
  };
}

export interface FindAnswer { found: boolean; followon_piid: string | null; winner: string | null; incumbent_kept: boolean | null; source: string | null }

export function parseFindAnswer(text: string): FindAnswer | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let v: unknown;
  try { v = JSON.parse(body); } catch {
    const m = body.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { v = JSON.parse(m[0]); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === 'string' && x.trim() && !/^(null|none|n\/a|unknown)$/i.test(x.trim()) ? x.trim() : null);
  const kept = o.incumbent_kept === true || o.incumbent_kept === 'true' ? true : o.incumbent_kept === false || o.incumbent_kept === 'false' ? false : null;
  return { found: o.found === true || o.found === 'true', followon_piid: str(o.followon_piid), winner: str(o.winner), incumbent_kept: kept, source: str(o.source) };
}

export const normPiid = (s: string | null) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const SUFFIX = new Set('LLC INC INCORPORATED CORP CORPORATION CO COMPANY LTD LIMITED LP LLP PLLC PC THE OF AND JV JOINT VENTURE GROUP'.split(' '));
const nameToks = (s: string | null) =>
  new Set((s ?? '').toUpperCase().replace(/\./g, '').replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !SUFFIX.has(w)));

/** Two company names refer to the same firm: every distinctive word of the shorter name appears in the longer one. */
export function sameCompany(a: string | null, b: string | null): boolean {
  const x = nameToks(a), y = nameToks(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  for (const w of small) if (!big.has(w)) return false;
  return true;
}

export interface FindGrade { keep_call: boolean; winner: boolean; piid: boolean; found: boolean }

export function gradeFind(c: FindCase, a: FindAnswer | null): FindGrade {
  if (!a) return { keep_call: false, winner: false, piid: false, found: false };
  const winnerOk = c.kept
    ? sameCompany(a.winner, c.facts.incumbent) || sameCompany(a.winner, c.label_winner)
    : sameCompany(a.winner, c.label_winner);
  return {
    keep_call: a.incumbent_kept === c.kept,
    winner: winnerOk,
    piid: !!c.label_followon && normPiid(a.followon_piid) === normPiid(c.label_followon),
    found: a.found,
  };
}

export interface FindRow extends FindGrade { id: string; kept: boolean; ok: boolean; ms: number; cost_usd: number | null }

export interface FindSummary {
  system: string;
  cases: number;
  answered: number;
  found_rate: number;
  keep_call: number;
  keep_call_lost: number; // on the LOST cases only: the ones Mindy's UEI-anchored finder cannot see
  winner: number;
  piid: number;
  cost_usd: number | null;
  p50_s: number | null;
}

export function summarizeFind(system: string, rows: FindRow[]): FindSummary {
  const n = rows.length;
  const share = (k: keyof FindGrade, rs = rows) => (rs.length ? rs.filter((r) => r[k]).length / rs.length : 0);
  const lost = rows.filter((r) => !r.kept);
  const costs = rows.map((r) => r.cost_usd);
  const ms = rows.filter((r) => r.ok).map((r) => r.ms).sort((u, w) => u - w);
  return {
    system, cases: n, answered: rows.filter((r) => r.ok).length,
    found_rate: share('found'), keep_call: share('keep_call'), keep_call_lost: share('keep_call', lost),
    winner: share('winner'), piid: share('piid'),
    cost_usd: costs.some((c) => c == null) ? null : costs.reduce<number>((s, c) => s + (c ?? 0), 0),
    p50_s: ms.length ? ms[Math.floor(ms.length / 2)] / 1000 : null,
  };
}
