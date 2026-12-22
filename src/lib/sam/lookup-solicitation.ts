/**
 * Historical solicitation lookup — corpus + caller history, not FIND.
 *
 * Closed ≠ gone. Does not scan sow_text. Does not call external APIs.
 * Reuses #1557 resolveCanonicalSolicitation for identifiers and family upgrade.
 */
import {
  noticeTextNote,
  readNoticeText,
  statusWithNoticeText,
  type NoticeTextFinding,
  type NoticeTextStatus,
} from '@/lib/sam/notice-text-status';
import { findNewerVersion, findNewerVersionChecked, newerVersionNote, type NewerVersion } from '@/lib/sam/newer-version';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { canonicalListingKey } from '@/lib/opportunities/canonical-listing';
import { isValidDodaac } from '@/lib/gov-contacts/agency-key';
import { extractNoticePoc } from '@/lib/proposal/notice-poc';
import {
  classifySolicitationIntent,
  extractIdentifierTokens,
  namedProgramTokens,
  type SolicitationIntent,
} from '@/lib/sam/solicitation-intent';
import {
  extractLotDeadlines,
  lotDeadlinesConflict,
  type DeadlineConflictReason,
  type LotDeadline,
} from '@/lib/sam/notice-identity';
import {
  classifyDescriptionHit,
  deriveSolicitationStatus,
  extractAmendmentLabel,
  isNoticeUuid,
  normalizeNoticeUuid,
  resolveCanonicalSolicitation,
  resolveSolicitation,
  selectCanonicalVersion,
  type CanonicalSolicitation,
  type SolicitationStatus,
  type SolicitationVersionRow,
} from '@/lib/sam/resolve-solicitation';

export const LOOKUP_CANDIDATE_CAP = 50;
export const LOOKUP_HISTORY_CAP = 200;

const LOOKUP_COLS =
  'notice_id,solicitation_number,title,department,sub_tier,office,naics_code,psc_code,set_aside_description,notice_type,posted_date,response_deadline,archive_date,active,description,ui_link,agency_hierarchy,office_address,points_of_contact';

export type LookupKind = 'RESOLVED_SOLICITATION' | 'MATCHED_CANDIDATE';
export type AwardStatus = 'AWARD_KNOWN' | 'AWARD_NOT_ESTABLISHED';
export type WhyMatched =
  | 'user_pursuit'
  | 'exact_identifier'
  /** The notice only MENTIONS the queried id (e.g. "previously provided by Notice ID X"). Never identity. */
  | 'description_mention'
  | 'exact_title'
  | 'program_acronym'
  | 'buyer_capability_date'
  | 'strong_title'
  | 'weaker_token'
  | 'filename';

export type LookupDb = Pick<SupabaseClient, 'from'>;

export interface LookupSolicitationInput {
  query: string;
  /** Session identity — never a model-supplied email. */
  userEmail?: string | null;
  /** After "yes that's the one" — UUID or solicitation token. */
  confirm_notice_id?: string | null;
  client?: LookupDb;
  now?: Date;
}

export interface LookupContact {
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface LookupItem {
  kind: LookupKind;
  title: string | null;
  identifiers: string[];
  status: SolicitationStatus;
  award_status: AwardStatus;
  latest_amendment: string | null;
  response_deadline: string | null;
  posted_date: string | null;
  archive_date: string | null;
  buyer: string | null;
  office_dodaac: string | null;
  naics: string | null;
  psc: string | null;
  contact: LookupContact | null;
  notice_id: string;
  why_matched: WhyMatched[];
  provenance: string;
  not_biddable: boolean;
  /**
   * What this version's own text says when it overrides its dates: withdrawn (no longer valid / canceled / replaced)
   * or restricted (existing vehicle holders only / sole source). Absent when the text changes nothing.
   */
  notice_text?: { withdrawn: boolean; restricted: boolean; findings: NoticeTextFinding[]; note: string };
  /** Set when the notice text could not be read: whether it was withdrawn or restricted is UNKNOWN. */
  notice_text_unavailable?: true;
  version_count: number;
  deadline_conflict: boolean;
  deadline_conflict_reasons: DeadlineConflictReason[];
  lot_deadlines: LotDeadline[];
  /**
   * #3279: set only when the user looked up an OLDER notice (by UUID or SAM.gov link) and a newer version of the same
   * solicitation number exists. The item itself stays the exact record (#1557); this is a disclosure.
   */
  newer_version?: NewerVersion;
  /** Plain-English disclosure to say when newer_version is set. */
  newer_version_note?: string;
  /** The family read for newer versions failed: the latest text is unknown, so an open record is unknown (#3607). */
  latest_version_unchecked?: true;
  latest_version_note?: string;
}

export interface LookupSolicitationResult {
  intent: SolicitationIntent;
  query: string;
  items: LookupItem[];
  next_prompt: string | null;
  host_rules: string[];
  _meta: {
    grounded: boolean;
    candidate_count: number;
    collapsed_count: number;
    history_matches: number;
    corpus_matches: number;
    rows_before_collapse: number;
    db_ms: number;
    sow_text_used: false;
    external_api: false;
  };
}

type LookupRow = SolicitationVersionRow & {
  agency_hierarchy?: string | null;
  office_address?: unknown;
  points_of_contact?: unknown;
};

const STOP = new Set([
  'the', 'and', 'or', 'a', 'an', 'of', 'for', 'to', 'in', 'on', 'with', 'is', 'are',
  'that', 'this', 'i', 'we', 'my', 'our', 'me', 'can', 'you', 'find', 'it', 'at',
  'bid', 'submitted', 'proposal', 'recently', 'last', 'month', 'week', 'old',
  'previous', 'happened', 'what', 'show', 'solicitation', 'opportunities',
  'opportunity', 'navy', 'want', 'work', 'sell', 'available',
]);

const CAPABILITY_HINTS = [
  'manufacturing', 'construction', 'cyber', 'cybersecurity', 'roofing', 'janitorial',
  'hvac', 'staffing', 'logistics', 'engineering', 'software',
];

function dbFromEnv(): LookupDb | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function escapeIlike(token: string): string {
  return token.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function dateMs(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

export interface LookupNeedles {
  identifiers: string[];
  acronyms: string[];
  capability: string[];
  buyerGeo: string[];
  buyerOrg: string[];
  recentlyDays: number | null;
  tokens: string[];
}

export function parseLookupQuery(raw: string): LookupNeedles {
  const q = String(raw || '').trim();
  const identifiers = extractIdentifierTokens(q);
  const acronyms = namedProgramTokens(q);
  const buyerGeo: string[] = [];
  if (/indian\s+head/i.test(q)) buyerGeo.push('Indian Head');
  const atPlace = q.match(/\bat\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,3})\b/);
  if (atPlace && !/indian\s+head/i.test(atPlace[1])) buyerGeo.push(atPlace[1]);
  const buyerOrg: string[] = [];
  if (/\bnavy\b/i.test(q)) buyerOrg.push('NAVY');
  if (/\bnswc\b/i.test(q)) buyerOrg.push('NSWC');
  if (/\bnavsea\b/i.test(q)) buyerOrg.push('NAVSEA');
  const capability = CAPABILITY_HINTS.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(q));
  // "Navy janitorial services Norfolk": a capability plus a bare proper noun is
  // the buyer place even without "at". Only with a capability — the place is
  // used solely to narrow a capability title search, never alone.
  if (capability.length && !buyerGeo.length) {
    for (const m of q.matchAll(/\b[A-Z][a-z]{2,}\b/g)) {
      const w = m[0].toLowerCase();
      if (STOP.has(w) || CAPABILITY_HINTS.includes(w)) continue;
      buyerGeo.push(m[0]);
      if (buyerGeo.length >= 2) break;
    }
  }
  let recentlyDays: number | null = null;
  if (/\blast month\b|\blast week\b/i.test(q)) recentlyDays = 45;
  else if (/\brecently\b|\brecent\b/i.test(q)) recentlyDays = 120;
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const rawTok of q.split(/[\s,;/]+/)) {
    const w = rawTok.trim().toLowerCase().replace(/[^a-z0-9&-]/g, '');
    if (w.length < 3 || STOP.has(w) || seen.has(w)) continue;
    seen.add(w);
    tokens.push(w);
    if (tokens.length >= 8) break;
  }
  return { identifiers, acronyms, capability, buyerGeo, buyerOrg, recentlyDays, tokens };
}

function listingKey(row: { notice_id?: string | null; solicitation_number?: string | null }): string {
  return canonicalListingKey({
    notice_id: row.notice_id ?? null,
    solicitation_number: row.solicitation_number ?? null,
  });
}

function officeCity(row: LookupRow): string {
  const addr = row.office_address;
  if (!addr || typeof addr !== 'object') return '';
  return String((addr as { city?: string }).city || '');
}

function dodaacFromSol(sol: string | null): string | null {
  const t = String(sol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const prefix = t.slice(0, 6);
  return isValidDodaac(prefix) ? prefix : null;
}

function awardStatusFor(row: LookupRow): AwardStatus {
  const nt = String(row.notice_type || '');
  if (/\baward\b/i.test(nt) && !/\bsolicitation\b/i.test(nt)) return 'AWARD_KNOWN';
  return 'AWARD_NOT_ESTABLISHED';
}

function contactFor(row: LookupRow): LookupContact | null {
  const poc = extractNoticePoc({ pointOfContact: row.points_of_contact });
  const p = poc.primary;
  if (!p || (!p.fullName && !p.email)) return null;
  return { name: p.fullName, email: p.email, phone: p.phone };
}

function identifiersFor(query: string, row: LookupRow, extra: string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (v: string | null | undefined) => {
    const t = String(v || '').trim();
    if (!t) return;
    const key = t.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  add(query);
  add(row.solicitation_number);
  add(row.notice_id);
  for (const x of extra) add(x);
  const rfp = row.description?.match(/\bN\d{5,}[A-Z0-9]*\b/i);
  if (rfp && classifyDescriptionHit(row, rfp[0]) === 'alias') add(rfp[0]);
  return out.filter((id) => id !== query || extractIdentifierTokens(query).length > 0 || isNoticeUuid(query));
}

/** Whole-word query tokens present in `text` ("masa" does not hit "Masan"). */
function tokenHits(text: string, tokens: string[]): number {
  const hay = String(text || '').toLowerCase();
  let n = 0;
  for (const t of tokens) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(hay)) n++;
  }
  return n;
}

/**
 * A title is a strong match when it carries most of the query's significant
 * words — one shared generic word ("services") is not a match.
 */
export const TITLE_TOKEN_COVERAGE = 0.6;
export function titleCoversQuery(text: string, tokens: string[]): boolean {
  if (!tokens.length) return false;
  const hits = tokenHits(text, tokens);
  if (tokens.length === 1) return hits === 1;
  return hits >= 2 && hits / tokens.length >= TITLE_TOKEN_COVERAGE;
}

/** Signals that come from the record itself matching the query — not who owns it. */
const MERIT: WhyMatched[] = [
  'exact_identifier', 'exact_title', 'program_acronym', 'filename', 'buyer_capability_date', 'strong_title',
];
export function hasOwnMerit(why: WhyMatched[]): boolean {
  return why.some((w) => MERIT.includes(w));
}

/**
 * Ownership is a tie-break, never relevance: larger than the recency nudge
 * (max 20) so a pursuit wins a tie, smaller than the smallest gap between two
 * relevance signal weights (50) so it cannot jump a relevance tier. Applied
 * only when the record already matches (hasOwnMerit).
 */
export const PURSUIT_TIE_BONUS = 30;

/**
 * The named buyer ("Navy") in the record's own hierarchy. A nudge, larger
 * than ownership: a Navy match outranks a non-Navy pursuit of the same
 * relevance. Only on records that already match (hasOwnMerit).
 */
export const BUYER_ORG_BONUS = 40;
export function buyerOrgHit(row: { agency_hierarchy?: string | null; sub_tier?: string | null }, needles: LookupNeedles): boolean {
  const hay = `${row.agency_hierarchy || ''} ${row.sub_tier || ''}`.toUpperCase();
  return needles.buyerOrg.some((o) => hay.includes(o));
}

export function whyMatchedFor(
  row: LookupRow,
  needles: LookupNeedles,
  flags: { fromHistory: boolean; fromFilename: boolean },
): WhyMatched[] {
  const why: WhyMatched[] = [];
  if (flags.fromHistory) why.push('user_pursuit');
  if (flags.fromFilename) why.push('filename');
  const title = (row.title || '').toUpperCase();
  const sol = (row.solicitation_number || '').toUpperCase();
  const desc = (row.description || '').toUpperCase();
  for (const id of needles.identifiers) {
    const u = id.toUpperCase();
    if (sol.includes(u) || desc.includes(u) || normalizeNoticeUuid(row.notice_id) === normalizeNoticeUuid(id)) {
      why.push('exact_identifier');
      break;
    }
  }
  for (const ac of needles.acronyms) {
    const token = `(${ac})`;
    if (title.includes(token.toUpperCase()) || new RegExp(`\\b${ac}\\b`, 'i').test(row.title || '')) {
      why.push('program_acronym');
      why.push('exact_title');
      break;
    }
  }
  const hier = String(row.agency_hierarchy || '');
  const geoHit = needles.buyerGeo.some((g) =>
    hier.toLowerCase().includes(g.toLowerCase()) || officeCity(row).toLowerCase().includes(g.toLowerCase()),
  );
  const capHit = needles.capability.some((c) => (row.title || '').toLowerCase().includes(c));
  if (geoHit && capHit) why.push('buyer_capability_date');
  else if (capHit || titleCoversQuery(row.title || '', needles.tokens)) why.push('strong_title');
  if (!hasOwnMerit(why)) why.push('weaker_token');
  return [...new Set(why)];
}

export function rankScore(why: WhyMatched[], posted: string | null, now: Date, buyerOrg = false): number {
  let score = 0;
  if (why.includes('exact_identifier')) score += 800;
  if (why.includes('description_mention')) score += 100;
  if (why.includes('exact_title') || why.includes('program_acronym')) score += 600;
  if (why.includes('filename')) score += 550;
  if (why.includes('buyer_capability_date')) score += 400;
  if (why.includes('strong_title')) score += 200;
  if (why.includes('weaker_token') && score === 0) score += 50;
  // Ownership only breaks ties among records that match on their own merits.
  if (why.includes('user_pursuit') && hasOwnMerit(why)) score += PURSUIT_TIE_BONUS;
  if (buyerOrg && hasOwnMerit(why)) score += BUYER_ORG_BONUS;
  const postedMs = dateMs(posted);
  if (Number.isFinite(postedMs) && postedMs > 0) {
    const ageDays = Math.max(0, (now.getTime() - postedMs) / 86400000);
    score += Math.max(0, 20 - ageDays / 30);
  }
  return score;
}

export function collapseLookupRows(rows: LookupRow[]): LookupRow[] {
  const byKey = new Map<string, LookupRow[]>();
  for (const r of rows) {
    const key = listingKey(r);
    if (!key) continue;
    const cur = byKey.get(key) || [];
    cur.push(r);
    byKey.set(key, cur);
  }
  const out: LookupRow[] = [];
  for (const group of byKey.values()) {
    const canonical = selectCanonicalVersion(group);
    if (canonical) out.push(canonical);
  }
  out.sort((a, b) => dateMs(b.posted_date) - dateMs(a.posted_date));
  return out;
}

/** The item fields for what the notice's own text says (nothing when it changes nothing). */
export function noticeTextFields(text: NoticeTextStatus): Pick<LookupItem, 'notice_text' | 'notice_text_unavailable'> {
  if (text.state === 'unavailable') return { notice_text_unavailable: true };
  const note = noticeTextNote(text);
  if (!note) return {};
  return { notice_text: { withdrawn: text.withdrawn, restricted: text.restricted, findings: text.findings, note } };
}

function toItem(
  row: LookupRow,
  kind: LookupKind,
  why: WhyMatched[],
  provenance: string,
  extraIds: string[],
  query: string,
  now: Date,
  versionCount: number,
  extras?: {
    deadline_conflict?: boolean;
    deadline_conflict_reasons?: DeadlineConflictReason[];
    lot_deadlines?: LotDeadline[];
  },
): LookupItem {
  const text = readNoticeText(row.description, row.solicitation_number);
  const { status, not_biddable } = statusWithNoticeText(deriveSolicitationStatus(row, now), text);
  const buyerLeaf = String(row.agency_hierarchy || '').split('.').filter(Boolean).pop()
    || row.sub_tier
    || row.department
    || null;
  const lot_deadlines = extras?.lot_deadlines ?? extractLotDeadlines(row.description || '');
  const lotConflict = lotDeadlinesConflict(row.response_deadline, lot_deadlines);
  const reasons = extras?.deadline_conflict_reasons
    ?? (lotConflict ? ['lot_due_dates'] satisfies DeadlineConflictReason[] : []);
  return {
    kind,
    title: row.title,
    identifiers: identifiersFor(query, row, extraIds),
    status,
    award_status: awardStatusFor(row),
    latest_amendment: extractAmendmentLabel(row.description),
    response_deadline: row.response_deadline,
    posted_date: row.posted_date,
    archive_date: row.archive_date,
    buyer: buyerLeaf,
    office_dodaac: dodaacFromSol(row.solicitation_number),
    naics: row.naics_code,
    psc: row.psc_code,
    contact: contactFor(row),
    notice_id: row.notice_id,
    why_matched: why,
    provenance,
    not_biddable,
    ...noticeTextFields(text),
    version_count: versionCount,
    deadline_conflict: extras?.deadline_conflict ?? lotConflict,
    deadline_conflict_reasons: reasons,
    lot_deadlines,
  };
}

export function pickHandoff(items: LookupItem[], historyOlder: boolean): string | null {
  const resolved = items.find((i) => i.kind === 'RESOLVED_SOLICITATION') ?? (items.length === 1 ? items[0] : null);
  if (!resolved) {
    if (items.length > 1) return 'Which of these is the one you mean?';
    return null;
  }
  if (historyOlder) {
    return 'You worked from an earlier stored version. Want me to show what changed?';
  }
  // Only a notice that has actually closed can be "awaiting an award". An unconfirmed (unknown) notice may still be
  // open, and one its own text withdrew has no award coming.
  const ended = resolved.status === 'closed' || resolved.status === 'archived';
  if (resolved.award_status === 'AWARD_NOT_ESTABLISHED' && resolved.not_biddable && ended && !resolved.notice_text?.withdrawn) {
    return "An award isn't in Mindy yet. Want me to check whether one has appeared?";
  }
  if (resolved.status === 'unknown') {
    return "I couldn't confirm this notice is still open. Want me to check its latest version on SAM.gov?";
  }
  if (resolved.contact?.name || resolved.contact?.email) {
    return 'I have the contracting contact. Want that?';
  }
  return null;
}

const HOST_RULES = [
  'This is lookup_solicitation — not find_opportunities. Do not call FIND.',
  'MATCHED_CANDIDATE is not identity. Never silently merge or pick the top hit as "the" solicitation.',
  'Same solicitation_number may collapse amendments; different numbers stay separate candidates.',
  'Closed/archived means not_biddable=true. Closed is not awarded. award_status is independent.',
  'If an item has notice_text, the notice\'s own latest words override its dates: say notice_text.note in plain words with its quote. A withdrawn notice (no longer valid, canceled, replaced) is not open; name the replacement if one is given. A restricted notice (existing vehicle holders only, or sole source) is not open to the customer unless they hold that vehicle.',
  'If an item has notice_text_unavailable, the notice text could not be read: say whether it is still valid is not confirmed. Never call it confirmed open. status unknown with not_biddable=true means unconfirmed, not closed: never call it closed, awarded or awaiting an award.',
  'After the user confirms ("yes, that\'s the one"), call lookup_solicitation with confirm_notice_id.',
  'Offer at most ONE next_prompt. Wait. Do not invent awards, debrief timing, or a post-award checklist. Do not auto-call paid tools.',
  'No web search for facts already returned.',
  'why_matched description_mention means the notice only MENTIONS the id the user gave (it cites another notice). Never present it as that solicitation, and never read its documents as the cited notice\'s.',
  'If an item has newer_version, it is an OLDER version: say newer_version_note plainly, never present its response_deadline as current, and offer to show the latest (lookup_solicitation with confirm_notice_id = newer_version.notice_id).',
];

async function fetchByNoticeIds(sb: LookupDb, ids: string[]): Promise<LookupRow[]> {
  const uniq = [...new Set(ids.map((id) => normalizeNoticeUuid(id)).filter(Boolean))];
  if (!uniq.length) return [];
  const rows: LookupRow[] = [];
  for (let i = 0; i < uniq.length; i += 50) {
    const chunk = uniq.slice(i, i + 50);
    const { data, error } = await sb.from('sam_opportunities').select(LOOKUP_COLS).in('notice_id', chunk).limit(LOOKUP_CANDIDATE_CAP);
    if (error) throw error;
    rows.push(...((data || []) as LookupRow[]));
  }
  return rows;
}

function withinRecent(row: LookupRow, days: number | null, now: Date): boolean {
  if (!days) return true;
  const cutoff = now.getTime() - days * 86400000;
  const posted = dateMs(row.posted_date);
  const deadline = dateMs(row.response_deadline);
  return posted >= cutoff || deadline >= cutoff;
}

async function searchTitleAcronym(sb: LookupDb, acronym: string): Promise<LookupRow[]> {
  const esc = escapeIlike(acronym);
  const { data, error } = await sb
    .from('sam_opportunities')
    .select(LOOKUP_COLS)
    .ilike('title', `%${esc}%`)
    .limit(LOOKUP_CANDIDATE_CAP);
  if (error) throw error;
  return (data || []) as LookupRow[];
}

async function searchTsvToken(sb: LookupDb, token: string): Promise<LookupRow[]> {
  const { data, error } = await sb
    .from('sam_opportunities')
    .select(LOOKUP_COLS)
    .textSearch('search_tsv', token, { type: 'plain' })
    .limit(LOOKUP_CANDIDATE_CAP);
  if (error) {
    return [];
  }
  return (data || []) as LookupRow[];
}

/**
 * Title capability AND buyer geography. Hierarchy/office city only after title
 * narrows — never an unbounded agency_hierarchy scan.
 */
async function searchCapabilityBuyer(sb: LookupDb, capability: string, geo: string): Promise<LookupRow[]> {
  const cap = escapeIlike(capability);
  const g = escapeIlike(geo);
  const { data, error } = await sb
    .from('sam_opportunities')
    .select(LOOKUP_COLS)
    .ilike('title', `%${cap}%`)
    .or(`agency_hierarchy.ilike.%${g}%,office_address->>city.ilike.%${g}%,sub_tier.ilike.%${g}%`)
    .limit(LOOKUP_CANDIDATE_CAP);
  if (error) throw error;
  return (data || []) as LookupRow[];
}

async function searchHistory(
  sb: LookupDb,
  email: string,
  needles: LookupNeedles,
): Promise<{ noticeIds: string[]; filenameHits: Set<string> }> {
  const filenameHits = new Set<string>();
  const noticeIds: string[] = [];
  const seen = new Set<string>();
  const add = (id: string | null | undefined) => {
    const t = String(id || '').trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    noticeIds.push(t);
  };

  const { data: pipe, error: pErr } = await sb
    .from('user_pipeline')
    .select('notice_id,title,agency')
    .eq('user_email', email)
    .limit(LOOKUP_HISTORY_CAP);
  if (pErr) throw pErr;
  const hayNeedles = [
    ...needles.acronyms,
    ...needles.capability,
    ...needles.buyerGeo,
    ...needles.tokens,
  ].map((s) => s.toLowerCase());
  for (const row of (pipe || []) as Array<{ notice_id?: string; title?: string; agency?: string }>) {
    const hay = `${row.title || ''} ${row.agency || ''}`.toLowerCase();
    if (!hayNeedles.length || hayNeedles.some((n) => n.length >= 3 && hay.includes(n.toLowerCase()))) {
      add(row.notice_id);
    }
  }

  const { data: docs, error: dErr } = await sb
    .from('pursuit_documents')
    .select('notice_id,filename')
    .eq('user_email', email)
    .limit(LOOKUP_HISTORY_CAP);
  if (dErr) throw dErr;
  for (const row of (docs || []) as Array<{ notice_id?: string; filename?: string }>) {
    const fn = (row.filename || '').toLowerCase();
    // A filename sharing one generic word ("services") is not a match.
    const fnWords = fn.replace(/[_\-.]+/g, ' ');
    const hit = needles.acronyms.some((a) => fn.includes(a.toLowerCase()))
      || needles.identifiers.some((id) => fn.includes(id.toLowerCase()))
      || needles.capability.some((c) => fnWords.includes(c))
      || titleCoversQuery(fnWords, needles.tokens);
    if (hit) {
      add(row.notice_id);
      if (row.notice_id) filenameHits.add(row.notice_id);
    }
  }

  const { data: saved, error: sErr } = await sb
    .from('user_saved_opportunities')
    .select('notice_id,title')
    .eq('user_email', email)
    .limit(LOOKUP_HISTORY_CAP);
  if (!sErr) {
    for (const row of (saved || []) as Array<{ notice_id?: string; title?: string }>) {
      const hay = (row.title || '').toLowerCase();
      if (!hayNeedles.length || hayNeedles.some((n) => n.length >= 3 && hay.includes(n.toLowerCase()))) {
        add(row.notice_id);
      }
    }
  }

  return { noticeIds, filenameHits };
}

function fromCanonical(c: CanonicalSolicitation, extra?: Partial<LookupRow>): LookupRow {
  return { ...c.notice, ...extra };
}

/**
 * Known id found only in other notices' text, or claimed as an alias by more than one solicitation.
 * Candidates, one per solicitation number — never RESOLVED, never merged.
 */
async function mentionCandidates(
  sb: LookupDb,
  query: string,
  token: string,
  candidates: CanonicalSolicitation[],
  now: Date,
  t0: number,
): Promise<LookupSolicitationResult> {
  const enriched = await fetchByNoticeIds(sb, candidates.map((c) => c.notice.notice_id));
  const byId = new Map(enriched.map((r) => [r.notice_id, r]));
  const items = candidates.map((c) => {
    const mention = c.matched_by === 'description_mention';
    const item = toItem(
      byId.get(c.notice.notice_id) ?? fromCanonical(c),
      'MATCHED_CANDIDATE',
      mention ? ['description_mention'] : ['exact_identifier'],
      'sam_opportunities',
      c.identifiers,
      mention ? '' : token,
      now,
      c.version_count,
      {
        deadline_conflict: c.deadline_conflict,
        deadline_conflict_reasons: c.deadline_conflict_reasons,
        lot_deadlines: c.lot_deadlines,
      },
    );
    item.status = c.status;
    item.latest_amendment = c.amendment;
    item.response_deadline = c.response_deadline;
    item.not_biddable = c.status !== 'open' || c.notice_text.restricted;
    return item;
  });
  const allMentions = candidates.every((c) => c.matched_by === 'description_mention');
  const total = candidates.reduce((n, c) => n + c.version_count, 0);
  return {
    intent: 'KNOWN_ID',
    query,
    items,
    next_prompt: allMentions
      ? `${token} isn't stored as its own notice in Mindy. ${items.length === 1 ? 'This notice mentions' : 'These notices mention'} it. Want me to look at one of them?`
      : 'More than one solicitation uses this number. Which one do you mean?',
    host_rules: HOST_RULES,
    _meta: {
      grounded: true,
      candidate_count: items.length,
      collapsed_count: items.length,
      history_matches: 0,
      corpus_matches: total,
      rows_before_collapse: total,
      db_ms: Date.now() - t0,
      sow_text_used: false,
      external_api: false,
    },
  };
}

export async function lookupSolicitation(
  input: LookupSolicitationInput,
): Promise<LookupSolicitationResult> {
  const t0 = Date.now();
  const query = String(input.query || '').trim();
  const now = input.now ?? new Date();
  const intent = classifySolicitationIntent(
    input.confirm_notice_id ? String(input.confirm_notice_id) : query,
  );
  const empty = (extra: Partial<LookupSolicitationResult['_meta']> = {}): LookupSolicitationResult => ({
    intent: classifySolicitationIntent(query),
    query,
    items: [],
    next_prompt: null,
    host_rules: HOST_RULES,
    _meta: {
      grounded: false,
      candidate_count: 0,
      collapsed_count: 0,
      history_matches: 0,
      corpus_matches: 0,
      rows_before_collapse: 0,
      db_ms: Date.now() - t0,
      sow_text_used: false,
      external_api: false,
      ...extra,
    },
  });

  const sb = input.client ?? dbFromEnv();
  if (!sb || (!query && !input.confirm_notice_id)) return empty();

  const confirm = String(input.confirm_notice_id || '').trim();
  const knownQuery = confirm || extractIdentifierTokens(query)[0] || '';
  if (confirm || intent === 'KNOWN_ID' || knownQuery) {
    const resolution = await resolveSolicitation(confirm || knownQuery || query, { client: sb, now });
    let resolved = resolution.canonical;
    if (!resolved && resolution.candidates.length) {
      return mentionCandidates(sb, query || knownQuery, knownQuery, resolution.candidates, now, t0);
    }
    if (!resolved) return empty({ db_ms: Date.now() - t0 });
    // Confirming a candidate upgrades the family to current truth. A UUID typed
    // as the query itself stays that exact record (#1557).
    if (confirm && isNoticeUuid(confirm) && resolved.notice.solicitation_number) {
      const latest = await resolveCanonicalSolicitation(resolved.notice.solicitation_number, { client: sb, now });
      if (latest) resolved = latest;
    }
    const enriched = await fetchByNoticeIds(sb, [resolved.notice.notice_id]);
    const row = enriched[0] ?? fromCanonical(resolved);
    const item = toItem(
      row,
      'RESOLVED_SOLICITATION',
      isNoticeUuid(confirm || knownQuery) ? ['exact_identifier'] : ['exact_identifier'],
      'sam_opportunities',
      resolved.identifiers,
      // A confirmed notice is identified by the confirm, not by whatever id the user first typed.
      confirm ? resolved.queried : (query || resolved.queried),
      now,
      resolved.version_count,
      {
        deadline_conflict: resolved.deadline_conflict,
        deadline_conflict_reasons: resolved.deadline_conflict_reasons,
        lot_deadlines: resolved.lot_deadlines,
      },
    );
    item.status = resolved.status;
    item.latest_amendment = resolved.amendment;
    item.response_deadline = resolved.response_deadline;
    item.not_biddable = resolved.status !== 'open' || resolved.notice_text.restricted;
    // #3279: an exact notice typed by the user (UUID or link — not a confirm, not a solicitation number) stays that
    // record, but a newer version of the same solicitation number is DISCLOSED, with the family's version count and
    // deadline conflict, so "1 version, deadline D1" is never shown when 8 versions exist and the current one is D2.
    if (!confirm && isNoticeUuid(knownQuery)) {
      const { newer, checked } = await findNewerVersionChecked(
        { notice_id: resolved.notice.notice_id, solicitation_number: resolved.notice.solicitation_number, posted_date: resolved.notice.posted_date },
        { client: sb, now },
      );
      if (newer) {
        item.newer_version = newer;
        item.newer_version_note = newerVersionNote(newer);
        item.version_count = newer.family_version_count;
        item.deadline_conflict = item.deadline_conflict || newer.family_deadline_conflict;
        // The newest version's own words decide, replacing the older record's reading in full (Codex on #3607): a
        // newer withdrawal or restriction makes the older record unbiddable too, a newer ordinary version lifts an old
        // restriction, and a newer unreadable one leaves it unknown.
        if (newer.notice_text) {
          const t = newer.notice_text;
          // Re-derived from this record's own DATE status: its own text no longer counts, so a newer unreadable
          // version leaves it unknown and a newer readable one lifts an older record's unreadable text.
          const decided = statusWithNoticeText(deriveSolicitationStatus(row, now), t);
          item.status = decided.status;
          item.not_biddable = decided.not_biddable;
          delete item.notice_text;
          delete item.notice_text_unavailable;
          const fields = noticeTextFields(t);
          if (fields.notice_text_unavailable) item.notice_text_unavailable = true;
          const f = fields.notice_text;
          if (f) item.notice_text = { ...f, note: `A newer version of this solicitation (${newer.notice_id}) says: ${f.note}` };
        }
      }
      // The family read failed: whether a newer version withdrew or restricted this record is unknown, so an open
      // record is unknown and not biddable, never confirmed by its older text (Codex round 9 on #3607). Its own
      // withdrawal still stands.
      if (!checked && !item.notice_text?.withdrawn) {
        const decided = statusWithNoticeText(deriveSolicitationStatus(row, now), readNoticeText(null, resolved.notice.solicitation_number));
        item.status = decided.status;
        item.not_biddable = decided.not_biddable || item.not_biddable === true;
        // The pinned record's restriction is not the latest version's: replaced by an explicit unavailable assessment,
        // so no host repeats it as current (Codex round 10 on #3607).
        delete item.notice_text;
        item.notice_text_unavailable = true;
        item.latest_version_unchecked = true;
        item.latest_version_note = 'Newer versions of this solicitation could not be checked: whether one withdrew or restricted it is unknown.';
      }
    }
    return {
      intent: 'KNOWN_ID',
      query: query || resolved.queried,
      items: [item],
      next_prompt: pickHandoff([item], false),
      host_rules: HOST_RULES,
      _meta: {
        grounded: true,
        candidate_count: 1,
        collapsed_count: 1,
        history_matches: 0,
        corpus_matches: resolved.version_count,
        rows_before_collapse: resolved.version_count,
        db_ms: Date.now() - t0,
        sow_text_used: false,
        external_api: false,
      },
    };
  }

  const needles = parseLookupQuery(query);
  const email = String(input.userEmail || '').trim().toLowerCase() || null;

  const historyIds: string[] = [];
  const filenameHits = new Set<string>();
  if (email) {
    const hist = await searchHistory(sb, email, needles);
    historyIds.push(...hist.noticeIds);
    hist.filenameHits.forEach((id) => filenameHits.add(id));
  }

  const corpus: LookupRow[] = [];
  const seenNid = new Set<string>();
  const pushRows = (rows: LookupRow[]) => {
    for (const r of rows) {
      if (!r.notice_id || seenNid.has(r.notice_id)) continue;
      if (!withinRecent(r, needles.recentlyDays, now)) continue;
      seenNid.add(r.notice_id);
      corpus.push(r);
    }
  };

  for (const ac of needles.acronyms) {
    pushRows(await searchTitleAcronym(sb, ac));
    if (corpus.length < LOOKUP_CANDIDATE_CAP) pushRows(await searchTsvToken(sb, ac));
  }
  for (const cap of needles.capability) {
    for (const geo of needles.buyerGeo) {
      pushRows(await searchCapabilityBuyer(sb, cap, geo));
    }
  }

  let historyRows: LookupRow[] = [];
  if (historyIds.length) {
    // A pursuit enters the candidate set only if the record itself matches the
    // query. Owning it is not relevance — otherwise every pursuit sharing a
    // generic word ("services") was injected ahead of the real matches.
    historyRows = (await fetchByNoticeIds(sb, historyIds)).filter((r) =>
      hasOwnMerit(whyMatchedFor(r, needles, {
        fromHistory: false,
        fromFilename: filenameHits.has(r.notice_id) || filenameHits.has(normalizeNoticeUuid(r.notice_id)),
      })),
    );
    pushRows(historyRows);
  }

  const rowsBefore = corpus.length;
  const collapsed = collapseLookupRows(corpus).slice(0, LOOKUP_CANDIDATE_CAP);

  const historySet = new Set(historyIds.map((id) => normalizeNoticeUuid(id)));
  const historyFamilyKeys = new Set(historyRows.map((r) => listingKey(r)).filter(Boolean));
  const filenameFamilyKeys = new Set(
    historyRows
      .filter((r) => filenameHits.has(r.notice_id) || filenameHits.has(normalizeNoticeUuid(r.notice_id)))
      .map((r) => listingKey(r))
      .filter(Boolean),
  );

  const preScored = collapsed.map((row) => {
    const family = listingKey(row);
    const why = whyMatchedFor(row, needles, {
      fromHistory: historySet.has(normalizeNoticeUuid(row.notice_id)) || historyFamilyKeys.has(family),
      fromFilename: filenameHits.has(row.notice_id) || filenameFamilyKeys.has(family),
    });
    return { row, why, score: rankScore(why, row.posted_date, now, buyerOrgHit(row, needles)) };
  });
  preScored.sort((a, b) => b.score - a.score || dateMs(b.row.posted_date) - dateMs(a.row.posted_date));

  const UPGRADE_CAP = 10;
  const upgraded: Array<{ row: LookupRow; why: WhyMatched[]; score: number }> = [];
  const versionCounts = new Map<string, number>();
  const deadlineExtras = new Map<string, {
    deadline_conflict: boolean;
    deadline_conflict_reasons: DeadlineConflictReason[];
    lot_deadlines: LotDeadline[];
  }>();
  for (let i = 0; i < preScored.length; i++) {
    const cur = preScored[i];
    const sol = String(cur.row.solicitation_number || '').trim();
    if (i < UPGRADE_CAP && sol && !isNoticeUuid(query)) {
      const canon = await resolveCanonicalSolicitation(sol, { client: sb, now });
      if (canon) {
        const extra = await fetchByNoticeIds(sb, [canon.notice.notice_id]);
        const row = extra[0] ?? fromCanonical(canon, {
          agency_hierarchy: cur.row.agency_hierarchy,
          office_address: cur.row.office_address,
          points_of_contact: cur.row.points_of_contact,
        });
        versionCounts.set(row.notice_id, canon.version_count);
        deadlineExtras.set(row.notice_id, {
          deadline_conflict: canon.deadline_conflict,
          deadline_conflict_reasons: canon.deadline_conflict_reasons,
          lot_deadlines: canon.lot_deadlines,
        });
        const family = listingKey(row);
        const why = whyMatchedFor(row, needles, {
          fromHistory: historySet.has(normalizeNoticeUuid(row.notice_id)) || historyFamilyKeys.has(family),
          fromFilename: filenameHits.has(row.notice_id) || filenameFamilyKeys.has(family),
        });
        upgraded.push({ row, why, score: rankScore(why, row.posted_date, now, buyerOrgHit(row, needles)) });
        continue;
      }
    }
    versionCounts.set(cur.row.notice_id, 1);
    upgraded.push(cur);
  }
  upgraded.sort((a, b) => b.score - a.score || dateMs(b.row.posted_date) - dateMs(a.row.posted_date));
  const scored = upgraded;

  const uniqueFamilies = new Set(scored.map((s) => listingKey(s.row)));
  const items: LookupItem[] = scored.map((s) => {
    const provenance = s.why.includes('user_pursuit')
      ? 'user_pipeline+sam_opportunities'
      : 'sam_opportunities';
    return toItem(
      s.row,
      'MATCHED_CANDIDATE',
      s.why,
      provenance,
      [],
      query,
      now,
      versionCounts.get(s.row.notice_id) || 1,
      deadlineExtras.get(s.row.notice_id),
    );
  });

  const historyOlder = historyRows.some((h) => {
    const top = items[0];
    return top && h.notice_id !== top.notice_id && listingKey(h) === listingKey({
      notice_id: top.notice_id,
      solicitation_number: top.identifiers.find((id) => !isNoticeUuid(id)) || null,
    });
  });

  return {
    intent: 'HISTORICAL',
    query,
    items,
    next_prompt: pickHandoff(items, historyOlder),
    host_rules: HOST_RULES,
    _meta: {
      grounded: items.length > 0,
      candidate_count: items.length,
      collapsed_count: uniqueFamilies.size,
      history_matches: historyIds.length,
      corpus_matches: rowsBefore,
      rows_before_collapse: rowsBefore,
      db_ms: Date.now() - t0,
      sow_text_used: false,
      external_api: false,
    },
  };
}
