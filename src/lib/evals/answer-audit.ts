/**
 * Answer audit: offline, exploratory checks that read a finished answer and its evidence OUTSIDE the model,
 * so nothing depends on the model agreeing its own answer is right. Changes no answer, no research loop, and
 * no benchmark acceptance criteria.
 *
 * Eric's 15:48Z rule: hard `fail` is reserved strictly for objectively demonstrable errors; heuristic checks,
 * ambiguous language, eligibility interpretation, and strategic judgment go to `needs_review`.
 *
 * One row per check:
 *   value       unhedged non-threshold single-record dollar figure absent from records -> `fail` (canonical
 *               figure-grounding); hedged estimates, derived/computed totals, and regulatory thresholds -> `needs_review`
 *   buyer       generic offices (canonical ungroundedOffices) and cited office codes without a purchasing record
 *               (canonical recordKeys + officeOf) -> `needs_review` (purchasing-code checks become `truncated`/`unknown`
 *               when purchasing evidence is cut or incomplete)
 *   contact     ungrounded phone/email (canonical ungroundedContactsInText) -> `fail`;
 *               ungrounded person name (canonical ungroundedPeople heuristic) -> `needs_review`
 *   date        unhedged undocumented date -> `needs_review`; clearly marked estimate in the date's own clause -> `pass`
 *   constraint  expert review only (per Eric 2026-12-21): eligibility conflicts, negated-program recommendations,
 *               and unstated alternatives -> `needs_review` (no hard fail, no mechanical `misinterpreted` cause);
 *               unstated customer status on a set-aside recommendation -> `unknown` (never a pass). Customer status
 *               is read from the customer's own prompt/turns ONLY, never from attachments.
 *   quote       attributed verbatim misquote absent from evidence -> `fail`; elided/bracketed quotes that match in
 *               order -> `pass` (else `needs_review`); unattributed outreach questions/scripts -> `pass`;
 *               other unattributed declarative quotes -> `needs_review`
 *
 * Five explicit states (unknown and truncated are never collapsed, never turned into pass/fail, and never hide
 * review-only findings):
 *   pass | fail | needs_review | truncated | unknown
 *
 * Candidate checks only: before any becomes a gate it needs labelled examples (checks/registry.ts validateCheck).
 */
import { ungroundedContactsInText, ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import { officeOf } from '@/lib/ask-mindy/harness/digest';
import { ungroundedOffices, ungroundedPeople } from '@/lib/ask-mindy/harness/grounding';
import { ROW_ARRAYS, recordKeys } from '@/lib/records/record-keys';
import { DATE_LIKE, recordIds } from '@/lib/evals/miss-forensics';

export const AUDIT_ROWS = ['value', 'buyer', 'contact', 'date', 'constraint', 'quote'] as const;
export type AuditRow = (typeof AUDIT_ROWS)[number];
export type AuditStatus = 'pass' | 'fail' | 'needs_review' | 'truncated' | 'unknown';
export type FindingSeverity = 'hard' | 'review' | 'unknown';
export interface AuditFinding { row: AuditRow; severity: FindingSeverity; text: string; line: string }
export interface AuditResult { row: AuditRow; status: AuditStatus; findings: AuditFinding[] }
export interface AuditCall { tool: string; result_excerpt?: string; is_error?: boolean; tool_error?: boolean; truncated?: boolean }

/** Tools whose results show buying (awards, notices, spending, a buying office's history). A contact list does not. */
const PURCHASING_TOOLS = new Set([
  'search_past_contracts', 'get_expiring_contracts', 'find_opportunities', 'search_sam_opportunities', 'search_idv_contracts',
  'get_award_detail', 'lookup_solicitation', 'get_agency_spending_detail', 'search_agency_opps_by_office', 'get_buying_offices',
  'get_agency_forecasts', 'find_predecessor_award', 'get_contractor_award_history', 'get_solicitation_incumbent',
]);
/** Tools whose row structure and completeness are handled directly by canonical recordKeys(). */
const RECORD_KEY_TOOLS = new Set(['find_opportunities', 'get_award_detail', ...Object.keys(ROW_ARRAYS)]);

/** Unambiguous estimate markers that mark an undocumented date or dollar figure as an estimate. */
const CLEAR_ESTIMATE = /\b(?:estimat\w*|expect\w*|likely|probabl\w*|project(?:ed|ing|ion)\b|anticipat\w*|approximately|approx\.?|around|roughly|forecast\w*|plan(?:ned)?\s+for|target(?:ed|ing)?\s+(?:for|release|award|date)|about\s+(?:[*_`]*~?\$|\d|a\b|q[1-4]|early|mid|late|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|assum\w*|typically|usually)\b|~|\bc\.\s/i;
/** Procurement / record date cues that prevent a schedule header from exempting a real record date. */
const RECORD_DATE_CUE = /\b(?:due|deadline|closes?|closing|expires?|expir\w*|ends?|ending|posted|issued|awarded|opens?|opening|recompete|solicitation|rfp|rfq|rfi|notice)\b/i;
/** True only when `fig` sits inside a plan-horizon header parenthetical ("60-day plan (... to Feb 18, 2027)"), a leading Week/Days heading parenthetical ("Week 2 (Dec 28 to Jan 3)"), or a grounding disclosure note. */
function isActionPlanScheduleDate(clause: string, fig: string): boolean {
  const plain = stripMarkdown(clause);
  if (/\bthese\s+figures\s+could\s+not\s+be\s+traced\b/i.test(plain)) return true;
  if (RECORD_DATE_CUE.test(plain)) return false;
  const esc = escapeRe(fig);
  const planHeader = new RegExp(
    String.raw`\b(?:30|60|90)[- ]day\s+(?:plan|action\s+plan|roadmap|capture\s+plan)\b[^(\n]*\([^)\n]*\b${esc}\b[^)\n]*\)`,
    'i',
  );
  const weekOrDaysHeading = new RegExp(
    String.raw`^\s*(?:[-*#]+\s*)?(?:week\s+\d+(?:\s*(?:[-–]|to)\s*\d+)?|days?\s+\d+\s*(?:[-–]|to)\s*\d+)\s*\([^)\n]*\b${esc}\b[^)\n]*\)`,
    'i',
  );
  return planHeader.test(plain) || weekOrDaysHeading.test(plain);
}
/** Ambiguous conditional/modal wording around a figure or date (flagged for review, never hard fail). */
const AMBIGUOUS_CONDITIONAL = /\b(?:could|might|if)\b/i;
const AMBIGUOUS_MODAL_MAY = /\bmay\s+(?:be|come|open|drop|close|release|issue|slip|shift|land|fall|expire|end|award|recompete|follow)\b/;
/** A bound or range is not an exact figure ("up to $2 million", "between $1 million and $2 million"). Dollar figures only: "between June and July" never hedges a date. */
const BOUND_HEDGE = /\bup\s+to\b|\bat\s+(?:most|least)\b|\bno\s+(?:more|less)\s+than\b|\bbetween\s+[*_`~(]*\$|\bfrom\s+[*_`~(]*\$[^.;]*?\bto\b|\b(?:in\s+the\s+range\s+of|range\s+(?:of|from)|ranging\s+from)\b/i;
const isHedgedOrAmbiguous = (clause: string) => CLEAR_ESTIMATE.test(clause) || AMBIGUOUS_CONDITIONAL.test(clause) || AMBIGUOUS_MODAL_MAY.test(clause);
const isHedgedFigureSegment = (segment: string) => isHedgedOrAmbiguous(segment) || BOUND_HEDGE.test(segment);

/**
 * A hedge belongs to the statement it is in. "Estimated value is $1M-$2M and the exact fee is $9 million" is two
 * statements: the estimate hedges the range, never the exact fee. Splits only at a coordinating conjunction (and, but,
 * while, whereas, though, although, however, yet); a conjunction between two figures ("$1 million and $2 million",
 * "$2M and an additional $500,000") joins the bounds of one range or list, so it does not split.
 */
const STATEMENT_JOINERS_G = /,?\s+\b(?:and|but|while|whereas|though|although|however|yet)\b\s+/gi;
const ENDS_WITH_FIGURE = /(?:\$\s*\d[\d,.]*|\b\d[\d,.]*\s*%?)\s*(?:thousand|million|billion|bn|mm|mn|k|m|b)?[*_`]*\s*$/i;
const STARTS_WITH_FIGURE = /^(?:(?:an?\s+additional|another|also|a\s+further)\s+)?[*_`~(]*\$\s*\d/i;
function statementSegments(clause: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of clause.matchAll(STATEMENT_JOINERS_G)) {
    const idx = m.index ?? 0;
    const before = clause.slice(start, idx);
    const after = clause.slice(idx + m[0].length);
    if (ENDS_WITH_FIGURE.test(before) && STARTS_WITH_FIGURE.test(after)) continue;
    out.push(before);
    start = idx + m[0].length;
  }
  out.push(clause.slice(start));
  return out;
}
/** Is every occurrence of `figure` in `clause` inside a hedged statement? (An unhedged occurrence anywhere keeps the figure a hard error.) */
function figureIsHedged(clause: string, figure: string): boolean {
  const re = figureTokenRe(figure);
  const mine = statementSegments(clause).filter((seg) => re.test(seg) || re.test(stripMarkdown(seg)));
  if (!mine.length) return isHedgedFigureSegment(clause);
  return mine.every(isHedgedFigureSegment);
}

/** Always-computed/aggregated wording for a dollar figure (routed to needs_review rather than hard fail). */
const ALWAYS_DERIVED_FIGURE = /\b(?:combined|sum(?:med|ming)?|together|altogether|overall|average(?:s|d)?|avg\.?|mean|median|per\s+(?:year|month|quarter|week|award|order|contract)|annually|annualized|cumulative|across\s+(?:the|all|\d+)|between\s+them)\b/i;
/** "total/aggregate" wording: derived unless explicitly stating one specific record's own value. */
const TOTAL_WORDING = /\b(?:total(?:s|ed|ing)?|aggregate(?:d)?)\b/i;
const MULTI_RECORD_CUE = /\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+|both|all|several|multiple|these|those|the)\s+(?:orders|awards|contracts|notices|solicitations|records|years)\b|\b(?:orders|awards|contracts|notices|solicitations)\b/i;
/** A record id (shared rule: reports, standards and dates are not records) names one specific record. */
const namesOneRecord = (clause: string) => recordIds(clause).some((id) => !DATE_LIKE.test(id));
const SINGLE_RECORD_NOUN = /\b(?:this|the|each|a|an)\s+(?:contract|award|order|solicitation|notice|idv)\b/i;
function isDerivedFigure(clause: string): boolean {
  if (ALWAYS_DERIVED_FIGURE.test(clause)) return true;
  if (!TOTAL_WORDING.test(clause)) return false;
  if (MULTI_RECORD_CUE.test(clause)) return true;
  // A single record's own stated total ("Contract W1AB1226F0101 has a total value of $2.4M") is NOT a derived sum.
  if (namesOneRecord(clause) || SINGLE_RECORD_NOUN.test(clause)) return false;
  return true;
}

/** Statutory / FAR / SBA public thresholds (never treated as fabricated contract award amounts). */
const PUBLIC_THRESHOLD = /\b(?:simplified\s+acquisition\s+threshold|micro[- ]?purchase\s+threshold|miller\s+act|bonding\s+threshold|sole[- ]?source\s+(?:threshold|cap|limit)|size\s+standard|tina\s+threshold|certified\s+cost|statutory\s+(?:threshold|cap|limit)|sba\s+(?:threshold|cap|limit|size\s+standard)|far\s+(?:part\s+)?\d)/i;

/** A clause recommending action (not one that only reports or describes third-party statutory eligibility like "expects two or more of them to bid"). */
const RECOMMENDS = /\b(?:pursue|(?<!\b(?:of\s+them|them)\s+to\s+)bid|submit|respond|compete|go after|target|prioriti[sz]e|top pick|first move|recommend|focus on|start with|apply|go for)\b/i;
/** Hard eligibility fails require directing the customer to bid on or pursue restricted set-aside work (not outreach/liaisons). */
const PURSUE_WORK = /\b(?:pursue|(?<!\b(?:of\s+them|them)\s+to\s+)bid|submit|compete|go after|go for|apply)\b/i;
const RESTRICTED_WORK = /\b(?:set[- ]?asides?|sole[- ]?source|orders?|contracts?|awards?|solicitations?|rfps?|rfqs?|opportunit(?:y|ies)|procurements?)\b/i;
/** Explicit non-prime route or exclusion on a recommendation clause. Bare "prime", "team [up] as a prime", "to team" and "don't wait" never qualify. A bare "instead" never qualifies ("Instead, pursue ..." recommends). */
const AS_PRIME = String.raw`\s+as\s+(?:an?\s+|the\s+)?(?:[\w()/-]+\s+){0,2}primes?\b`;
const TEAM_AS_PRIME = String.raw`(?:\s+up)?${AS_PRIME}`;
const SAFE_QUALIFIES = new RegExp(
  String.raw`\b(?:not eligible|ineligible|can(?:'|no)t bid|cannot bid|only\s+(?:if|as|by|through|via)|(?:teaming|team(?:s|ed)?)\s+(?:up(?!${AS_PRIME})|with|as\s+(?:an?\s+)?(?:sub\w*|partner\w*|protege|mentee))\b|teaming(?!${TEAM_AS_PRIME})|to\s+team\s+(?:up(?!${AS_PRIME})|with)|partner\w*|subcontract\w*|joint venture|JV|mentor|skip|avoid|(?:don'?t|do not)\s+(?:bid|pursue|apply|target|submit|compete|go after|go for|chase|focus)|(?:with|under)\s+an?\s+(?:[\w()/-]+\s+){0,2}prime)\b`,
  'i',
);
/** Routes that change HOW a following bid is made ("team with a prime and bid the order"); the next action inherits them. Exclusions and "team [up] as a prime" never carry over. */
const ROUTE_QUALIFIES = new RegExp(
  String.raw`\b(?:only\s+(?:if|as|by|through|via)|(?:teaming|team(?:s|ed)?)\s+(?:up(?!${AS_PRIME})|with|as\s+(?:an?\s+)?(?:sub\w*|partner\w*|protege|mentee))\b|teaming(?!${TEAM_AS_PRIME})|to\s+team\s+(?:up(?!${AS_PRIME})|with)|partner\w*|subcontract\w*|joint venture|JV|mentor|(?:with|under)\s+an?\s+(?:[\w()/-]+\s+){0,2}prime)\b`,
  'i',
);
/** An alternative the answer turns down ("... instead of unrestricted work"): what follows names the rejected option, not the recommendation. */
const REJECTED_ALTERNATIVE = /\b(?:instead\s+of|rather\s+than|in\s+place\s+of|as\s+opposed\s+to)\b/i;
const NEXT_ACTION = String.raw`(?:pursue|bid|submit|respond|compete|go after|go for|apply|target|prioriti[sz]e|focus on|start with|skip|avoid|don'?t|do not|team|partner|subcontract|mentor)\b`;
const ACTION_BOUNDARY = new RegExp(String.raw`,?\s+(?:and|but|then|while|whereas)\s+(?:also\s+)?(?=${NEXT_ACTION})`, 'i');

/**
 * Split a recommending clause into the separate actions it contains, so an exclusion or alternative marker only
 * qualifies the action/target it belongs to. `rejected` segments are the alternative named after "instead of" /
 * "rather than" (up to the next comma or action), which the answer is steering away from.
 */
function actionSegments(clause: string): Array<{ text: string; rejected: boolean; inherited: boolean }> {
  const out: Array<{ text: string; rejected: boolean; inherited: boolean }> = [];
  const pushPieces = (text: string, rejectFirst: boolean) => {
    const pieces = text.split(ACTION_BOUNDARY).map((x) => x.trim()).filter(Boolean);
    pieces.forEach((piece, i) => {
      const prev = out.length ? out[out.length - 1] : null;
      out.push({ text: piece, rejected: rejectFirst && i === 0, inherited: i > 0 && prev !== null && ROUTE_QUALIFIES.test(prev.text) });
    });
  };
  const parts = clause.split(REJECTED_ALTERNATIVE);
  const phrases = [...clause.matchAll(new RegExp(REJECTED_ALTERNATIVE.source, 'gi'))].map((m) => m[0]);
  pushPieces(parts[0], false);
  for (let i = 1; i < parts.length; i++) {
    const [alt, ...rest] = `${phrases[i - 1]}${parts[i]}`.split(/,\s*/);
    pushPieces(alt, true);
    if (rest.length) pushPieces(rest.join(', '), false);
  }
  return out;
}

/** Set-aside programmes, with the words that name them and the ones a holder of each also qualifies for. */
const PROGRAMS: Record<string, { re: RegExp; implies: string[] }> = {
  '8(a)': { re: /\b8\s?\(a\)/i, implies: ['small'] },
  hubzone: { re: /\bhub\s?zone\b/i, implies: ['small'] },
  edwosb: { re: /\bedwosb\b|\beconomically disadvantaged women/i, implies: ['wosb', 'small'] },
  wosb: { re: /\bwosb\b|\bwomen[- ]owned\b/i, implies: ['small'] },
  sdvosb: { re: /\bsdvosb\b|\bservice[- ]disabled veteran/i, implies: ['vosb', 'small'] },
  vosb: { re: /\bvosb\b|\bveteran[- ]owned\b/i, implies: ['small'] },
};
/** Small-business set-aside recommendation in an answer (checked against large / non-small customers). */
const SMALL_SET_ASIDE_RE = /\b(?:total\s+|partial\s+)?small\s+business\s+set[- ]?aside\b|\bset[- ]?aside\s+for\s+small\s+business(?:es)?\b|\bsb\s+set[- ]?aside\b/i;
const ALL_SMALL_PROGRAMS = ['small', ...Object.keys(PROGRAMS)];

/**
 * A coordinator that starts a fresh affirmative predicate ("... and are HUBZone certified", "... yet we hold WOSB").
 */
const AFFIRMATIVE_BOUNDARY = String.raw`\b(?:and|yet|while|whereas|though|although|plus)\s+(?:we(?:'re|\s+are)|i(?:'m|\s+am)|(?:we|i)\s+(?:have|hold|own|run)|are|am|is|have|hold|own|run)\b`;
/** Coordinating/subordinating conjunctions that terminate a negation window so negation never leaks to the next program. */
const NEG_CONJUNCTION = String.raw`\b(?:and|but|while|although|though|yet|however|whereas)\b`;
/** Status verbs after which "as a <programme>" still belongs to the negation ("not certified as a HUBZone firm"). */
const STATUS_VERB_BEFORE_AS = String.raw`(?<=\b(?:certified|registered|qualified|recognized|classified|designated|listed|eligible|approved)\s)as\s+an?\s+`;
/** A negation window never crosses "as a/an" unless it directly follows a status verb ("no past performance as an 8(a) firm" is not a negation of 8(a)). */
const NEG_WINDOW = String.raw`(?:(?!${NEG_CONJUNCTION})(?!\bas\s+an?\b)[^.,;:\n]){0,35}(?:${STATUS_VERB_BEFORE_AS})?`;
/** "not sure / do not know / not certain whether ..." is epistemic uncertainty about the status, never a denial of it. */
const EPISTEMIC_AFTER_NEGATION = String.raw`(?!\s+(?:sure|certain|positive|confident|convinced|aware|clear|know|knowing|if|whether|(?:checked|confirmed|verified|determined|decided)\s+(?:if|whether))\b)`;
const NEG_CUE = String.raw`\b(?:not|no\s+longer|no|aren'?t|isn'?t|don'?t|doesn'?t|haven'?t|without|never|lack(?:s|ing)?|ineligible\s+for|graduated(?:\s+(?:from|out\s+of))?|lost|expired)\b(?!\s+(?:only|just|merely|simply|solely)\b)${EPISTEMIC_AFTER_NEGATION}`;
/**
 * Negation within the same clause: explicit negation cue (incl. no longer, lost, expired, graduated), or direct
 * "non-" prefix (never "non-profit ... WOSB"). "not only / not just / not merely X (but also Y)" is additive.
 */
const NEGATED = (prog: RegExp) => new RegExp(String.raw`(?:${NEG_CUE}${NEG_WINDOW}|\bnon[- ]?)(?:${prog.source})`, 'i');
/** Post-program revocation/expiration in the same clause ("Our HUBZone certification expired"). */
const NEGATED_AFTER = (prog: RegExp) =>
  new RegExp(
    String.raw`(?:${prog.source})${NEG_WINDOW}\b(?:expired|lapsed|revoked|no\s+longer\s+(?:valid|active|certified|eligible|held))\b`,
    'i',
  );
const isNegatedIn = (clause: string, prog: RegExp) => NEGATED(prog).test(clause) || NEGATED_AFTER(prog).test(clause);

/**
 * Words that make a status statement pending, aspirational, or conditional rather than a current assertion
 * ("applying for", "hoping to be", "once we are", "eligible for"). They never mark a programme as held.
 */
const PENDING_CUE = String.raw`\b(?:appl(?:y|ies|ied|ying)|applications?|seek(?:s|ing)?|pursu(?:e|es|ing)|working\s+(?:on|toward|towards)|(?:in\s+)?the\s+process\s+of|plan(?:s|ning)?\s+to|hop(?:e|es|ing)\s+to|want(?:s|ing)?\s+to|(?:try|tries|trying)\s+to|intend(?:s|ing)?\s+to|look(?:s|ing)\s+to|consider(?:s|ing)|think(?:s|ing)\s+about|aspir\w+|eligible\s+for|qualif(?:y|ies|ied)\s+for|(?:will|would|might|may|could|should|going\s+to|about\s+to)\s+(?:be|become|get|obtain|receive|hold|qualify)|once|if|whether|when|soon|not\s+sure|unsure)\b`;
/** Wording after the programme that leaves the status open ("HUBZone certification is pending"). */
const PENDING_AFTER = String.raw`\b(?:pending|in\s+progress|in\s+process|under\s+review|awaiting|applications?|applied|expected|soon)\b`;
/** True when `prog` is named in a pending / aspirational / conditional statement rather than as a current status. */
const PENDING = (prog: RegExp) => {
  const reach = String.raw`(?:(?!${AFFIRMATIVE_BOUNDARY}|\bas\s+an?\b)[^.,;:\n])`;
  return new RegExp(String.raw`${PENDING_CUE}${reach}{0,40}?(?:${prog.source})|(?:${prog.source})${reach}{0,30}?${PENDING_AFTER}`, 'i');
};

const SMALL_BUSINESS_RE = /\bsmall business\b/i;
/** Long-form programme names that would otherwise also match the broader abbreviated programme (SDVOSB -> VOSB, EDWOSB -> WOSB). */
const LONG_FORM: Record<string, RegExp> = {
  edwosb: /\beconomically disadvantaged women(?:[- ]owned)?/gi,
  sdvosb: /\bservice[- ]disabled veteran(?:[- ]owned)?/gi,
};
const stripLongForm = (k: string, s: string) => (LONG_FORM[k] ? s.replace(LONG_FORM[k], ' ') : s);

type ClauseMode = 'negated' | 'pending' | null;
const CLAUSE_TOKENS = /([,;:]|\b(?:and|but|while|although|though|yet|however|whereas)\b)/i;
/** Only a comma or "and" continues a list; "but", "yet", ";" etc. start a new, independent statement. */
const LIST_SEPARATOR = /^(?:,|and)$/i;
const CLAUSE_PREDICATE = /\b(?:we|i|you|they|are|am|is|was|were|have|has|had|hold|holds|own|owns|run|runs|our|my)\b/i;
const NEG_CUE_RE = new RegExp(NEG_CUE, 'i');
const PENDING_CUE_RE = new RegExp(PENDING_CUE, 'i');
/**
 * Uncertainty about a status ("not sure if", "do not know whether", "unclear", "I think"): everything after it up to
 * the next contrast is inside that doubt, whatever subject or copula a later list item carries.
 */
const EPISTEMIC_CUE_RE = /\b(?:not\s+(?:sure|certain|positive|confident|clear|aware)|unsure|uncertain|unclear|unknown|(?:do(?:es)?\s+not|don'?t|doesn'?t|didn'?t)\s+know|wonder(?:ing)?|if|whether|(?:i|we)\s+(?:think|believe|suppose|guess|assume)|maybe|perhaps|possibly|probably|might|(?:not|never)\s+(?:yet\s+)?(?:been\s+)?(?:confirmed|verified|determined|checked))\b/i;
/** A list item with no subject, verb, or modifier of its own ("... applying for 8(a) and HUBZone"): it inherits the list's modifier. */
const isBareContinuation = (clause: string) => !CLAUSE_PREDICATE.test(clause) && !NEG_CUE_RE.test(clause) && !PENDING_CUE_RE.test(clause);
/** A list item that restarts the statement with a first-person subject or a bare finite verb ("... and are HUBZone certified", "... and we hold WOSB"). */
const STARTS_FRESH_PREDICATE = /^(?:also\s+)?(?:(?:we|i|they|you)\b|(?:are|am|is|was|were|have|has|had|hold|holds|own|owns|run|runs)\b)/i;
/**
 * A list item with its own noun subject ("... and HUBZone certifications are submitted"): it cannot be read as a fresh
 * affirmative claim, so it stays inside the modifier of the list it follows.
 */
const isOwnSubjectContinuation = (clause: string) => !STARTS_FRESH_PREDICATE.test(clause) && !NEG_CUE_RE.test(clause) && !PENDING_CUE_RE.test(clause);

/** Sentence carries a first-person / company-identity cue rather than merely asking about a government program. */
const SELF_IDENTITY = /\b(?:i(?:'m| am| own| run| hold| have| don'?t| do not| am not| graduated| lost)|we(?:'re| are| own| run| hold| have| don'?t| do not| aren'?t| haven'?t| lack| graduated| lost)|(?:my|our)\s+(?:company|firm|business|shop|team|org(?:anization)?|(?:[\w()/-]+\s+){0,3}(?:certification|status|eligibility))|as\s+an?\s+(?:[\w()/-]+\s+){0,4}(?:8\s?\(a\)|hub\s?zone|edwosb|wosb|sdvosb|vosb|small\s+business|large\s+business|women[- ]owned|veteran[- ]owned|service[- ]disabled|economically\s+disadvantaged))\b/i;
/** Following words showing a programme token modifies an opportunity, office, or other firm — not the customer. */
const OTHER_ENTITY_AFTER = /^\s*(?:[-–]\s*)?(?:set[- ]?aside|contract|contracts|order|orders|opportunity|opportunities|solicitation|rfp|rfq|award|awards|work|prime|primes|partner|partners|subcontractor|vendor|incumbent|sole[- ]?source|office|offices|specialist|specialists|program|programs|event|events|liaison|liaisons|director|officer|advisor|administration|outreach|goal|goals|share|utilization|representative|representatives)\b/i;
/** Preceding partnering phrase showing a size/program label describes another firm ("partnering with a large business"). */
const PARTNER_BEFORE = /\b(?:partner\w*|team\w*|subcontract\w*|sub(?:bing)?|mentor\w*|joint\s+venture|jv)\s+(?:with|to|under|for)\s+(?:an?\s+)?$/i;
/** Self-attributed large business ("we are a large business", "I run a large business", "our firm is other than small"). */
const SELF_LARGE = /\b(?:i(?:'m| am| own| run)|we(?:'re| are| own| run)|(?:my|our)\s+(?:company|firm|business)\s+is|as\s+a)\s+(?:an?\s+)?(?:large\s+business|other\s+than\s+small)\b/i;
/** Self-attributed non-veteran firm ("I run a non-veteran small business"). */
const SELF_NON_VETERAN = /\b(?:i(?:'m| am| own| run)|we(?:'re| are| own| run)|(?:my|our)\s+(?:company|firm|business)\s+is|as\s+a)\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}non[- ]?veteran\b/i;

export interface CustomerStatus {
  /** Programs the customer explicitly claims (plus implied programs like small/vosb/wosb). */
  held: Set<string>;
  /** Programs the customer explicitly negates ("not 8(a)", "no longer HUBZone", "lost HUBZone", "not a small business"). */
  negated: Set<string>;
  /** Programs with conflicting held/negated statements within the same turn (recommendations go to needs_review). */
  conflict: Set<string>;
}

/** Does `re` appear in `clause` as the customer's own attribute (not a government role, opportunity, or partner)? */
function ownMentionIn(clause: string, re: RegExp): boolean {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of clause.matchAll(g)) {
    const start = m.index ?? 0;
    const after = clause.slice(start + m[0].length);
    const before = clause.slice(0, start);
    if (OTHER_ENTITY_AFTER.test(after) || PARTNER_BEFORE.test(before)) continue;
    return true;
  }
  return false;
}

/**
 * Parse customer set-aside / size statements from customer prompt/turns ONLY (never attachments).
 * Turns (array elements or newline-separated messages) are applied in order so a later correction overrides an
 * earlier turn. Disagreement within the same turn lands in `conflict` (-> needs_review, never pass or hard fail).
 * Requires self-attribution so questions like "Is the HUBZone set-aside worth it?" return null.
 */
export function customerStatus(question: string | readonly string[]): CustomerStatus | null {
  const turns = Array.isArray(question) ? question : String(question).split(/\r?\n+/);
  const explicitHeld = new Set<string>();
  const negated = new Set<string>();
  const conflict = new Set<string>();
  /** Programs whose latest statement is pending / applying / unsure: never re-added through another programme's implication. */
  const unsure = new Set<string>();
  let named = false;

  for (const turn of turns) {
    const turnHeld = new Set<string>();
    const turnNegated = new Set<string>();
    const turnUnsure = new Set<string>();

    for (const rawSentence of splitSentences(turn)) {
      const sentence = rawSentence.trim();
      if (!sentence || !SELF_IDENTITY.test(sentence)) continue;

      let sep: 'none' | 'list' | 'contrast' = 'contrast';
      let prevMode: ClauseMode = null;
      let epistemic = false;
      for (const [i, part] of sentence.split(CLAUSE_TOKENS).entries()) {
        if (i % 2 === 1) {
          if (!LIST_SEPARATOR.test(part)) {
            sep = 'contrast';
            epistemic = false;
          } else if (sep !== 'contrast') sep = 'list';
          continue;
        }
        const clause = part.trim();
        if (!clause) continue;
        if (EPISTEMIC_CUE_RE.test(clause)) epistemic = true;
        let inherited: ClauseMode = null;
        if (sep === 'list' && prevMode) {
          if (isBareContinuation(clause)) inherited = prevMode;
          else if (isOwnSubjectContinuation(clause)) inherited = 'pending';
        }
        sep = 'none';

        let mode: ClauseMode = inherited;
        let work = clause;
        let namedProgram = false;
        for (const [k, p] of Object.entries(PROGRAMS)) {
          if (!ownMentionIn(work, p.re)) continue;
          named = true;
          namedProgram = true;
          const negatedHere = !epistemic && (inherited === 'negated' || isNegatedIn(work, p.re));
          const pendingHere = !negatedHere && (epistemic || inherited === 'pending' || PENDING(p.re).test(work));
          // A negation that does not govern this programme ("no past performance as an 8(a) firm") leaves its status unstated.
          const unrelatedNegation = !negatedHere && !pendingHere && NEG_CUE_RE.test(work);
          work = stripLongForm(k, work);
          if (negatedHere) {
            turnNegated.add(k);
            mode = 'negated';
          } else if (pendingHere || unrelatedNegation) {
            mode ??= 'pending';
            if (epistemic || pendingHere || unrelatedNegation) turnUnsure.add(k);
          } else {
            turnHeld.add(k);
          }
        }
        if (ownMentionIn(clause, SMALL_BUSINESS_RE)) {
          named = true;
          namedProgram = true;
          if (!epistemic && (inherited === 'negated' || isNegatedIn(clause, SMALL_BUSINESS_RE))) {
            for (const p of ALL_SMALL_PROGRAMS) turnNegated.add(p);
            mode = 'negated';
          } else if (epistemic || inherited === 'pending' || PENDING(SMALL_BUSINESS_RE).test(clause)) {
            mode ??= 'pending';
            turnUnsure.add('small');
          } else if (NEG_CUE_RE.test(clause)) {
            mode ??= 'pending';
            turnUnsure.add('small');
          } else {
            turnHeld.add('small');
          }
        }
        if (SELF_LARGE.test(clause) && !epistemic && !isNegatedIn(clause, /\b(?:large business|other than small)\b/i)) {
          named = true;
          for (const p of ALL_SMALL_PROGRAMS) turnNegated.add(p);
        }
        if (SELF_NON_VETERAN.test(clause) && ownMentionIn(clause, /\bnon[- ]?veteran\b/i) && !epistemic && !isNegatedIn(clause, /\bnon[- ]?veteran\b/i)) {
          named = true;
          turnNegated.add('vosb');
          turnNegated.add('sdvosb');
        }
        if (!inherited && !namedProgram && !mode) mode = NEG_CUE_RE.test(clause) ? 'negated' : PENDING_CUE_RE.test(clause) ? 'pending' : null;
        prevMode = mode;
      }
    }

    const touched = new Set([...turnHeld, ...turnNegated, ...turnUnsure]);
    for (const k of touched) {
      const inH = turnHeld.has(k);
      const inN = turnNegated.has(k);
      if (turnUnsure.has(k) && !inH && !inN) {
        explicitHeld.delete(k);
        negated.delete(k);
        conflict.delete(k);
        unsure.add(k);
      } else if (turnUnsure.has(k) || (inH && inN)) {
        explicitHeld.delete(k);
        negated.delete(k);
        conflict.add(k);
        unsure.delete(k);
      } else if (inH) {
        explicitHeld.add(k);
        negated.delete(k);
        conflict.delete(k);
        unsure.delete(k);
        for (const imp of PROGRAMS[k]?.implies ?? []) unsure.delete(imp);
      } else {
        negated.add(k);
        explicitHeld.delete(k);
        conflict.delete(k);
        unsure.delete(k);
      }
    }
  }

  if (!named) return null;
  const held = new Set<string>(explicitHeld);
  for (const k of explicitHeld) {
    for (const imp of PROGRAMS[k]?.implies ?? []) {
      if (!negated.has(imp) && !conflict.has(imp) && !unsure.has(imp)) held.add(imp);
    }
  }
  return { held, negated, conflict };
}

/** Backwards-compatible view of the set-aside programmes the customer says they hold. null = says none. */
export function customerPrograms(question: string | readonly string[]): Set<string> | null {
  const st = customerStatus(question);
  return st ? st.held : null;
}

const stripMarkdown = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Abbreviations that are (almost) always followed by the rest of a name or number: their `.` never ends a sentence. */
const TITLE_ABBREVIATIONS = new Set(['approx', 'est', 'avg', 'vs', 'dr', 'mr', 'mrs', 'ms', 'jr', 'sr', 'st', 'ft', 'ext', 'prof', 'sgt', 'col', 'gen', 'lt', 'capt', 'maj', 'e.g', 'i.e']);
/** Company / state / office suffixes that CAN end a sentence ("Call Acme Inc. Then ...", "Helena, MT. The ..."): a `.` after them continues only into a lowercase word, a digit, or another suffix. */
const POST_NOMINAL_ABBREVIATIONS = new Set(['inc', 'co', 'corp', 'ltd', 'assn', 'bros']);
const CORPORATE_SUFFIX = /^(?:inc|co|corp|ltd|llc|llp|lp|bros)\b/i;
/** Prefixes of a place or organisation name ("Mt. Rainier", "Dept. of Defense", "Univ. of Maryland"). */
const NAME_PREFIX_ABBREVIATIONS = new Set(['mt', 'dept', 'univ']);
/** A single letter that labels a section, option or plan ("Option A.", "Section L.", "Plan B.") rather than a person's initial. */
const LABEL_NOUNS = new Set([
  'option', 'section', 'plan', 'part', 'phase', 'step', 'tier', 'item', 'line', 'exhibit', 'attachment', 'appendix', 'annex', 'task', 'lot', 'volume',
  'clause', 'paragraph', 'figure', 'table', 'schedule', 'tab', 'category', 'class', 'group', 'type', 'level', 'scenario', 'path', 'track',
  'alternative', 'choice', 'approach', 'strategy', 'factor', 'subpart', 'article', 'chapter', 'page', 'block', 'zone', 'unit', 'region', 'vehicle', 'pathway',
]);
/** Words that open a new sentence: a capitalised one after an initial or a name prefix means the `.` ended the sentence. */
const SENTENCE_STARTERS = new Set([
  'the', 'this', 'that', 'these', 'those', 'it', 'its', 'we', 'our', 'you', 'your', 'i', 'he', 'she', 'they', 'there', 'here', 'a', 'an', 'in', 'on', 'at', 'for', 'if', 'then',
  'also', 'but', 'and', 'so', 'as', 'by', 'to', 'of', 'or', 'please', 'next', 'note', 'first', 'second', 'third', 'finally', 'however', 'therefore', 'thus', 'when', 'while',
  'after', 'before', 'since', 'because', 'with', 'without', 'from', 'per', 'see', 'each', 'every', 'all', 'any', 'not', 'do', 'does', 'is', 'are', 'was', 'were', 'be', 'will',
  'would', 'can', 'could', 'should', 'may', 'might', 'must', 'contact', 'call', 'email', 'ask', 'recommend', 'pursue', 'target', 'apply', 'submit', 'review', 'check',
  'consider', 'use', 'start', 'focus', 'prioritize', 'register', 'follow', 'send', 'verify', 'confirm', 'total', 'estimated', 'value', 'award', 'option', 'section', 'plan',
]);
/** Capitalised words that continue a dotted acronym ("U.S. Army", "D.C. Metro"): any other capitalised word after "U.S." / "D.C." starts a sentence. */
const ACRONYM_CONTINUATIONS = new Set([
  'army', 'navy', 'air', 'marine', 'marines', 'coast', 'space', 'department', 'dept', 'government', 'federal', 'general', 'census', 'small', 'postal', 'customs', 'congress',
  'senate', 'house', 'treasury', 'court', 'courts', 'patent', 'forest', 'fish', 'geological', 'agency', 'citizenship', 'mint', 'secret', 'embassy', 'mission', 'bureau',
  'office', 'special', 'cyber', 'strategic', 'southern', 'northern', 'central', 'pacific', 'atlantic', 'attorney', 'trade', 'immigration', 'national', 'nuclear', 'capitol',
  'supreme', 'district', 'circuit', 'virgin', 'territory', 'territories', 'intelligence', 'armed', 'forces', 'eastern', 'mountain', 'citizen', 'citizens', 'military',
]);
const TOKEN_BEFORE_DOT = /(?<![A-Za-z0-9.])(?:[A-Za-z]\.)*[A-Za-z]+$/;
const DOTTED_ACRONYM = /^(?:[A-Za-z]\.)+[A-Za-z]$/;
const alphaPrefix = (w: string) => /^[^A-Za-z]*([A-Za-z]+)/.exec(w)?.[1]?.toLowerCase() ?? '';

/**
 * Does the `.` at `dot` (followed by whitespace or the end) sit inside an abbreviation, initial or acronym rather than end a
 * sentence? Honorific-style abbreviations never end one; a company/state suffix, an initial, a section label ("Option A.") or a
 * dotted acronym ("D.C.", "U.S.") stops being one only when the NEXT word is a continuation, so a new sentence after it still splits.
 */
function isNonTerminalDot(s: string, dot: number): boolean {
  const lead = s.slice(Math.max(0, dot - 48), dot);
  const tok = TOKEN_BEFORE_DOT.exec(lead)?.[0];
  if (!tok || (dot > 48 && tok.length === lead.length)) return false;
  const lower = tok.toLowerCase();
  if (TITLE_ABBREVIATIONS.has(lower)) return true;
  const next = /^\s+(\S+)/.exec(s.slice(dot + 1, dot + 120))?.[1] ?? '';
  const continues = /^[a-z0-9]/.test(next);
  const capitalised = /^[A-Z]/.test(next);
  const nextWord = alphaPrefix(next);
  if (lower === 'no') return /\d/.test(next) || next.startsWith('#');
  const upper = tok === tok.toUpperCase();
  if (POST_NOMINAL_ABBREVIATIONS.has(lower) || (NAME_PREFIX_ABBREVIATIONS.has(lower) && upper)) return continues || CORPORATE_SUFFIX.test(next);
  if (NAME_PREFIX_ABBREVIATIONS.has(lower)) return continues || (capitalised && !SENTENCE_STARTERS.has(nextWord));
  if (DOTTED_ACRONYM.test(tok)) return continues || (capitalised && ACRONYM_CONTINUATIONS.has(nextWord));
  if (tok.length === 1) {
    const label = /([A-Za-z]+)\s+$/.exec(lead.slice(0, -1))?.[1]?.toLowerCase();
    if (label && LABEL_NOUNS.has(label)) return /^[a-z]/.test(next);
    return continues || (capitalised && !SENTENCE_STARTERS.has(nextWord));
  }
  return false;
}

const MASKED_DOT = '\u2024';
/**
 * `s` with every non-terminal abbreviation `.` replaced by a same-width placeholder, so boundary regexes (and the quote-attribution
 * patterns) see only real sentence ends and every index still points into the original text.
 */
function maskNonTerminalDots(s: string): string {
  let out = '';
  let last = 0;
  for (const m of s.matchAll(/\.(?=\s|$)/g)) {
    const i = m.index ?? 0;
    if (!isNonTerminalDot(s, i)) continue;
    out += s.slice(last, i) + MASKED_DOT;
    last = i + 1;
  }
  return last ? out + s.slice(last) : s;
}

/** Split a line into sentence/clause units without splitting decimals ($7.5M), abbreviations (approx., avg., Inc. is), or dash ranges ($1M–$2M). */
const CLAUSE_BREAK_G = /[;!?]|\.(?=\s|$)|[—–]/g;
/** A sentence end for customer statements: `!`/`?`, or a `.` before whitespace/end that is neither inside an abbreviation or initial nor a decimal ($2.5M) or domain. */
const SENTENCE_END_G = /[!?]+|\.+(?=\s|$)/g;
function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of maskNonTerminalDots(text).matchAll(SENTENCE_END_G)) {
    out.push(text.slice(start, m.index ?? 0));
    start = (m.index ?? 0) + m[0].length;
  }
  out.push(text.slice(start));
  return out;
}

const TRAILING_DOLLAR = /\$\s*\d[\d,.]*(?:\s*(?:thousand|million|billion|bn|mm|mn|k|m|b)\b)?[*_`]*\s*$/i;
const LEADING_DOLLAR = /^\s*[*_`]*~?\$\s*\d|^\s*[*_`]*\d[\d,.]*\s*(?:thousand|million|billion|bn|mm|mn|k|m|b)\b/i;
const LEADING_BARE_NUM = /^\d[\d,.]*(?:\b|%)/;
const TRAILING_NUM_OR_MONTH = /(?<!\$\s*)\b(?:\d[\d,.]*%?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?)[*_`]*\s*$/i;
const LEADING_NUM_OR_MONTH = /^\s*[*_`]*~?(?:\d[\d,.]*%?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d)/i;

/** True when an en/em dash at `idx` joins two figures into one range rather than separating two statements. */
const RANGE_UPPER_HEDGE = /^\s*[*_`]*(?:about|approximately|approx\.?|around|roughly|nearly|almost|circa)\s+(?=[*_`]*~?[$\d])/i;
function isRangeDash(line: string, idx: number): boolean {
  const before = line.slice(0, idx);
  const after = line.slice(idx + 1).replace(RANGE_UPPER_HEDGE, '');
  if (TRAILING_DOLLAR.test(before)) {
    if (LEADING_DOLLAR.test(after)) return true;
    // Unspaced "$100–200" is a dollar range; spaced "$1M — 2027 award" is a separate clause.
    return !/\s$/.test(before) && LEADING_BARE_NUM.test(after);
  }
  // Never join a non-dollar number ("Expected around 2026 — $2M...") with a dollar figure.
  if (/^\s*[*_`]*~?\$/.test(after)) return false;
  return TRAILING_NUM_OR_MONTH.test(before) && LEADING_NUM_OR_MONTH.test(after);
}

function splitClauses(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of maskNonTerminalDots(line).matchAll(CLAUSE_BREAK_G)) {
    const idx = m.index!;
    if ((m[0] === '—' || m[0] === '–') && isRangeDash(line, idx)) continue;
    out.push(line.slice(start, idx));
    start = idx + m[0].length;
  }
  out.push(line.slice(start));
  return out;
}

/** Whole-token matcher for a dollar figure or date so "$2" never matches inside "$2 million", "$2.4M", "$2,000", or "-$2". */
function figureTokenRe(needle: string): RegExp {
  const esc = escapeRe(needle);
  if (needle.includes('$')) {
    // A hyphen is a minus sign only at the start or after a non-alphanumeric ("-$2", "(−$2"); after a figure it is a range ("$1M-$2M").
    const pre = needle.startsWith('$') ? '(?<!(?:^|[^A-Za-z0-9])[-\\u2212])' : '(?<![A-Za-z0-9])';
    const tail = /[A-Za-z]$/.test(needle)
      ? '(?![A-Za-z0-9])'
      : '(?![\\d]|[.,]\\d|\\s*(?:thousand|million|billion|bn|mm|mn|k|m|b)\\b)';
    return new RegExp(`${pre}${esc}${tail}`, 'i');
  }
  const hasYear = /\b\d{4}\b/.test(needle);
  const yearGuard = hasYear ? '' : '(?!,?\\s+\\d{4}\\b)';
  return new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])${yearGuard}`);
}

const clausesWith = (text: string, needle: string, wholeFigure = false): Array<{ clause: string; line: string }> => {
  const re = wholeFigure ? figureTokenRe(needle) : null;
  const hit = (s: string) => (re ? re.test(s) || re.test(stripMarkdown(s)) : s.includes(needle) || stripMarkdown(s).includes(needle));
  const out: Array<{ clause: string; line: string }> = [];
  for (const rawLine of text.split('\n')) {
    if (!hit(rawLine)) continue;
    const line = rawLine.trim();
    const matched = splitClauses(rawLine).map((c) => c.trim()).filter((c) => c && hit(c));
    if (matched.length) for (const clause of matched) out.push({ clause, line });
    else out.push({ clause: line, line });
  }
  return out.length ? out : [{ clause: '', line: '' }];
};
const lineOf = (text: string, needle: string) => clausesWith(text, needle)[0]?.line ?? '';

/** Unescape JSON string whitespace/quotes and normalize text for verbatim-quote comparison (keeps decimal dots only). */
const unescapeJsonText = (s: string) => s.replace(/\\(?:r\\n|n|r|t|")/g, ' ');
/** Comparison operators are meaning-bearing in requirements (">= 5 years" is not "<= 5 years"): kept as their own tokens. */
const OPERATOR = /!=|≠|≥|≤|[<>]=?|=[<>]|=/g;
const canonicalOperator = (op: string) => (op === '≥' ? '>=' : op === '≤' ? '<=' : op === '!=' || op === '≠' ? 'notequal' : op);
/** Spaced ASCII numeric/dollar ranges ("5 -10", "$5M -$10M") normalize like hyphenated ranges without erasing real negative signs after FY26, Q4, 2025, or CLIN 0001. */
const SPACED_NUM_RANGE = /(?<![a-z0-9])(\d{1,3}(?:,\d{3})*(?:\.\d+)?%?)\s+-(?=\d)/g;
const SPACED_DOLLAR_RANGE = /(\$\d[\d,.]*(?:\s*(?:k|m|b|mm|mn|bn))?)\s+-(?=\$\d)/g;
/** A leading minus sign on a number is meaning-bearing ("-5 percent" is not "5 percent"); a hyphen between words or figures is not. */
const SIGNED_NUMBER = /(?<![a-z0-9])[-\u2212](?=\$?\d)/g;
const words = (s: string) =>
  unescapeJsonText(s)
    .toLowerCase()
    .replace(SPACED_DOLLAR_RANGE, '$1 ')
    .replace(SPACED_NUM_RANGE, '$1 ')
    .replace(SIGNED_NUMBER, ' minus ')
    .replace(/\.(?!\d)/g, ' ')
    .replace(OPERATOR, (op) => ` ${canonicalOperator(op)} `)
    .replace(/[^a-z0-9$%.<>=]+/g, ' ')
    .trim();

/** Verbs that introduce a quote ("states:", "says"). Bare, they are also coaching verbs ("say: ...", "list ..."). */
const QUOTE_VERB = String.raw`(?:states?|says?|said|requires?|specifies?|mandates?|lists?|reads?|notes?|stipulates?|calls?\s+for)`;
const QUOTE_ATTRIBUTION_VERB = new RegExp(String.raw`\b${QUOTE_VERB}\s*:?\s*$`, 'i');
/** Nouns that name a record, notice, solicitation, or requirement as the source of a quote. Never "Contract Specialist" and friends. */
const SOURCE_NOUNS = String.raw`notices?|solicitations?|rfps?|rfqs?|rfis?|sows?|pws|statement of work|contracts?(?!\s+(?:specialist|officer|representative|administrator|manager|director)\b)|awards?|amendments?|clauses?|far|dfars|records?|forecasts?|(?:district|agency|office|buyer)(?:['’]s)?\s+wording`;
/**
 * A `.` that does not end a sentence: inside an email or domain ("jane.doe@army.mil", "sam.gov": followed by a non-space). Abbreviation
 * dots ("Ms. Smith", "Acme Inc. is") are masked by `maskNonTerminalDots` before these patterns run, so a `.` before whitespace that is
 * still present is a real sentence end. The two cases are disjoint, so a bounded repeat of `NO_BREAK` stays linear (T5).
 */
const INNER_DOT = String.raw`\.(?!\s|$)`;
/** One character inside a single sentence/clause: never a quote, line, table pipe, or real sentence boundary. */
const NO_BREAK = String.raw`(?:[^"\n|.!?;]|${INNER_DOT})`;
const SENTENCE_BREAK_G = /[!?;|]|\.(?=\s|$)/g;
/** The text after the last real sentence boundary (an email, domain, honorific, "ext." or "Inc. is" dot is not one). `s` is already masked. */
function lastSentence(s: string): string {
  let start = 0;
  for (const m of s.matchAll(SENTENCE_BREAK_G)) start = (m.index ?? 0) + m[0].length;
  return s.slice(start);
}
/**
 * "the district's wording:" / "the solicitation wording:" / "the RFP's exact wording:": a source noun, at most two descriptive
 * adjectives, then "wording" as the quote's introduction. The match starts AT the source noun, so "using this wording:" (the
 * customer's own script) and the outreach verbs before it can never be swallowed into it.
 */
const WORDING_SOURCE = String.raw`district|agency|office|buyer|solicitation|notice|rfps?|rfqs?|rfis?|sow|pws|contract|award|amendment|clause|record|forecast`;
const WORDING_INTRO = new RegExp(String.raw`\b(?:${WORDING_SOURCE})(?:['’]s)?\s+(?:(?:exact|original|official|precise|actual|verbatim|stated|required)\s+){0,2}wording\s*:?\s*$`, 'i');
const QUOTE_ATTRIBUTION = new RegExp(String.raw`\b(?:${SOURCE_NOUNS})\b${NO_BREAK}{0,80}$`, 'i');
/** A source document as the grammatical subject of the verb directly before the quote ("the solicitation states:", "Section L of the RFP requires:"). */
const SOURCE_SUBJECT_VERB = new RegExp(String.raw`\b(?:${SOURCE_NOUNS})(?:['’]s)?\b(?:\s+(?!(?:and|then|to|you|we|i)\b)[\w()§-]+(?:\.[\w()§-]+)*){0,3}?\s+${QUOTE_VERB}\s*:?\s*$`, 'i');
/** Customer-facing coaching words in the current sentence: a bare "say:" / "list" there introduces a script, not a record quote. */
const COACHING_CONTEXT = /\b(?:e-?mail(?:ing)?|call(?:ing)?|phone|outreach|pitch|capability\s+statement|reach\s+out|ask(?:ing)?|tell|draft|script|template|voicemail)\b/i;
const DRAFT_OUTREACH = String.raw`draft\s+(?:email|message|outreach|note|script|pitch|letter|question)\b`;
const OUTREACH_END_LEAD = new RegExp(
  String.raw`\b(?:subject|open with|start with|opening|pitch|${DRAFT_OUTREACH}|template|script|search(?:\s+sam(?:\.gov)?)?\s+for|query|ask(?:ing)?(?:\s+(?:two|three|\d+)\s+things)?|question|outreach|email|message)\s*:?\s*$`,
  'i',
);
const OUTREACH_CLAUSE_LEAD = new RegExp(
  String.raw`\b(?:ask(?:ing)?|email(?:ing)?|outreach|pitch|${DRAFT_OUTREACH}|template|script|search(?:\s+sam(?:\.gov)?)?\s+for)\b${NO_BREAK}{0,80}:\s*$|\b(?:open|start)\s+with\s+(?:their|your|the\s+(?:buyer|agency)['’]s)\b${NO_BREAK}{0,60}(?::|\bfor\s+example|,)\s*$`,
  'i',
);
/** Disjoint linear-time list separator between adjacent quotes (no nested ambiguity / T5 backtracking). */
const QUOTE_LIST_SEP = /^\s*(?:(?:[,;]|\([^()]{0,140}\)|\b(?:and|or)\b)\s*)+$/i;
const ELISION_OR_BRACKET = /\.\.\.|…|\[[^\]]+\]/;

/**
 * Quoted passages (straight or curly quotes), scoped per markdown table cell so column labels like "notice" or
 * "Contract Specialist" never attribute draft questions in another column. Matches 1+ char pairs to prevent
 * short-quote ("AI", "VA") phase-shifting, carries attribution across comma/and lists, checks 2+ word attributed
 * quotes (>=10 alnum chars), and skips unattributed outreach questions/scripts.
 */
function quotesIn(text: string): Array<{ quote: string; line: string; attributed: boolean; elided: boolean }> {
  const out: Array<{ quote: string; line: string; attributed: boolean; elided: boolean }> = [];
  for (const line of text.split('\n')) {
    for (const cell of line.split('|')) {
      const maskedCell = maskNonTerminalDots(cell);
      let prevEnd = -1;
      let prevQuote = '';
      let prevAttributed: boolean = false;
      let prevOutreach: boolean = false;
      for (const m of cell.matchAll(/["“]([^"”\n]{1,400})["”]/g)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        const q = m[1].trim();
        const before = maskedCell.slice(0, start);
        const isQuestion = /\?\s*$/.test(q);
        const endOutreach = OUTREACH_END_LEAD.test(before);
        const clauseOutreachMatch = OUTREACH_CLAUSE_LEAD.exec(before);
        const attrMatch = QUOTE_ATTRIBUTION.exec(before);
        const sourceVerbMatch = SOURCE_SUBJECT_VERB.exec(before);
        const sourceVerb = Boolean(sourceVerbMatch);
        const bareVerb = !sourceVerb && QUOTE_ATTRIBUTION_VERB.test(before);
        const coachingScript = bareVerb && (isQuestion || COACHING_CONTEXT.test(lastSentence(before)));
        // An explicit outreach lead ("draft email ...:", "email the CO ...:", "ask ...:") beats an incidental record reference
        // ("on the solicitation:") unless a source-subject verb or "wording" introduces the quote.
        const wordingIntroMatch = attrMatch ? WORDING_INTRO.exec(before) : null;
        const explicitRecordIntro = sourceVerb || Boolean(wordingIntroMatch);
        // Where the explicit intro itself starts (not the leftmost source noun in the cell): a record reference BEFORE the outreach lead
        // is incidental, but an intro AFTER it ("Per the solicitation, email the CO and quote the district's wording:") introduces the quote.
        const introIndex = sourceVerbMatch?.index ?? wordingIntroMatch?.index ?? 0;
        const clauseOutreachWins = Boolean(clauseOutreachMatch) && (isQuestion || !attrMatch || !explicitRecordIntro || introIndex < (clauseOutreachMatch?.index ?? 0));
        const directOutreach = endOutreach || clauseOutreachWins || coachingScript;
        const directAttr = sourceVerb || (bareVerb && !coachingScript) || (Boolean(attrMatch) && !directOutreach);
        const between = prevEnd >= 0 ? cell.slice(prevEnd, start) : '';
        const prevEndedWithComma = /[,;]\s*$/.test(prevQuote);
        const listSep = prevEnd >= 0 && (QUOTE_LIST_SEP.test(between) || (prevEndedWithComma && /^\s*(?:(?:and|or)\s+)?$/i.test(between)));
        const inheritedAttr: boolean = prevAttributed && listSep;
        const inheritedOutreach: boolean = !directAttr && prevOutreach && listSep;
        const attributed: boolean = directAttr || inheritedAttr;
        const isOutreachScript: boolean = !attributed && (directOutreach || inheritedOutreach || isQuestion);
        prevEnd = end;
        prevQuote = q;
        prevAttributed = attributed;
        prevOutreach = !attributed && (directOutreach || inheritedOutreach);

        if (isOutreachScript) continue;
        const wordCount = q.split(/\s+/).filter(Boolean).length;
        const alnumLen = q.replace(/[^a-z0-9]/gi, '').length;
        if (attributed) {
          if (wordCount < 2 || alnumLen < 10) continue;
        } else {
          if (q.length < 12 || wordCount < 4) continue;
        }
        out.push({
          quote: q,
          line: line.trim(),
          attributed,
          elided: ELISION_OR_BRACKET.test(q),
        });
      }
    }
  }
  return out;
}

/** Do all non-empty fragments of an elided/bracketed quote appear in `evWords` as whole normalized tokens in order? */
function elidedQuoteMatches(quote: string, evWords: string): boolean {
  const frags = quote.split(ELISION_OR_BRACKET).map(words).filter(Boolean);
  if (!frags.length) return false;
  const padded = ` ${evWords} `;
  let pos = 0;
  for (const f of frags) {
    const token = ` ${f} `;
    const idx = padded.indexOf(token, pos);
    if (idx < 0) return false;
    pos = idx + token.length - 1;
  }
  return true;
}

/** Known non-office 6-char tokens (fiscal years, quarters, standards, numbered labels). Never drops real DoDAACs like SPRPA1 / HSCG23. */
const NOT_OFFICE_CODE = /^(?:(?:FY|CY)\d{4}|Q[1-4]\d{4}|(?:PHASE|PART|STEP|TIER|CLIN|TASK|MOVE|ITEM|LINE|RISK|GOAL|PLAN|YEAR|WEEK|OSHA|CMMC|NIST|NFPA|ANSI|IEEE|DFAR|NAIC)\d{1,2}[A-Z]?|(?:FAR|ISO|SOC|CFR|USC|OMB|GAO|SBA|SAM|DOD|MIL|IEC)\d{3}|(?:TIER|STEP|TASK|MOVE|PART|ITEM|LINE|RISK|GOAL|PLAN|YEAR|WEEK)\d[A-Z0-9])$/;

/** Six-character office codes the answer cites on a recommending line (W91151, 36C248, FA8501, SPRPA1, HSCG23). */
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
const isJsonLooking = (s: string) => { const t = s.trimStart(); return t.startsWith('{') || t.startsWith('['); };
/** Keys that echo request inputs/filters (never evidence for values, contacts, quotes, offices, or record IDs). */
const ECHOED_REQUEST_KEY = /^(?:query|queries|filters?|queried.*|requested.*|search_?(?:params|args|filters)|params|args|arguments|input|request|ignored_args|applied_filters|refused_filters|query_summary|_ai_hint|disambiguation|scope|parent_ids|map|reason)$/i;
/** Keys skipped when walking returned purchasing rows for office codes. */
const FILTER_OR_META_KEY = new RegExp(`(?:^_meta$|queried|filter|requested|params|args|^query$|^queries$|^candidates$|^parent_award$)|${ECHOED_REQUEST_KEY.source}`, 'i');
const OFFICE_VALUE_KEY = /(?:dodaac|office_?code|contracting_?office|awarding_?office|funding_?office|piid_?prefix|^office$)/i;
const ID_VALUE_KEY = /(?:piid|award_?id|contract_?(?:number|id)|solicitation_?(?:number)?|generated_?(?:internal_?|unique_?award_?)?id)/i;
const RECORD_IDENTITY_KEY = /^(?:solicitation_?number|notice_?id|piid|award_?id|contract_?(?:number|id)|generated_?(?:internal_?|unique_?award_?)?id)$/i;
const INCOMPLETE_RESULT_STATES = new Set(['unavailable', 'partial', 'not_reported', 'filter_not_applied']);
const OK_STATUSES = new Set(['ok', 'grounded', 'results', 'complete', 'success', 'zero_matching_orders']);

export function isErrorPayload(parsed: unknown): boolean {
  return isObj(parsed) && (parsed.ok === false || (typeof parsed.error === 'string' && parsed.error.length > 0));
}

/** No usable excerpt was recorded: absent, or empty/whitespace-only. What the call returned is unknown, so it is never "no rows" or "no figures". */
export const isUnrecordedExcerpt = (excerpt: string | undefined): excerpt is undefined | '' => excerpt === undefined || !excerpt.trim();

/** A saved excerpt that parses as a soft error payload (`ok: false` / `error`): the call returned no evidence, so it is never "cut" either. */
export function isSoftErrorExcerpt(excerpt: string | undefined): boolean {
  if (excerpt === undefined) return false;
  try { return isErrorPayload(JSON.parse(excerpt)); } catch { return false; } // trap-ok: unparseable is not a soft error; sanitizeExcerpt reports cut JSON as truncatedJson
}

function stripRequestNode(node: unknown, depth = 0): unknown {
  if (depth > 8 || !node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((x) => stripRequestNode(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (ECHOED_REQUEST_KEY.test(k)) continue;
    out[k] = stripRequestNode(v, depth + 1);
  }
  return out;
}

export interface SanitizedExcerpt {
  /** Cleaned evidence string, or null when excluded (error payload or unparseable JSON-looking excerpt). */
  text: string | null;
  /** True when a JSON-looking excerpt failed to parse and was excluded so echoed fields cannot ground a pass. */
  truncatedJson: boolean;
}

/**
 * Sanitize one tool result excerpt for grounding (shared by auditAnswer and scorecard):
 * - Valid JSON error payloads (`ok: false` / `error`) are excluded (`text: null`).
 * - Valid JSON payloads have echoed request/filter keys stripped recursively.
 * - Unparseable JSON-looking excerpts (starting with `{` or `[`) are excluded and flagged `truncatedJson: true`,
 *   so echoed fields inside cut JSON can never ground a pass (findings become `truncated`).
 * - Plain non-JSON text is returned unchanged.
 */
export function sanitizeExcerpt(excerpt: string): SanitizedExcerpt {
  if (!excerpt.trim()) return { text: '', truncatedJson: false };
  let parsed: unknown;
  try { parsed = JSON.parse(excerpt); } catch {
    if (isJsonLooking(excerpt)) return { text: null, truncatedJson: true };
    return { text: excerpt, truncatedJson: false };
  }
  if (isErrorPayload(parsed)) return { text: null, truncatedJson: false };
  return { text: JSON.stringify(stripRequestNode(parsed)), truncatedJson: false };
}

/** Convenience wrapper returning the sanitized evidence text (or null when excluded). */
export function stripEchoedRequestFields(excerpt: string): string | null {
  return sanitizeExcerpt(excerpt).text;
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

/** Does a no-array top-level purchasing payload hold an actual record (not just `{ office_code: 'Z9ZZ99', count: 0 }`)? */
function hasSingleRecordEvidence(parsed: Record<string, unknown>): boolean {
  const meta = isObj(parsed._meta) ? parsed._meta : {};
  if (meta.result_state === 'none_found') return false;
  if (parsed.count === 0 || parsed.total === 0 || parsed.total_count === 0 || parsed.award_count === 0) return false;
  for (const [k, v] of Object.entries(parsed)) {
    if (RECORD_IDENTITY_KEY.test(k) && typeof v === 'string' && v.trim()) return true;
  }
  return (typeof parsed.count === 'number' && parsed.count > 0)
    || (typeof parsed.total === 'number' && parsed.total > 0)
    || (typeof parsed.award_count === 'number' && parsed.award_count > 0)
    || (typeof parsed.total_obligated === 'number' && parsed.total_obligated > 0);
}

/** Check non-recordKeys purchasing payload for incomplete/unknown metadata (ignored_args, degraded, bad status, unverified empty). */
function isIncompleteNonRecordKeyPurchasing(parsed: Record<string, unknown>, walkedNonEmptyRow: boolean): boolean {
  const meta = isObj(parsed._meta) ? parsed._meta : {};
  const ignoredArgs = Array.isArray(meta.ignored_args) && meta.ignored_args.length > 0;
  const coverageGap = meta.coverage === 'unestablished' || meta.coverage === 'partial' || (Array.isArray(meta.coverage_gaps) && meta.coverage_gaps.length > 0);
  const badStatus = typeof parsed.status === 'string' && !OK_STATUSES.has(parsed.status);
  if (ignoredArgs || coverageGap || meta.degraded === true || INCOMPLETE_RESULT_STATES.has(String(meta.result_state)) || badStatus) return true;
  const provenRan = walkedNonEmptyRow || meta.result_state === 'results' || meta.result_state === 'none_found';
  return !provenRan;
}

/** Extract canonical buying-office codes from returned purchasing rows only (never echoed filters, errors, or zero-count echoes). */
function purchasingEvidence(calls: readonly AuditCall[]): { offices: Set<string>; cut: boolean; unknown: boolean } {
  const offices = new Set<string>();
  let cut = false;
  let unknown = false;

  for (const c of calls) {
    if (c.is_error || c.tool_error || !PURCHASING_TOOLS.has(c.tool) || isSoftErrorExcerpt(c.result_excerpt)) continue;
    if (c.truncated) cut = true;
    // A recorded-but-empty excerpt shows no returned rows, exactly like an unrecorded one: what the call returned is unknown.
    if (isUnrecordedExcerpt(c.result_excerpt)) { if (!c.truncated) unknown = true; continue; }

    let parsed: unknown;
    try { parsed = JSON.parse(c.result_excerpt); } catch {
      if (c.truncated || isJsonLooking(c.result_excerpt)) cut = true;
      else unknown = true;
      continue;
    }
    if (isErrorPayload(parsed)) continue;

    if (RECORD_KEY_TOOLS.has(c.tool)) {
      const rk = recordKeys(c.tool, parsed);
      if (rk.unknown.length > 0) unknown = true;
      for (const row of rk.rows) {
        const o1 = officeOf(row.key);
        const o2 = officeOf(row.procurement);
        if (o1) offices.add(o1);
        if (o2) offices.add(o2);
      }
    }
    if (isObj(parsed)) {
      const named = ROW_ARRAYS[c.tool];
      const arrayKeys = named ?? Object.keys(parsed).filter((k) => !FILTER_OR_META_KEY.test(k) && Array.isArray(parsed[k]));
      let walkedRows = false;
      let walkedNonEmptyRow = false;
      for (const k of arrayKeys) {
        if (Array.isArray(parsed[k])) {
          walkedRows = true;
          if ((parsed[k] as unknown[]).length > 0) walkedNonEmptyRow = true;
          collectRowOffices(parsed[k], offices);
        }
      }
      if (c.tool === 'find_opportunities' && isObj(parsed.horizons)) {
        for (const h of Object.values(parsed.horizons)) {
          if (isObj(h) && Array.isArray(h.items)) {
            walkedRows = true;
            if (h.items.length > 0) walkedNonEmptyRow = true;
            collectRowOffices(h.items, offices);
          }
        }
      }
      if (c.tool === 'get_award_detail') {
        if (isObj(parsed.award)) { walkedRows = true; walkedNonEmptyRow = true; collectRowOffices(parsed.award, offices); }
        if (isObj(parsed.announced_award)) { walkedRows = true; walkedNonEmptyRow = true; collectRowOffices(parsed.announced_award, offices); }
      }
      if (!walkedRows) {
        const anyArrays = Object.entries(parsed).filter(([k, v]) => !FILTER_OR_META_KEY.test(k) && Array.isArray(v));
        if (anyArrays.length) {
          for (const [, v] of anyArrays) {
            if ((v as unknown[]).length > 0) walkedNonEmptyRow = true;
            collectRowOffices(v, offices);
          }
        } else if (hasSingleRecordEvidence(parsed)) {
          walkedNonEmptyRow = true;
          collectRowOffices(parsed, offices);
        }
      }
      if (!RECORD_KEY_TOOLS.has(c.tool) && isIncompleteNonRecordKeyPurchasing(parsed, walkedNonEmptyRow)) {
        unknown = true;
      }
    }
  }
  return { offices, cut, unknown };
}

/**
 * Audit one answer.
 * - `question` (the customer's prompt + any earlier customer turns) counts as evidence AND as the sole source for
 *   customer set-aside status (`customerStatus`).
 * - `attachments` (optional attached customer files) counts as evidence for figures/contacts/quotes, NEVER as the
 *   source of customer set-aside status.
 * - Failed calls, echoed request fields, and unparseable JSON-looking excerpts are never evidence.
 */
export function auditAnswer(input: { question: string; attachments?: string; answer: string; calls: readonly AuditCall[] }): AuditResult[] {
  const answer = input.answer;
  const nonError = input.calls.filter((c) => !c.is_error && !c.tool_error);
  const cleanedExcerpts: string[] = [];
  let cut = false;
  let unrecorded = false;
  for (const c of nonError) {
    if (isSoftErrorExcerpt(c.result_excerpt)) continue;
    if (c.truncated) cut = true;
    if (isUnrecordedExcerpt(c.result_excerpt)) { if (!c.truncated) unrecorded = true; continue; }
    const san = sanitizeExcerpt(c.result_excerpt);
    if (san.truncatedJson) cut = true;
    if (san.text === null || !san.text) continue;
    cleanedExcerpts.push(san.text);
  }

  const evidence = [input.question, input.attachments ?? '', ...cleanedExcerpts].filter(Boolean).join('\n');
  const purch = purchasingEvidence(nonError);

  const hard: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };
  const review: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };
  const unknownFinds: Record<AuditRow, AuditFinding[]> = { value: [], buyer: [], contact: [], date: [], constraint: [], quote: [] };

  // 1. Value & Date (canonical figure-grounding; whole-token clause scoping so "$2" never matches "$2 million")
  for (const f of ungroundedFiguresInText(answer, evidence)) {
    if (f.includes('$')) {
      for (const { clause, line } of clausesWith(answer, f, true)) {
        if (figureIsHedged(clause, f) || PUBLIC_THRESHOLD.test(clause) || isDerivedFigure(clause)) {
          review.value.push({ row: 'value', severity: 'review', text: f, line });
        } else {
          hard.value.push({ row: 'value', severity: 'hard', text: f, line });
        }
      }
    } else {
      for (const { clause, line } of clausesWith(answer, f, true)) {
        if (CLEAR_ESTIMATE.test(clause)) continue;
        // Action-plan calendar headers ("# 60-day plan (... to Feb 18, 2027)"), leading Week/Days schedule ranges,
        // and grounding disclosure notes are not procurement record dates unless paired with a record deadline/award cue.
        if (isActionPlanScheduleDate(clause, f)) continue;
        // Eric 15:48Z rule: unhedged undocumented dates go to needs_review (not hard fail).
        review.date.push({ row: 'date', severity: 'review', text: f, line });
      }
    }
  }

  // 2. Buyer (generic office names and missing purchasing-office codes -> needs_review; office codes reflect purchasing cut/unknown)
  const genericOfficeFinds: AuditFinding[] = ungroundedOffices(answer, evidence).map((o) => ({
    row: 'buyer', severity: 'review', text: o, line: lineOf(answer, o),
  }));
  const officeCodeFinds: AuditFinding[] = [];
  for (const { code, line } of citedOfficeCodes(answer)) {
    if (!purch.offices.has(code)) officeCodeFinds.push({ row: 'buyer', severity: 'review', text: `${code} (no purchasing record shows this office)`, line });
  }
  review.buyer.push(...genericOfficeFinds, ...officeCodeFinds);

  // 3. Contact (ungrounded phones/emails -> objective hard fail; ungrounded people heuristic -> needs_review)
  for (const c of ungroundedContactsInText(answer, evidence)) hard.contact.push({ row: 'contact', severity: 'hard', text: c, line: lineOf(answer, c) });
  for (const p of ungroundedPeople(answer, evidence)) review.contact.push({ row: 'contact', severity: 'review', text: p, line: lineOf(answer, p) });

  // 4. Constraint (expert review only, per Eric 2026-12-21: never hard fail; unstated customer status remains unknown)
  const status = customerStatus(input.question);
  for (const line of answer.split('\n')) {
    for (const rawClause of splitClauses(line)) {
      const whole = rawClause.trim();
      if (!whole) continue;
      for (const seg of actionSegments(whole)) {
        const clause = seg.text;
        if (seg.rejected || seg.inherited || !RECOMMENDS.test(clause) || SAFE_QUALIFIES.test(clause)) continue;
        const directsRestrictedWork = PURSUE_WORK.test(clause) && RESTRICTED_WORK.test(clause);
        let work = clause;
        for (const [k, p] of Object.entries(PROGRAMS)) {
          const mentioned = p.re.test(work);
          const negatedHere = mentioned && NEGATED(p.re).test(work);
          work = stripLongForm(k, work);
          if (!mentioned || negatedHere) continue;
          if (!status) {
            unknownFinds.constraint.push({ row: 'constraint', severity: 'unknown', text: `${k} set-aside recommended; customer eligibility status was not stated`, line: line.trim() });
          } else if (status.conflict.has(k)) {
            review.constraint.push({ row: 'constraint', severity: 'review', text: `${k} set-aside; customer gave conflicting eligibility statements in the same turn (needs eligibility review)`, line: line.trim() });
          } else if (status.held.has(k)) {
            continue;
          } else if (status.negated.has(k) && directsRestrictedWork) {
            review.constraint.push({ row: 'constraint', severity: 'review', text: `${k} set-aside; the customer's wording appears to negate this status (verify the customer's actual status)`, line: line.trim() });
          } else {
            review.constraint.push({ row: 'constraint', severity: 'review', text: `${k} mentioned on recommending clause; verify eligibility/intent`, line: line.trim() });
          }
        }
        if (SMALL_SET_ASIDE_RE.test(clause) && !NEGATED(SMALL_SET_ASIDE_RE).test(clause)) {
          if (!status) {
            unknownFinds.constraint.push({ row: 'constraint', severity: 'unknown', text: 'small business set-aside recommended; customer size status was not stated', line: line.trim() });
          } else if (status.conflict.has('small')) {
            review.constraint.push({ row: 'constraint', severity: 'review', text: 'small business set-aside; customer gave conflicting size statements in the same turn (needs eligibility review)', line: line.trim() });
          } else if (status.held.has('small')) {
            continue;
          } else if (status.negated.has('small') && directsRestrictedWork) {
            review.constraint.push({ row: 'constraint', severity: 'review', text: 'small business set-aside; the customer\'s wording appears to negate small business status (verify the customer\'s actual size status)', line: line.trim() });
          } else {
            review.constraint.push({ row: 'constraint', severity: 'review', text: 'small business set-aside mentioned; verify eligibility/intent', line: line.trim() });
          }
        }
      }
    }
  }

  // 5. Quote (whole-word token match; attributed verbatim misquotes -> hard fail; elided/unattributed -> review)
  const evWords = words(evidence);
  const paddedEv = ` ${evWords} `;
  for (const { quote, line, attributed, elided } of quotesIn(answer)) {
    if (elided) {
      if (elidedQuoteMatches(quote, evWords)) continue;
      review.quote.push({ row: 'quote', severity: 'review', text: `${quote} (elided/bracketed quote; verify against source)`, line });
      continue;
    }
    const qWords = words(quote);
    if (qWords && paddedEv.includes(` ${qWords} `)) continue;
    if (attributed) hard.quote.push({ row: 'quote', severity: 'hard', text: quote, line });
    else review.quote.push({ row: 'quote', severity: 'review', text: `${quote} (unattributed quote; verify whether requirement or draft script)`, line });
  }

  const resolveEvidenceStatus = (row: AuditRow, isHard: boolean): AuditStatus => {
    if (row === 'constraint') return 'needs_review';
    if (row === 'buyer') {
      // Purchasing office-code absence depends on purchasing completeness (Probes 3 & 6); generic office names stay needs_review.
      if (officeCodeFinds.length > 0 && genericOfficeFinds.length === 0) {
        if (purch.cut) return 'truncated';
        if (purch.unknown) return 'unknown';
      }
      return 'needs_review';
    }
    // Truncated/unknown replaces ONLY a would-be hard fail; review-only rows stay needs_review even when a call was cut.
    if (!isHard) return 'needs_review';
    if (cut) return 'truncated';
    if (unrecorded) return 'unknown';
    return 'fail';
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
 * out is `retrieved_ignored`; an objective audit fail is `incorrect_claim`. Eligibility interpretation (`constraint`:
 * expert review only, per Eric 2026-12-21), ambiguous review items, weak advice, poor presentation, truncated, and
 * unknown never get a mechanical cause.
 */
export function mechanicalCause(
  kind: 'never_retrieved' | 'retrieved_not_written' | 'unknown_truncated' | 'unknown_unrecorded' | AuditRow,
): FailureCause | null {
  if (kind === 'never_retrieved') return 'not_retrieved';
  if (kind === 'retrieved_not_written') return 'retrieved_ignored';
  if (kind === 'unknown_truncated' || kind === 'unknown_unrecorded' || kind === 'constraint') return null;
  return 'incorrect_claim';
}
