/**
 * No-invented-facts check for the daily briefing (GPT-4o retirement, slot 9 `briefing.daily:openai`), used by
 * scripts/eval-briefing-daily.ts. Pure and deterministic: no model calls.
 *
 * A briefing is the JSON the daily prompt asks for (opportunities + teamingPlays). A fact it states is INVENTED when
 * the briefing's input (the user prompt the model was given) does not contain it:
 *  - dollar amounts, by value (ungroundedFiguresInText: "$45.2M" matches 45231000.5 in the rows);
 *  - notice ids / solicitation and contract numbers (an id-shaped token: letters and at least 4 digits), ignoring
 *    hyphens and case;
 *  - agency names: each part of an opportunity's `agency` / `subAgency` ("Department of Defense / DISA"), every
 *    "Department of ..." in free text, and the office / command / installation names namesIn() finds. A part passes
 *    when the input contains it as words, or it is the initials of an input agency ("DISA", "VA", "HHS");
 *  - an opportunity's `incumbent`: each named holder must be in the input ("None" / "No incumbent" are not names).
 * Company names the model suggests as teaming primes (targetPrimes, "Acme Systems Inc" in a rationale) are reported
 * as `unsourced` but do not fail: suggesting a prime is advice, not a claim about the input.
 */
import { INCUMBENT_NOT_IDENTIFIED, holdersNamedIn, isPlaceholder, wordsNamingNoHolder } from '../delivery/incumbent-grounding';
import { ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import { namesIn } from '@/lib/ask-mindy/harness/names';

export interface DailyBriefingOutput {
  opportunities?: Array<Record<string, unknown>>;
  teamingPlays?: Array<Record<string, unknown>>;
}

export type InventedKind = 'dollar' | 'id' | 'agency' | 'incumbent';
export interface InventedFact { kind: InventedKind; value: string }
export interface GroundingResult { invented: InventedFact[]; unsourced: string[] }

const str = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Every string the customer reads in the briefing, one per line. */
export function briefingText(b: DailyBriefingOutput): string {
  const rows = [...(b.opportunities ?? []), ...(b.teamingPlays ?? [])];
  return rows.flatMap((r) => Object.values(r).flatMap(str)).join('\n');
}

/** Lower-case words joined by single spaces; "U.S." -> "us", punctuation dropped. */
const words = (s: string) => s.toLowerCase().replace(/\bu\.s\.(?=\s|$)/g, 'us').replace(/[’']s\b/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
const hasWords = (hay: string, needle: string) => needle !== '' && ` ${hay} `.includes(` ${needle} `);
const LINK_WORDS = new Set(['of', 'the', 'and', 'for', '&']);

/** Initials an agency is commonly written as: with and without link words, with and without "Department of". */
export function agencyInitials(name: string): string[] {
  const w = words(name).split(' ').filter(Boolean);
  const out = new Set<string>();
  const variants = [
    w,
    w[0] === 'department' ? w.slice(1).filter((x, i) => !(i < 2 && (x === 'of' || x === 'the'))) : [],
    w[0] === 'us' ? w.slice(1) : [], // "U.S. Customs and Border Protection" -> CBP
  ];
  for (const ws of variants) {
    if (ws.length < 2) continue;
    out.add(ws.map((x) => x[0]).join(''));
    out.add(ws.filter((x) => !LINK_WORDS.has(x)).map((x) => (x === 'us' ? 'us' : x[0])).join(''));
  }
  // "USDA": US + the department's initials.
  if (w[0] === 'department') out.add(`us${w.filter((x) => !LINK_WORDS.has(x)).map((x) => x[0]).join('')}`);
  return [...out].filter((x) => x.length >= 2);
}

const LEGAL = /,?\s*\b(inc|llc|l\.l\.c|corp|corporation|company|co|ltd|llp|lp|pllc)\b\.?/gi;
const NOT_A_NAME = /^(none|n\/a|na|unknown|tbd|not (specified|identified|listed|available|known)|no (current )?incumbent.*|greenfield.*|new requirement.*|various|multiple.*|several.*)$/i;

/** Is this company name (legal suffix ignored) in the evidence? */
function companyIn(name: string, ev: string): boolean {
  return hasWords(ev, words(name.replace(LEGAL, ' ')));
}

/** Split an incumbent field into names: "A Corp; B LLC", "A Inc and B Inc", "A / B". Parentheticals dropped. */
export function incumbentNames(field: string): string[] {
  return field.replace(/\([^)]*\)/g, ' ')
    .split(/;|\/|\band\b|,(?!\s*(?:inc|llc|l\.l\.c|corp|ltd|llp|lp|pllc)\b)/i)
    .map((s) => s.trim().replace(/[.\s]+$/, ''))
    .filter((s) => s && !NOT_A_NAME.test(s));
}

/** Id-shaped tokens: notice ids, solicitation numbers, PIIDs (letters and at least 4 digits, 7+ characters). */
export function idsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![\w-])[A-Z0-9][A-Z0-9-]{5,}[A-Z0-9](?![\w-])/g)) {
    const t = m[0];
    const compact = t.replace(/-/g, '');
    if (compact.length < 7 || !/[A-Z]/.test(compact) || (compact.match(/\d/g) ?? []).length < 4) continue;
    if (/^(Q[1-4])?FY\d{2,4}(Q[1-4])?$/.test(compact) || /^(ISO|NIST|CMMC|SP)\d/.test(compact)) continue; // a period or a standard, not an id
    out.add(t);
  }
  return [...out];
}

const ORG_COMPANY = /\b(inc|llc|corp|corporation|company|co|ltd|llp|lp|pllc|technologies|solutions|services|systems|associates|partners|enterprises|industries|holdings|consulting|group)\.?$/i;

/**
 * Facts the briefing states that its input does not contain.
 * @param evidence the user prompt the model was given (the rows it may cite)
 * @param agencies every agency / sub-agency / office name in that input (for initials such as "DISA")
 * @param holders the holder names the input shows (briefingHolders); when given, incumbents are checked against them
 */
export function groundBriefing(b: DailyBriefingOutput, evidence: string, agencies: readonly string[], holders?: readonly string[]): GroundingResult {
  const text = briefingText(b);
  const ev = words(evidence);
  const evCompact = evidence.toUpperCase().replace(/-/g, '');
  const initials = new Set(agencies.flatMap(agencyInitials));
  const invented: InventedFact[] = [];
  const unsourced = new Set<string>();
  const seen = new Set<string>();
  const add = (kind: InventedKind, value: string) => {
    const k = `${kind}:${value.toLowerCase()}`;
    if (!seen.has(k)) { seen.add(k); invented.push({ kind, value }); }
  };
  const agencyOk = (part: string) => {
    const w = words(part.replace(/^(the|us|u\.s\.|united states)\s+/i, ''));
    if (!w) return true;
    return hasWords(ev, w) || initials.has(w.replace(/\s+/g, ''));
  };

  // Dollar amounts (dates are out of scope for this check).
  // A signed figure ("-$9.99M", a de-obligation) is a dollar amount too.
  for (const f of ungroundedFiguresInText(text, evidence)) if (/^[-\u2212]?\$/.test(f.trim())) add('dollar', f);
  // Notice ids / solicitation and contract numbers.
  for (const id of idsIn(text)) if (!evCompact.includes(id.replace(/-/g, ''))) add('id', id);
  // Structured agency fields.
  for (const o of b.opportunities ?? []) {
    for (const field of [...str(o.agency), ...str(o.subAgency)]) {
      for (const part of field.split(/\s*(?:\/|>|›|\(|\)|,|;|\s[-–—]\s)\s*/)) if (!agencyOk(part)) add('agency', part.trim());
    }
    if (holders) {
      // The same rule the briefing applies (incumbent-grounding.ts): a field is only holders from the list, the
      // not-identified text, or a whole placeholder value ("None", "Greenfield"). Anything else is flagged: a description, "None - Acme LLC",
      // and a holder written next to an unlisted company ("Quillon ...; Fake Corp LLC"). The briefing drops those
      // words; the checker reports that the model wrote them.
      for (const field of str(o.incumbent)) {
        const t = field.trim();
        if (!t || t === INCUMBENT_NOT_IDENTIFIED || isPlaceholder(t)) continue; // whole value only: "Greenfield; Fake Corp LLC" is checked
        if (holdersNamedIn(t, holders).length && !wordsNamingNoHolder(t, holders).length) continue;
        add('incumbent', t);
      }
    } else {
      for (const name of str(o.incumbent).flatMap(incumbentNames)) if (!companyIn(name, ev)) add('incumbent', name);
    }
  }
  // "Department of ..." in free text.
  for (const m of text.matchAll(/\bDepartment of (?:the )?[A-Z][a-z]+(?:\s+(?:and\s+)?[A-Z][a-z]+)*/g)) if (!agencyOk(m[0])) add('agency', m[0]);
  // Offices, commands, installations (namesIn); company-shaped names are advice, reported only.
  for (const n of namesIn(text)) {
    if (ORG_COMPANY.test(n)) { if (!companyIn(n, ev)) unsourced.add(n); continue; }
    if (agencyOk(n)) continue;
    // namesIn joins two names across "and" ("Naval Sea Systems Command and the Department of Labor"): name each part.
    const parts = n.split(/\s+and\s+(?:the\s+)?(?=[A-Z])/);
    for (const p of parts.length > 1 ? parts : [n]) if (!agencyOk(p)) add('agency', p);
  }
  for (const o of b.teamingPlays ?? []) for (const p of str(o.targetPrimes)) if (!companyIn(p, ev)) unsourced.add(p);
  return { invented, unsourced: [...unsourced] };
}

/**
 * The summary line for the measured outputs. Unknown is never zero: a call with no reported usage makes the longest
 * output unknown, not the max of the rest.
 */
export function longestOutputLine(outputs: ReadonlyArray<number | undefined>, ceiling: number): string {
  const known = outputs.filter((n): n is number => typeof n === 'number');
  if (known.length === 0 || known.length !== outputs.length) return `longest output: unknown (${known.length}/${outputs.length} calls reported usage); ceiling ${ceiling}`;
  return `longest output: ${Math.max(...known)} tokens over ${outputs.length} call(s); ceiling ${ceiling}`;
}
