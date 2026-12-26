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
 *   - each ";"-part of the field must be ONE holder's name (holderKey); a holder whose own name has ";" (none in the repo's
 *     data) is named only by an entry that is that whole name, and shown only on its own. Only these differences are ignored: case, accents, punctuation and spacing
 *     (L-3 = L3, AT & T = AT&T), "&" = "and", "Joint Venture" = "JV", the article "The", and a legal form at the END of
 *     the name (Inc, LLC, Corp, Company, Co, Ltd, Limited Liability Partnership, PLLC, P.C., Professional Corporation,
 *     ...). Other words count, even legal-sounding ones ("Coast Professional", "& Co."), and so does text in parentheses;
 *   - placeholders (the model's "None", "Greenfield"; USASpending's "MULTIPLE RECIPIENTS", "PRIVATE INDIVIDUAL", ...,
 *     isMaskedRecipient) are never holders, alone or in a ";"-part;
 *   - a part that is not exactly one holder names nobody; nothing is split on "and" or ",", so two names are never
 *     glued together or split apart;
 *   - the briefing shows each holder found as the data writes it;
 *   - nothing found, "None", "Unknown", "Greenfield", "SAIC", "Quillon Federal", empty: INCUMBENT_NOT_IDENTIFIED. A
 *     model's claim that there is no holder is never shown (unknown is never zero), and a shortened name is never
 *     expanded.
 * The prompt asks the model to copy each holder exactly and to separate several with ";".
 * Pure (no I/O).
 */

import { isMaskedRecipient } from '@/lib/usaspending/record-checks';

export const INCUMBENT_NOT_IDENTIFIED = 'Not identified in the data';

/**
 * Legal forms, dropped only from the END of a name, each as a whole (so "Professional" or "Partnership" on its own is
 * part of the name: COAST PROFESSIONAL INC. is not "Coast"). Longest first.
 */
const LEGAL_FORMS: Array<[string[], string]> = ([
  ['professional limited liability company', 'pllc'], ['limited liability company', 'llc'], ['limited liability partnership', 'llp'],
  ['professional corporation', 'pc'], ['limited partnership', 'lp'],
  ['inc', 'inc'], ['incorporated', 'inc'], ['llc', 'llc'], ['corp', 'corp'], ['corporation', 'corp'], ['company', 'co'], ['co', 'co'],
  ['ltd', 'ltd'], ['limited', 'ltd'], ['llp', 'llp'], ['lp', 'lp'], ['pllc', 'pllc'], ['pc', 'pc'], ['plc', 'plc'],
] as Array<[string, string]>).map(([f, c]) => [f.split(' '), c]);

/** A whole value that names nobody, from the model or in the data (USASpending / FPDS placeholder recipients). */
const NOT_A_HOLDER = new RegExp(
  '^(none|n/?a|not applicable|unknown|unidentified|tbd|to be determined|not (specified|identified|listed|available|known)|' +
  'no (current )?incumbents?( identified| listed| found)?|greenfield|new requirement|various( awardees| vendors)?|' +
  'multiple( recipients| awardees| vendors| contractors| incumbents| awards?)?|several|see (list|attached|attachment|below)|' +
  'miscellaneous foreign awardees|foreign awardees \\(undisclosed\\)|redacted due to pii)\\.?$', 'i',
);

/** Text that names nobody: a placeholder the model writes, or one USASpending reports in place of a recipient. */
function namesNobody(text: string): boolean {
  return NOT_A_HOLDER.test(text.trim()) || isMaskedRecipient(text);
}

interface ParsedName { base: string; form: string }

/**
 * A name as the base (its identity) and its legal form. Parentheses stay (so "(CO)" after a name is not the legal word
 * "Co."); only legal forms at the end and the article "The" (leading, or trailing as FPDS writes "BOEING COMPANY, THE")
 * leave the base. "& Co." / "& Company" is part of the name (MERCK & CO. INC.), never a legal form.
 */
function parseName(name: string): ParsedName {
  const t = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\bjoint\s+venture\b/g, ' jv ')
    .replace(/&/g, ' and ')
    .replace(/[()]/g, ' $& ')
    .replace(/\./g, '') // "L.L.C." = "LLC", "P.C." = "PC"
    .replace(/[^a-z0-9()]+/g, ' ')
    .trim().split(' ').filter(Boolean)
    .map((w, i, all) => (w === 'company' && all[i - 1] === 'and' ? 'co' : w)); // "& Company" = "& Co."
  if (t[0] === 'the' && t.length > 1) t.shift();
  if (t[t.length - 1] === 'the' && t.length > 1) t.pop();
  const forms: string[] = [];
  for (let f = endingForm(t); f; f = endingForm(t)) { t.splice(t.length - f[0].length); forms.unshift(f[1]); }
  return { base: t.join(''), form: forms.join(' ') }; // no spaces, so word breaks do not matter ("L-3" = "L3")
}

/** A holder's identity: two names are the same company only when their keys are equal. */
export function holderKey(name: string): string {
  return parseName(name).base;
}

/** The legal form that ends the name and may be dropped: never the whole name, never right after "and". */
function endingForm(t: readonly string[]): [string[], string] | undefined {
  return LEGAL_FORMS.find(([f]) => t.length > f.length && f.every((w, i) => t[t.length - f.length + i] === w)
    && t[t.length - f.length - 1] !== 'and');
}

/** One legal entity: the same company in the same legal form (Inc = Incorporated, Corp = Corporation, ...). */
function entityKey(name: string): string {
  const p = parseName(name);
  return `${p.base}|${p.form}`;
}

/**
 * The holder a ";"-part names. When the listed holders hold one company in several legal forms (GUIDEHOUSE INC. and
 * GUIDEHOUSE LLP), the part must give the form, or it names nobody.
 */
function holderFor(part: string, byBase: Map<string, Map<string, string>>): string | undefined {
  const forms = byBase.get(holderKey(part));
  if (!forms) return undefined;
  if (forms.size === 1) return [...forms.values()][0];
  return forms.get(entityKey(part));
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
  const byBase = new Map<string, Map<string, string>>(); // company -> legal entity -> holder as the data writes it
  const whole = new Map<string, string>(); // holders whose own name has ";", by the key of the whole name
  for (const h of holders) {
    const k = holderKey(h);
    if (!k || namesNobody(h)) continue;
    if (h.includes(';')) { if (!whole.has(semiKey(h))) whole.set(semiKey(h), h); continue; }
    const forms = byBase.get(k) ?? new Map<string, string>();
    if (!forms.has(entityKey(h))) forms.set(entityKey(h), h);
    byBase.set(k, forms);
  }
  const entries = rawEntries(field);
  if (entries.length && entries.every((e) => e?.trim() === INCUMBENT_NOT_IDENTIFIED)) return { holders: [], changed: false };
  const out: string[] = [];
  let changed = entries.length === 0;
  for (const entry of entries) {
    const text = entry?.trim() ?? '';
    // ";" separates holders. A holder whose own name has ";" is named only by an entry that is that whole name.
    const alone = text.includes(';') ? whole.get(semiKey(text)) : undefined;
    const parts = alone ? [alone] : text.split(';').map((p) => (p.trim() && !namesNobody(p) ? holderFor(p, byBase) : undefined));
    for (const h of parts) {
      if (!h) changed = true; // a part that is not exactly one holder, a placeholder, or empty
      else if (out.includes(h)) changed = true; // the same holder twice is shown once
      else out.push(h);
    }
  }
  // The briefing joins several holders with ";", so a holder whose own name has ";" can be shown only on its own.
  if (out.length > 1 && out.some((h) => h.includes(';'))) return { holders: out.filter((h) => !h.includes(';')), changed: true };
  return { holders: out, changed: changed || out.length === 0 };
}

/** The key of a name with ";" kept where it is: each ";"-part as written, legal forms dropped only at the very end. */
function semiKey(name: string): string {
  const parts = name.split(';').map((p) => p.trim());
  const last = parts.length - 1;
  return parts.map((p, i) => (i === last ? holderKey(p) : holderKey(`${p} x`).replace(/x$/, ''))).join(';');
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
  return read(field, holders).changed;
}

/** Holder names usable for grounding: drop blanks, values that name nobody and second spellings of one legal entity. */
export function usableHolders(names: ReadonlyArray<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    if (typeof n !== 'string') continue;
    const t = n.trim();
    const k = entityKey(t);
    if (!t || namesNobody(t) || !holderKey(t) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/** Every opportunity's incumbent grounded in the briefing's holder list. */
export function groundBriefingIncumbents<T extends { incumbent: string }>(opps: readonly T[], holders: readonly string[]): T[] {
  return opps.map((o) => ({ ...o, incumbent: groundIncumbent(o.incumbent, holders) }));
}
