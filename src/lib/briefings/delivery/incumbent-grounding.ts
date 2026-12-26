/**
 * The incumbent a daily briefing shows is either a holder named in the rows the model was given, written as the data
 * writes it, or INCUMBENT_NOT_IDENTIFIED. Nothing else reaches the customer.
 *
 * Why (2026-12-25 length run of the daily briefing on gpt-6-luna): on R&D / BAA / grant rows the model wrote
 * "research grant opportunity" and "R&D BAA" into the incumbent field. Three Gemini 4 Neon reviews then showed that every
 * form of guessing names the wrong company sooner or later: the whole prompt as evidence, shortened names, initials,
 * legal words dropped from the middle of a name ("PA & Associates" = "Associates"), and two names glued together
 * ("Summit" + "Consulting LLC" from "Summit Consulting LLC"). Eric (2026-12-25): exact match only; a shortened name
 * that resolves to the wrong company is a false holder. So:
 *   - only the holder list counts (briefingHolders: the recompete incumbents, award recipients, contractors and
 *     enriched-intel incumbents the prompt shows), never free prompt text;
 *   - each ";"-part of the field must be ONE holder's name (holderKey); a holder whose own name has ";" is matched by
 *     the run of parts that spells it. Only these differences are
 *     ignored: case, accents, punctuation and spacing (L-3 = L3, AT & T = AT&T), "&" = "and", "Joint Venture" = "JV",
 *     one leading "The", and legal words at the END of the name (Inc, LLC, Corp, Company, Co, Ltd, Limited Liability
 *     Partnership, PLLC, P.C., Professional Corporation, ...). Legal words elsewhere and text in parentheses count;
 *   - a part that is not exactly one holder names nobody; nothing is split on "and" or ",", so two names are never
 *     glued together or split apart;
 *   - the briefing shows each holder found as the data writes it;
 *   - nothing found, "None", "Unknown", "Greenfield", "SAIC", "Quillon Federal", empty: INCUMBENT_NOT_IDENTIFIED. A
 *     model's claim that there is no holder is never shown (unknown is never zero), and a shortened name is never
 *     expanded.
 * The prompt asks the model to copy each holder exactly and to separate several with ";".
 * Pure.
 */

export const INCUMBENT_NOT_IDENTIFIED = 'Not identified in the data';

/** Legal words, dropped only from the END of a name. */
const LEGAL_SUFFIX = new Set([
  'inc', 'incorporated', 'llc', 'corp', 'corporation', 'company', 'co', 'ltd', 'limited', 'liability', 'partnership',
  'llp', 'lp', 'pllc', 'pc', 'plc', 'professional',
]);

/** A whole value that names nobody, from the model or in the data (USASpending / FPDS placeholder recipients). */
const NOT_A_HOLDER = new RegExp(
  '^(none|n/?a|not applicable|unknown|unidentified|tbd|to be determined|not (specified|identified|listed|available|known)|' +
  'no (current )?incumbents?( identified| listed| found)?|greenfield|new requirement|various( awardees| vendors)?|' +
  'multiple( recipients| awardees| vendors| contractors| incumbents| awards?)?|several|see (list|attached|attachment|below)|' +
  'miscellaneous foreign awardees|foreign awardees \\(undisclosed\\)|redacted due to pii)\\.?$', 'i',
);

/**
 * A holder's identity. Two names are the same holder only when their keys are equal. Parentheses stay (so "(CO)" after
 * a name is not the legal word "Co."), and nothing but legal words at the end and one leading "The" is dropped.
 */
export function holderKey(name: string): string {
  const t = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\bjoint\s+venture\b/g, ' jv ')
    .replace(/&/g, ' and ')
    .replace(/[()]/g, ' $& ')
    .replace(/\./g, '') // "L.L.C." = "LLC", "P.C." = "PC"
    .replace(/[^a-z0-9()]+/g, ' ')
    .trim().split(' ').filter(Boolean);
  if (t[0] === 'the') t.shift();
  while (t.length > 1 && LEGAL_SUFFIX.has(t[t.length - 1])) t.pop();
  return t.join(''); // no spaces, so word breaks do not matter ("L-3" = "L3", "L3Harris" = "L3 HARRIS")
}

/** The model's incumbent as text entries: a list is one entry per item; a non-string item is an unreadable entry. */
function rawEntries(field: unknown): Array<string | null> {
  if (typeof field === 'string') return [field];
  if (Array.isArray(field)) return field.map((x) => (typeof x === 'string' ? x : null));
  return [];
}

interface Reading { holders: string[]; changed: boolean }

/**
 * What the briefing shows for the field, and whether that differs from what the model wrote (beyond the spelling
 * differences holderKey ignores). Each entry, or else each ";"-part of it, must be exactly one holder.
 */
function read(field: unknown, holders: readonly string[]): Reading {
  const byKey = new Map<string, string>();
  const bySemiKey = new Map<string, string>(); // holders whose own name has ";", keyed part by part
  const semiKey = (parts: readonly string[]) => parts.map(holderKey).join(';');
  for (const h of holders) {
    const k = holderKey(h);
    if (k && !byKey.has(k)) byKey.set(k, h);
    const sk = semiKey(h.split(';'));
    if (h.includes(';') && !bySemiKey.has(sk)) bySemiKey.set(sk, h);
  }
  const entries = rawEntries(field);
  const out: string[] = [];
  let changed = entries.length === 0;
  for (const entry of entries) {
    const text = entry?.trim() ?? '';
    if (!text || NOT_A_HOLDER.test(text)) { changed = true; continue; }
    // Split on ";", but a run of ";"-parts that spells, part by part, a holder whose own name has ";" is that holder;
    // the longest such run wins. Parts are never joined into any other holder's name.
    const segs = text.split(';');
    const parts: Array<string | undefined> = [];
    for (let i = 0; i < segs.length;) {
      let j = segs.length;
      let h: string | undefined;
      for (; j > i; j--) {
        const run = segs.slice(i, j);
        if (!run.every((x) => x.trim())) continue; // an empty part is never a name
        // Several parts are one holder only where that holder's own name has ";" at the same places.
        if ((h = run.length === 1 ? byKey.get(holderKey(run[0])) : bySemiKey.get(semiKey(run)))) break;
      }
      parts.push(h);
      i = h ? j : i + 1;
    }
    for (const h of parts) {
      if (!h) changed = true;
      else if (out.includes(h)) changed = true; // the same holder twice is shown once
      else out.push(h);
    }
  }
  return { holders: out, changed: changed || out.length === 0 };
}

/** The holders (as the data writes them) that the model's incumbent text names exactly. */
export function holdersNamedIn(field: unknown, holders: readonly string[]): string[] {
  return read(field, holders).holders;
}

/** One incumbent field: the holders it names, as the data writes them, or INCUMBENT_NOT_IDENTIFIED. */
export function groundIncumbent(field: unknown, holders: readonly string[]): string {
  const named = holdersNamedIn(field, holders);
  return named.length ? named.join('; ') : INCUMBENT_NOT_IDENTIFIED;
}

/**
 * Did the model write something the briefing does not show? False only for the not-identified text, or when every
 * entry / ";"-part is exactly one distinct holder (spelled any way holderKey treats as the same).
 */
export function incumbentNotShownAsWritten(field: unknown, holders: readonly string[]): boolean {
  if (typeof field === 'string' && field.trim() === INCUMBENT_NOT_IDENTIFIED) return false;
  return read(field, holders).changed;
}

/** Holder names usable for grounding: drop blanks, values that name nobody and second spellings of one holder. */
export function usableHolders(names: ReadonlyArray<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    if (typeof n !== 'string') continue;
    const t = n.trim();
    const k = holderKey(t);
    if (!t || NOT_A_HOLDER.test(t) || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/** Every opportunity's incumbent grounded in the briefing's holder list. */
export function groundBriefingIncumbents<T extends { incumbent: string }>(opps: readonly T[], holders: readonly string[]): T[] {
  return opps.map((o) => ({ ...o, incumbent: groundIncumbent(o.incumbent, holders) }));
}
