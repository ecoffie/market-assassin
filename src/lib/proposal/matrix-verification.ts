/**
 * Compliance-matrix TRUTH GATE — deterministic, post-extraction verification.
 *
 * WHY (Poteto "Compliance Matrix Truth", 2026-09-22): the extractor is an LLM, and
 * nothing checked what it returned. On the gold-master package (VA 36C24226Q0857)
 * production returned rows that (a) cited sections the document never has — the
 * SOW numbers itself `2.15`, the model emitted `C.2.15`; clause 52.212-4's paragraph
 * `(l) Termination` came back as section `l`, which reads as "Section L" in a
 * solicitation that has no Section L — and (b) paired a real sentence with a
 * requirement it does not support (13 submittal-log rows all "quoted" the same
 * 10-day-notification sentence; one of them also carried a wrong spec section).
 * An earlier audit measured 9/72 quotes that did not exist in the source at all.
 *
 * The rule this file enforces:
 *   No customer-visible source claim survives unless it can be verified against
 *   the source text Mindy actually has.
 *
 * Verification uses ONLY the source text — never another LLM. Each candidate row is
 * classified, and only rows meeting the truth contract are promoted:
 *   requirements    — quote verified (exact / harmless normalization) in a located
 *                     document, and the quote lexically supports the requirement
 *   interpretations — the model paraphrased: the claimed "quote" is not in the
 *                     source, but one source sentence clearly carries it. Returned
 *                     with that sentence VERBATIM as evidence; never as a quote.
 *   withheld        — unverifiable / source_unavailable / source_mismatch /
 *                     no_source_quote / quote_does_not_support_requirement
 *
 * A section label is kept only when the document itself establishes it as the
 * heading enclosing the quote; otherwise it is removed from the row and reported as
 * `section_status: 'withheld_unverified'` (the requirement may still be trusted —
 * only the citation was unprovable). Pages are not claimed: the stored text carries
 * no page boundaries, so location is a character range in a named document.
 */

export interface MatrixSourceDoc {
  document_id: string;
  filename: string;
  text: string;
  role: 'notice_description' | 'attachment' | 'rfp_text';
}

export type QuoteStatus =
  | 'verified_exact'
  | 'verified_normalized'
  | 'paraphrase'
  | 'source_mismatch'
  | 'unverifiable'
  | 'source_unavailable'
  | 'no_source_quote';

export type WithheldReason =
  | 'unverifiable'
  | 'source_unavailable'
  | 'source_mismatch'
  | 'no_source_quote'
  | 'quote_does_not_support_requirement';

export interface EvidenceLocation {
  document_id: string;
  filename: string;
  role: MatrixSourceDoc['role'];
  /** Character range in that document's stored text. Pages are not available. */
  char_start: number;
  char_end: number;
}

export interface RowVerification {
  quote_status: QuoteStatus;
  /** Every document the evidence was found in (identical wage determinations etc.). */
  found_in: EvidenceLocation[];
  section_status: 'verified' | 'withheld_unverified' | 'not_claimed';
  /** The label the model claimed, kept only when it could NOT be verified. */
  section_claimed?: string;
  /** Share of the requirement's content words present in its evidence (0..1). */
  support_overlap: number;
  /** Figures/codes the requirement states that its evidence does not contain. */
  unsupported_figures?: string[];
  /** Requirement words its evidence contradicts (negation, weekday, time zone, including/excluding, ...). */
  contradicted_terms?: string[];
  page: null;
}

export interface CandidateRow {
  id?: string;
  requirement?: string;
  category?: string;
  section?: string;
  source_quote?: string;
  source_doc?: string;
}

export type VerifiedRow<T> = Omit<T, 'section'> & {
  section?: string;
  source_doc?: string;
  verification: RowVerification;
};

export type InterpretedRow<T> = Omit<T, 'section' | 'source_quote'> & {
  section?: string;
  /** Verbatim source sentence carrying this requirement (sliced from the source). */
  source_evidence: string;
  /** What the model presented as a quote — NOT source language. */
  model_paraphrase: string;
  source_doc?: string;
  verification: RowVerification;
};

export type WithheldRow<T> = T & { withheld_reason: WithheldReason; verification: RowVerification };

export interface MatrixVerificationSummary {
  method: 'deterministic_source_text_match';
  candidates_total: number;
  requirements_verified: number;
  interpretations: number;
  candidates_withheld: number;
  withheld_by_reason: Partial<Record<WithheldReason, number>>;
  sections_withheld: number;
  quote_status_counts: Partial<Record<QuoteStatus, number>>;
}

export interface MatrixVerificationResult<T> {
  requirements: VerifiedRow<T>[];
  interpretations: InterpretedRow<T>[];
  withheld: WithheldRow<T>[];
  summary: MatrixVerificationSummary;
}

// ─── normalization ───────────────────────────────────────────────────────────

const CHAR_MAP: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'",
  '“': '"', '”': '"', '„': '"',
  '–': '-', '—': '-', '−': '-', '­': '',
  ' ': ' ', ' ': ' ', ' ': ' ',
};

/**
 * Harmless normalization only: typographic quotes/dashes, whitespace runs, line
 * wraps, hyphenation broken across an extracted line, and letter case. Returns the
 * normalized string plus, for every normalized char, its index in the original — so
 * a normalized match maps back to an exact character range in the stored source.
 */
export function normalizeWithMap(text: string): { norm: string; map: number[] } {
  const out: string[] = [];
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (ch in CHAR_MAP) ch = CHAR_MAP[ch];
    if (ch === '') continue;
    // "demoli-\n  tion" → "demolition" (extraction hyphenation across a line break)
    if (ch === '-' && /\w/.test(text[i - 1] || '')) {
      let j = i + 1;
      while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
      if (text[j] === '\n' || text[j] === '\r') {
        while (j < text.length && /\s/.test(text[j])) j++;
        if (/\w/.test(text[j] || '')) { i = j - 1; continue; }
      }
    }
    if (/\s/.test(ch)) {
      if (lastSpace) continue;
      out.push(' '); map.push(i); lastSpace = true;
      continue;
    }
    out.push(ch.toLowerCase()); map.push(i); lastSpace = false;
  }
  if (out.length && out[out.length - 1] === ' ') { out.pop(); map.pop(); }
  return { norm: out.join(''), map };
}

const normalize = (s: string) => normalizeWithMap(s).norm;

/** Split a model quote on ellipses into the verbatim fragments it claims. */
function quoteSegments(quote: string): string[] {
  return quote
    .split(/\.{3,}|\u2026/)
    .map((s) => normalize(s).replace(/^[\s"'.,;:]+|[\s"'.,;:]+$/g, ''))
    .filter((s) => s.length >= 12);
}

// ─── lexical support ─────────────────────────────────────────────────────────

const STOP = new Set(
  ('the a an and or of to in on for by with at from as is are be been being this that these those it its ' +
    'shall must will may should would can could all any each every such other than into upon under within ' +
    'contractor contractors offeror offerors government bidder vendor provide provides provided submit submits ' +
    'submitted ensure include includes including required requirement requirements comply compliance ' +
    'accordance per specified section sections contract work services service not no if when prior after ' +
    'before during has have had their there them they his her who which what where also only must')
    .split(/\s+/),
);

/** Crude stem: drop common suffixes, then cap at 6 chars (attend ≈ attendance). */
function stem(w: string): string {
  if (/\d/.test(w)) return w;
  return (w.replace(/(ings|ing|ied|ies|ed|es|s)$/, '') || w).slice(0, 6);
}

function contentWords(s: string): string[] {
  return (normalize(s).match(/[a-z0-9$][a-z0-9$.\-/]*[a-z0-9]|[a-z0-9]/g) || [])
    .map((w) => w.replace(/[.\-/]+$/, ''))
    .filter((w) => w.length >= 3 && !STOP.has(w))
    .map(stem);
}

/** Share of the requirement's content words that appear in the evidence text. */
export function supportOverlap(requirement: string, evidence: string): number {
  const req = [...new Set(contentWords(requirement))];
  if (req.length === 0) return 1;
  const ev = new Set(contentWords(evidence));
  return req.filter((w) => ev.has(w)).length / req.length;
}

/** Below this share (and fewer than 2 shared words) the quote is not evidence for the row. */
const MIN_SUPPORT = 0.3;

/**
 * Numbers, amounts, dates and clause/section codes the requirement states that its
 * evidence does not contain. A requirement may paraphrase words; it may not add a
 * figure ("within 12 days", "Section 1.5", "$35,000") its evidence does not carry.
 */
export function unsupportedFigures(requirement: string, evidence: string): string[] {
  const clean = (x: string) => x.replace(/,/g, '').replace(/[.:\-/]+$/, '');
  const ev = normalize(evidence).replace(/,/g, '');
  const evSquashed = ev.replace(/ /g, '');
  const figs = normalize(requirement).match(/\$?\d[\d,]*(?:[.:\-/][\da-z]+)*/g) || [];
  return [...new Set(figs.map(clean))].filter((f) => f && !ev.includes(f) && !evSquashed.includes(f));
}

/**
 * Mutually exclusive terms: within one class, a requirement that names a member its evidence lacks, while the
 * evidence names a DIFFERENT member, contradicts it ("hard copy" against "electronically").
 * Closed lists only, matched as whole words or phrases; a class the evidence never mentions is not a conflict.
 * Weekdays and time zones are checked separately below so weekday ranges and EST/EDT variants are handled accurately.
 */
const EXCLUSIVE_CLASSES: string[][][] = [
  [['including', 'include', 'includes', 'inclusive of'], ['excluding', 'exclude', 'excludes', 'exclusive of']],
  [['electronically', 'electronic', 'email', 'e-mail', 'emailed'], ['hard copy', 'hard copies', 'hardcopy', 'paper copy', 'paper copies', 'mailed']],
  [['minimum'], ['maximum']],
  [['before', 'prior to'], ['after']],
];
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const WEEKDAY_RANGE_RE = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s*(?:through|thru|to|-)\s*(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g;

/** Every weekday named directly OR covered by an "X through Y" / "X-Y" span. */
function coveredWeekdays(norm: string): Set<string> {
  const days = new Set<string>();
  for (const d of WEEKDAYS) if (hasTerm(norm, d)) days.add(d);
  WEEKDAY_RANGE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WEEKDAY_RANGE_RE.exec(norm))) {
    const a = WEEKDAYS.indexOf(m[1] as typeof WEEKDAYS[number]);
    const b = WEEKDAYS.indexOf(m[2] as typeof WEEKDAYS[number]);
    if (a < 0 || b < 0) continue;
    let cur = a;
    for (let steps = 0; steps < 7; steps++) {
      days.add(WEEKDAYS[cur]);
      if (cur === b) break;
      cur = (cur + 1) % 7;
    }
  }
  return days;
}

interface TimeZoneMention {
  region: string;
  /** 'std' (EST/Standard), 'dst' (EDT/Daylight), or 'generic' (Eastern Time / ET). */
  variant: 'std' | 'dst' | 'generic';
  label: string;
}

const TIME_ZONE_PHRASE_PATTERNS: Array<{ re: RegExp; region: string; variant: 'std' | 'dst' | 'generic'; label: string }> = [
  { re: /\beastern\s+standard\s+time\b/g, region: 'eastern', variant: 'std', label: 'eastern standard time' },
  { re: /\beastern\s+daylight\s+time\b/g, region: 'eastern', variant: 'dst', label: 'eastern daylight time' },
  { re: /\beastern\s+time\b/g, region: 'eastern', variant: 'generic', label: 'eastern time' },
  { re: /\bcentral\s+standard\s+time\b/g, region: 'central', variant: 'std', label: 'central standard time' },
  { re: /\bcentral\s+daylight\s+time\b/g, region: 'central', variant: 'dst', label: 'central daylight time' },
  { re: /\bcentral\s+time\b/g, region: 'central', variant: 'generic', label: 'central time' },
  { re: /\bmountain\s+standard\s+time\b/g, region: 'mountain', variant: 'std', label: 'mountain standard time' },
  { re: /\bmountain\s+daylight\s+time\b/g, region: 'mountain', variant: 'dst', label: 'mountain daylight time' },
  { re: /\bmountain\s+time\b/g, region: 'mountain', variant: 'generic', label: 'mountain time' },
  { re: /\bpacific\s+standard\s+time\b/g, region: 'pacific', variant: 'std', label: 'pacific standard time' },
  { re: /\bpacific\s+daylight\s+time\b/g, region: 'pacific', variant: 'dst', label: 'pacific daylight time' },
  { re: /\bpacific\s+time\b/g, region: 'pacific', variant: 'generic', label: 'pacific time' },
  { re: /\balaska\s+standard\s+time\b/g, region: 'alaska', variant: 'std', label: 'alaska standard time' },
  { re: /\balaska\s+daylight\s+time\b/g, region: 'alaska', variant: 'dst', label: 'alaska daylight time' },
  { re: /\balaska\s+time\b/g, region: 'alaska', variant: 'generic', label: 'alaska time' },
  { re: /\bhawaii\s+standard\s+time\b/g, region: 'hawaii', variant: 'std', label: 'hawaii standard time' },
  { re: /\bhawaii\s+time\b/g, region: 'hawaii', variant: 'generic', label: 'hawaii time' },
];

const TZ_ABBR_INFO: Record<string, { region: string; variant: 'std' | 'dst' | 'generic' }> = {
  est: { region: 'eastern', variant: 'std' },
  edt: { region: 'eastern', variant: 'dst' },
  et: { region: 'eastern', variant: 'generic' },
  cst: { region: 'central', variant: 'std' },
  cdt: { region: 'central', variant: 'dst' },
  ct: { region: 'central', variant: 'generic' },
  mst: { region: 'mountain', variant: 'std' },
  mdt: { region: 'mountain', variant: 'dst' },
  mt: { region: 'mountain', variant: 'generic' },
  pst: { region: 'pacific', variant: 'std' },
  pdt: { region: 'pacific', variant: 'dst' },
  pt: { region: 'pacific', variant: 'generic' },
  akst: { region: 'alaska', variant: 'std' },
  akdt: { region: 'alaska', variant: 'dst' },
  hst: { region: 'hawaii', variant: 'std' },
  utc: { region: 'utc', variant: 'std' },
  gmt: { region: 'utc', variant: 'std' },
};

/**
 * Match zone abbreviations (both 2-letter ET/PT and 3-4 letter EST/EDT/CST/PST/UTC) ONLY with a real
 * clock marker (`HH:MM` or `AM`/`PM`) or parenthetical time-zone context ("2:00 PM EST", "10:00EST",
 * "2 p.m. ET", "Eastern Time (EST)") so "20 CT scanners" or "CST reports" are not misread as time zones.
 */
const TZ_ABBR_CONTEXT_RE = /(?:\b\d{1,2}:\d{2}\s*(?:a\.?m\.?|p\.?m\.?)?\s*(?:\(\s*)?|\b\d{1,2}\s*(?:a\.?m\.?|p\.?m\.?)\s*(?:\(\s*)?|time\s*\(\s*)(est|edt|cst|cdt|mst|mdt|pst|pdt|akst|akdt|hst|utc|gmt|et|ct|mt|pt)(?![a-z])/g;

function extractTimeZones(norm: string): TimeZoneMention[] {
  const out: TimeZoneMention[] = [];
  const seen = new Set<string>();
  const add = (z: TimeZoneMention) => {
    const k = `${z.region}:${z.variant}`;
    if (!seen.has(k)) { seen.add(k); out.push(z); }
  };
  for (const p of TIME_ZONE_PHRASE_PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(norm)) add({ region: p.region, variant: p.variant, label: p.label });
  }
  TZ_ABBR_CONTEXT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TZ_ABBR_CONTEXT_RE.exec(norm))) {
    const abbr = m[1];
    const info = TZ_ABBR_INFO[abbr];
    if (info) add({ region: info.region, variant: info.variant, label: abbr });
  }
  return out;
}

interface TimeZonePair {
  time: string;
  zone: TimeZoneMention;
  rawLabel: string;
}

const TIME_WITH_ZONE_RE = /\b(\d{1,2}(?::\d{2})?)\s*(a\.?m\.?|p\.?m\.?)?\s*(?:\(\s*)?(eastern\s+standard\s+time|eastern\s+daylight\s+time|eastern\s+time|central\s+standard\s+time|central\s+daylight\s+time|central\s+time|mountain\s+standard\s+time|mountain\s+daylight\s+time|mountain\s+time|pacific\s+standard\s+time|pacific\s+daylight\s+time|pacific\s+time|alaska\s+standard\s+time|alaska\s+daylight\s+time|alaska\s+time|hawaii\s+standard\s+time|hawaii\s+time|est|edt|cst|cdt|mst|mdt|pst|pdt|akst|akdt|hst|utc|gmt|et|ct|mt|pt)(?![a-z])/g;
const RANGE_TRAILING_ZONE_RE = /\b(?:from|between)\s+(\d{1,2}(?::\d{2})?)\s*(a\.?m\.?|p\.?m\.?)?\s*(?:to|and|-)\s*(\d{1,2}(?::\d{2})?)\s*(a\.?m\.?|p\.?m\.?)?\s*(?:\(\s*)?(eastern\s+standard\s+time|eastern\s+daylight\s+time|eastern\s+time|central\s+standard\s+time|central\s+daylight\s+time|central\s+time|mountain\s+standard\s+time|mountain\s+daylight\s+time|mountain\s+time|pacific\s+standard\s+time|pacific\s+daylight\s+time|pacific\s+time|alaska\s+standard\s+time|alaska\s+daylight\s+time|alaska\s+time|hawaii\s+standard\s+time|hawaii\s+time|est|edt|cst|cdt|mst|mdt|pst|pdt|akst|akdt|hst|utc|gmt|et|ct|mt|pt)(?![a-z])/g;

function normalizeTimeToken(num: string, meridiem?: string): string {
  const cleanNum = num.replace(/^0(?=\d:)/, '');
  if (meridiem) {
    const m = meridiem.replace(/[\s.]/g, '');
    return `${cleanNum.replace(/:00$/, '')}${m}`;
  }
  return cleanNum;
}

/** True when two canonical time tokens represent the same clock time (including 12h ↔ 24h like "10am" ≡ "10:00" and "2pm" ≡ "14:00"). */
function timesEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  const to24 = (t: string): string | null => {
    const m = t.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/);
    if (!m) return /^\d{1,2}:\d{2}$/.test(t) ? t.replace(/^0(?=\d:)/, '') : null;
    let h = Number(m[1]);
    const min = m[2] ?? '00';
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    return `${h}:${min}`;
  };
  const a24 = to24(a);
  const b24 = to24(b);
  return a24 !== null && b24 !== null && a24 === b24;
}

function parseZoneString(z: string): TimeZoneMention | null {
  const info = TZ_ABBR_INFO[z];
  if (info) return { region: info.region, variant: info.variant, label: z };
  for (const p of TIME_ZONE_PHRASE_PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(z)) return { region: p.region, variant: p.variant, label: p.label };
  }
  return null;
}

/** Extract paired (clock time, time zone) mentions so "10 AM ET (7 AM PT)" never verifies "10 AM PT". */
function extractTimeZonePairs(norm: string): TimeZonePair[] {
  const safe = norm.replace(/\b([ap])\.m\.(?!\w)/g, '$1m');
  const pairs: TimeZonePair[] = [];
  TIME_WITH_ZONE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TIME_WITH_ZONE_RE.exec(safe))) {
    const [, num, meridiem, zoneStr] = m;
    // Require either a colon ("10:00 EST") or an AM/PM meridiem ("10 AM ET") so bare numbers don't pair.
    if (!meridiem && !num.includes(':')) continue;
    const zone = parseZoneString(zoneStr);
    if (!zone) continue;
    const time = normalizeTimeToken(num, meridiem);
    pairs.push({ time, zone, rawLabel: `${time} ${zone.label}` });
  }
  // Carry a range's trailing zone ("from 2:00 PM to 6:00 PM Eastern Time") to its first endpoint too.
  RANGE_TRAILING_ZONE_RE.lastIndex = 0;
  while ((m = RANGE_TRAILING_ZONE_RE.exec(safe))) {
    const [, num1, mer1, , , zoneStr] = m;
    if (!mer1 && !num1.includes(':')) continue;
    const zone = parseZoneString(zoneStr);
    if (!zone) continue;
    const time = normalizeTimeToken(num1, mer1);
    pairs.push({ time, zone, rawLabel: `${time} ${zone.label}` });
  }
  return pairs;
}

/**
 * Does a requirement time zone agree with an evidence time zone?
 * Same region is always required; explicit standard vs daylight ("EST" vs "EDT") must agree
 * (they are 1 hour apart), while generic "ET"/"Eastern Time" matches any Eastern mention.
 */
function timeZoneMatches(req: TimeZoneMention, ev: TimeZoneMention): boolean {
  if (req.region !== ev.region) return false;
  if (req.variant === 'generic') return true;
  return ev.variant === req.variant;
}

const MANDATORY_MODALS = new Set(['shall', 'must', 'will']);
const PERMISSIVE_MODALS = new Set(['may', 'can', 'should', 'could']);
const MANDATORY_WORDS = new Set(['required', 'mandatory']);
const PERMISSIVE_WORDS = new Set(['optional', 'recommended', 'encouraged']);
const MODAL_AUX = new Set(['have', 'has', 'had']);
const MODALS = new Set(['shall', 'must', 'will', 'may', 'should', 'can', 'could', 'would', 'do', 'does']);
const CONTRACTED = new Set(["can't", "won't", "shouldn't", "mustn't", "couldn't", "wouldn't", "don't", "doesn't", 'cannot', 'never']);
/** Words that carry no polarity of their own (the verb after "shall not" may be a STOP word such as "include"). */
const POLARITY_SKIP = new Set([...MODALS, 'not', 'the', 'and', 'any', 'all', 'are', 'been', 'being', 'also', 'only', 'for', 'with', 'than', 'that', 'this', 'these', 'those', 'there', 'their', 'such', 'each', 'its']);

const hasTerm = (norm: string, t: string) => new RegExp(`(?:^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(norm);
const CONDITIONS = new Set(['without', 'unless', 'except', 'until']);
const isContent = (t: string) => t.length >= 3 && /^[a-z]+$/.test(t) && !POLARITY_SKIP.has(t);

/**
 * Obligation strength per governed verb (and sentence-level fallback) for affirmative modals
 * (negated modals like "shall not" are handled by polarity()). Distinguishes mandatory
 * (shall/must/will/required) from permissive/advisory (may/can/should/could/optional).
 */
function obligationStrength(text: string): {
  mandatoryByVerb: Map<string, { modal: string; verb: string }>;
  permissiveByVerb: Map<string, { modal: string; verb: string }>;
  mandatoryModals: string[];
  permissiveModals: string[];
} {
  const toks = normalize(text).split(/[^a-z0-9']+/).filter(Boolean);
  const mandatoryByVerb = new Map<string, { modal: string; verb: string }>();
  const permissiveByVerb = new Map<string, { modal: string; verb: string }>();
  const mandatoryModals: string[] = [];
  const permissiveModals: string[] = [];
  toks.forEach((t, i) => {
    const isMand = MANDATORY_MODALS.has(t);
    const isPerm = PERMISSIVE_MODALS.has(t);
    if (isMand || isPerm) {
      // Negated modals ("shall not", "may not") belong to polarity(), not affirmative strength.
      if (toks[i + 1] === 'not') return;
      (isMand ? mandatoryModals : permissiveModals).push(t);
      const target = isMand ? mandatoryByVerb : permissiveByVerb;
      for (let j = i + 1; j < Math.min(toks.length, i + 5); j++) {
        if (!isContent(toks[j]) || MODAL_AUX.has(toks[j])) continue;
        const verb = toks[j];
        const vk = stem(verb);
        if (!target.has(vk)) target.set(vk, { modal: t, verb });
        // Also bind (verb + each content word in the deliverable phrase before a conjunction/modal)
        // so "may submit the technical volume and must submit the technical appendix" keeps the
        // distinguishing object noun ("volume" vs "appendix") separate even when modifiers overlap.
        for (let m = j + 1; m < Math.min(toks.length, j + 6); m++) {
          const obj = toks[m];
          if (obj === 'and' || obj === 'or' || MANDATORY_MODALS.has(obj) || PERMISSIVE_MODALS.has(obj)) break;
          if (!isContent(obj) || MODAL_AUX.has(obj)) continue;
          const ok = `${vk}:${stem(obj)}`;
          if (!target.has(ok)) target.set(ok, { modal: t, verb: `${verb} ${obj}` });
        }
        break;
      }
      return;
    }
    if (MANDATORY_WORDS.has(t) && toks[i - 1] !== 'not') mandatoryModals.push(t);
    else if (PERMISSIVE_WORDS.has(t) && toks[i - 1] !== 'not') permissiveModals.push(t);
  });
  return { mandatoryByVerb, permissiveByVerb, mandatoryModals, permissiveModals };
}

const CONDITION_GENERIC_MODIFIERS = new Set(['written', 'prior', 'advance', 'formal', 'express', 'explicit', 'contracting', 'officer']);

/**
 * Word stems by polarity. Only an obligation's own negation counts: a modal + "not" ("shall not exceed", "do not
 * include"), "cannot", "never" or a contraction. Excludes "not only … but also". The negated stem is the FIRST
 * word after it (the verb, not its object), so "submitted not later than" and "including but not limited to" are
 * not reversals. A negation with a condition ("shall not substitute key personnel without approval") records the
 * condition's substantive stems (e.g. "approv") so an approval-based paraphrase passes while unconditional
 * permission ("may substitute") or a substituted condition ("written notice" vs "written approval") is withheld.
 */
function polarity(text: string): {
  pos: Map<string, string>;
  neg: Map<string, string>;
  condNeg: Map<string, { verb: string; conditionStems: string[] }>;
  allStems: Set<string>;
  negatedConditionStems: Set<string>;
} {
  const toks = normalize(text).split(/[^a-z0-9']+/).filter(Boolean);
  const negAt = new Set<number>();
  const condMeta = new Map<number, string[]>();
  const negatedConditionStems = new Set<string>();
  toks.forEach((t, i) => {
    // Track conditions explicitly REMOVED by "without <condition>" ("may use subcontractors without approval").
    if (t === 'without') {
      for (let k = i + 1; k < Math.min(toks.length, i + 6); k++) {
        if (isContent(toks[k])) negatedConditionStems.add(stem(toks[k]));
      }
    }
    if (t === 'not' && toks[i + 1] === 'only') return;
    if (!((t === 'not' && MODALS.has(toks[i - 1] ?? '')) || CONTRACTED.has(t))) return;
    for (let j = i + 1; j < Math.min(toks.length, i + 4); j++) {
      if (!isContent(toks[j])) continue;
      // "shall not substitute … without approval" is a conditional prohibition.
      const tail = toks.slice(j + 1, j + 12);
      const condIdx = tail.findIndex((x) => CONDITIONS.has(x));
      if (condIdx >= 0) {
        const condWords = tail
          .slice(condIdx + 1, condIdx + 7)
          .filter((w) => isContent(w) && !CONDITION_GENERIC_MODIFIERS.has(w))
          .map(stem);
        condMeta.set(j, condWords);
      } else {
        negAt.add(j);
      }
      break;
    }
  });
  // stem → the first surface word, so a reason names the word the reader sees.
  const pos = new Map<string, string>();
  const neg = new Map<string, string>();
  const condNeg = new Map<string, { verb: string; conditionStems: string[] }>();
  const allStems = new Set<string>();
  toks.forEach((t, i) => {
    if (!isContent(t)) return;
    const k = stem(t);
    allStems.add(k);
    if (condMeta.has(i)) {
      if (!condNeg.has(k)) condNeg.set(k, { verb: t, conditionStems: condMeta.get(i)! });
      return;
    }
    const m = negAt.has(i) ? neg : pos;
    if (!m.has(k)) m.set(k, t);
  });
  return { pos, neg, condNeg, allStems, negatedConditionStems };
}

/** "2:00 PM" ≡ "2pm": a clock time with its meridiem. */
const clockTimes = (s: string) => (normalize(s).match(/\b\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)(?![a-z])/g) || [])
  .map((t) => t.replace(/[\s.]/g, '').replace(/:00/, ''));

/** Meridiem times plus bare 24-hour times ("10:00", "14:00") for clause-level deadline binding. */
function clauseTimes(s: string): string[] {
  const cleaned = normalize(s).replace(/\b([ap])\.m\.(?!\w)/g, '$1m');
  const meridiem = clockTimes(cleaned);
  // Strip meridiem-qualified clock times before reading bare 24-hour HH:MM tokens.
  const withoutMeridiem = cleaned.replace(/\b\d{1,2}(?::\d{2})?\s?(?:am|pm)(?![a-z])/g, ' ');
  const bare24 = (withoutMeridiem.match(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g) || [])
    .map((t) => t.replace(/^0(?=\d:)/, ''));
  return [...new Set([...meridiem, ...bare24])];
}

const CLAUSE_GENERIC_STEMS = new Set([
  'due', 'later', 'date', 'time', 'clos', 'deadli', 'betwee', 'from', 'until', 'throug',
  'before', 'after', 'prior', 'day', 'hour', 'minut', 'easter', 'centra', 'mounta', 'pacifi',
  'alaska', 'hawaii', 'standa', 'daylig', 'est', 'edt', 'cst', 'cdt', 'mst', 'mdt', 'pst',
  'pdt', 'akst', 'akdt', 'hst', 'utc', 'gmt', 'monday', 'tuesda', 'wednes', 'thursd', 'friday',
  'saturd', 'sunday', 'are', 'will', 'must', 'shall', 'may',
]);

interface TimeClause {
  times: string[];
  zones: TimeZoneMention[];
  subjects: Set<string>;
}

/**
 * Split normalized text into deadline clauses while keeping time ranges ("between 6:00 PM and 2:00 AM")
 * intact inside a single clause. Used to catch swapped deadlines across clauses ("questions due 2 PM and
 * proposals due 10 AM" against "questions due 10 AM and proposals due 2 PM").
 */
function extractTimeClauses(norm: string): TimeClause[] {
  // Collapse dotted meridiems ("2 p.m.", "10 a.m.") before splitting on periods.
  const safeNorm = norm.replace(/\b([ap])\.m\.(?!\w)/g, '$1m');
  const sentences = safeNorm.split(/[.;\n]+/).map((s) => s.trim()).filter(Boolean);
  const rawClauses: string[] = [];
  for (const sent of sentences) {
    const parts = sent.split(/(?:,\s*)?\b(?:and|while|whereas)\b\s+/);
    let buf = parts[0] ?? '';
    for (let i = 1; i < parts.length; i++) {
      const next = parts[i];
      // Do NOT split "between 6:00 pm and 2:00 am" or "between 10:00 and 14:00" — single time range.
      const isTimeRangeJoin = /\bbetween\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/.test(buf.trim());
      if (!isTimeRangeJoin && clauseTimes(buf).length > 0 && clauseTimes(next).length > 0) {
        rawClauses.push(buf);
        buf = next;
      } else {
        buf = `${buf} and ${next}`;
      }
    }
    if (buf) rawClauses.push(buf);
  }
  const clauses: TimeClause[] = [];
  for (const c of rawClauses) {
    const times = clauseTimes(c);
    if (!times.length) continue;
    const subjects = new Set(
      contentWords(c).filter((w) => !/\d/.test(w) && !CLAUSE_GENERIC_STEMS.has(w)),
    );
    clauses.push({ times, zones: extractTimeZones(c), subjects });
  }
  return clauses;
}

/**
 * Words in the requirement that its evidence CONTRADICTS. A requirement may paraphrase; it may not reverse what the
 * evidence says: a dropped or added negation on the same word ("may exceed" against "shall not exceed"), a plain
 * modality flip (shall/must/will vs may/can/should), a different member of an exclusive class (weekday outside a
 * quoted range, time zone including EST vs EDT, including/excluding, electronic/hard copy, minimum/maximum,
 * before/after), a different meridiem ("2:00 AM" against "2:00 PM"), or swapped clause deadlines.
 */
export function contradictedTerms(requirement: string, evidence: string): string[] {
  const req = normalize(requirement);
  const ev = normalize(evidence);
  const out: string[] = [];

  for (const cls of EXCLUSIVE_CLASSES) {
    const evGroups = cls.filter((g) => g.some((t) => hasTerm(ev, t)));
    if (!evGroups.length) continue;
    for (const g of cls) {
      if (evGroups.includes(g)) continue;
      const t = g.find((x) => hasTerm(req, x));
      if (t) out.push(t);
    }
  }

  // Weekdays: expand "Monday through Friday" spans in evidence so Tuesday inside it is not a false conflict.
  const evDays = coveredWeekdays(ev);
  if (evDays.size > 0) {
    for (const d of coveredWeekdays(req)) if (!evDays.has(d)) out.push(d);
  }

  // Time zones: region AND standard/daylight variant ("EST" vs "EDT" are 1 hour apart).
  const evZones = extractTimeZones(ev);
  if (evZones.length > 0) {
    for (const rz of extractTimeZones(req)) {
      if (!evZones.some((ez) => timeZoneMatches(rz, ez))) out.push(rz.label);
    }
  }

  // Negation polarity flips (including dropping or replacing the condition on a conditional prohibition).
  const r = polarity(requirement);
  const e = polarity(evidence);
  for (const [k, w] of r.pos) if (e.neg.has(k) && !e.pos.has(k)) out.push(`${w} (evidence: not ${e.neg.get(k)})`);
  for (const [k, w] of r.neg) if (e.pos.has(k) && !e.neg.has(k)) out.push(`not ${w} (evidence: ${e.pos.get(k)})`);
  for (const [k, w] of r.pos) {
    const cond = e.condNeg.get(k);
    if (!cond || e.pos.has(k)) continue;
    const preservesCondition = cond.conditionStems.length > 0
      && cond.conditionStems.some((cs) => r.allStems.has(cs) && !r.negatedConditionStems.has(cs));
    if (!preservesCondition) out.push(`${w} (evidence: conditional prohibition on ${cond.verb})`);
  }

  // Plain modality flips (mandatory shall/must/will/required vs permissive may/can/should/could/optional).
  const rm = obligationStrength(requirement);
  const em = obligationStrength(evidence);
  let modalityFlagged = false;
  for (const [k, rv] of rm.permissiveByVerb) {
    const evMatch = em.mandatoryByVerb.get(k);
    if (evMatch && !em.permissiveByVerb.has(k)) {
      out.push(`${rv.modal} ${rv.verb} (evidence: ${evMatch.modal} ${evMatch.verb})`);
      modalityFlagged = true;
    }
  }
  for (const [k, rv] of rm.mandatoryByVerb) {
    const evMatch = em.permissiveByVerb.get(k);
    if (evMatch && !em.mandatoryByVerb.has(k)) {
      out.push(`${rv.modal} ${rv.verb} (evidence: ${evMatch.modal} ${evMatch.verb})`);
      modalityFlagged = true;
    }
  }
  if (!modalityFlagged) {
    const reqOnlyPerm = rm.permissiveModals.length > 0 && rm.mandatoryModals.length === 0;
    const reqOnlyMand = rm.mandatoryModals.length > 0 && rm.permissiveModals.length === 0;
    const evOnlyMand = em.mandatoryModals.length > 0 && em.permissiveModals.length === 0;
    const evOnlyPerm = em.permissiveModals.length > 0 && em.mandatoryModals.length === 0;
    if (reqOnlyPerm && evOnlyMand) out.push(`${rm.permissiveModals[0]} (evidence: ${em.mandatoryModals[0]})`);
    if (reqOnlyMand && evOnlyPerm) out.push(`${rm.mandatoryModals[0]} (evidence: ${em.permissiveModals[0]})`);
  }

  // Clock times (flat check with 12h↔24h equivalence, paired time+zone check, and clause-bound subject check).
  const evTimes = clauseTimes(evidence);
  for (const t of clockTimes(requirement)) {
    if (evTimes.length && !evTimes.some((et) => timesEquivalent(t, et))) out.push(t);
  }

  const evPairs = extractTimeZonePairs(ev);
  if (evPairs.length > 0) {
    for (const rp of extractTimeZonePairs(req)) {
      const ok = evPairs.some((ep) => timesEquivalent(rp.time, ep.time) && timeZoneMatches(rp.zone, ep.zone));
      if (!ok) out.push(rp.rawLabel);
    }
  }

  const evClauses = extractTimeClauses(ev);
  if (evClauses.length >= 2) {
    for (const rc of extractTimeClauses(req)) {
      if (!rc.subjects.size) continue;
      let bestOverlap = 0;
      let matched: TimeClause[] = [];
      for (const ec of evClauses) {
        let overlap = 0;
        for (const s of rc.subjects) if (ec.subjects.has(s)) overlap++;
        if (overlap > bestOverlap) { bestOverlap = overlap; matched = [ec]; }
        else if (overlap > 0 && overlap === bestOverlap) matched.push(ec);
      }
      if (bestOverlap === 0) continue;
      const matchedTimes = matched.flatMap((c) => c.times);
      for (const t of rc.times) {
        if (!matchedTimes.some((mt) => timesEquivalent(t, mt))) out.push(`${t} (evidence: ${[...new Set(matchedTimes)].join(', ')})`);
      }
      const matchedZones = matched.flatMap((c) => c.zones);
      if (matchedZones.length > 0) {
        for (const rz of rc.zones) {
          if (!matchedZones.some((ez) => timeZoneMatches(rz, ez))) out.push(rz.label);
        }
      }
    }
  }

  return [...new Set(out)];
}

function isSupported(requirement: string, evidence: string): { ok: boolean; overlap: number; figures?: string[]; contradicted?: string[] } {
  const figures = unsupportedFigures(requirement, evidence);
  if (figures.length) {
    return { ok: false, overlap: Math.round(supportOverlap(requirement, evidence) * 100) / 100, figures };
  }
  const contradicted = contradictedTerms(requirement, evidence);
  if (contradicted.length) {
    return { ok: false, overlap: Math.round(supportOverlap(requirement, evidence) * 100) / 100, contradicted };
  }
  const overlap = supportOverlap(requirement, evidence);
  const reqWords = new Set(contentWords(requirement));
  const shared = [...reqWords].filter((w) => new Set(contentWords(evidence)).has(w)).length;
  return { ok: overlap >= MIN_SUPPORT || shared >= 3, overlap: Math.round(overlap * 100) / 100 };
}

// ─── locating a quote ────────────────────────────────────────────────────────

interface PreparedDoc extends MatrixSourceDoc {
  norm: string;
  map: number[];
  /** `norm` with every space removed ("10:00 EST" ≡ "10:00EST"), mapped to `norm` indices. */
  squashed: string;
  squashMap: number[];
}

function prepare(docs: MatrixSourceDoc[]): PreparedDoc[] {
  return docs.filter((d) => (d.text || '').trim()).map((d) => {
    const { norm, map } = normalizeWithMap(d.text);
    const sq: string[] = [];
    const sqMap: number[] = [];
    for (let i = 0; i < norm.length; i++) if (norm[i] !== ' ') { sq.push(norm[i]); sqMap.push(i); }
    return { ...d, norm, map, squashed: sq.join(''), squashMap: sqMap };
  });
}

/** Find the segments in order in `hay`; returns [start, endExclusive] in hay indices. */
function findInOrder(hay: string, segs: string[]): [number, number] | null {
  let cursor = 0;
  let start = -1;
  for (const s of segs) {
    const at = hay.indexOf(s, cursor);
    if (at < 0) return null;
    if (start < 0) start = at;
    cursor = at + s.length;
  }
  return [start, cursor];
}

function locate(quote: string, docs: PreparedDoc[]): { status: 'verified_exact' | 'verified_normalized' | null; hits: EvidenceLocation[] } {
  const q = quote.trim();
  const exact: EvidenceLocation[] = [];
  for (const d of docs) {
    const at = d.text.indexOf(q);
    if (q.length >= 20 && at >= 0) {
      exact.push({ document_id: d.document_id, filename: d.filename, role: d.role, char_start: at, char_end: at + q.length });
    }
  }
  if (exact.length) return { status: 'verified_exact', hits: exact };

  const segs = quoteSegments(q);
  if (!segs.length || !segs.some((s) => s.length >= 20)) return { status: null, hits: [] };
  const norm: EvidenceLocation[] = [];
  const squashedSegs = segs.map((x) => x.replace(/ /g, ''));
  for (const d of docs) {
    let range = findInOrder(d.norm, segs);
    if (!range) {
      // Whitespace-only difference (the model added/removed a space).
      const sq = findInOrder(d.squashed, squashedSegs);
      if (sq) range = [d.squashMap[sq[0]], d.squashMap[sq[1] - 1] + 1];
    }
    if (range) {
      norm.push({
        document_id: d.document_id, filename: d.filename, role: d.role,
        char_start: d.map[range[0]], char_end: d.map[range[1] - 1] + 1,
      });
    }
  }
  return norm.length ? { status: 'verified_normalized', hits: norm } : { status: null, hits: [] };
}

/** Best single source sentence for a paraphrased quote (≥60% of its content words). */
function bestParaphraseSentence(quote: string, docs: PreparedDoc[]): { loc: EvidenceLocation; sentence: string } | null {
  const qw = [...new Set(contentWords(quote))];
  if (qw.length < 4) return null;
  let best: { score: number; loc: EvidenceLocation; sentence: string } | null = null;
  for (const d of docs) {
    const re = /[^.;:\n]+(?:[.;:](?!\d)|\n|$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(d.text))) {
      const sentence = m[0].trim();
      if (sentence.length < 20) continue;
      const sw = new Set(contentWords(sentence));
      const score = qw.filter((w) => sw.has(w)).length / qw.length;
      if (!best || score > best.score) {
        const start = m.index + m[0].indexOf(sentence);
        best = { score, sentence, loc: { document_id: d.document_id, filename: d.filename, role: d.role, char_start: start, char_end: start + sentence.length } };
      }
    }
  }
  return best && best.score >= 0.6 ? { loc: best.loc, sentence: best.sentence } : null;
}

// ─── section verification ────────────────────────────────────────────────────

const NON_SECTIONS = /^(unknown|n\/?a|none|null|-|—|not specified|unspecified)$/i;

/** Rough "shape" of a label so a sibling heading of the same kind can be detected. */
function labelShape(label: string): string {
  return label.replace(/[A-Za-z]+/g, 'A').replace(/\d+/g, '9');
}

/**
 * A claimed section is verified only when the DOCUMENT establishes it as the heading
 * enclosing the evidence: the label occurs at the start of a line before the quote,
 * and no sibling heading of the same shape sits between it and the quote (otherwise
 * it is a table-of-contents entry or a different section).
 */
export function sectionEstablished(label: string, doc: MatrixSourceDoc, quoteStart: number): boolean {
  const l = label.trim().replace(/^section\s+/i, '');
  if (!l || NON_SECTIONS.test(l)) return false;
  const esc = l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const head = new RegExp(`(?:^|\\n)[ \\t]*(?:section[ \\t]+)?${esc}(?![\\w.])`, 'gi');
  const before = doc.text.slice(0, quoteStart);
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = head.exec(before))) last = m.index;
  if (last < 0) return false;
  const shape = labelShape(l);
  const between = before.slice(last + 1);
  const sibling = /(?:^|\n)[ \t]*(?:section[ \t]+)?([A-Za-z]{0,2}\.?\d+(?:\.\d+)*[A-Za-z]?|[A-Z](?=[ \t]+-))(?![\w.])/g;
  while ((m = sibling.exec(between))) {
    const cand = m[1];
    if (cand.toLowerCase() !== l.toLowerCase() && labelShape(cand) === shape) return false;
  }
  return true;
}

// ─── the gate ────────────────────────────────────────────────────────────────

export interface VerifyMatrixOptions {
  /** True when some documents were unreadable/partial — a missing quote may live there. */
  sourceIncomplete?: boolean;
}

function docMatchesClaim(claim: string, loc: EvidenceLocation): boolean {
  const c = normalize(claim).replace(/[+_]/g, ' ');
  const f = normalize(loc.filename).replace(/[+_]/g, ' ');
  return !!c && (f.includes(c) || c.includes(f) || normalize(loc.document_id) === c);
}

export function verifyComplianceMatrix<T extends CandidateRow>(
  rows: T[],
  docs: MatrixSourceDoc[],
  opts: VerifyMatrixOptions = {},
): MatrixVerificationResult<T> {
  const prepared = prepare(docs);
  const requirements: VerifiedRow<T>[] = [];
  const interpretations: InterpretedRow<T>[] = [];
  const withheld: WithheldRow<T>[] = [];
  const quoteCounts: Partial<Record<QuoteStatus, number>> = {};
  const withheldCounts: Partial<Record<WithheldReason, number>> = {};
  let sectionsWithheld = 0;

  const withhold = (row: T, reason: WithheldReason, v: RowVerification) => {
    withheld.push({ ...row, withheld_reason: reason, verification: v });
    withheldCounts[reason] = (withheldCounts[reason] ?? 0) + 1;
  };

  for (const row of rows) {
    const quote = String(row.source_quote ?? '').trim();
    const claimedSection = String(row.section ?? '').trim();
    const hasSectionClaim = !!claimedSection && !NON_SECTIONS.test(claimedSection);
    const base: RowVerification = {
      quote_status: 'no_source_quote', found_in: [], section_status: hasSectionClaim ? 'withheld_unverified' : 'not_claimed',
      ...(hasSectionClaim ? { section_claimed: claimedSection } : {}), support_overlap: 0, page: null,
    };

    if (!quote) {
      quoteCounts.no_source_quote = (quoteCounts.no_source_quote ?? 0) + 1;
      withhold(row, 'no_source_quote', base);
      continue;
    }

    const found = locate(quote, prepared);
    if (found.status) {
      // A claimed document must be the one holding the evidence.
      const claim = String(row.source_doc ?? '').trim();
      if (claim && !found.hits.some((h) => docMatchesClaim(claim, h))) {
        const v = { ...base, quote_status: 'source_mismatch' as const, found_in: found.hits };
        quoteCounts.source_mismatch = (quoteCounts.source_mismatch ?? 0) + 1;
        withhold(row, 'source_mismatch', v);
        continue;
      }
      quoteCounts[found.status] = (quoteCounts[found.status] ?? 0) + 1;
      const support = isSupported(String(row.requirement ?? ''), quote);
      const sectionOk =
        hasSectionClaim &&
        found.hits.some((h) => {
          const d = prepared.find((p) => p.document_id === h.document_id);
          return !!d && sectionEstablished(claimedSection, d, h.char_start);
        });
      const v: RowVerification = {
        ...base,
        quote_status: found.status,
        found_in: found.hits,
        support_overlap: support.overlap,
        ...(support.figures ? { unsupported_figures: support.figures } : {}),
        ...(support.contradicted ? { contradicted_terms: support.contradicted } : {}),
        section_status: !hasSectionClaim ? 'not_claimed' : sectionOk ? 'verified' : 'withheld_unverified',
        ...(hasSectionClaim && !sectionOk ? { section_claimed: claimedSection } : { section_claimed: undefined }),
      };
      if (v.section_claimed === undefined) delete v.section_claimed;
      if (!support.ok) { withhold(row, 'quote_does_not_support_requirement', v); continue; }
      if (hasSectionClaim && !sectionOk) sectionsWithheld++;
      const { section: _drop, ...rest } = row;
      void _drop;
      const primary = found.hits.find((h) => h.role !== 'notice_description') ?? found.hits[0];
      requirements.push({
        ...(rest as Omit<T, 'section'>),
        ...(sectionOk ? { section: claimedSection } : {}),
        source_doc: primary.filename,
        verification: v,
      });
      continue;
    }

    // Not in the source. A paraphrase with a clearly-matching sentence becomes an
    // INTERPRETATION carrying the real sentence; anything else is withheld.
    const para = bestParaphraseSentence(quote, prepared);
    if (para) {
      const support = isSupported(String(row.requirement ?? ''), para.sentence);
      const d = prepared.find((p) => p.document_id === para.loc.document_id)!;
      const sectionOk = hasSectionClaim && sectionEstablished(claimedSection, d, para.loc.char_start);
      const v: RowVerification = {
        ...base, quote_status: 'paraphrase', found_in: [para.loc], support_overlap: support.overlap,
        ...(support.figures ? { unsupported_figures: support.figures } : {}),
        ...(support.contradicted ? { contradicted_terms: support.contradicted } : {}),
        section_status: !hasSectionClaim ? 'not_claimed' : sectionOk ? 'verified' : 'withheld_unverified',
      };
      if (sectionOk) delete v.section_claimed;
      quoteCounts.paraphrase = (quoteCounts.paraphrase ?? 0) + 1;
      if (!support.ok) { withhold(row, 'quote_does_not_support_requirement', v); continue; }
      if (hasSectionClaim && !sectionOk) sectionsWithheld++;
      const { section: _s, source_quote: _q, ...rest } = row;
      void _s; void _q;
      interpretations.push({
        ...(rest as Omit<T, 'section' | 'source_quote'>),
        ...(sectionOk ? { section: claimedSection } : {}),
        source_evidence: para.sentence,
        model_paraphrase: quote,
        source_doc: para.loc.filename,
        verification: v,
      });
      continue;
    }

    const reason: WithheldReason = opts.sourceIncomplete ? 'source_unavailable' : 'unverifiable';
    quoteCounts[reason] = (quoteCounts[reason] ?? 0) + 1;
    withhold(row, reason, { ...base, quote_status: reason });
  }

  return {
    requirements,
    interpretations,
    withheld,
    summary: {
      method: 'deterministic_source_text_match',
      candidates_total: rows.length,
      requirements_verified: requirements.length,
      interpretations: interpretations.length,
      candidates_withheld: withheld.length,
      withheld_by_reason: withheldCounts,
      sections_withheld: sectionsWithheld,
      quote_status_counts: quoteCounts,
    },
  };
}
