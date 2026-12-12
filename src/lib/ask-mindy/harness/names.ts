/**
 * The name check v2 lacked (Eric 2026-12-12): before an answer is final, every company, office, installation or
 * program name in it must appear in the turn's tool results. The v2 failure it targets: "Fort Worth District" was named
 * in an answer, but no tool result contained it.
 *
 * Deterministic and conservative:
 *  - a candidate is a run of capitalized words (allowing "of", "and", "the", "for" inside) that names an organisation:
 *    it contains an office / installation / program word (District, Command, Base, Fort …) or ends in a company
 *    suffix (Inc, LLC, Corporation …);
 *  - it passes when the evidence contains it, ignoring case, punctuation and spacing (SAM data is often upper case);
 *  - generic role phrases ("Small Business Office", "Contracting Office") are not names and are skipped.
 * A name that fails goes through the existing claim-fix rewrite: the model removes it or replaces it from the results.
 */

const ORG_WORDS = [
  'District', 'Command', 'Center', 'Centre', 'Office', 'Base', 'Camp', 'Station', 'Depot', 'Arsenal', 'Yard', 'Shipyard',
  'Wing', 'Squadron', 'Directorate', 'Division', 'Agency', 'Program', 'Programme', 'Laboratory', 'Laboratories', 'Lab',
  'Corps', 'Activity', 'Region', 'Garrison', 'Installation', 'Hospital', 'Institute', 'Bureau', 'Service',
];
const COMPANY_SUFFIX = ['Inc', 'LLC', 'L.L.C', 'Corp', 'Corporation', 'Company', 'Co', 'Ltd', 'LLP', 'LP', 'PLLC', 'Technologies', 'Solutions', 'Services', 'Systems', 'Associates', 'Partners', 'Enterprises', 'Industries', 'Holdings', 'Consulting', 'Group'];
const FIRST_WORDS = ['Fort', 'Camp', 'Joint Base', 'Naval', 'Marine Corps'];

/** Role phrases that describe a kind of office, not a named one. */
const GENERIC = new Set([
  'small business office', 'contracting office', 'program office', 'the program office', 'buying office', 'field office',
  'office of small business programs', 'office of small and disadvantaged business utilization', 'small business administration',
  'department of defense', 'general services administration', 'office of management and budget', 'government accountability office',
]);

const CAP = "[A-Z][A-Za-z0-9&'’.-]*";
const LINK = '(?:of|and|the|for|de|&)';
const SPAN = new RegExp(`\\b${CAP}(?:[ \\t]+(?:${LINK}[ \\t]+)*${CAP})*`, 'g');

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();

function isOrgName(span: string): boolean {
  const words = span.split(/\s+/);
  if (words.length < 2) return false;
  const last = words[words.length - 1].replace(/[.,]$/, '');
  if (COMPANY_SUFFIX.includes(last)) return true;
  if (FIRST_WORDS.some((f) => span.startsWith(`${f} `))) return true;
  return words.some((w) => ORG_WORDS.includes(w.replace(/[.,]$/, '')));
}

/** Candidate organisation names in an answer (deduplicated, leading "The" dropped). */
export function namesIn(answer: string): string[] {
  const out = new Set<string>();
  for (const m of answer.matchAll(SPAN)) {
    const span = m[0].replace(/^The\s+/, '').replace(/[.,]+$/, '').trim();
    if (!isOrgName(span)) continue;
    if (GENERIC.has(norm(span))) continue;
    out.add(span);
  }
  return [...out];
}

/** Names the answer states that no tool result (or attached file) contains. */
export function nameViolations(answer: string, evidence: string): string[] {
  const ev = norm(evidence);
  return namesIn(answer).filter((n) => !ev.includes(norm(n))).map((n) => `name not in the tool results: ${n}`);
}
