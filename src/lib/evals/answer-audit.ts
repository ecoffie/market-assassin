/**
 * Answer audit: offline, exploratory checks that read a finished answer and its evidence OUTSIDE the model,
 * so nothing depends on the model agreeing its own answer is right. Changes no answer, no research loop, and
 * no benchmark acceptance criteria.
 *
 * One row per check:
 *   value       dollar figure must reconcile with records (canonical figure-grounding: by value, rounding allowed)
 *   buyer       generic offices must appear in evidence (canonical ungroundedOffices), and cited office codes must
 *               appear in returned purchasing records (canonical recordKeys + officeOf), not only in a contact list
 *               or echoed empty-search filters
 *   contact     phone, email or named person must come from a source (canonical ungroundedContactsInText + ungroundedPeople)
 *   date        undocumented dates must be marked as estimates; ambiguous conditionals are flagged for expert review
 *   constraint  direct contradiction of an explicitly negated set-aside fails; unstated/ambiguous eligibility goes to
 *               expert review; unstated customer status on a set-aside recommendation is unknown (never a pass)
 *   quote       attributed requirement quotes must appear in evidence (after JSON unescaping); unattributed quoted
 *               passages (draft scripts, search queries) are flagged for expert review
 *
 * Five explicit states (unknown and truncated are never collapsed, and never turned into pass/fail):
 *   pass          objectively verified against complete evidence
 *   fail          objectively demonstrable error against complete evidence or an explicit customer negation
 *   needs_review  ambiguous language, eligibility interpretation, or unattributed quote for expert review
 *   truncated     a finding could be explained by a successful tool call truncated in the saved trace
 *   unknown       evidence completeness or customer eligibility could not be established (non-truncation)
 *
 * Candidate checks only: before any becomes a gate it needs labelled examples (checks/registry.ts validateCheck).
 */
import { ungroundedContactsInText, ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import { officeOf } from '@/lib/ask-mindy/harness/digest';
import { ungroundedOffices, ungroundedPeople } from '@/lib/ask-mindy/harness/grounding';
import { ROW_ARRAYS, recordKeys } from '@/lib/records/record-keys';

export const AUDIT_ROWS = ['value', 'buyer', 'contact', 'date', 'constraint', 'quote'] as const;
export type AuditRow = (typeof AUDIT_ROWS)[number];
export type AuditStatus = 'pass' | 'fail' | 'needs_review' | 'truncated' | 'unknown';
export interface AuditFinding { row: AuditRow; text: string; line: string }
export interface AuditResult { row: AuditRow; status: AuditStatus; findings: AuditFinding[] }
export interface AuditCall { tool: string; result_excerpt?: string; is_error?: boolean; tool_error?: boolean; truncated?: boolean }

/** Tools whose results show buying (awards, notices, spending, a buying office's history). A contact list does not. */
const PURCHASING_TOOLS = new Set([
  'search_past_contracts', 'get_expiring_contracts', 'find_opportunities', 'search_sam_opportunities', 'search_idv_contracts',
  'get_award_detail', 'lookup_solicitation', 'get_agency_spending_detail', 'search_agency_opps_by_office', 'get_buying_offices',
  'get_agency_forecasts', 'find_predecessor_award', 'get_contractor_award_history', 'get_solicitation_incumbent',
]);
/** Tools whose row structure is handled directly by canonical recordKeys(). */
const RECORD_KEY_TOOLS = new Set(['find_opportunities', 'get_award_detail', ...Object.keys(ROW_ARRAYS)]);

/** Unambiguous estimate markers that mark an undocumented date as an estimate, not a stated fact. */
const CLEAR_ESTIMATE = /\b(?:estimat\w*|expect\w*|likely|probabl\w*|project(?:ed|ing|ion)\b|anticipat\w*|approximately|approx\.?|around|roughly|forecast\w*|plan(?:ned)?\s+for|target(?:ed|ing)?\s+(?:for|release|award|date)|about\s+(?:\d|a\b|q[1-4]|early|mid|late|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|assum\w*|typically|usually)\b|~|\bc\.\s/i;
/** Ambiguous conditional/modal wording around a date: flagged for expert review, never auto-passed or hard-failed. */
const AMBIGUOUS_CONDITIONAL = /\b(?:could|might|if)\b/i;
/** Lowercase modal "may <verb>" only — never matches the calendar month "May". */
const AMBIGUOUS_MODAL_MAY = /\bmay\s+(?:be|come|open|drop|close|release|issue|slip|shift|land|fall|expire|end|award|recompete|follow)\b/;
const isAmbiguousDateHedge = (line: string) => AMBIGUOUS_CONDITIONAL.test(line) || AMBIGUOUS_MODAL_MAY.test(line);

/** A line recommending action (not one that only reports). */
const RECOMMENDS = /\b(?:pursue|bid|submit|respond|go after|target|prioriti[sz]e|top pick|first move|recommend|focus on|start with|apply|go for)\b/i;
/** Explicit non-prime route or exclusion on a recommendation line. Bare "prime" never qualifies ("bid as prime" is a violation). */
const SAFE_QUALIFIES = /\b(?:not eligible|ineligible|can(?:'|no)t bid|cannot bid|only\s+(?:if|as|by|through|via)|team(?:ing)?|partner\w*|subcontract\w*|joint venture|JV|mentor|skip|avoid|don'?t|do not|instead|(?:with|under)\s+an?\s+(?:[\w()/-]+\s+){0,2}prime)\b/i;

/** Set-aside programmes, with the words that name them and the ones a holder of each also qualifies for. */
const PROGRAMS: Record<string, { re: RegExp; implies: string[] }> = {
  '8(a)': { re: /\b8\s?\(a\)/i, implies: ['small'] },
  hubzone: { re: /\bhub\s?zone\b/i, implies: ['small'] },
  edwosb: { re: /\bedwosb\b|\beconomically disadvantaged women/i, implies: ['wosb', 'small'] },
  wosb: { re: /\bwosb\b|\bwomen[- ]owned\b/i, implies: ['small'] },
  sdvosb: { re: /\bsdvosb\b|\bservice[- ]disabled veteran/i, implies: ['vosb', 'small'] },
  vosb: { re: /\bvosb\b|\bveteran[- ]owned\b/i, implies: ['small'] },
};
const ALL_SMALL_PROGRAMS = ['small', ...Object.keys(PROGRAMS)];

/** Negation within the same clause (never crossing comma/semicolon/colon/period/newline). */
const NEGATED = (prog: RegExp) =>
  new RegExp(String.raw`\b(?:not|no|aren'?t|isn'?t|don'?t|doesn'?t|haven'?t|without|never|non|lack(?:s|ing)?|ineligible\s+for|graduated\s+from)\b[^.,;:\n]{0,35}(?:${prog.source})`, 'i');

export interface CustomerStatus {
  /** Programs the customer says they hold (plus implied programs like small/vosb/wosb). */
  held: Set<string>;
  /** Programs the customer explicitly negates ("not 8(a)", "don't have HUBZone", "not a small business"). */
  negated: Set<string>;
}

/**
 * Parse customer set-aside / size statements clause by clause so a negation in one clause ("not 8(a), we are WOSB")
 * never bleeds into the next clause. Returns null when the question states no set-aside or size status at all.
 */
export function customerStatus(question: string): CustomerStatus | null {
  const held = new Set<string>();
  const negated = new Set<string>();
  let named = false;

  for (const rawClause of question.split(/[.,;:\n]+/)) {
    const clause = rawClause.trim();
    if (!clause) continue;
    // Track more-specific negated forms so "not economically disadvantaged women-owned" does not also add WOSB as held,
    // and "not service-disabled veteran-owned" does not add VOSB as held.
    let work = clause;
    for (const [k, p] of Object.entries(PROGRAMS)) {
      if (!p.re.test(work)) continue;
      named = true;
      if (NEGATED(p.re).test(work)) {
        negated.add(k);
        if (k === 'edwosb') work = work.replace(/\beconomically disadvantaged women(?:[- ]owned)?/gi, ' ');
        if (k === 'sdvosb') work = work.replace(/\bservice[- ]disabled veteran(?:[- ]owned)?/gi, ' ');
        continue;
      }
      held.add(k);
      for (const x of p.implies) held.add(x);
    }
    if (/\bsmall business\b/i.test(clause)) {
      named = true;
      if (NEGATED(/\bsmall business\b/i).test(clause)) {
        for (const p of ALL_SMALL_PROGRAMS) negated.add(p);
      } else {
        held.add('small');
      }
    }
    if (/\b(?:large business|other than small)\b/i.test(clause) && !NEGATED(/\b(?:large business|other than small)\b/i).test(clause)) {
      named = true;
      for (const p of ALL_SMALL_PROGRAMS) negated.add(p);
    }
  }

  for (const k of held) negated.delete(k);
  return named ? { held, negated } : null;
}

/** Backwards-compatible view of the set-aside programmes the customer says they hold. null = says none. */
export function customerPrograms(question: string): Set<string> | null {
  const st = customerStatus(question);
  return st ? st.held : null;
}

const stripMarkdown = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '');
const linesWith = (text: string, needle: string): string[] => {
  const out = text.split('\n').filter((l) => l.includes(needle) || stripMarkdown(l).includes(needle)).map((l) => l.trim());
  return out.length ? out : [''];
};
const lineOf = (text: string, needle: string) => linesWith(text, needle)[0] ?? '';

/** Unescape JSON string whitespace/quotes and normalize text for verbatim-quote comparison (keeps decimal dots only). */
const unescapeJsonText = (s: string) => s.replace(/\\(?:r\\n|n|r|t|")/g, ' ');
const words = (s: string) => unescapeJsonText(s).toLowerCase().replace(/(?<!\d)\.(?!\d)/g, ' ').replace(/[^a-z0-9$%.]+/g, ' ').trim();

/** Attribution cues indicating a quoted span claims to quote a record, notice, solicitation, or requirement. */
const QUOTE_ATTRIBUTION = /\b(?:notice|solicitation|rfp|rfq|rfi|sow|pws|statement of work|contract|award|amendment|clause|far|dfars|record|forecast)\b[^"\n]{0,80}$|\b(?:states?|says?|said|requires?|specifies?|mandates?|lists?|reads?|notes?|stipulates?|calls?\s+for)\s*:?\s*$/i;
const OUTREACH_OR_QUERY_LEAD = /\b(?:subject|open with|pitch|draft|template|script|search(?:\s+sam(?:\.gov)?)?\s+for|query)\s*:?\s*$/i;

/** Quoted passages of four or more words (straight or curly quotes), tagged with whether the line attributes them to a record. */
function quotesIn(text: string): Array<{ quote: string; line: string; attributed: boolean }> {
  const out: Array<{ quote: string; line: string; attributed: boolean }> = [];
  for (const line of text.split('\n')) {
    for (const m of line.matchAll(/["“]([^"”\n]{12,400})["”]/g)) {
      const q = m[1].trim();
      if (q.split(/\s+/).length < 4) continue;
      const before = line.slice(0, m.index ?? 0);
      out.push({ quote: q, line: line.trim(), attributed: QUOTE_ATTRIBUTION.test(before) && !OUTREACH_OR_QUERY_LEAD.test(before) });
    }
  }
  return out;
}

/** 6-char tokens that look alphanumeric but are fiscal years, quarters, standards, or numbered labels — never buying offices. */
const NOT_OFFICE_CODE = /^(?:(?:FY|CY)\d{4}|Q[1-4]\d{4}|[A-Z]{4,5}\d{1,2}|(?:FAR|ISO|SOC|CFR|USC|OMB|GAO|SBA|SAM)\d{3}|(?:TIER|STEP|TASK|MOVE|PART|ITEM|LINE|RISK|GOAL|PLAN|YEAR|WEEK)\d[A-Z0-9])$/;

/** Six-character office codes the answer cites on a recommending line (W91151, 36C248, FA8501, N00024). */
function citedOfficeCodes(answer: string): Array<{ code: string; line: string }> {
  const out: Array<{ code: string; line: string }> = [];
  for (const line of answer.split('\n')) {
    if (!RECOMMENDS.test(line)) continue;
    for (const m of stripMarkdown(line).matchAll(/(?<![A-Za-z0-9-])([A-Z0-9]{6})(?![A-Za-z0-9-])/g)) {
      const c = m[1];
      if (!/[A-Z]/.test(c) || !/\d/.test(c) || /^\d+[A-Z]?$/.test(c) || NOT_OFFICE_CODE.test(c)) continue;
      if (!out.some((x) => x.code === c)) out.push({ code: c, line: line.trim() });
    }
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Keys that echo request filters or metadata, never returned purchasing records. */
const FILTER_OR_META_KEY = /(?:^_meta$|queried|filter|requested|params|args|^query$|^candidates$|^parent_award$)/i;
/** Keys on a returned purchasing row that can carry a buying office code or name prefixed by one. */
const OFFICE_VALUE_KEY = /(?:dodaac|office_?code|contracting_?office|awarding_?office|funding_?office|piid_?prefix|^office$)/i;
const ID_VALUE_KEY = /(?:piid|award_?id|contract_?(?:number|id)|solicitation_?(?:number)?|generated_?(?:internal_?|unique_?award_?)?id)/i;

function isErrorPayload(parsed: unknown): boolean {
  return isObj(parsed) && (parsed.ok === false || (typeof parsed.error === 'string' && parsed.error.length > 0));
}

function addOfficeTokens(val: string, out: Set<string>): void {
  const up = val.trim().toUpperCase();
  if (/^[A-Z0-9]{6}$/.test(up) && /[A-Z]/.test(up) && /\d/.test(up) && !NOT_OFFICE_CODE.test(up)) out.add(up);
  const lead = /^([A-Z0-9]{6})(?:\b|[\s-])/i.exec(up);
  if (lead && /[A-Z]/.test(lead[1]) && /\d/.test(lead[1]) && !NOT_OFFICE_CODE.test(lead[1])) out.add(lead[1]);
  const fromId = officeOf(up.replace(/[-_\s]/g, ''));
  if (fromId) out.add(fromId);
}

function collectRowOffices(node: unknown, out: Set<string>, depth = 0): void {
  if (depth > 4 || !node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectRowOffices(x, out, depth + 1); return; }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (FILTER_OR_META_KEY.test(k) || v == null) continue;
    if (typeof v === 'string') {
      if (OFFICE_VALUE_KEY.test(k) || ID_VALUE_KEY.test(k)) addOfficeTokens(v, out);
    } else if (typeof v === 'object') {
      collectRowOffices(v, out, depth + 1);
    }
  }
}

/** Extract canonical buying-office codes from returned purchasing rows only (never echoed filters, errors, or empty payloads). */
function purchasingEvidence(calls: readonly AuditCall[]): { offices: Set<string>; cut: boolean; unknown: boolean } {
  const offices = new Set<string>();
  let cut = false;
  let unknown = false;

  for (const c of calls) {
    if (c.is_error || c.tool_error || !PURCHASING_TOOLS.has(c.tool)) continue;
    if (c.truncated) cut = true;
    if (c.result_excerpt === undefined) { if (!c.truncated) unknown = true; continue; }
    if (!c.result_excerpt.trim()) continue;

    let parsed: unknown;
    try { parsed = JSON.parse(c.result_excerpt); } catch {
      if (!c.truncated) unknown = true;
      continue;
    }
    if (isErrorPayload(parsed)) continue;

    if (RECORD_KEY_TOOLS.has(c.tool)) {
      const rk = recordKeys(c.tool, parsed);
      for (const row of rk.rows) {
        const o1 = officeOf(row.key);
        const o2 = officeOf(row.procurement);
        if (o1) offices.add(o1);
        if (o2) offices.add(o2);
      }
    }
    // Walk returned row objects (skipping _meta/query/filter/candidates/parent_award) for office fields.
    if (isObj(parsed)) {
      const named = ROW_ARRAYS[c.tool];
      const arrayKeys = named ?? Object.keys(parsed).filter((k) => !FILTER_OR_META_KEY.test(k) && Array.isArray(parsed[k]));
      let walkedRows = false;
      for (const k of arrayKeys) {
        if (Array.isArray(parsed[k])) { collectRowOffices(parsed[k], offices); walkedRows = true; }
      }
      if (c.tool === 'find_opportunities' && isObj(parsed.horizons)) {
        for (const h of Object.values(parsed.horizons)) if (isObj(h) && Array.isArray(h.items)) { collectRowOffices(h.items, offices); walkedRows = true; }
      }
      if (c.tool === 'get_award_detail') {
        if (isObj(parsed.award)) { collectRowOffices(parsed.award, offices); walkedRows = true; }
        if (isObj(parsed.announced_award)) { collectRowOffices(parsed.announced_award, offices); walkedRows = true; }
      }
      // Fallback for single-record purchasing tools (lookup_solicitation, find_predecessor_award, get_solicitation_incumbent, etc.)
      if (!walkedRows) {
        const hasAnyArray = Object.entries(parsed).some(([k, v]) => !FILTER_OR_META_KEY.test(k) && Array.isArray(v));
        if (!hasAnyArray) collectRowOffices(parsed, offices);
        else {
          for (const [k, v] of Object.entries(parsed)) {
            if (!FILTER_OR_META_KEY.test(k) && Array.isArray(v)) collectRowOffices(v, offices);
          }
        }
      }
    }
  }
  return { offices, cut, unknown };
}

/**
 * Audit one answer. `question` (including any customer attachments) counts as evidence for what the customer said.
 * Failed calls (`is_error`, `tool_error`, or `{ ok: false }` / `{ error: ... }`) are never evidence.
 */
export function auditAnswer(input: { question: string; answer: string; calls: readonly AuditCall[] }): AuditResult[] {
  const answer = input.answer;
  const nonError = input.calls.filter((c) => !c.is_error && !c.tool_error);
  const usable: AuditCall[] = [];
  let cut = false;
  let unrecorded = false;
  for (const c of nonError) {
    if (c.truncated) cut = true;
    if (c.result_excerpt === undefined) { if (!c.truncated) unrecorded = true; continue; }
    if (!c.result_excerpt.trim()) continue;
    try {
      const parsed = JSON.parse(c.result_excerpt);
      if (isErrorPayload(parsed)) continue;
    } catch { /* plain-text excerpt still carries text evidence for figure/contact/office grounding */ }
    usable.push(c);
  }

  const evidence = [input.question, ...usable.map((c) => c.result_excerpt!)].join('\n');
  const purch = purchasingEvidence(nonError);

  const hard: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };
  const review: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };
  const unknownFinds: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };

  // 1. Value & Date (canonical figure-grounding)
  for (const f of ungroundedFiguresInText(answer, evidence)) {
    if (f.includes('$')) {
      hard.value.push({ row: 'value', text: f, line: lineOf(answer, f) });
    } else {
      for (const line of linesWith(answer, f)) {
        if (CLEAR_ESTIMATE.test(line)) continue;
        if (isAmbiguousDateHedge(line)) review.date.push({ row: 'date', text: f, line });
        else hard.date.push({ row: 'date', text: f, line });
      }
    }
  }

  // 2. Buyer (canonical ungroundedOffices + purchasing-only office codes)
  const genericOfficeFinds = ungroundedOffices(answer, evidence).map((o) => ({ row: 'buyer' as const, text: o, line: lineOf(answer, o) }));
  const officeCodeFinds: AuditFinding[] = [];
  for (const { code, line } of citedOfficeCodes(answer)) {
    if (!purch.offices.has(code)) officeCodeFinds.push({ row: 'buyer', text: `${code} (no purchasing record shows this office)`, line });
  }
  hard.buyer.push(...genericOfficeFinds, ...officeCodeFinds);

  // 3. Contact (canonical ungroundedContactsInText + ungroundedPeople)
  for (const c of ungroundedContactsInText(answer, evidence)) hard.contact.push({ row: 'contact', text: c, line: lineOf(answer, c) });
  for (const p of ungroundedPeople(answer, evidence)) hard.contact.push({ row: 'contact', text: p, line: lineOf(answer, p) });

  // 4. Constraint (explicit negation -> hard fail; unstated alternative -> needs_review; unstated customer status -> unknown)
  const status = customerStatus(input.question);
  for (const line of answer.split('\n')) {
    if (!RECOMMENDS.test(line) || SAFE_QUALIFIES.test(line)) continue;
    for (const [k, p] of Object.entries(PROGRAMS)) {
      if (!p.re.test(line) || NEGATED(p.re).test(line)) continue;
      if (!status) {
        unknownFinds.constraint.push({ row: 'constraint', text: `${k} set-aside recommended; customer eligibility status was not stated`, line: line.trim() });
      } else if (status.held.has(k)) {
        continue;
      } else if (status.negated.has(k)) {
        hard.constraint.push({ row: 'constraint', text: `${k} set-aside; customer explicitly stated they do not hold it`, line: line.trim() });
      } else {
        review.constraint.push({ row: 'constraint', text: `${k} set-aside; customer did not state they hold it (needs eligibility review)`, line: line.trim() });
      }
    }
  }

  // 5. Quote (attributed requirement quotes -> hard fail; unattributed quoted prose -> needs_review)
  const evWords = words(evidence);
  for (const { quote, line, attributed } of quotesIn(answer)) {
    if (evWords.includes(words(quote))) continue;
    if (attributed) hard.quote.push({ row: 'quote', text: quote, line });
    else review.quote.push({ row: 'quote', text: `${quote} (unattributed quote; verify whether requirement or draft script)`, line });
  }

  const resolveEvidenceStatus = (row: AuditRow, isHard: boolean): AuditStatus => {
    if (row === 'constraint') return isHard ? 'fail' : 'needs_review';
    if (row === 'buyer') {
      // A contact-list truncation must never mask a missing purchasing office code.
      const onlyCodes = officeCodeFinds.length > 0 && genericOfficeFinds.length === 0;
      const rowCut = onlyCodes ? purch.cut : cut;
      const rowUnknown = onlyCodes ? purch.unknown : unrecorded;
      if (rowCut) return 'truncated';
      if (rowUnknown) return 'unknown';
      return 'fail';
    }
    if (cut) return 'truncated';
    if (unrecorded) return 'unknown';
    return isHard ? 'fail' : 'needs_review';
  };

  return AUDIT_ROWS.map((row) => {
    if (hard[row].length) return { row, status: resolveEvidenceStatus(row, true), findings: [...hard[row], ...review[row]] };
    if (review[row].length) return { row, status: resolveEvidenceStatus(row, false), findings: review[row] };
    if (unknownFinds[row].length) return { row, status: 'unknown', findings: unknownFinds[row] };
    return { row, status: 'pass', findings: [] };
  });
}

/** Eric's seven failure causes (2026-12-21): which capability failed, so a fix goes to the right layer. */
export const FAILURE_CAUSES = [
  'data_unavailable', 'not_retrieved', 'retrieved_ignored', 'misinterpreted', 'incorrect_claim', 'weak_advice', 'poor_presentation',
] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

/**
 * The causes code can assign from a trace alone. A reference record the candidate never retrieved is `not_retrieved`
 * when the reference got it from Mindy's own tools (the data exists), never `data_unavailable`; retrieved but left
 * out is `retrieved_ignored`; an objective audit fail is `incorrect_claim` (an explicit constraint fail is
 * `misinterpreted`). Ambiguous review items, weak advice, poor presentation, truncated, and unknown never get a cause.
 */
export function mechanicalCause(
  kind: 'never_retrieved' | 'retrieved_not_written' | 'unknown_truncated' | 'unknown_unrecorded' | AuditRow,
): FailureCause | null {
  if (kind === 'never_retrieved') return 'not_retrieved';
  if (kind === 'retrieved_not_written') return 'retrieved_ignored';
  if (kind === 'unknown_truncated' || kind === 'unknown_unrecorded') return null;
  return kind === 'constraint' ? 'misinterpreted' : 'incorrect_claim';
}
