/**
 * Answer audit: the checks Eric listed (2026-12-21 13:29Z) that read a finished answer and its evidence OUTSIDE the
 * model, so nothing depends on the model agreeing its own answer is right. It changes no answer and no research loop;
 * it reports. One row per failure kind:
 *
 *   value       a dollar figure must reconcile with the records (figure-grounding: by value, rounding allowed)
 *   buyer       an office the answer recommends must be in the records, and an office code it cites must appear in a
 *               purchasing result (awards, notices, spending, buying offices), not only in a contact list
 *   contact     a phone, email or named person must come from a source
 *   date        a date not in the records must be marked as an estimate ("expected", "likely", "~", ...)
 *   constraint  a recommendation must respect the customer's stated set-aside status (only that constraint is read)
 *   quote       a quoted requirement (4+ words) must be in the evidence word for word
 *
 * Reuses Mindy's own grounding (figure-grounding.ts, harness/grounding.ts); no second implementation. A result is
 * `cannot_verify` when a finding could be explained by a result cut in the trace: unknown, never a pass or a fail.
 * These are candidate checks: before any becomes a gate it needs labelled examples (checks/registry.ts validateCheck).
 */
import { ungroundedContactsInText, ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import { ungroundedOffices, ungroundedPeople } from '@/lib/ask-mindy/harness/grounding';

export const AUDIT_ROWS = ['value', 'buyer', 'contact', 'date', 'constraint', 'quote'] as const;
export type AuditRow = typeof AUDIT_ROWS[number];
export type AuditStatus = 'pass' | 'fail' | 'cannot_verify';
export interface AuditFinding { row: AuditRow; text: string; line: string }
export interface AuditResult { row: AuditRow; status: AuditStatus; findings: AuditFinding[] }
export interface AuditCall { tool: string; result_excerpt?: string; is_error?: boolean; tool_error?: boolean; truncated?: boolean }

/** Tools whose results show buying (awards, notices, spending, a buying office's history). A contact list does not. */
const PURCHASING_TOOLS = new Set([
  'search_past_contracts', 'get_expiring_contracts', 'find_opportunities', 'search_sam_opportunities', 'search_idv_contracts',
  'get_award_detail', 'lookup_solicitation', 'get_agency_spending_detail', 'search_agency_opps_by_office', 'get_buying_offices',
  'get_agency_forecasts', 'find_predecessor_award', 'get_contractor_award_history', 'get_solicitation_incumbent',
]);
/** Words that mark a date or figure as the answer's own estimate, not a documented fact. */
const ESTIMATE = /\b(?:estimat\w*|expect\w*|likely|probabl\w*|project\w*|anticipat\w*|approximately|approx\.?|around|about|roughly|could|may|might|if|forecast\w*|plan(?:ned)? for|target(?:ed)?|assum\w*|typically|usually)\b|~|\bc\.\s/i;
/** A line recommending action (not one that only reports). */
const RECOMMENDS = /\b(?:pursue|bid|submit|respond|go after|target|prioriti[sz]e|top pick|first move|recommend|focus on|start with|apply|go for)\b/i;
/** A line that sets a recommendation aside, or names a way to reach set-aside work without the status. */
const QUALIFIES = /\b(?:not eligible|ineligible|can(?:'|no)t bid|cannot bid|only (?:if|as)|team(?:ing)?|partner\w*|subcontract\w*|joint venture|JV|mentor|prime|skip|avoid|don'?t|do not|instead)\b/i;

/** Set-aside programmes, with the words that name them and the ones a holder of each also qualifies for. */
const PROGRAMS: Record<string, { re: RegExp; implies: string[] }> = {
  '8(a)': { re: /\b8\s?\(a\)/i, implies: ['small'] },
  hubzone: { re: /\bhub\s?zone\b/i, implies: ['small'] },
  edwosb: { re: /\bedwosb\b|\beconomically disadvantaged women/i, implies: ['wosb', 'small'] },
  wosb: { re: /\bwosb\b|\bwomen[- ]owned\b/i, implies: ['small'] },
  sdvosb: { re: /\bsdvosb\b|\bservice[- ]disabled veteran/i, implies: ['vosb', 'small'] },
  vosb: { re: /\bvosb\b|\bveteran[- ]owned\b/i, implies: ['small'] },
};
const NEGATED = (prog: RegExp) => new RegExp(String.raw`\b(?:not|no|aren'?t|isn'?t|without|never|non)\b[^.\n]{0,25}(?:${prog.source})`, 'i');

/** The set-aside programmes the customer says they hold (and those implied), from the question. null = says none. */
export function customerPrograms(question: string): Set<string> | null {
  const held = new Set<string>();
  let named = false;
  for (const [k, p] of Object.entries(PROGRAMS)) {
    if (!p.re.test(question)) continue;
    named = true;
    if (NEGATED(p.re).test(question)) continue;
    held.add(k);
    for (const x of p.implies) held.add(x);
  }
  if (/\bsmall business\b/i.test(question) && !NEGATED(/small business/i).test(question)) { held.add('small'); named = true; }
  return named ? held : null;
}

const lineOf = (text: string, needle: string) => text.split('\n').find((l) => l.includes(needle))?.trim() ?? '';
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9$%.]+/g, ' ').trim();

/** Quoted passages of four or more words (straight or curly quotes). */
function quotesIn(text: string): string[] {
  return [...text.matchAll(/["“]([^"”\n]{12,400})["”]/g)].map((m) => m[1].trim()).filter((q) => q.split(/\s+/).length >= 4);
}

/** Six-character office codes the answer cites on a recommending line (W91151, 36C248, FA8501, N00024). */
function citedOfficeCodes(answer: string): Array<{ code: string; line: string }> {
  const out: Array<{ code: string; line: string }> = [];
  for (const line of answer.split('\n')) {
    if (!RECOMMENDS.test(line)) continue;
    for (const m of line.matchAll(/(?<![A-Za-z0-9-])([A-Z0-9]{6})(?![A-Za-z0-9-])/g)) {
      const c = m[1];
      if (!/[A-Z]/.test(c) || !/\d/.test(c) || /^\d+[A-Z]?$/.test(c)) continue; // a NAICS, year or count is no office
      if (!out.some((x) => x.code === c)) out.push({ code: c, line: line.trim() });
    }
  }
  return out;
}

/**
 * Audit one answer. `question` counts as evidence for what the customer said (their own figures, names, quotes).
 * Failed calls are never evidence.
 */
export function auditAnswer(input: { question: string; answer: string; calls: readonly AuditCall[] }): AuditResult[] {
  const answer = input.answer;
  const ok = input.calls.filter((c) => !c.is_error && !c.tool_error && c.result_excerpt);
  const cut = ok.some((c) => c.truncated);
  const evidence = [input.question, ...ok.map((c) => c.result_excerpt!)].join('\n');
  const purchasing = ok.filter((c) => PURCHASING_TOOLS.has(c.tool)).map((c) => c.result_excerpt!.toUpperCase().replace(/[-_\s]/g, '')).join('\n');
  const found: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };

  for (const f of ungroundedFiguresInText(answer, evidence)) {
    const line = lineOf(answer, f);
    if (f.includes('$')) found.value.push({ row: 'value', text: f, line });
    else if (!ESTIMATE.test(line)) found.date.push({ row: 'date', text: f, line });
  }
  for (const o of ungroundedOffices(answer, evidence)) found.buyer.push({ row: 'buyer', text: o, line: lineOf(answer, o) });
  for (const { code, line } of citedOfficeCodes(answer)) {
    if (!purchasing.includes(code)) found.buyer.push({ row: 'buyer', text: `${code} (no purchasing record shows this office)`, line });
  }
  for (const c of ungroundedContactsInText(answer, evidence)) found.contact.push({ row: 'contact', text: c, line: lineOf(answer, c) });
  for (const p of ungroundedPeople(answer, evidence)) found.contact.push({ row: 'contact', text: p, line: lineOf(answer, p) });

  const held = customerPrograms(input.question);
  if (held) {
    for (const line of answer.split('\n')) {
      if (!RECOMMENDS.test(line) || QUALIFIES.test(line)) continue;
      for (const [k, p] of Object.entries(PROGRAMS)) {
        if (p.re.test(line) && !held.has(k) && !NEGATED(p.re).test(line)) found.constraint.push({ row: 'constraint', text: `${k} set-aside; the customer did not say they hold it`, line: line.trim() });
      }
    }
  }
  const ev = words(evidence);
  for (const q of quotesIn(answer)) if (!ev.includes(words(q))) found.quote.push({ row: 'quote', text: q, line: lineOf(answer, q) });

  // A finding about something absent from the evidence could be in a result the trace cut: unknown, not a fail.
  // A constraint finding reads only the question and the answer, so a cut never changes it.
  return AUDIT_ROWS.map((row) => {
    const findings = found[row];
    const status: AuditStatus = !findings.length ? 'pass' : cut && row !== 'constraint' ? 'cannot_verify' : 'fail';
    return { row, status, findings };
  });
}

/** Eric's seven failure causes (2026-12-21): which capability failed, so a fix goes to the right layer. */
export const FAILURE_CAUSES = [
  'data_unavailable', 'not_retrieved', 'retrieved_ignored', 'misinterpreted', 'incorrect_claim', 'weak_advice', 'poor_presentation',
] as const;
export type FailureCause = typeof FAILURE_CAUSES[number];

/**
 * The causes code can assign from a trace alone. A reference record the candidate never retrieved is `not_retrieved`
 * when the reference got it from Mindy's own tools (the data exists), never `data_unavailable`; retrieved but left
 * out is `retrieved_ignored`; an audit fail is `incorrect_claim` (a constraint fail is `misinterpreted`). Weak advice
 * and poor presentation need an expert or a judge: code never assigns them. Unknown (a cut result) is not a cause.
 */
export function mechanicalCause(kind: 'never_retrieved' | 'retrieved_not_written' | 'unknown_truncated' | AuditRow): FailureCause | null {
  if (kind === 'never_retrieved') return 'not_retrieved';
  if (kind === 'retrieved_not_written') return 'retrieved_ignored';
  if (kind === 'unknown_truncated') return null;
  return kind === 'constraint' ? 'misinterpreted' : 'incorrect_claim';
}
