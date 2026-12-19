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

import { evidenceFields, groundedOrderFree, lowerPlaceOfficeNames } from './grounding';

const ORG_WORDS = [
  'District', 'Command', 'Center', 'Centre', 'Office', 'Base', 'Camp', 'Station', 'Depot', 'Arsenal', 'Yard', 'Shipyard',
  'Wing', 'Squadron', 'Directorate', 'Division', 'Agency', 'Program', 'Programme', 'Laboratory', 'Laboratories', 'Lab',
  'Corps', 'Activity', 'Region', 'Garrison', 'Installation', 'Hospital', 'Institute', 'Bureau', 'Service',
];
const LEGAL_SUFFIX = ['Inc', 'LLC', 'L.L.C', 'Corp', 'Corporation', 'Company', 'Co', 'Ltd', 'LLP', 'LP', 'PLLC'];
export const COMPANY_SUFFIX = [...LEGAL_SUFFIX, 'Technologies', 'Solutions', 'Services', 'Systems', 'Associates', 'Partners', 'Enterprises', 'Industries', 'Holdings', 'Consulting', 'Group'];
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
  // A military service is an agency, not a name Mindy could invent ("It is a Navy and Marine Corps buy"; re-run 3, B3).
  'marine corps', 'navy and marine corps', 'us marine corps', 'army corps of engineers', 'us army corps of engineers',
]);

// A word: no '.' inside, so a span never runs across a sentence boundary ("Texas. Fort Invented"; Gemini review of
// #3355). A dotted initialism ("U.S.") is its own token, and a legal suffix keeps its period (SUFFIX_AFTER_COMMA).
const CAP = "(?:(?:[A-Z]\\.){2,}|[A-Z][A-Za-z0-9&'’-]*)";
const LINK = '(?:of|and|the|for|de|&)';
const SUFFIX_AFTER_COMMA = `(?:,[ \\t]*(?:${LEGAL_SUFFIX.map((s) => s.replace(/\./g, '\\.')).join('|')})\\.?(?![A-Za-z]))?`;
const SPAN = new RegExp(`\\b${CAP}(?:[ \\t]+(?:${LINK}[ \\t]+)*${CAP})*${SUFFIX_AFTER_COMMA}`, 'g');

const stripPossessive = (w: string) => w.replace(/['’]s$/i, '');
const bare = (w: string) => stripPossessive(w.replace(/[.,]+$/, ''));
/**
 * Lower case, no possessive or punctuation, single spaces, " & " joined ("R&D" = "R & D"), and the long forms of legal
 * suffixes as SAM writes them ("ALLPRO STAFFNET LIMITED-LIABILITY COMPANY" = "AllPro Staffnet LLC"; re-run 3, r10:R1).
 */
const norm = (s: string) => s.toLowerCase().replace(/['’]s\b/g, '').replace(/[’']/g, "'").replace(/[.,]/g, '')
  .replace(/\s*&\s*/g, '&').replace(/\blimited[- ]liability company\b/g, 'llc').replace(/\bincorporated\b/g, 'inc')
  .replace(/\bcorporation\b/g, 'corp').replace(/\bcfo\b/g, 'chief financial officer').replace(/\bcio\b/g, 'chief information officer')
  .replace(/\bcao\b/g, 'chief administrative officer').replace(/\s+/g, ' ').trim();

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

/** Role words and short all-caps acronyms that sit next to a name without being part of it ("Incumbent X LLC", "USDA Forest Service", "Womack Army Medical Center O&M"). */
const ROLE_WORDS = new Set(['incumbent', 'holder', 'awardee', 'winner', 'prime', 'vendor', 'contractor', 'current', 'former']);
/**
 * Only KNOWN agency acronyms are trimmed in front, never an arbitrary upper-case word: "ACME CLEANING LLC" must not
 * become "CLEANING LLC" (Codex review of #3411). At the end, only a work or status tag ("O&M", "SDVOSB").
 */
const AGENCY_PREFIX = new Set(['USDA', 'NASA', 'USACE', 'DOD', 'DOE', 'DHS', 'DOJ', 'DOI', 'DOT', 'VA', 'GSA', 'DLA', 'DISA', 'HHS', 'EPA', 'NAVFAC', 'NAVSEA', 'NAVAIR', 'NAVSUP', 'USAF', 'USMC', 'USCG', 'SOCOM', 'CMS', 'NIH', 'FAA', 'DOS', 'USPS']);
const STATUS_SUFFIX = new Set(['SDVOSB', 'VOSB', 'WOSB', 'EDWOSB', 'HUBZONE', '8(A)',
  // Kinds of work written after a buyer ("Forest Service HVAC work"; re-run 3, traj:find-wheres-the-money).
  'HVAC', 'IT', 'MEP', 'BOS', 'FM', 'AV']);
const LEAD_TOKEN = (w: string) => ROLE_WORDS.has(bare(w).toLowerCase()) || AGENCY_PREFIX.has(bare(w).toUpperCase());
/** Words that name a kind of place or a service, never a particular one. */
const SERVICE_WORDS = new Set([...ORG_WORDS, 'Naval', 'Marine', 'Air', 'Force', 'Army', 'Navy', 'Joint', 'Space', 'Coast', 'Guard', 'Federal', 'National', 'US', 'Fort']);
const STATE_CODES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI'.split(' '));
/** A trailing state code is a location, not part of the name ("Fort Campbell TN", "Stennis Space Center MS"). */
/** A contract or order number after a place ("Fort Campbell W91YTZ24P0018" in a link label; confirm run 4, r10:R1 run 2). */
const RECORD_ID = (w: string) => /^[A-Z0-9-]{8,}$/.test(bare(w)) && /\d/.test(w) && /[A-Z]/.test(w);
/** A trailing status, state, '&' or record-id token that pieces() trims off a name (also used by name-filters.ts). */
export const TAIL_TOKEN = (w: string) => /&/.test(w) || STATUS_SUFFIX.has(bare(w).toUpperCase()) || STATE_CODES.has(bare(w)) || RECORD_ID(w);

/**
 * The pieces of a name span to ground: a span the regex joined across a possessive ("HP Group's Camp Lejeune"), an
 * "and" between two places ("Fort Bragg and Wilmington"), or a legal suffix followed by more words ("ACI Federal Inc
 * Job Corps") is split, and role words or short acronyms at either end are trimmed. Only pieces that are themselves
 * organisation names are checked. An invented name stays a whole piece ("Fort Worth District" with or without "USACE").
 */
function pieces(name: string): string[] {
  // Split at a possessive or "and" only where the part before it is an organisation name on its own ("Fort Bragg and
  // Wilmington", "HP Group LLC's Camp Lejeune"); "Smith and Jones LLC" stays one name (Codex review of #3411).
  const joined: string[] = [];
  for (const seg of name.split(/(['’]s\s+|\s+and\s+)/i)) {
    if (/^(['’]s\s+|\s+and\s+)$/i.test(seg)) { joined.push(seg); continue; }
    const k = joined.length;
    if (k >= 2 && /^(['’]s\s+|\s+and\s+)$/i.test(joined[k - 1]) && !isOrgName(stripPossessive(joined[k - 2]))) {
      joined.splice(k - 2, 2, joined[k - 2] + joined[k - 1] + seg);
    } else joined.push(seg);
  }
  const parts = joined.filter((x) => !/^(['’]s\s+|\s+and\s+)$/i.test(x)).flatMap((p) => {
    const ws = p.split(/\s+/);
    const legal = new Set(LEGAL_SUFFIX.map((x) => x.toLowerCase()));
    const i = ws.findIndex((w, k) => k >= 1 && k < ws.length - 1 && legal.has(bare(w).toLowerCase()));
    // Split after a legal suffix only when a name comes before it ("ACI Federal Inc Job Corps"); a leading suffix-like
    // word is part of the name ("Company Store LLC"; Codex review of #3411).
    return i >= 0 ? [ws.slice(0, i + 1).join(' '), ws.slice(i + 1).join(' ')] : [p];
  });
  return parts.map((p) => {
    const ws = p.split(/\s+/).filter(Boolean);
    while (ws.length > 2 && LEAD_TOKEN(ws[0])) ws.shift();
    // A state code after a link word is the object of it ("Office of VA"), and one after only generic words is what
    // tells the place apart ("Naval Station HI" is not "Naval Station Norfolk"); neither is trimmed (Gemini review).
    const keepState = (k: number) => /^(of|and|the|for|de|&)$/i.test(ws[k - 1]) || ws.slice(0, k).every((w) => SERVICE_WORDS.has(bare(w).replace(/\./g, '')));
    while (ws.length > 2 && TAIL_TOKEN(ws[ws.length - 1]) && !(STATE_CODES.has(bare(ws[ws.length - 1])) && keepState(ws.length - 1))) ws.pop();
    // "Fort Bragg-area", "Norfolk-based": the place is the name, the suffix is description.
    return stripPossessive(ws.join(' ')).replace(/-(area|based|region)$/i, '');
  }).filter((p) => isOrgName(p));
}

/** Names the answer states that the grounding text (tool results, attachments, the customer's own words) lacks. */
export function nameViolations(answer: string, grounding: string): string[] {
  const g = norm(grounding);
  // A piece that is a generic agency or military service ("Marine Corps and Camp Lejeune") needs no grounding.
  const grounded = (n: string) => {
    if (g.includes(norm(n))) return true;
    const ps = pieces(n);
    return ps.length > 0 && ps.every((p) => GENERIC.has(norm(p)) || g.includes(norm(p)));
  };
  // SAM's reordered office spelling ("ENGINEER DISTRICT FORT WORTH" for "Fort Worth District") grounds an office or
  // installation name when every word of it is in one short evidence field (grounding.ts). Lower-case place-and-office
  // names ("the fort bliss garrison") are checked too.
  const fields = evidenceFields(grounding);
  const names = [...new Set([...namesIn(answer), ...lowerPlaceOfficeNames(answer)])];
  return names.filter((n) => !grounded(n) && !groundedOrderFree(n, fields)).map((n) => `name not in the tool results: ${n}`);
}
