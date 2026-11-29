/**
 * Capability Statement Rebuild v1: the FACT VALIDATOR (tasks/capability-statement-rebuild-v1-design.md §3.3).
 *
 * The LLM returns sentences, each citing fact ids from the fact sheet. A sentence is KEPT only when everything it
 * states is in the facts it cites. A failing sentence is DROPPED with a reason, never "fixed" with a guess:
 * - it cites no fact, or a fact id that is not on the sheet;
 * - it states a number, agency, NAICS/PSC code or contract number that no cited fact carries;
 * - it states an award amount without that amount's label (obligated / current award amount / ceiling);
 * - it says "self-certified", or "SBA-certified" without a cited current dated SBA record;
 * - it contains an em dash or a date that no cited fact carries;
 * - it uses generic filler (swap-test phrases);
 * - the award history is unknown and the sentence claims none / zero (unknown is never zero).
 * PURE: no I/O.
 */
import { codesIn, contractNumbersIn, numbersIn, awardValue, type Fact, type FactSheet } from './facts';

export interface CitedSentence {
  text: string;
  cites: string[];
}

export type DropReason =
  | 'no_citation'
  | 'unknown_fact_id'
  | 'uncited_number'
  | 'award_value_without_label'
  | 'uncited_agency'
  | 'uncited_code'
  | 'uncited_contract_number'
  | 'self_certified'
  | 'sba_certified_without_record'
  | 'em_dash'
  | 'date'
  | 'filler'
  | 'unknown_history_as_zero';

export interface DroppedSentence extends CitedSentence {
  reason: DropReason;
  detail?: string;
}

export interface ValidationResult {
  kept: CitedSentence[];
  dropped: DroppedSentence[];
}

/** Swap-test phrases: true of any firm, so they say nothing. */
export const FILLER_PHRASES = [
  'world-class', 'world class', 'best-in-class', 'best in class', 'cutting-edge', 'cutting edge', 'industry-leading',
  'industry leading', 'unparalleled', 'second to none', 'trusted partner', 'proven track record', 'one-stop shop',
  'one stop shop', 'synergy', 'synergies', 'state-of-the-art', 'state of the art', 'unmatched', 'premier provider',
  'innovative solutions', 'turnkey solutions', 'customer-centric', 'value-added', 'commitment to excellence',
  'dedicated to excellence', 'passion for',
];

/**
 * Agency names and their common short forms → one canonical key. A sentence's agencies must be a subset of the
 * agencies its cited facts name. Ambiguous single words (State, Energy, Labor, Interior) only count in full form.
 */
const AGENCY_ALIASES: Array<[RegExp, string]> = [
  [/\b(department of defense|dod)\b/i, 'dod'],
  [/\b(department of the army|u\.?s\.? army|army)\b/i, 'army'],
  [/\b(department of the navy|u\.?s\.? navy|navy)\b/i, 'navy'],
  [/\b(department of the air force|u\.?s\.? air force|air force|usaf)\b/i, 'air force'],
  [/\b(marine corps|usmc)\b/i, 'marine corps'],
  [/\b(space force|ussf)\b/i, 'space force'],
  [/\b(defense logistics agency|dla)\b/i, 'dla'],
  [/\b(defense information systems agency|disa)\b/i, 'disa'],
  [/\b(defense health agency|dha)\b/i, 'dha'],
  [/\b(special operations command|socom|ussocom)\b/i, 'socom'],
  [/\b(army corps of engineers|corps of engineers|usace)\b/i, 'usace'],
  [/\b(naval sea systems command|navsea)\b/i, 'navsea'],
  [/\b(naval air systems command|navair)\b/i, 'navair'],
  [/\b(naval facilities engineering|navfac)\b/i, 'navfac'],
  [/\b(veterans affairs|department of veterans|\bva\b)\b/i, 'va'],
  [/\b(homeland security|dhs)\b/i, 'dhs'],
  [/\b(fema|federal emergency management)\b/i, 'fema'],
  [/\b(customs and border protection|cbp)\b/i, 'cbp'],
  [/\b(immigration and customs enforcement|\bice\b)\b/, 'ice'],
  [/\b(transportation security administration|tsa)\b/i, 'tsa'],
  [/\b(coast guard|uscg)\b/i, 'uscg'],
  [/\b(general services administration|gsa)\b/i, 'gsa'],
  [/\b(nasa|national aeronautics)\b/i, 'nasa'],
  [/\b(health and human services|hhs)\b/i, 'hhs'],
  [/\b(national institutes of health|nih)\b/i, 'nih'],
  [/\b(centers for disease control|cdc)\b/i, 'cdc'],
  [/\b(centers for medicare|cms)\b/i, 'cms'],
  [/\b(food and drug administration|fda)\b/i, 'fda'],
  [/\b(department of energy|doe)\b/i, 'doe'],
  [/\b(department of justice|doj)\b/i, 'doj'],
  [/\b(federal bureau of investigation|fbi)\b/i, 'fbi'],
  [/\b(department of state)\b/i, 'state'],
  [/\b(department of agriculture|usda)\b/i, 'usda'],
  [/\b(department of the interior|doi)\b/i, 'interior'],
  [/\b(department of commerce|doc)\b/i, 'commerce'],
  [/\b(noaa|national oceanic)\b/i, 'noaa'],
  [/\b(department of the treasury|treasury|irs|internal revenue)\b/i, 'treasury'],
  [/\b(department of transportation|dot)\b/i, 'dot'],
  [/\b(federal aviation administration|faa)\b/i, 'faa'],
  [/\b(environmental protection agency|epa)\b/i, 'epa'],
  [/\b(small business administration)\b/i, 'sba'],
  [/\b(department of education)\b/i, 'education'],
  [/\b(department of labor)\b/i, 'labor'],
  [/\b(housing and urban development|hud)\b/i, 'hud'],
];

export function agenciesIn(text: string): Set<string> {
  const out = new Set<string>();
  // "SBA-certified" names a certification, not a customer agency.
  const t = text.replace(/\bSBA[- ]certifi\w*/gi, ' ');
  for (const [re, key] of AGENCY_ALIASES) if (re.test(t)) out.add(key);
  return out;
}

const MONTHS = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_RES = [
  new RegExp(`\\b${MONTHS}\\.?\\s+(?:\\d{1,2},?\\s+)?\\d{4}\\b`, 'gi'),
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  /\bFY\s?\d{2,4}\b/gi,
  /\b(?:19|20)\d{2}\b/g,
];

export function datesIn(text: string): string[] {
  const out: string[] = [];
  let t = text;
  for (const re of DATE_RES) {
    for (const m of t.matchAll(re)) out.push(m[0]);
    t = t.replace(re, ' ');
  }
  return out;
}

const norm = (s: string) => s.toUpperCase().replace(/[\s-]/g, '');

function closeEnough(claimed: number, known: number, abbreviated: boolean): boolean {
  if (claimed === known) return true;
  if (Math.abs(claimed - known) <= 1) return true;
  // "$1.2M" for $1,234,567: rounding an abbreviated figure is not inventing it (within 5%).
  return abbreviated && known !== 0 && Math.abs(claimed - known) / Math.abs(known) <= 0.05;
}

/**
 * The numbers a sentence citing these facts may state. An award amount (or the sum of cited awards that share one
 * label) carries its label: the sentence must say that label ("obligated", "current award amount", "ceiling"), so an
 * award's ceiling can never pass as its value (MRR §9 bug class). Counts of cited awards need no label.
 */
interface AllowedNumber { n: number; label?: string }
function allowedNumbers(cited: Fact[]): AllowedNumber[] {
  const out: AllowedNumber[] = [];
  for (const f of cited) {
    for (const n of f.numbers ?? []) out.push(f.kind === 'award' ? { n, label: f.valueLabel ?? '\u0000' } : { n });
  }
  const awards = cited.filter((f) => f.kind === 'award');
  if (awards.length) {
    out.push({ n: awards.length });
    const labels = new Set(awards.map((f) => f.valueLabel));
    const [label] = [...labels];
    if (labels.size === 1 && label && awards.length > 1) {
      out.push({ n: awards.reduce((s, f) => s + (f.numbers?.[0] ?? 0), 0), label });
    }
  }
  return out;
}

const NO_HISTORY_CLAIM = /\b(no|zero|0)\s+(federal\s+)?(awards?|contracts?|past performance|contract history|award history)\b|\bnever (won|held|performed)\b|\bnew to federal\b/i;

export function validateSentence(s: CitedSentence, sheet: FactSheet): DroppedSentence | null {
  const drop = (reason: DropReason, detail?: string): DroppedSentence => ({ ...s, reason, ...(detail ? { detail } : {}) });
  const text = s.text ?? '';
  const cites = Array.isArray(s.cites) ? s.cites : [];
  if (!cites.length) return drop('no_citation');
  const missing = cites.find((id) => !sheet.byId.has(id));
  if (missing) return drop('unknown_fact_id', missing);
  const cited = cites.map((id) => sheet.byId.get(id)!);
  const citedText = cited.map((f) => f.text).join(' \n ');

  if (/[—–]/.test(text)) return drop('em_dash');
  if (/\bself[- ]?certif/i.test(text)) return drop('self_certified');
  if (/\bSBA[- ]certified\b|\bcertified by (the )?(SBA|Small Business Administration)\b/i.test(text) && !cited.some((f) => f.sbaCertified === true)) {
    return drop('sba_certified_without_record');
  }
  const lower = text.toLowerCase();
  const filler = FILLER_PHRASES.find((p) => lower.includes(p));
  if (filler) return drop('filler', filler);
  if (sheet.history.state === 'unknown' && NO_HISTORY_CLAIM.test(text)) return drop('unknown_history_as_zero');

  // Identifiers first (they contain digits that must not be read as amounts).
  let rest = text;
  const allowedIds = new Set<string>([
    ...cited.flatMap((f) => [...(f.codes ?? []), ...(f.contractNumbers ?? [])]).map(norm),
  ]);
  const citedNorm = norm(citedText);
  const idAllowed = (t: string) => allowedIds.has(norm(t)) || citedNorm.includes(norm(t));
  for (const cn of contractNumbersIn(rest)) {
    if (!idAllowed(cn)) return drop('uncited_contract_number', cn);
    rest = rest.split(cn).join(' ');
  }
  for (const code of codesIn(rest)) {
    if (!idAllowed(code)) return drop('uncited_code', code);
    rest = rest.replace(new RegExp(`\\b${code}\\b`, 'gi'), ' ');
  }

  for (const d of datesIn(rest)) {
    if (!citedText.toLowerCase().includes(d.toLowerCase())) return drop('date', d);
  }
  for (const re of DATE_RES) rest = rest.replace(re, ' ');

  const agencies = agenciesIn(rest);
  if (agencies.size) {
    const known = new Set<string>([...agenciesIn(citedText), ...cited.flatMap((f) => [...agenciesIn((f.agencies ?? []).join(' | '))])]);
    for (const a of agencies) if (!known.has(a)) return drop('uncited_agency', a);
  }

  rest = rest.replace(/\b24\/7\b/g, ' ');
  const allowed = allowedNumbers(cited);
  const abbreviated = /\d\s?(?:[mkb]|million|billion|thousand)\b/i.test(rest);
  for (const n of numbersIn(rest)) {
    const matches = allowed.filter((k) => closeEnough(n, k.n, abbreviated));
    if (!matches.length) return drop('uncited_number', String(n));
    if (!matches.some((k) => !k.label || lower.includes(k.label))) {
      return drop('award_value_without_label', `${n} (${matches.map((k) => k.label).join(' / ')})`);
    }
  }
  return null;
}

export function validateSentences(sentences: CitedSentence[], sheet: FactSheet): ValidationResult {
  const kept: CitedSentence[] = [];
  const dropped: DroppedSentence[] = [];
  for (const s of sentences) {
    const d = validateSentence(s, sheet);
    if (d) dropped.push(d);
    else kept.push(s);
  }
  return { kept, dropped };
}

/**
 * The award-history line the statement and the Rebuild notes print. Unknown is never zero: a history that could not
 * be read says so, and only a KNOWN empty history keeps the existing "[Add a completed project …]" placeholder.
 */
export function historyLine(h: FactSheet['history']): string | null {
  if (h.state === 'unknown') return 'Award history could not be checked';
  if (h.thin) return `Thin federal award history (${h.count} ${h.count === 1 ? 'award' : 'awards'} found)`;
  return null;
}

/** Re-exported for the renderer: an award's labelled value. */
export { awardValue };
