/**
 * The name check v2 lacked (Eric 2026-12-12): before an answer is final, every company, office, installation or
 * program name in it must appear in the turn's tool results (or what the customer gave: their question, their profile,
 * attached files). The v2 failure it targets: "Fort Worth District" was named, but no tool result contained it.
 *
 * Deterministic and conservative:
 *  - a candidate is a run of capitalized words (allowing "of", "and", "the", "for" inside) that names an organisation:
 *    it contains an office / installation / program word (District, Command, Base, Fort …) or ends in a company suffix
 *    (Inc, LLC, Corporation …), with or without a comma before the suffix ("Ridgeline, LLC");
 *  - possessives are stripped ("Fort Hood's" -> "Fort Hood"), and sentence-starter words and prepositions in front of a
 *    name are dropped ("Contact Tulsa District", "In the Tulsa District" -> "Tulsa District");
 *  - it passes when the grounding text contains it, ignoring case, punctuation and spacing (SAM data is upper case);
 *  - generic role phrases ("Small Business Office") and markdown headings are not names.
 * A name that fails goes through the existing claim-fix rewrite: the model removes it or replaces it from the results.
 */

const ORG_WORDS = [
  'District', 'Command', 'Center', 'Centre', 'Office', 'Base', 'Camp', 'Station', 'Depot', 'Arsenal', 'Yard', 'Shipyard',
  'Wing', 'Squadron', 'Directorate', 'Division', 'Agency', 'Program', 'Programme', 'Laboratory', 'Laboratories', 'Lab',
  'Corps', 'Activity', 'Region', 'Garrison', 'Installation', 'Hospital', 'Institute', 'Bureau', 'Service',
];
const LEGAL_SUFFIX = ['Inc', 'LLC', 'L.L.C', 'Corp', 'Corporation', 'Company', 'Co', 'Ltd', 'LLP', 'LP', 'PLLC'];
const COMPANY_SUFFIX = [...LEGAL_SUFFIX, 'Technologies', 'Solutions', 'Services', 'Systems', 'Associates', 'Partners', 'Enterprises', 'Industries', 'Holdings', 'Consulting', 'Group'];
const FIRST_WORDS = ['Fort', 'Camp', 'Joint Base', 'Naval', 'Marine Corps'];

/** Words that start a sentence or a phrase in front of a name, never part of it (Codex review of #3355). */
const STARTERS = new Set([
  'contact', 'call', 'email', 'ask', 'reach', 'talk', 'visit', 'team', 'target', 'see', 'meet', 'pitch', 'approach',
  'try', 'watch', 'monitor', 'track', 'start', 'partner', 'work', 'in', 'at', 'on', 'for', 'from', 'with', 'to', 'by',
  'the', 'a', 'an', 'our', 'your', 'their', 'its', 'both', 'each', 'also', 'then', 'next', 'first', 'and', 'of', 'or',
  'if', 'when', 'while', 'where', 'because', 'since', 'after', 'before', 'although', 'unless', 'until', 'as', 'once',
]);

/** Role phrases that describe a kind of office, not a named one. */
const GENERIC = new Set([
  'small business office', 'contracting office', 'program office', 'buying office', 'field office',
  'office of small business programs', 'office of small and disadvantaged business utilization', 'small business administration',
  'department of defense', 'general services administration', 'office of management and budget', 'government accountability office',
]);

// A word: no '.' inside, so a span never runs across a sentence boundary ("Texas. Fort Invented"; Gemini review of
// #3355). A dotted initialism ("U.S.") is its own token, and a legal suffix keeps its period (SUFFIX_AFTER_COMMA).
const CAP = "(?:(?:[A-Z]\\.){2,}|[A-Z][A-Za-z0-9&'’-]*)";
const LINK = '(?:of|and|the|for|de|&)';
const SUFFIX_AFTER_COMMA = `(?:,[ \\t]*(?:${LEGAL_SUFFIX.map((s) => s.replace(/\./g, '\\.')).join('|')})\\.?(?![A-Za-z]))?`;
const SPAN = new RegExp(`\\b${CAP}(?:[ \\t]+(?:${LINK}[ \\t]+)*${CAP})*${SUFFIX_AFTER_COMMA}`, 'g');

const stripPossessive = (w: string) => w.replace(/['’]s$/i, '');
const bare = (w: string) => stripPossessive(w.replace(/[.,]+$/, ''));
const norm = (s: string) => s.toLowerCase().replace(/['’]s\b/g, '').replace(/[’']/g, "'").replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();

function isOrgName(span: string): boolean {
  const words = span.split(/\s+/).map(bare);
  if (words.length < 2) return false;
  if (COMPANY_SUFFIX.includes(words[words.length - 1])) return true;
  if (FIRST_WORDS.some((f) => span.startsWith(`${f} `))) return true;
  return words.some((w) => ORG_WORDS.includes(w));
}

/** Drop sentence-starter words in front of a name; strip a trailing possessive and punctuation. */
function clean(span: string): string {
  const words = span.split(/\s+/);
  while (words.length > 1 && STARTERS.has(bare(words[0]).toLowerCase())) words.shift();
  const out = words.join(' ').replace(/[.,]+$/, '');
  return stripPossessive(out);
}

/** Candidate organisation names in an answer (deduplicated). Markdown heading lines are skipped. */
export function namesIn(answer: string): string[] {
  const out = new Set<string>();
  for (const line of answer.split('\n')) {
    if (/^\s*#/.test(line)) continue;
    for (const m of line.matchAll(SPAN)) {
      const span = clean(m[0]);
      if (!isOrgName(span)) continue;
      if (GENERIC.has(norm(span))) continue;
      out.add(span);
    }
  }
  return [...out];
}

/** Names the answer states that the grounding text (tool results, attachments, the customer's own words) lacks. */
export function nameViolations(answer: string, grounding: string): string[] {
  const g = norm(grounding);
  return namesIn(answer).filter((n) => !g.includes(norm(n))).map((n) => `name not in the tool results: ${n}`);
}
