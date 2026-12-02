/**
 * Is a buyer-history award the requested kind of work, or another purchase by
 * the same office?
 *
 * Buyer history is retrieved by awarding-office code and, when supplied, the
 * requirement's NAICS/PSC. A code match says how the office CLASSIFIED the
 * purchase; it does not show what was bought. The award description does. So
 * every award states its basis plainly:
 *
 *   description — the description names the requirement ("GROUNDS MAINTENANCE")
 *   code        — matched on NAICS/PSC only; the description does not mention it
 *   none        — neither: another purchase by this office
 *
 * Never inferred beyond the words actually present.
 */

export type RelevanceBasis = 'description' | 'code' | 'none';

export interface AwardRelevance {
  basis: RelevanceBasis;
  /** Requirement words found in the description. */
  matchedTerms: string[];
  /** One sentence for the screen and the report. */
  label: string;
}

/** Words that describe almost any federal purchase — they never establish relevance. */
const GENERIC = new Set([
  'and', 'the', 'for', 'with', 'from', 'into', 'services', 'service', 'support', 'maintenance',
  'general', 'management', 'operations', 'operation', 'work', 'works', 'various', 'misc',
  'miscellaneous', 'other', 'program', 'project', 'contract', 'requirement', 'requirements',
  'type', 'base', 'installation', 'facility', 'facilities',
]);

/** Distinctive requirement words: 4+ letters, or an upper-case acronym of 2–3 (e.g. "IT"). */
export function requirementTerms(requirement: string): string[] {
  const terms: string[] = [];
  for (const raw of requirement.split(/[^A-Za-z0-9-]+/)) {
    if (!raw) continue;
    const word = raw.replace(/-+$/, '');
    const acronym = /^[A-Z]{2,3}$/.test(word);
    if (!acronym && word.length < 4) continue;
    if (GENERIC.has(word.toLowerCase())) continue;
    const term = acronym ? word : word.toLowerCase();
    if (!terms.includes(term)) terms.push(term);
  }
  return terms;
}

function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('s') && w.length > 4) return w.slice(0, -1);
  return w;
}

function mentions(description: string, term: string): boolean {
  if (/^[A-Z]{2,3}$/.test(term)) return new RegExp(`\\b${term}\\b`).test(description);
  const base = stem(term).replace(/[^a-z0-9-]/g, '');
  return new RegExp(`\\b${base}`, 'i').test(description);
}

export function awardRelevance(args: {
  description: string | null | undefined;
  awardNaics?: string | null;
  awardPsc?: string | null;
  requirement: string;
  requiredNaics?: string | null;
  requiredPsc?: string | null;
}): AwardRelevance {
  const description = (args.description ?? '').trim();
  const terms = requirementTerms(args.requirement);
  const matchedTerms = description ? terms.filter((t) => mentions(description, t)) : [];
  const codeParts: string[] = [];
  if (args.requiredNaics && args.awardNaics && args.awardNaics === args.requiredNaics) {
    codeParts.push(`NAICS ${args.requiredNaics}`);
  }
  if (args.requiredPsc && args.awardPsc && args.awardPsc.toUpperCase() === args.requiredPsc.toUpperCase()) {
    codeParts.push(`PSC ${args.requiredPsc.toUpperCase()}`);
  }
  const codes = codeParts.join(' and ');

  if (matchedTerms.length) {
    const quoted = matchedTerms.map((t) => `“${t}”`).join(', ');
    return {
      basis: 'description',
      matchedTerms,
      label: `Relevant: the award description mentions ${quoted}${codes ? `; coded ${codes}` : ''}.`,
    };
  }
  if (codes) {
    return {
      basis: 'code',
      matchedTerms,
      label: description
        ? `Coded ${codes}, but the award description does not mention the requirement — check that it is the same kind of work.`
        : `Coded ${codes}; the source gave no description to confirm the work.`,
    };
  }
  return {
    basis: 'none',
    matchedTerms,
    label: 'Another purchase by this office: neither the description nor the codes match the requirement.',
  };
}

/** How a set of buyer-history awards relate to the requirement, counted by basis (2026-11-30, #2813 review). */
export interface RelevanceCounts {
  total: number;
  /** The description names the requirement. */
  description: number;
  /** Matched on NAICS/PSC; the description exists but does not mention the requirement. */
  codeWithDescription: number;
  /** Matched on NAICS/PSC; the source gave no description, so the work cannot be confirmed either way. */
  codeNoDescription: number;
  /** Neither the description nor the codes match; the source gave a description. */
  noneWithDescription: number;
  /** No code match and no description: nothing shows what was bought. */
  noneNoDescription: number;
}

/** Counts by basis. null when any row was not assessed (unknown is never counted as a negative). */
export function countRelevance(rows: Array<{ basis: RelevanceBasis | null | undefined; hasDescription: boolean }>): RelevanceCounts | null {
  if (!rows.length || rows.some((r) => !r.basis)) return null;
  const c: RelevanceCounts = { total: rows.length, description: 0, codeWithDescription: 0, codeNoDescription: 0, noneWithDescription: 0, noneNoDescription: 0 };
  for (const r of rows) {
    if (r.basis === 'description') c.description++;
    else if (r.basis === 'code') { if (r.hasDescription) c.codeWithDescription++; else c.codeNoDescription++; }
    else if (r.hasDescription) c.noneWithDescription++;
    else c.noneNoDescription++;
  }
  return c;
}

/**
 * One or two plain sentences on what the awards show. Says "this office" only when the office code was queried, and
 * "the same code" only about rows that matched on a code. Never states what a missing description says.
 */
export function relevanceSummary(c: RelevanceCounts, opts: { officeQueried: boolean }): string {
  const who = opts.officeQueried ? 'this office' : 'this buyer';
  const described = c.description + c.codeWithDescription + c.noneWithDescription; // rows whose source gave a description
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts: string[] = [];
  if (described === 0) {
    parts.push(`The source gave no award descriptions for these ${n(c.total, 'award', 'awards')}, so none can be confirmed as this work.`);
  } else {
    parts.push(`${c.description} of the ${described} award descriptions ${described === 1 ? 'names' : 'name'} the requirement.`);
  }
  const rest: string[] = [];
  if (c.codeWithDescription) rest.push(`${n(c.codeWithDescription, 'matches', 'match')} on code only`);
  if (c.codeNoDescription && described > 0) rest.push(`${n(c.codeNoDescription, 'matches', 'match')} on code with no description to confirm the work`);
  if (c.noneWithDescription) rest.push(`${n(c.noneWithDescription, 'matches', 'match')} neither the description nor the codes`);
  if (c.noneNoDescription && described > 0) rest.push(`${n(c.noneNoDescription, 'has', 'have')} no matching code and no description`);
  if (rest.length) parts.push(`Of the rest, ${rest.join('; ')}.`);
  if (c.description === 0) {
    const codeRows = c.codeWithDescription + c.codeNoDescription;
    parts.push(codeRows
      ? `They show what ${who} buys under the same code, not prior purchases of this work.`
      : `They show other purchases by ${who}, not prior purchases of this work.`);
  }
  return parts.join(' ');
}
