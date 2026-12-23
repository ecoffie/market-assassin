/**
 * Canonical known-ID resolution for a SAM solicitation.
 *
 * NOT a FIND / historical-search product. Callers already have an identifier.
 * Does not change SAM ingestion. Does not use sow_text.
 *
 * Identity: trim → notice UUID (exact record, no family upgrade) →
 * solicitation_number (indexed) → description identifier (bounded, no sow_text).
 * A description hit is IDENTITY only when the notice names itself with the token
 * ("RFP N0017426R1003 is hereby issued", "Solicitation Number: X", or the title).
 * Any other description hit only MENTIONS the token ("previously provided by
 * Notice ID DECAWTO2026") and never resolves: see classifyDescriptionHit.
 * Version (family ids only): posted_date DESC, then notice_id DESC.
 * Status: OPEN only when active=true AND (no deadline OR deadline is future).
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  deadlineDay,
  deadlinesConflict,
  extractLotDeadlines,
  lotDeadlinesConflict,
  type DeadlineConflictReason,
  type LotDeadline,
} from '@/lib/sam/notice-identity';
import { readNoticeText, statusWithNoticeText, type NoticeTextStatus } from '@/lib/sam/notice-text-status';

export const SOLICITATION_RESOLVE_COLS =
  'notice_id,solicitation_number,title,department,sub_tier,office,naics_code,psc_code,set_aside_description,notice_type,posted_date,response_deadline,archive_date,active,description,ui_link,pop_city,pop_state';

const FAMILY_CAP = 50;
const DESCRIPTION_HIT_CAP = 25;
/** Families returned as mention candidates. Bounded: each is one more family query. */
const MENTION_FAMILY_CAP = 5;

export type SolicitationStatus = 'open' | 'closed' | 'archived' | 'unknown';
/**
 * description_identifier: the notice names itself with the token (an alias) — identity.
 * description_mention: the notice only mentions the token — a candidate, never identity.
 */
export type SolicitationMatchBy = 'notice_id' | 'solicitation_number' | 'description_identifier' | 'description_mention';

export interface SolicitationVersionRow {
  notice_id: string;
  solicitation_number: string | null;
  title: string | null;
  department: string | null;
  sub_tier: string | null;
  office: string | null;
  naics_code: string | null;
  psc_code: string | null;
  set_aside_description: string | null;
  notice_type: string | null;
  posted_date: string | null;
  response_deadline: string | null;
  archive_date: string | null;
  active: boolean | null;
  description: string | null;
  ui_link: string | null;
  /**
   * Place of performance as SAM recorded it. EVIDENCE, never identity — consumed
   * only by the incumbent location guardrail (Rule D) to recognise THIS notice's
   * own place tokens. It never selects a version, forms an alias, decides family
   * membership or filters a record out.
   *
   * Optional because it is sparse in SAM (~36% on pop_state) and several readers
   * of this row select only the identity columns they need; requiring it would
   * make their existing casts lie about a field their code path never consults.
   */
  pop_city?: string | null;
  pop_state?: string | null;
}

export interface CanonicalSolicitation {
  queried: string;
  notice: SolicitationVersionRow;
  /** Date status, overridden by the latest version's own text (withdrawn → closed). See notice-text-status.ts. */
  status: SolicitationStatus;
  /** What the latest version's own text says (withdrawn / restricted / unavailable), with exact quotes. */
  notice_text: NoticeTextStatus;
  response_deadline: string | null;
  amendment: string | null;
  matched_by: SolicitationMatchBy;
  identifiers: string[];
  version_count: number;
  source: 'sam_opportunities';
  /** True when sibling notices disagree on calendar day AND/OR the synopsis names lot due-dates that disagree with SAM. */
  deadline_conflict: boolean;
  deadline_conflict_reasons: DeadlineConflictReason[];
  lot_deadlines: LotDeadline[];
  notice_ids: string[];
  /**
   * Every distinct place value ANY version of this family recorded. SAM populates
   * pop_* on only some versions, so the canonical record alone under-reports where
   * the work happens. Rule D evidence only — its sparseness can under-guard, never
   * delete a record.
   */
  family_places: string[];
  versions: Array<{
    notice_id: string;
    posted_date: string | null;
    response_deadline: string | null;
    active: boolean | null;
  }>;
}

type ResolveDb = Pick<SupabaseClient, 'from'>;

function db(): ResolveDb | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

export function normalizeSolicitationQuery(raw: string): string {
  return String(raw || '').trim();
}

export function isNoticeUuid(raw: string): boolean {
  const t = raw.trim();
  return /^[a-f0-9]{32}$/i.test(t) ||
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(t);
}

export function normalizeNoticeUuid(raw: string): string {
  const t = raw.trim().replace(/-/g, '').toLowerCase();
  return t.length === 32 ? t : raw.trim();
}

/** Alphanumeric solicitation token — not free text, not a UUID, not a digit-only stamp. */
export function isSolicitationIdentifier(raw: string): boolean {
  const t = raw.trim();
  if (t.length < 8 || t.length > 40) return false;
  if (isNoticeUuid(t)) return false;
  if (/\s/.test(t)) return false;
  if (!/\d/.test(t)) return false;
  if (!/[A-Za-z]/.test(t)) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(t);
}

function escapeIlike(token: string): string {
  return token.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function dateMs(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

export function selectCanonicalVersion<T extends { posted_date?: string | null; notice_id?: string | null }>(
  rows: T[],
): T | null {
  if (!rows.length) return null;
  const ranked = [...rows].sort((a, b) => {
    const posted = dateMs(b.posted_date) - dateMs(a.posted_date);
    if (posted !== 0) return posted;
    return String(b.notice_id || '').localeCompare(String(a.notice_id || ''));
  });
  return ranked[0] ?? null;
}

export function deriveSolicitationStatus(
  row: { active: boolean | null; response_deadline: string | null; archive_date: string | null },
  now: Date = new Date(),
): SolicitationStatus {
  const nowMs = now.getTime();
  const deadlineMs = row.response_deadline ? Date.parse(row.response_deadline) : NaN;
  const archiveMs = row.archive_date ? Date.parse(row.archive_date) : NaN;
  const deadlineExists = Number.isFinite(deadlineMs);
  // #1557, preserved: OPEN only when active=true AND (no deadline OR deadline is future).
  // active=true alone is the archive flag, not "open for responses" — callers that
  // speak to a customer must still name the notice type. Do not treat a missing
  // deadline as an award or a contract performance period.
  const deadlineFuture = !deadlineExists || deadlineMs > nowMs;
  if (row.active === true && deadlineFuture) return 'open';
  if (Number.isFinite(archiveMs) && archiveMs <= nowMs) return 'archived';
  if (row.active === false) return 'closed';
  if (deadlineExists && deadlineMs <= nowMs) return 'closed';
  if (row.active == null) return 'unknown';
  return 'closed';
}

export function solicitationStatusLabel(status: SolicitationStatus): string {
  switch (status) {
    case 'open': return 'Open solicitation';
    case 'closed': return 'Closed solicitation';
    case 'archived': return 'Archived solicitation';
    default: return 'Solicitation';
  }
}

/**
 * Explicit "Amendment 000N" in the leading description only.
 * Returns null when the label is absent — do not invent "original".
 */
export function extractAmendmentLabel(description: string | null | undefined): string | null {
  if (!description) return null;
  const head = description.slice(0, 800);
  const m = head.match(/\bAmendment\s+(0*\d{1,4})\b/i);
  if (!m) return null;
  return `Amendment ${m[1]}`;
}

function identifiersFor(query: string, notice: SolicitationVersionRow, matchedBy: SolicitationMatchBy): string[] {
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
  // A token the notice only mentions is not one of its identifiers.
  if (matchedBy !== 'description_mention') add(query);
  add(notice.solicitation_number);
  add(notice.notice_id);
  const rfp = notice.description?.match(/\bN\d{5,}[A-Z0-9]*\b/i);
  if (rfp && isSolicitationIdentifier(rfp[0]) && classifyDescriptionHit(notice, rfp[0]) === 'alias') add(rfp[0]);
  return out;
}

function descriptionMentions(description: string | null | undefined, token: string): boolean {
  if (!description || !token) return false;
  return description.toUpperCase().includes(token.toUpperCase());
}

const SOLICITATION_NOUN =
  String.raw`(?:rfp|rfq|ifb|rfi|request\s+for\s+(?:proposals?|quotes?|quotations?|information)|invitation\s+for\s+bids?|solicitation|combined\s+synopsis\s*/\s*solicitation)`;
/** "Solicitation Number: X", "RFQ No. X", "RFP #X" — a label naming this notice. */
const LABEL_BEFORE = new RegExp(String.raw`\b${SOLICITATION_NOUN}\s*(?:\([a-z]+\)\s*)?(?:number|no\.?|#)\s*[:#-]?\s*["'“‘(\[]?$`, 'i');
/** "Request for Proposal (RFP) X is hereby issued" — the notice issuing itself. */
const ISSUE_BEFORE = new RegExp(String.raw`\b${SOLICITATION_NOUN}\s*(?:\([a-z]+\)\s*)?(?:number|no\.?|#)?\s*[:#-]?\s*["'“‘(\[]?$`, 'i');
const ISSUE_AFTER = /^["'”’)\]]?\s*(?:is|are|has\s+been|will\s+be)\s+(?:hereby\s+|being\s+)?(?:issued|posted|released|amended|extended)\b/i;
/** A label that points AWAY from this notice: "previous Solicitation No. X", "replaces RFQ X", "see RFP X". */
const CITATION_BEFORE =
  /\b(?:previous(?:ly)?|prior|former|earlier|original|old|replac\w*|supersed\w*|referenc\w*|see|under|cancel\w*|in\s+lieu\s+of|related|companion|provided\s+by|follow-?on|associated\s+with|result(?:s|ing)\s+from|in\s+response\s+to|successor|draft)\b(?:no\.|[^.;\n]){0,80}$/i;
const CONTEXT_BEFORE = 160;

/**
 * Does this row name ITSELF with the token (alias → identity), or only mention it?
 *
 * Alias when the token is in the title or solicitation_number, or a description occurrence is
 * labelled as this notice's solicitation number or is "... X is hereby issued". Every other
 * description occurrence is a mention: "previously provided by Notice ID DECAWTO2026",
 * "see notice X", "replaces X", "under contract X". An unknown phrasing fails SAFE: it becomes a
 * candidate the user confirms, never a wrong identity.
 */
export function classifyDescriptionHit(
  row: Pick<SolicitationVersionRow, 'title' | 'solicitation_number' | 'description'>,
  token: string,
): 'alias' | 'mention' | 'none' {
  const want = token.trim().toUpperCase();
  if (!want) return 'none';
  const bare = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const wantBare = bare(want);
  if (wantBare.length === 0) return 'none';
  const isBoundedAt = (hay: string, i: number) =>
    !/[A-Z0-9]/.test(hay[i - 1] ?? '') && !/[A-Z0-9]/.test(hay[i + want.length] ?? '');
  const occurrences = (hay: string): number[] => {
    const at: number[] = [];
    for (let i = hay.indexOf(want); i !== -1; i = hay.indexOf(want, i + want.length)) {
      if (isBoundedAt(hay, i)) at.push(i);
    }
    return at;
  };
  if (occurrences((row.title || '').toUpperCase()).length) return 'alias';
  // Exact, punctuation-normalized: 36C24824R0177 is never 36C24824R0177A, but
  // N00174-26-RFPREQ-M22-0011 is N0017426RFPREQM220011.
  if (row.solicitation_number && bare(row.solicitation_number) === wantBare) return 'alias';
  // Slice the uppercased text: uppercasing can change length (ß -> SS), which would shift offsets.
  const upper = (row.description || '').toUpperCase();
  const hits = occurrences(upper);
  for (const i of hits) {
    const before = upper.slice(Math.max(0, i - CONTEXT_BEFORE), i);
    const after = upper.slice(i + want.length, i + want.length + 60);
    if (CITATION_BEFORE.test(before)) continue;
    if (LABEL_BEFORE.test(before)) return 'alias';
    if (ISSUE_BEFORE.test(before) && ISSUE_AFTER.test(after)) return 'alias';
  }
  return hits.length ? 'mention' : 'none';
}

export function resolveFromCandidateRows(
  query: string,
  rows: SolicitationVersionRow[],
  matchedBy: SolicitationMatchBy,
  now: Date = new Date(),
): CanonicalSolicitation | null {
  const queried = normalizeSolicitationQuery(query);
  const withId = rows.filter((r) => r.notice_id);
  // UUID is a record pointer: keep THAT version. Sol# / description-id
  // are family pointers: pick posted_date DESC.
  // UUID is a record pointer: THAT version only. Never fall through to the
  // first family row — that is how a UUID lookup inherited an amendment deadline.
  const canonical = matchedBy === 'notice_id'
    ? withId.find((r) => normalizeNoticeUuid(r.notice_id) === normalizeNoticeUuid(queried)) ?? null
    : selectCanonicalVersion(withId);
  if (!canonical) return null;
  const versions = [...withId]
    .sort((a, b) => {
      const posted = dateMs(b.posted_date) - dateMs(a.posted_date);
      if (posted !== 0) return posted;
      return String(b.notice_id).localeCompare(String(a.notice_id));
    })
    .map((r) => ({
      notice_id: r.notice_id,
      posted_date: r.posted_date,
      response_deadline: r.response_deadline,
      active: r.active,
    }));
  const deadlineDays = new Set(
    versions.map((v) => deadlineDay(v.response_deadline)).filter((d): d is string => !!d),
  );
  const siblingConflict = matchedBy !== 'notice_id' && (deadlineDays.size > 1 || versions.some((v, i) =>
    i > 0 && deadlinesConflict(v.response_deadline, canonical.response_deadline)));
  const lot_deadlines = extractLotDeadlines(withId.map((r) => r.description || '').join('\n\n'));
  const lotConflict = lotDeadlinesConflict(canonical.response_deadline, lot_deadlines);
  const deadline_conflict_reasons: DeadlineConflictReason[] = [];
  if (siblingConflict) deadline_conflict_reasons.push('sibling_notices');
  if (lotConflict) deadline_conflict_reasons.push('lot_due_dates');
  const notice_text = readNoticeText(canonical.description, canonical.solicitation_number);
  return {
    queried,
    notice: canonical,
    status: statusWithNoticeText(deriveSolicitationStatus(canonical, now), notice_text).status,
    notice_text,
    response_deadline: canonical.response_deadline,
    amendment: extractAmendmentLabel(canonical.description),
    matched_by: matchedBy,
    identifiers: identifiersFor(queried, canonical, matchedBy),
    version_count: versions.length,
    source: 'sam_opportunities',
    deadline_conflict: siblingConflict || lotConflict,
    deadline_conflict_reasons,
    lot_deadlines,
    notice_ids: versions.map((v) => v.notice_id),
    family_places: Array.from(new Set(
      withId.flatMap((r) => [r.pop_city, r.pop_state])
        .map((v) => String(v ?? '').trim())
        .filter((v) => v.length >= 2),
    )),
    versions,
  };
}

async function fetchByNoticeId(sb: ResolveDb, uuid: string): Promise<SolicitationVersionRow[]> {
  const { data, error } = await sb
    .from('sam_opportunities')
    .select(SOLICITATION_RESOLVE_COLS)
    .eq('notice_id', uuid)
    .limit(1);
  if (error) throw error;
  return (data || []) as SolicitationVersionRow[];
}

async function fetchBySolicitationNumber(sb: ResolveDb, token: string): Promise<SolicitationVersionRow[]> {
  const trimmed = token.trim();
  const attempts = [trimmed, `${trimmed} `, ` ${trimmed}`];
  const seen = new Set<string>();
  const rows: SolicitationVersionRow[] = [];
  for (const candidate of attempts) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const { data, error } = await sb
      .from('sam_opportunities')
      .select(SOLICITATION_RESOLVE_COLS)
      .ilike('solicitation_number', candidate)
      .order('posted_date', { ascending: false, nullsFirst: false })
      .limit(FAMILY_CAP);
    if (error) throw error;
    for (const row of (data || []) as SolicitationVersionRow[]) {
      if (row.notice_id) rows.push(row);
    }
    if (rows.length) break;
  }
  return rows;
}

async function fetchFamily(sb: ResolveDb, solicitationNumber: string): Promise<SolicitationVersionRow[]> {
  return fetchBySolicitationNumber(sb, solicitationNumber);
}

/**
 * Description-only identifier match. Bounded. Does NOT read sow_text.
 * search_tsv (GIN) covers title+description; we still require the token in
 * description or title so a future tsv widening cannot silently match body-only.
 */
async function fetchByDescriptionIdentifier(sb: ResolveDb, token: string): Promise<SolicitationVersionRow[]> {
  const escaped = escapeIlike(token);
  // Prefer the GIN FTS index (title+description). Bounded ILIKE is the
  // fallback only if search_tsv is unavailable — never sow_text.
  const fts = await sb
    .from('sam_opportunities')
    .select(SOLICITATION_RESOLVE_COLS)
    .textSearch('search_tsv', token, { type: 'plain' })
    .order('posted_date', { ascending: false, nullsFirst: false })
    .limit(DESCRIPTION_HIT_CAP);
  let rows: SolicitationVersionRow[] = [];
  if (!fts.error) {
    rows = (fts.data || []) as SolicitationVersionRow[];
  } else {
    const { data, error } = await sb
      .from('sam_opportunities')
      .select(SOLICITATION_RESOLVE_COLS)
      .or(`description.ilike.%${escaped}%,title.ilike.%${escaped}%`)
      .order('posted_date', { ascending: false, nullsFirst: false })
      .limit(DESCRIPTION_HIT_CAP);
    if (error) throw error;
    rows = (data || []) as SolicitationVersionRow[];
  }
  return rows.filter((r) =>
    descriptionMentions(r.description, token) ||
    (r.title || '').toUpperCase().includes(token.toUpperCase()) ||
    (r.solicitation_number || '').toUpperCase().includes(token.toUpperCase()),
  );
}

async function expandFamily(sb: ResolveDb, seeds: SolicitationVersionRow[]): Promise<SolicitationVersionRow[]> {
  const byId = new Map<string, SolicitationVersionRow>();
  for (const row of seeds) {
    if (row.notice_id) byId.set(row.notice_id, row);
  }
  const solNums = [...new Set(seeds.map((r) => r.solicitation_number).filter((s): s is string => !!s))];
  for (const sol of solNums) {
    for (const row of await fetchFamily(sb, sol)) {
      if (row.notice_id) byId.set(row.notice_id, row);
    }
  }
  return [...byId.values()];
}

export interface SolicitationResolution {
  /** Identity: set only when the query IS one solicitation (UUID, sol#, or a self-naming alias). */
  canonical: CanonicalSolicitation | null;
  /**
   * Families whose notices only MENTION the query (matched_by 'description_mention'), or that
   * share an alias across more than one solicitation number. Candidates, never identity:
   * one per solicitation number, never merged.
   */
  candidates: CanonicalSolicitation[];
}

function familyKey(row: SolicitationVersionRow): string {
  return (row.solicitation_number || '').trim().toUpperCase() || `notice:${row.notice_id}`;
}

function groupByFamily(rows: SolicitationVersionRow[]): SolicitationVersionRow[][] {
  const groups = new Map<string, SolicitationVersionRow[]>();
  for (const row of rows) {
    const key = familyKey(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

/**
 * Known-ID resolution with candidates. resolveCanonicalSolicitation is the identity-only view.
 */
export async function resolveSolicitation(
  rawQuery: string,
  opts?: { client?: ResolveDb; now?: Date },
): Promise<SolicitationResolution> {
  const none: SolicitationResolution = { canonical: null, candidates: [] };
  const queried = normalizeSolicitationQuery(rawQuery);
  if (!queried) return none;
  const sb = opts?.client ?? db();
  if (!sb) return none;
  const now = opts?.now ?? new Date();

  if (isNoticeUuid(queried)) {
    const seeds = await fetchByNoticeId(sb, normalizeNoticeUuid(queried));
    if (!seeds.length) return none;
    return { canonical: resolveFromCandidateRows(queried, seeds, 'notice_id', now), candidates: [] };
  }

  const bySol = await fetchBySolicitationNumber(sb, queried);
  if (bySol.length) {
    return { canonical: resolveFromCandidateRows(queried, bySol, 'solicitation_number', now), candidates: [] };
  }
  if (!isSolicitationIdentifier(queried)) return none;

  const hits = await fetchByDescriptionIdentifier(sb, queried);
  if (!hits.length) return none;
  const hitClass = new Map(hits.map((r) => [r, classifyDescriptionHit(r, queried)] as const));
  const mentionHits = hits.filter((r) => hitClass.get(r) !== 'none');
  if (!mentionHits.length) return none;
  const aliasHits = mentionHits.filter((r) => hitClass.get(r) === 'alias');
  const aliasFamilies = groupByFamily(aliasHits);

  // One solicitation names itself with the token → identity (#1560 MASA alias).
  if (aliasFamilies.length === 1) {
    const family = await expandFamily(sb, aliasFamilies[0]);
    return { canonical: resolveFromCandidateRows(queried, family, 'description_identifier', now), candidates: [] };
  }

  // Otherwise: candidates, one per solicitation number. Two or more families that name themselves
  // with the token are ambiguous aliases and are the ONLY candidates: mention-only notices never
  // evict them or share their list. With no alias family, the families only mention the token.
  const candidates: CanonicalSolicitation[] = [];
  const groups = aliasFamilies.length >= 2
    ? aliasFamilies.slice(0, MENTION_FAMILY_CAP)
    : groupByFamily(mentionHits).slice(0, MENTION_FAMILY_CAP);
  const matchedBy: SolicitationMatchBy = aliasFamilies.length >= 2 ? 'description_identifier' : 'description_mention';
  for (const group of groups) {
    const family = await expandFamily(sb, group);
    const c = resolveFromCandidateRows(queried, family, matchedBy, now);
    if (c) candidates.push(c);
  }
  return { canonical: null, candidates };
}

/**
 * Identity only: null when the query is not one solicitation — including when notices merely
 * mention it. Callers that adopt the result as "the" notice (documents, pursuits, detail pages,
 * incumbent) must never adopt a notice that only cites the token.
 */
export async function resolveCanonicalSolicitation(
  rawQuery: string,
  opts?: { client?: ResolveDb; now?: Date },
): Promise<CanonicalSolicitation | null> {
  return (await resolveSolicitation(rawQuery, opts)).canonical;
}

export function toResolvedNoticeFields(canonical: CanonicalSolicitation): {
  notice_id: string;
  solicitation_number: string | null;
  title: string | null;
  agency: string | null;
  department: string | null;
  naics_code: string | null;
  psc_code: string | null;
  set_aside: string | null;
  notice_type: string | null;
  posted_date: string | null;
  response_deadline: string | null;
  ui_link: string | null;
  active: boolean | null;
  archive_date: string | null;
  status: SolicitationStatus;
  amendment: string | null;
  matched_by: SolicitationMatchBy;
  version_count: number;
  deadline_conflict: boolean;
  deadline_conflict_reasons: DeadlineConflictReason[];
  lot_deadlines: LotDeadline[];
  notice_ids: string[];
  family_places: string[];
} {
  const n = canonical.notice;
  return {
    notice_id: n.notice_id,
    solicitation_number: n.solicitation_number,
    title: n.title,
    agency: n.sub_tier || n.department,
    department: n.department,
    naics_code: n.naics_code,
    psc_code: n.psc_code,
    set_aside: n.set_aside_description,
    notice_type: n.notice_type,
    posted_date: n.posted_date,
    response_deadline: n.response_deadline,
    ui_link: n.ui_link || `https://sam.gov/opp/${n.notice_id}/view`,
    active: n.active,
    archive_date: n.archive_date,
    status: canonical.status,
    amendment: canonical.amendment,
    matched_by: canonical.matched_by,
    version_count: canonical.version_count,
    deadline_conflict: canonical.deadline_conflict,
    deadline_conflict_reasons: canonical.deadline_conflict_reasons,
    lot_deadlines: canonical.lot_deadlines,
    notice_ids: canonical.notice_ids,
    family_places: canonical.family_places,
  };
}
