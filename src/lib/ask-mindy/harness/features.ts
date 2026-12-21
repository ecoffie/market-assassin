/**
 * Harness arms for action plans (Eric 2026-12-20: measure each harness change on its own, on search coverage, evidence
 * retention and strategic judgment, then validate on unseen questions). Each change is a named feature, OFF unless
 * ASK_MINDY_HARNESS_FEATURES lists it, so one preview can run every arm side by side through its staging config.
 * With no features listed the harness is unchanged (features.unit.test.ts).
 *
 * Evidence: Dec 19 action-plan traces (Haiku + harness vs Fable 5.2, 27 pairs). Of 209 records Fable's answers cited,
 * Haiku retrieved 96 and used 49. AP2/AP5/AP6 met every checklist line and still missed records:
 *   - history_strict (fix A): the past-awards line was met by a weaker tool (find_capable_contractors,
 *     find_predecessor_award with the wrong agency) while search_past_contracts was never called (AP6, AP2.r1/r2).
 *   - widen_thin (fix B, Eric: "expand only when the first search is thin, not every result size"): a required
 *     search that came back with almost nothing is run once more, broader.
 *   - ledger (fix C, Eric's priority): records Haiku retrieved and never used (AP5.r2: six DOE awards) are put back
 *     in front of it before it writes; each is used where it changes a move or set aside with a reason.
 *   - open_fit (fix D, Eric: "investigate promising contracts before recommending them, not three arbitrarily"):
 *     the records the draft itself leads with, if never opened, are opened before the plan is final.
 *   - judgment (Eric 2026-12-20, "defining better decision criteria may be more fundamental than mandatory searches"):
 *     the plan's decision criteria are stated before research starts (rank by deadline, exact local buyer and company
 *     fit; check binding barriers; strict date order; the question's company, not the saved profile). In the terminal's
 *     run-1 ablation this one change made the model search on its own for what its moves needed (AP7: 2 -> 9 of 10
 *     Fable records, all before the first draft) and scored 11.56 vs Fable 11.44 (3 wins, 6 losses, 9 pairs).
 *   - digest (Eric 2026-12-20, priority 1 after the miss forensics): a large record list gets a ranked header of the
 *     rows that fit the question, every other row's number and the buying office codes, before the full result
 *     (digest.ts). 117 of 278 records Fable cited and Haiku left out were already in Haiku's own results.
 *   - search_args (priority 2): the search arguments Fable used and Haiku did not, stated before research, filled in
 *     from the question: place of performance, the buying office by its code, 4-digit NAICS and PSC, short keywords,
 *     40+ rows, events 9 months ahead, the leaned-on award opened (digest.ts searchArgsMethod).
 *   - leads (priority 3): once, before the plan is final, buying offices that this turn's records tie to the
 *     customer's place and that no search used yet are searched by code (digest.ts officeLeads).
 *   - key_records (step 13 follow-up): before the final step, the records that match the customer's place and trade but
 *     are not in the draft go to the writer in the evidence-ledger shape: use each in a move or say in one line why
 *     not; no tool calls (digest.ts keyRecords).
 */
import { extractIds } from '@/lib/chat/eval/grade';
import type { Req, ToolCallEvidence } from './requirements';

export type HarnessFeature = 'history_strict' | 'widen_thin' | 'ledger' | 'open_fit' | 'judgment' | 'digest' | 'search_args' | 'leads' | 'key_records';
export const HARNESS_FEATURES: readonly HarnessFeature[] = ['history_strict', 'widen_thin', 'ledger', 'open_fit', 'judgment', 'digest', 'search_args', 'leads', 'key_records'];

type Env = Record<string, string | undefined>;

/** ASK_MINDY_HARNESS_FEATURES: comma list of feature names; unknown names are ignored. */
export function harnessFeatures(env: Env = process.env): Set<HarnessFeature> {
  const want = (env.ASK_MINDY_HARNESS_FEATURES || '').split(',').map((s) => s.trim().toLowerCase());
  return new Set(HARNESS_FEATURES.filter((f) => want.includes(f)));
}

// ---- judgment: decision criteria before research ------------------------------------------------------------------

/** Added to the research method for action plans. It states what a good plan decides, so research serves those moves. */
export const PLAN_JUDGMENT_METHOD = [
  'How to judge this action plan (decide this before you research, then research what these decisions need):',
  '1. Lead with the decision. Open with two or three sentences: what this company should do first, at which exact buying office, and why it can win (or why teaming comes first). Then give three moves, ranked by deadline urgency, then exact local buyer fit, then company size and eligibility fit.',
  '   - Move 1 is the highest-leverage action now: an eligible open notice due soon (with the portal, submission rules and contracting officer read from the notice itself), or, if none is open, outreach to the exact local buying office or the soonest right-sized recompete.',
  '   - Never lead with an out-of-area office when records exist for the exact city or installation. Never present an expired contract as an active bid. Never tell a small firm to prime a very large vehicle; turn it into a named subcontracting or teaming move.',
  '2. Check the barriers that bind this buyer and this company, and turn each into a move (at most three, under Risks): VA Veterans First and SDVOSB priority, mandatory sources (AbilityOne), 8(a), HUBZone, WOSB and SDVOSB set-aside rules, schedule or IDIQ vehicle access, and past-performance scale. When a barrier blocks a prime bid, name the specific prime or set-aside holder to team with, from the records.',
  '3. Dates in strict order. Check every deadline and contract end date against today. Order the timeline from soonest to latest, never put an earlier date inside a later month, and never list a past date as an upcoming deadline.',
  '4. The company is the one in the question. When the question or an attached file describes the company (trade, size, city or state, certifications), plan for that company only, and do not bring in states, codes or details from a saved company profile.',
].join('\n');

// ---- A: history_strict ---------------------------------------------------------------------------------------------

/** Tools that return a buyer's past awards and orders themselves, not a list of companies or one predecessor guess. */
export const STRICT_HISTORY_TOOLS = ['search_past_contracts', 'search_idv_contracts', 'get_award_detail'];

/** The plan's past-awards line counts only a real past-award search. Other requirements are copied unchanged. */
export function strictHistory(reqs: Req[]): Req[] {
  return reqs.map((x) => (x.id === 'history'
    ? { ...x, need: `${x.need}. Search the buyer's past awards and orders themselves (search_past_contracts); a list of capable companies or one predecessor lookup does not show who did the work`, tools: [...STRICT_HISTORY_TOOLS] }
    : { ...x, tools: [...x.tools] }));
}

// ---- record ids in tool results -----------------------------------------------------------------------------------

/** An entity id (UEI) written after any key or label ending in "uei": recipientUei, incumbent_uei, "UEI: ...". */
// The separator never crosses a table cell, bracket or line, so a real 12-character PIID next to "(no UEI) |" survives (Neon).
const UEI_VALUE = /uei[ \t:="'\\#*]{1,6}([A-Z0-9]{12})(?![A-Z0-9-])/gi;
const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const compact = (s: string) => s.replace(/-/g, '').toUpperCase();

/**
 * Contract and solicitation numbers (uppercase PIID shapes), once each, in order of first appearance. Never UUIDs (any
 * case), SAM hex ids or entity ids (UEI): a value that appears anywhere after a UEI key or label is an entity, not a
 * record (Neon + Codex review of #3534: `recipientUei` / `incumbent_uei` had slipped past a word-boundary check).
 */
export function recordIdsIn(text: string): string[] {
  const ueis = new Set([...text.matchAll(UEI_VALUE)].map((m) => m[1].toUpperCase()));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of extractIds(text)) {
    if (!/^[A-Z0-9-]+$/.test(id) || /^[0-9A-F]{32}$/.test(id) || UUID.test(id) || ueis.has(id)) continue;
    const k = compact(id);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(id);
  }
  return out;
}
const ok = (calls: ToolCallEvidence[]) => calls.filter((c) => !c.is_error);

// ---- B: widen_thin -------------------------------------------------------------------------------------------------

/**
 * The record-list searches whose size can say "thin", per requirement. Company lists (find_capable_contractors) and
 * one-record lookups (find_predecessor_award, get_award_detail) never count: zero contract numbers there is not a thin
 * market (Neon review of #3534).
 */
const THIN_TOOLS: Record<string, ReadonlySet<string>> = {
  open: new Set(['find_opportunities', 'search_sam_opportunities', 'search_agency_opps_by_office']),
  recompete: new Set(['find_opportunities', 'get_expiring_contracts', 'match_recompete_sow']),
  history: new Set(['search_past_contracts', 'search_idv_contracts', 'get_contractor_award_history']),
};
export const THIN_AT = 1;

/**
 * The part of a result that answers one requirement. find_opportunities returns every horizon in one payload, so open
 * notices count only horizons.open_now and recompetes only horizons.coming_back (Codex + Neon review of #3534).
 */
function resultFor(reqId: string, c: ToolCallEvidence): string[] {
  let data: unknown;
  try { data = JSON.parse(c.result_excerpt); } catch { return rowKeys(c.result_excerpt); /* not JSON: count the whole result */ }
  if (c.tool === 'find_opportunities' && (reqId === 'open' || reqId === 'recompete')) {
    const h = (data as { horizons?: Record<string, unknown> } | null)?.horizons;
    if (h && typeof h === 'object') data = h[reqId === 'open' ? 'open_now' : 'coming_back'] ?? null;
  }
  const keys: string[] = [];
  const rest = noticeRows(withoutNested(data), keys);
  return [...keys, ...rowKeys(JSON.stringify(rest))];
}
const AWARD_KEY = /CONT_(?:AWD|IDV)_[A-Za-z0-9_-]+/g;

/**
 * One key per search row: its contract or solicitation number. An award key (generatedId, usaSpendingUrl) also names
 * the parent vehicle, so it never counts (Codex).
 */
function rowKeys(text: string): string[] {
  return recordIdsIn(text.replace(AWARD_KEY, ' ')).map(compact);
}

/**
 * A SAM notice row (it has notice_id) counts once: by its solicitation number when it has one, else by its notice id
 * (Codex review of #3534). Its key goes in `keys` and the row is taken out of what is counted afterwards.
 */
function noticeRows(v: unknown, keys: string[]): unknown {
  if (Array.isArray(v)) return v.map((x) => noticeRows(x, keys));
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  const nid = o.notice_id ?? o.noticeId;
  if (typeof nid === 'string' && nid) {
    const own = Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'notice_id' && k !== 'noticeId'));
    keys.push(rowKeys(JSON.stringify(own))[0] ?? `notice:${nid.toLowerCase()}`);
    return null;
  }
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, noticeRows(x, keys)]));
}

/** Rows only: status checks, successors, parents and candidates nested in a row are not search hits (Codex review of #3534). */
const NESTED_KEYS = new Set(['status_checks', 'status_check', 'successor', 'successors', 'parent_award', 'parent', 'candidates']);
function withoutNested(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutNested);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !NESTED_KEYS.has(k)).map(([k, x]) => [k, withoutNested(x)]));
  return v;
}

/**
 * Core list requirements whose record-list searches together returned at most THIN_AT records (none found counts).
 * When the model already ran one of those searches twice it adapted on its own, so it is not asked again.
 */
export function thinRequirements(reqs: Req[], calls: ToolCallEvidence[]): Req[] {
  return reqs.filter((req) => {
    const list = THIN_TOOLS[req.id];
    if (!req.core || !list) return false;
    const used = ok(calls).filter((c) => req.tools.includes(c.tool) && list.has(c.tool));
    if (!used.length) return false;
    if (used.some((c, i) => used.findIndex((x) => x.tool === c.tool) !== i)) return false;
    return new Set(used.flatMap((c) => resultFor(req.id, c))).size <= THIN_AT;
  });
}

export function widenStep(thin: Req[], draft: string): string {
  return [
    'Mindy evidence check: a required search came back with almost nothing, which usually means the search was narrower than the market:',
    ...thin.map((x) => `- ${x.need}`),
    'Run each one once more, broader, choosing what fits what you learned: a 4-digit industry code instead of 6 digits, the service code (PSC) for this work, the parent agency instead of one office, or no place filter. Do not repeat the same call. If the broader search is also thin, that is the answer.',
    'Then return your answer. Your current draft is below. Keep every specific record in it and add what the new evidence shows.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

// ---- C: ledger -----------------------------------------------------------------------------------------------------

const OPEN_TOOLS = new Set(['find_opportunities', 'search_sam_opportunities', 'search_agency_opps_by_office', 'lookup_solicitation']);
const RECOMPETE_TOOLS = new Set(['get_expiring_contracts', 'get_solicitation_incumbent', 'find_predecessor_award', 'match_recompete_sow']);
const HISTORY_TOOLS = new Set(['search_past_contracts', 'search_idv_contracts', 'get_award_detail', 'get_buying_offices']);
export const LEDGER_MAX = 8;

export type LedgerItem = { id: string; tool: string; context: string; score: number };

/**
 * A short, readable line of the result around the record: its title, dates, amount, holder. The first occurrence that
 * is not a USAspending award key (CONT_AWD_..., which carries no title or buyer) is used when there is one.
 */
function contextOf(text: string, id: string): string {
  let at = text.indexOf(id);
  for (let i = at; i >= 0; i = text.indexOf(id, i + 1)) {
    if (!/CONT_(?:AWD|IDV)_[A-Za-z0-9_-]{0,40}$/.test(text.slice(Math.max(0, i - 40), i))) { at = i; break; }
  }
  const raw = text.slice(Math.max(0, at - 60), at + id.length + 160);
  return raw.replace(/\\"/g, '"').replace(/["{}[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Records the tools returned that the draft does not mention, most decision-relevant first. Ranking is code, not a
 * model: open notices and contracts coming back (3) over past awards (2) over anything else (1); +1 when two or more
 * calls returned it (it sits at the centre of the market); +1 when it was in the first five records of its list.
 */
export function unusedRecords(draft: string, calls: ToolCallEvidence[], max = LEDGER_MAX): LedgerItem[] {
  const used = new Set(recordIdsIn(draft).map(compact));
  const seen = new Map<string, LedgerItem & { hits: number; first: number }>();
  let order = 0;
  for (const c of ok(calls)) {
    recordIdsIn(c.result_excerpt).forEach((id, rank) => {
      const k = compact(id);
      if (used.has(k)) return;
      const score = (OPEN_TOOLS.has(c.tool) || RECOMPETE_TOOLS.has(c.tool) ? 3 : HISTORY_TOOLS.has(c.tool) ? 2 : 1) + (rank < 5 ? 1 : 0);
      const cur = seen.get(k);
      if (!cur) seen.set(k, { id, tool: c.tool, context: contextOf(c.result_excerpt, id), score, hits: 1, first: order++ });
      else { cur.hits++; if (score > cur.score) Object.assign(cur, { score, tool: c.tool, context: contextOf(c.result_excerpt, id) }); }
    });
  }
  return [...seen.values()]
    .map((x) => ({ ...x, score: x.score + (x.hits >= 2 ? 1 : 0) }))
    .sort((a, b) => b.score - a.score || a.first - b.first)
    .slice(0, max)
    .map(({ id, tool, context, score }) => ({ id, tool, context, score }));
}

/** The ledger block: put back in front of the writer, never a tool call. */
export function ledgerBlock(items: LedgerItem[]): string {
  return [
    'Evidence ledger: these records were in your tool results but are not in your draft. Account for each one:',
    ...items.map((x) => `- ${x.id} (${x.tool}): ${x.context}`),
    'If a record changes a move (a nearer deadline, a better fit for this company, the real incumbent, a better first contact), use it in the plan and say why it ranks where it does.',
    'Otherwise list it once under a short closing heading "Also reviewed" as the record number and a reason of at most eight words (wrong trade, outside the area, too large, already ended, not open to this company). Do not pad the plan with records that change nothing.',
    'Do not call more tools for this.',
  ].join('\n');
}

export function ledgerStep(items: LedgerItem[], draft: string): string {
  return [
    'Before you finish:',
    ledgerBlock(items),
    'Return the full answer, starting from your draft below.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

// ---- D: open_fit ---------------------------------------------------------------------------------------------------

const OPENERS = new Set(['get_award_detail', 'lookup_solicitation', 'get_solicitation_documents', 'get_solicitation_incumbent']);
export const OPEN_FIT_MAX = 3;

/**
 * The records the draft leads with (first named, in order) that came from a list and were never opened. These are the
 * moves the plan is built on, so they are the ones to check: still open, the real incumbent, the right buyer.
 */
export function unopenedLeads(draft: string, calls: ToolCallEvidence[], max = OPEN_FIT_MAX): string[] {
  const okCalls = ok(calls);
  const listed = new Set(okCalls.filter((c) => !OPENERS.has(c.tool)).flatMap((c) => recordIdsIn(c.result_excerpt).map(compact)));
  const opened = new Set(okCalls.filter((c) => OPENERS.has(c.tool)).flatMap(openedRecord).map(compact));
  const out: string[] = [];
  for (const id of recordIdsIn(draft)) {
    const k = compact(id);
    if (!listed.has(k) || opened.has(k) || out.some((x) => compact(x) === k)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The record an opener call actually inspected: the ids in its arguments, or (no arguments recorded) the first record
 * in its result. Never every id in the result: an award detail also lists its parent award and successor candidates,
 * which were not opened (Codex review of #3534).
 */
function openedRecord(c: ToolCallEvidence): string[] {
  // One record per call: an award key CONT_AWD_<order>_..._<parent IDV>_... names the order first, never the parent (Neon).
  const fromArgs = c.args == null ? [] : recordIdsIn(JSON.stringify(c.args).toUpperCase()).slice(0, 1);
  return fromArgs.length ? fromArgs : recordIdsIn(c.result_excerpt).slice(0, 1);
}

export function openFitStep(ids: string[], draft: string): string {
  return [
    `Mindy evidence check: your plan leads with ${ids.join(', ')}, and none of them has been opened. Before recommending them, open each one (get_award_detail for a contract or order, lookup_solicitation for a notice) and check that it is still open or still coming back, who holds it, the buyer, the dates and the amount.`,
    'If what you find changes the order of the moves, change it and say why. If a record no longer fits, drop it and say so in one line.',
    'Then return your answer. Your current draft is below.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}
