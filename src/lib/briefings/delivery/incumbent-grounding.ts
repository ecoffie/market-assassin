/**
 * The incumbent a daily briefing shows is either a holder named in the rows the model was given, written as the data
 * writes it, or INCUMBENT_NOT_IDENTIFIED. Nothing else reaches the customer.
 *
 * Why (2026-12-25 length run of the daily briefing on gpt-6-luna): on R&D / BAA / grant rows the model wrote
 * "research grant opportunity" and "R&D BAA" into the incumbent field. A Gemini 4 Neon review of the first version
 * showed that matching against the whole prompt let descriptions through (the prompt itself says "R&D opportunity",
 * "DARPA BAA"), that "None" / "No incumbent" from the model claimed an absence nobody established, and that splitting
 * the field on "and" / "," / "/" broke real names. So:
 *   - only the structured holder list counts (briefingHolders: the recompete incumbents, award recipients and
 *     contractors the prompt shows), never free prompt text;
 *   - the model's text is searched for each holder, never split into names; a holder is found when a run of the
 *     field's words equals the holder's name, or its first two or more words, ignoring case, punctuation, "&" and
 *     hyphen spacing ("AT & T" = "AT&T", "L3Harris" = "L3 HARRIS") and legal words on both sides (Inc, Incorporated,
 *     LLC, Corp, Corporation, Company, Ltd, Limited, Liability, LLP, LP, PLLC);
 *   - the briefing shows each found holder as the data writes it, so text around a name ("(research grant
 *     opportunity)", a second invented company) never reaches the customer;
 *   - nothing found, "None", "Unknown", "No incumbent", "Greenfield", empty: INCUMBENT_NOT_IDENTIFIED. The model's
 *     claim that there is no holder is never shown, because nothing in the row proves it (unknown is never zero).
 *   - initials ("SAIC" for SCIENCE APPLICATIONS INTERNATIONAL CORPORATION) name a holder only when the whole field is
 *     that one 3-6 letter token, it is not an acquisition or agency term ("BAA", "SBIR", "NIH"), and exactly one
 *     holder in the list has those initials (with or without its legal and link words). Otherwise a wrong match would
 *     name the wrong holder, so it reads "Not identified in the data".
 * Pure.
 */

export const INCUMBENT_NOT_IDENTIFIED = 'Not identified in the data';

const LEGAL = new Set(['inc', 'incorporated', 'llc', 'corp', 'corporation', 'company', 'co', 'ltd', 'limited', 'liability', 'llp', 'lp', 'pllc']);
const NOT_A_HOLDER = /^(none|n\/?a|unknown|tbd|not (specified|identified|listed|available|known)|no (current )?incumbent|greenfield|new requirement|various|multiple|several)\b/i;

/** Lower-case word tokens with legal words and a leading "the" removed; "l.l.c." -> llc; "&" and hyphens split tokens. */
export function holderTokens(s: string): string[] {
  const t = s.toLowerCase().replace(/\bl\.\s*l\.\s*c\b\.?/g, ' llc ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w && !LEGAL.has(w));
  return t[0] === 'the' ? t.slice(1) : t;
}

/** Does a run of the field's tokens spell the holder's name, or its first two or more tokens (separators ignored)? */
function fieldNames(field: string[], holder: string[]): boolean {
  if (!holder.length) return false;
  const targets = new Set<string>();
  for (let k = Math.min(2, holder.length); k <= holder.length; k++) targets.add(holder.slice(0, k).join(''));
  const longest = holder.join('').length;
  for (let i = 0; i < field.length; i++) {
    let run = '';
    for (let j = i; j < field.length && run.length < longest; j++) {
      run += field[j]; // a run always ends on a token boundary
      if (targets.has(run)) return true;
    }
  }
  return false;
}

/** Acquisition and agency terms a field can hold that are never a holder's initials. */
const NOT_INITIALS = new Set([
  'baa', 'rfp', 'rfi', 'rfq', 'sow', 'pws', 'idiq', 'bpa', 'gwac', 'mac', 'sbir', 'sttr', 'ota', 'cso', 'sam', 'naics', 'psc',
  'dod', 'doe', 'dhs', 'doj', 'dol', 'dot', 'doi', 'hhs', 'nih', 'nsf', 'gsa', 'nasa', 'darpa', 'disa', 'dla', 'usda', 'epa',
  'faa', 'fema', 'usace', 'navy', 'usaf', 'army', 'socom', 'tbd', 'na', 'none', 'nci', 'cdc', 'fda', 'vha', 'nps', 'blm',
]);

/** Initials a holder is written as: all its words, and without link words; legal words kept and dropped. */
export function holderInitials(name: string): string[] {
  const all = name.toLowerCase().replace(/\bl\.\s*l\.\s*c\b\.?/g, ' llc ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const body = all[0] === 'the' ? all.slice(1) : all;
  const link = new Set(['and', 'of', 'the', 'for']);
  const variants = [body, body.filter((w) => !LEGAL.has(w)), body.filter((w) => !link.has(w)), body.filter((w) => !LEGAL.has(w) && !link.has(w))];
  return [...new Set(variants.map((v) => v.map((w) => w[0]).join('')).filter((s) => s.length >= 3 && s.length <= 6))];
}

/** The holders (as the data writes them) that the model's incumbent text names. */
export function holdersNamedIn(field: unknown, holders: readonly string[]): string[] {
  if (typeof field !== 'string' || !field.trim()) return [];
  const f = holderTokens(field);
  const out: string[] = [];
  for (const h of holders) if (!out.includes(h) && fieldNames(f, holderTokens(h))) out.push(h);
  if (out.length || f.length !== 1 || !/^[a-z]{3,6}$/.test(f[0]) || NOT_INITIALS.has(f[0])) return out;
  const byInitials = holders.filter((h) => holderInitials(h).includes(f[0]));
  return byInitials.length === 1 ? byInitials : [];
}

/** One incumbent field: the holders it names, as the data writes them, or INCUMBENT_NOT_IDENTIFIED. */
export function groundIncumbent(field: unknown, holders: readonly string[]): string {
  const named = holdersNamedIn(field, holders);
  return named.length ? named.join('; ') : INCUMBENT_NOT_IDENTIFIED;
}

/** Holder names usable for grounding: drop blanks and values that name nobody ("Unknown"). */
export function usableHolders(names: ReadonlyArray<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const n of names) {
    if (typeof n !== 'string') continue;
    const t = n.trim();
    if (t && !NOT_A_HOLDER.test(t) && holderTokens(t).length && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Every opportunity's incumbent grounded in the briefing's holder list. */
export function groundBriefingIncumbents<T extends { incumbent: string }>(opps: readonly T[], holders: readonly string[]): T[] {
  return opps.map((o) => ({ ...o, incumbent: groundIncumbent(o.incumbent, holders) }));
}
