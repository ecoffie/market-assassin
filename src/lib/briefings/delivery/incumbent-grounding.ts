/**
 * The incumbent a daily briefing shows is either a holder named in the rows the model was given, written as the data
 * writes it, or INCUMBENT_NOT_IDENTIFIED. Nothing else reaches the customer.
 *
 * Why (2026-12-25 length run of the daily briefing on gpt-6-luna): on R&D / BAA / grant rows the model wrote
 * "research grant opportunity" and "R&D BAA" into the incumbent field. Two Gemini 4 Neon reviews then showed that every
 * form of guessing names the wrong company sooner or later: matching against the whole prompt let descriptions through;
 * matching shortened names ("Quillon Federal") picked unlisted companies with the same first words ("Quillon Federal
 * Partners"); initials picked a holder for an agency ("CMS", "ACL") or a word ("its"). So a holder is named only by its
 * whole name (holderKey):
 *   - only the structured holder list counts (briefingHolders: the recompete incumbents, award recipients and
 *     contractors the prompt shows), never free prompt text;
 *   - the field is split only on ";" (the separator the briefing itself writes); each part must be one or more whole
 *     holder names, joined by "and" / "&" / ",". Case, punctuation, "&" vs "and", a leading "The" and legal words
 *     (Inc, LLC, Corp, Company, P.C., L.L.P., ...) are ignored on both sides. A part with any other word names nobody;
 *   - the briefing shows each holder found as the data writes it, so a part that is not wholly holder names never
 *     reaches the customer;
 *   - nothing found, "None", "Unknown", "No incumbent", "Greenfield", "SAIC", "Quillon Federal", empty:
 *     INCUMBENT_NOT_IDENTIFIED. A model's claim that there is no holder is never shown (unknown is never zero), and a
 *     shortened name is never expanded, because that guess has named the wrong company.
 * The prompt asks the model to copy the holder exactly as the data writes it, so a correct answer matches.
 * Pure.
 */

export const INCUMBENT_NOT_IDENTIFIED = 'Not identified in the data';

const LEGAL = new Set([
  'inc', 'incorporated', 'llc', 'corp', 'corporation', 'company', 'co', 'ltd', 'limited', 'liability', 'llp', 'lp', 'pllc',
  'pc', 'pa', 'plc',
]);
/** A whole value that names nobody. Whole value only: "Greenfield Environmental Services LLC" is a company. */
const NOT_A_HOLDER = /^(none|n\/?a|unknown|tbd|not (specified|identified|listed|available|known)|no (current )?incumbent( identified| listed| found)?|greenfield|new requirement|various|multiple( awardees| vendors| contractors)?|several)\.?$/i;

/** Canonical words of a name: lower case, dots dropped (S.A.I.C. = saic, L.L.P. = llp), "&" = "and", legal words and "the" dropped. */
function words(s: string): string[] {
  return s.toLowerCase().replace(/\./g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .filter((w) => w && !LEGAL.has(w) && w !== 'the');
}

/**
 * A holder's identity: its canonical words, without a leading or trailing "and", joined with no space, so word breaks
 * do not matter ("L-3" = "L3", "L3Harris" = "L3 HARRIS", "Kearney & Company, P.C." = "Kearney & Co." = "kearney").
 */
export function holderKey(name: string): string {
  const w = words(name);
  while (w[0] === 'and') w.shift();
  while (w[w.length - 1] === 'and') w.pop();
  return w.join('');
}

/** The holders one ";"-part of the field names, when the part is wholly holder names joined by "and"; else none. */
function holdersOfPart(part: string, byKey: ReadonlyMap<string, string>): string[] {
  const t = words(part);
  while (t[t.length - 1] === 'and') t.pop();
  if (!t.length) return [];
  // from[i] = the holders covering t[0..i), or null when t[0..i) cannot be covered.
  const from: Array<string[] | null> = [[], ...t.map(() => null)];
  for (let i = 0; i < t.length; i++) {
    const done = from[i];
    if (!done) continue;
    let start = i;
    while (i > 0 && t[start] === 'and') start++; // "and" joins two holders
    for (let j = start + 1; j <= t.length; j++) {
      // Edge "and"s are dropped as in holderKey: "Kearney & Company, P.C., and Quillon" leaves "kearney and and quillon".
      const run = t.slice(start, j);
      while (run[run.length - 1] === 'and') run.pop();
      const h = run.length ? byKey.get(run.join('')) : undefined;
      if (h && !from[j]) from[j] = [...done, h];
    }
  }
  return from[t.length] ?? [];
}

/** The model's incumbent as one string: a list is read as holders joined by ";". */
function asText(field: unknown): string {
  if (typeof field === 'string') return field;
  if (Array.isArray(field)) return field.filter((x): x is string => typeof x === 'string').join('; ');
  return '';
}

/** Per ";"-part of the field: the holders it names wholly, as the data writes them (empty when it names none). */
function partsNamed(field: unknown, holders: readonly string[]): string[][] {
  const text = asText(field).trim();
  if (!text || NOT_A_HOLDER.test(text)) return [];
  const byKey = new Map<string, string>();
  for (const h of holders) { const k = holderKey(h); if (k && !byKey.has(k)) byKey.set(k, h); }
  return text.split(';').map((p) => p.trim()).filter(Boolean).map((p) => holdersOfPart(p, byKey));
}

/** The holders (as the data writes them) that the model's incumbent text names by their whole names. */
export function holdersNamedIn(field: unknown, holders: readonly string[]): string[] {
  return [...new Set(partsNamed(field, holders).flat())];
}

/** One incumbent field: the holders it names, as the data writes them, or INCUMBENT_NOT_IDENTIFIED. */
export function groundIncumbent(field: unknown, holders: readonly string[]): string {
  const named = holdersNamedIn(field, holders);
  return named.length ? named.join('; ') : INCUMBENT_NOT_IDENTIFIED;
}

/**
 * Did the model write something the briefing does not show? True unless the field is the not-identified text or
 * every ";"-part is wholly holder names (spelled any way holderKey treats as the same). "None", a description, a
 * shortened name and a holder next to an unlisted company all count, because the briefing replaces or drops them.
 */
export function incumbentNotShownAsWritten(field: unknown, holders: readonly string[]): boolean {
  const text = asText(field).trim();
  if (text === INCUMBENT_NOT_IDENTIFIED) return false;
  const parts = partsNamed(field, holders);
  return !parts.length || parts.some((p) => !p.length);
}

/** Holder names usable for grounding: drop blanks, values that name nobody ("Unknown") and second spellings of one holder. */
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
