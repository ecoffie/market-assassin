/**
 * Capability Statement Rebuild v1: the FACT SHEET (tasks/capability-statement-rebuild-v1-design.md §3).
 *
 * Every fact the statement may state, built deterministically from data, each with an id, a value, its source and a
 * link. The LLM never supplies facts: it writes prose that cites these ids, and validate.ts drops any sentence that
 * says something the cited facts do not. PURE: the run function (next PR) fetches the inputs; nothing here does I/O.
 *
 * Sources: the SAM entity record, the firm's award rows from the warehouse, the target agency's buying in the firm's
 * codes, and the customer's uploaded current statement (its own claims, cited as the upload).
 * Unknown is never zero: an award history that could not be read is `unknown`, never an empty list of 0 awards.
 */

export type AwardValueLabel = 'obligated' | 'current award amount' | 'ceiling';

export type FactSource = 'sam_entity' | 'award' | 'agency_buying' | 'upload';

export type FactKind =
  | 'legal_name' | 'uei' | 'cage' | 'naics' | 'psc' | 'certification' | 'business_type' | 'poc' | 'website'
  | 'award' | 'agency_spend' | 'agency_set_aside' | 'upload_claim';

export interface Fact {
  id: string;
  kind: FactKind;
  source: FactSource;
  /** Human-readable value, exactly as the statement may state it. */
  text: string;
  /** Structured values the validator checks against (numbers, agencies, codes, contract numbers). */
  numbers?: number[];
  agencies?: string[];
  codes?: string[];
  contractNumbers?: string[];
  /** For certification facts: may the statement say "SBA-certified"? Only with a current dated SBA record. */
  sbaCertified?: boolean;
  /** For award facts: the label of the ONE value in `numbers` (obligated / current award amount / ceiling). */
  valueLabel?: AwardValueLabel | null;
  /** Notes-card metadata only (never printed on the statement): e.g. the SBA record's exit date. */
  meta?: Record<string, string>;
  url?: string | null;
  /** Source record id (award id, notice id, upload document id). */
  recordId?: string | null;
}

// ---------- inputs (what the run function hands over) ----------

export interface SamInput {
  uei: string;
  legalName: string | null;
  cage?: string | null;
  primaryNaics?: string | null;
  naics?: Array<{ code: string; description?: string | null }>;
  psc?: Array<{ code: string; description?: string | null }>;
  /** SBA certification records (lookup_sam_entity certification_status). */
  certifications?: Array<{ program: string; status: string; basis?: string; exit?: string | null }>;
  /** SAM self-identified business types (VOSB / SDVOSB / WOSB ...). */
  businessTypes?: string[];
  pocs?: Array<{ name?: string; title?: string; email?: string; phone?: string; type?: string }>;
  website?: string | null;
}

export interface AwardInput {
  awardId: string;
  piid: string | null;
  parentPiid?: string | null;
  agency: string | null;
  subAgency?: string | null;
  description: string | null;
  naics?: string | null;
  psc?: string | null;
  obligated?: number | null;
  currentValue?: number | null;
  ceiling?: number | null;
  start?: string | null;
  end?: string | null;
}

export interface AgencyBuyingInput {
  agency: string;
  /** The agency's obligations in the firm's codes (null = not reported). */
  spend?: Array<{ code: string; amount: number | null; fiscalYear?: number | null }>;
  /** Set-aside use in those codes, e.g. { label: 'Small Business Set-Aside', share: 0.42 }. */
  setAsides?: Array<{ label: string; share: number | null }>;
  /** Firms that hold the agency's work in these codes (names, as the data spells them). */
  incumbents?: string[];
}

export interface UploadInput {
  documentId: string;
  fileName: string;
  /** Claims the customer's own statement makes (from the vault parser), one per line. */
  claims: string[];
}

export type AwardHistory = { state: 'known'; awards: AwardInput[] } | { state: 'unknown'; reason: string };

export interface FactSheetInput {
  sam: SamInput;
  history: AwardHistory;
  agencyBuying?: AgencyBuyingInput | null;
  upload?: UploadInput | null;
}

export interface FactSheet {
  facts: Fact[];
  byId: Map<string, Fact>;
  history: { state: 'known'; count: number; thin: boolean } | { state: 'unknown'; reason: string };
}

/** Fewer than this many awards in the firm's record reads as thin history (marked, never padded). */
export const THIN_HISTORY_MAX = 2;

// ---------- certification wording (one wording everywhere) ----------

/**
 * "<program>: SBA-certified (active SBA record)" only when SAM relays a current dated SBA record; everything else is
 * "Listed in SAM as <type>; SBA certification not confirmed here". Never "self-certified". No date on the statement
 * (output rule: no dates); the record's exit date is returned for the notes card only.
 */
export function certificationText(program: string, status: string, basis?: string, exit?: string | null): { text: string; sbaCertified: boolean; exit?: string } | null {
  if (status === 'not_listed' || status === 'inactive') return null;
  if (status === 'active' && basis && basis !== 'none' && exit) {
    return { text: `${program}: SBA-certified (active SBA record)`, sbaCertified: true, exit };
  }
  return { text: `Listed in SAM as ${program}; SBA certification not confirmed here`, sbaCertified: false };
}

// ---------- building ----------

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const clean = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

export function awardContractNumber(a: Pick<AwardInput, 'piid' | 'parentPiid'>): string | null {
  const piid = clean(a.piid);
  const parent = clean(a.parentPiid);
  if (!piid) return null;
  return parent && parent.toUpperCase() !== piid.toUpperCase() ? `${piid} (order under ${parent})` : piid;
}

/** The award's value with its label (obligated / current award amount / ceiling); null when none was reported. */
export function awardValue(a: AwardInput): { amount: number; label: AwardValueLabel } | null {
  if (typeof a.obligated === 'number' && Number.isFinite(a.obligated)) return { amount: a.obligated, label: 'obligated' };
  if (typeof a.currentValue === 'number' && Number.isFinite(a.currentValue)) return { amount: a.currentValue, label: 'current award amount' };
  if (typeof a.ceiling === 'number' && Number.isFinite(a.ceiling)) return { amount: a.ceiling, label: 'ceiling' };
  return null;
}

export function buildFactSheet(input: FactSheetInput): FactSheet {
  const facts: Fact[] = [];
  const add = (f: Fact) => facts.push(f);
  const s = input.sam;

  if (clean(s.legalName)) add({ id: 'sam.legal_name', kind: 'legal_name', source: 'sam_entity', text: clean(s.legalName) });
  add({ id: 'sam.uei', kind: 'uei', source: 'sam_entity', text: `UEI: ${s.uei}`, codes: [s.uei] });
  if (clean(s.cage)) add({ id: 'sam.cage', kind: 'cage', source: 'sam_entity', text: `CAGE: ${clean(s.cage)}`, codes: [clean(s.cage)] });
  const naics = [...(s.naics ?? [])].sort((a, b) => Number(b.code === s.primaryNaics) - Number(a.code === s.primaryNaics));
  for (const n of naics) {
    add({ id: `sam.naics.${n.code}`, kind: 'naics', source: 'sam_entity', text: `NAICS ${n.code}${n.code === s.primaryNaics ? ' (primary)' : ''}${n.description ? ` ${clean(n.description)}` : ''}`, codes: [n.code] });
  }
  for (const p of s.psc ?? []) add({ id: `sam.psc.${p.code}`, kind: 'psc', source: 'sam_entity', text: `PSC ${p.code}${p.description ? ` ${clean(p.description)}` : ''}`, codes: [p.code] });
  for (const c of s.certifications ?? []) {
    const w = certificationText(c.program, c.status, c.basis, c.exit);
    if (w) add({ id: `sam.cert.${slug(c.program)}`, kind: 'certification', source: 'sam_entity', text: w.text, sbaCertified: w.sbaCertified, ...(w.exit ? { meta: { sba_record_exit: w.exit } } : {}) });
  }
  for (const t of s.businessTypes ?? []) {
    if ((s.certifications ?? []).some((c) => c.program === t)) continue;
    add({ id: `sam.type.${slug(t)}`, kind: 'business_type', source: 'sam_entity', text: `Listed in SAM as ${t}; SBA certification not confirmed here`, sbaCertified: false });
  }
  const poc = (s.pocs ?? []).find((p) => p.name);
  if (poc) add({ id: 'sam.poc', kind: 'poc', source: 'sam_entity', text: [poc.name, poc.title, poc.email, poc.phone].filter(Boolean).join(', ') });
  if (clean(s.website)) add({ id: 'sam.website', kind: 'website', source: 'sam_entity', text: `Website: ${clean(s.website)}` });

  let history: FactSheet['history'];
  if (input.history.state === 'unknown') {
    history = { state: 'unknown', reason: input.history.reason };
  } else {
    for (const a of input.history.awards) {
      const v = awardValue(a);
      const num = awardContractNumber(a);
      const agency = clean(a.subAgency) || clean(a.agency);
      add({
        id: `award.${a.awardId}`, kind: 'award', source: 'award', recordId: a.awardId,
        url: /^CONT_(AWD|IDV)_/i.test(a.awardId) ? `https://www.usaspending.gov/award/${a.awardId}` : null,
        text: [agency, clean(a.description), v ? `${money(v.amount)} ${v.label}` : null, num].filter(Boolean).join(' | '),
        // ONE value, the labelled one awardValue picked: a sentence may never state the ceiling as the award's value.
        numbers: v ? [v.amount] : [],
        valueLabel: v?.label ?? null,
        agencies: [clean(a.agency), clean(a.subAgency)].filter(Boolean),
        codes: [clean(a.naics), clean(a.psc)].filter(Boolean),
        contractNumbers: [clean(a.piid), clean(a.parentPiid)].filter(Boolean),
      });
    }
    history = { state: 'known', count: input.history.awards.length, thin: input.history.awards.length <= THIN_HISTORY_MAX };
  }

  const ab = input.agencyBuying;
  if (ab) {
    for (const sp of ab.spend ?? []) {
      if (sp.amount == null) continue; // not reported: no fact (never a zero)
      add({ id: `agency.spend.${sp.code}`, kind: 'agency_spend', source: 'agency_buying', text: `${ab.agency} obligated ${money(sp.amount)} in ${sp.code}${sp.fiscalYear ? ` (FY${sp.fiscalYear})` : ''}`, numbers: [sp.amount], agencies: [ab.agency], codes: [sp.code] });
    }
    for (const sa of ab.setAsides ?? []) {
      if (sa.share == null) continue;
      add({ id: `agency.setaside.${slug(sa.label)}`, kind: 'agency_set_aside', source: 'agency_buying', text: `${ab.agency} used ${sa.label} on ${(sa.share * 100).toFixed(0)}% of this work`, numbers: [Number((sa.share * 100).toFixed(0))], agencies: [ab.agency] });
    }
  }

  const up = input.upload;
  if (up) {
    up.claims.map(clean).filter(Boolean).forEach((c, i) => add({ id: `upload.${i + 1}`, kind: 'upload_claim', source: 'upload', text: c, recordId: up.documentId, ...extractStructured(c) }));
  }

  return { facts, byId: new Map(facts.map((f) => [f.id, f])), history };
}

/** For a customer's own claim: the numbers / codes / contract numbers it states, so a sentence citing it may repeat them. */
function extractStructured(text: string): Pick<Fact, 'numbers' | 'codes' | 'contractNumbers'> {
  return { numbers: numbersIn(text), codes: codesIn(text), contractNumbers: contractNumbersIn(text) };
}

// ---------- shared token extraction (also used by the validator) ----------

/** Dollar amounts and plain numbers (≥ 2 digits or with a decimal/unit), as numbers. "$1.25M" → 1250000. */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const re = /\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(million|billion|thousand|[mkb])?\b(%)?/gi;
  for (const m of text.matchAll(re)) {
    const raw = m[1]!.replace(/,/g, '');
    let n = Number(raw);
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'million' || unit === 'm') n *= 1e6;
    else if (unit === 'billion' || unit === 'b') n *= 1e9;
    else if (unit === 'thousand' || unit === 'k') n *= 1e3;
    const isMoney = m[0].includes('$') || unit;
    if (!isMoney && !m[3] && raw.length < 2) continue; // single digits ("3 offices") are counted below
    out.push(n);
  }
  // Small counts ("3 contracts", "five years" is words and not checked): a bare 1-digit count is a claim too.
  for (const m of text.matchAll(/\b(\d)\s+(?:awards?|contracts?|orders?|agencies|years?|projects?|offices?|locations?)\b/gi)) out.push(Number(m[1]));
  return out;
}

/** NAICS (6 digits) and PSC (4 characters with a digit, or a 4-digit product code). */
export function codesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(\d{6})\b/g)) out.add(m[1]!);
  for (const m of text.matchAll(/\b(?:PSC|NAICS)\s*:?\s*([A-Z0-9]{4,6})\b/gi)) out.add(m[1]!.toUpperCase());
  for (const m of text.matchAll(/\b([A-Z]\d[A-Z0-9]{2})\b/g)) out.add(m[1]!);
  return [...out];
}

/** Contract-number-shaped tokens: 8+ letters/digits with both, optionally dashed (W912DY-20-C-0001). */
export function contractNumbersIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b([A-Z0-9]{2,}(?:-[A-Z0-9]+){2,}|[A-Z]{1,6}\d[A-Z0-9]{6,})\b/g)) {
    const t = m[1]!;
    if (/[A-Z]/.test(t) && /\d/.test(t) && t.replace(/-/g, '').length >= 8) out.add(t);
  }
  return [...out];
}
