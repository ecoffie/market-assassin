/**
 * LOCAL SAM REGISTRY FALLBACK — identity should not depend on SAM having a good day.
 *
 * DEFECT-7, traced 2026-08-24 from a live research session. A user asked Mindy to look up a
 * plainly-registered company (active awards visible in the same conversation) and got "SAM
 * registration lookup failed, third try, by UEI and by name both."
 *
 * THE MEASURED CAUSE, in order:
 *   1. Of the four production keys: SAM_API_KEY = 401 API_KEY_INVALID (dead), _1 and _2 = 429
 *      (quota exhausted), _BACKUP = a duplicate. Every usable key was unusable.
 *   2. The 429 fail-over loop broke on `status !== 429`, so landing on the DEAD key looked
 *      like a real answer and it stopped trying.
 *   3. That non-429 error fell into a `return { entities: [] }` — an empty list
 *      INDISTINGUISHABLE from "this company is not registered in SAM".
 *
 * So an outage on our side was reported to a paying user as a fact about the world. That is
 * the same class as `count ?? 0`: an EVIDENCE failure rendered as a WORLD fact.
 *
 * ⚠️ THE ARCHITECTURAL POINT (Eric): local normalized registry FIRST, live SAM only when
 * freshness or detail requires it. We hold ~910K SAM entities locally — the failing lookup had
 * 8 matching rows sitting in `sam_entities` the whole time. Live SAM should ENRICH or REFRESH
 * the record, never be the single point of failure for basic identity.
 *
 * ⚠️ The freshness column is `synced_at`, NOT `updated_at`. The first version of this file
 * named `updated_at`, and PostgREST fails the ENTIRE query on one unknown column — so the
 * fallback reported "nothing found" while the rows were right there. Errors are logged now.
 *
 * ⚠️ HONEST PROVENANCE: a local hit is a CACHED registration, not a live one. Every record
 * returned here is stamped `source:'local'` with its `as_of` date so a caller can say "as of
 * <date>" rather than implying it re-checked SAM this second. Never present cached data as live.
 */
import { createClient } from '@supabase/supabase-js';
import { legalNameSearchStem } from '@/lib/contractor/legal-name-stem';
import type { SAMEntity } from './entity-api';
import { CERT_PROGRAMS, certFlag, type CertProgram, type CertificationRecord } from './certification-status';
import { deriveRegistrationStatus } from './registration-status';

export interface LocalEntityHit {
  entity: SAMEntity;
  /** When this row was last refreshed from SAM — the caller must surface this. */
  asOf: string | null;
  /**
   * The date of the SAM.gov DATA in the row (YYYY-MM-DD), not the day Mindy imported it. See
   * `samDataDate`. null = the row does not record which SAM.gov file it came from.
   */
  dataAsOf?: string | null;
}

/**
 * Date of the SAM.gov data behind a `sam_entities` row. `synced_at` alone is wrong for bulk rows: the
 * 2026-11-01 monthly file was imported on 2026-11-27, so 895,759 rows carry a stamp 26 days newer than
 * their data (measured 2026-12-24).
 *  - bulk extract row  -> the monthly file's own date; no recorded file (21,265 early rows) -> null, unknown.
 *  - live API refresh  -> the refresh date. That writer leaves the OLD file date behind in
 *    `sam_source_snapshot`, so `source` decides which column to believe, never the newer of the two.
 */
export function samDataDate(row: Record<string, unknown>): string | null {
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  if (row.source === 'sam_entity_api') return day(row.synced_at);
  if (row.source === 'sam_public_extract') return day(row.sam_source_snapshot);
  return null;
}

const toHit = (row: Record<string, unknown>): LocalEntityHit => ({
  entity: toSamEntity(row),
  asOf: typeof row.synced_at === 'string' ? row.synced_at : null,
  dataAsOf: samDataDate(row),
});

function db() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

/**
 * Every column the parity contract needs. Requesting a subset is how NS-1 happened: the
 * select never asked for NAICS or certifications, so the mapper could not have returned
 * them even if it tried.
 */
const LOCAL_ENTITY_COLUMNS =
  'uei, cage_code, legal_business_name, dba_name, physical_city, physical_state, physical_zip, '
  + 'physical_country, primary_naics, naics_codes, certifications, certification_records, '
  + 'registration_status, registration_expiry, exclusion_flag, sam_url, entity_url, points_of_contact, synced_at, '
  + 'source, sam_source_snapshot';

/**
 * Shape a `sam_entities` row into the same SAMEntity the live API returns.
 *
 * ── NS-1 (2026-08-25): SCHEMA PARITY ───────────────────────────────────────────────────
 * This mapper used to return ONLY name/UEI/CAGE/address, with `registrationStatus:'Unknown'`
 * hardcoded. Measured on NORTH STAR GOVERNMENT SERVICES (`FCJCDUZV7RM3`):
 *
 *   fallback returned    status "Unknown"  ·  NAICS none  ·  8a/HUBZone/WOSB undefined
 *   the row actually has status "Active"   ·  12 NAICS    ·  ["8(a)","HUBZone","WOSB"]
 *
 * So the reconciled answer was strictly WORSE than the row we had already stored, and
 * 8(a)/HUBZone — the two facts that most determine what that company should pursue — came
 * back `undefined`. `undefined` is not "no", but a downstream caller will read it as one.
 *
 * ⚠️ WHAT STAYS: registration STATUS still carries honest provenance. A registration can
 * lapse between syncs, so the mirror's status is reported as what it is — the status AS OF
 * the sync date — never as a live confirmation. NAICS codes and SBA certifications do not
 * decay that way, so suppressing them was never justified.
 *
 * ⚠️ TRI-STATE: a decision-bearing flag must distinguish true / false / unknown. Where the
 * mirror genuinely knows (certification_records carries per-program status), we answer
 * true or false. Where it does not, we leave the field ABSENT rather than defaulting to
 * false — a missing fact must never be translated into "not certified".
 */
function toSamEntity(r: Record<string, unknown>): SAMEntity {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

  const certs = arr(r.certifications);
  const records = Array.isArray(r.certification_records)
    ? (r.certification_records as Array<Record<string, unknown>>)
    : [];

  /**
   * Tri-state per program. `true` = the mirror asserts it, `false` = the mirror holds an
   * expired record for it, `undefined` = we do not know. Only the first two are claims.
   */
  // Same CertificationRecord shape as the live path. ⚠️ The two extract columns can DISAGREE:
  // Jordon (N4BAZDMM7DV7) has `certifications` ["HUBZone"] while certification_records says
  // HUBZone expired 2024-03-18 — and live SAM shows a 2024-04-05 re-entry. When the columns
  // disagree neither is believed: not_established (2026-11-09 audit).
  const extractRecord = (program: CertProgram): CertificationRecord => {
    const rec = records.find((x) => x.certification_type === program);
    const inList = certs.includes(program);
    const st = rec ? String(rec.certification_status ?? '') : '';
    const exp = rec && typeof rec.certification_expires_on === 'string' ? rec.certification_expires_on.slice(0, 10) : null;
    const base = {
      program, basis: 'sam_extract' as const,
      source_label: 'Mindy\'s stored SAM extract (not a live check)',
      sam_codes: rec && typeof rec.source_code === 'string' ? [rec.source_code] : [],
      entry_date: null,
    };
    if (inList && st === 'expired') return { ...base, status: 'not_established', exit_date: exp, reasons: ['conflicting_extract_fields'] };
    if (inList || st === 'current') return { ...base, status: 'active', exit_date: exp, reasons: exp ? [] : ['dates_not_provided'] };
    if (st === 'expired') return { ...base, status: 'inactive', exit_date: exp, reasons: ['exit_date_passed'] };
    // Not in either column, or a status the extract could not read: the mirror is silent.
    // Silence is NOT a negative claim — the caller must be able to tell "unknown" from "no".
    return { ...base, status: 'not_established', exit_date: null, reasons: [rec ? 'extract_status_unknown' : 'extract_silent'] };
  };
  const certificationStatus = CERT_PROGRAMS.map(extractRecord);

  /** Tri-state per program. `undefined` = we do not know — the key is then left ABSENT. */
  const certState = (label: string): boolean | undefined => {
    if (label === 'SDVOSB') return certs.includes('SDVOSB') ? true : undefined;
    if (label === 'WOSB') return certFlag(certificationStatus, 'WOSB', 'EDWOSB');
    return certFlag(certificationStatus, label as CertProgram);
  };

  // Never emit a blank NAICS row (naicsCode "") — same rule as the live transformer.
  const naics = arr(r.naics_codes).map((c) => c.trim()).filter(Boolean);
  const primary = str(r.primary_naics);

  // Registered SAM POCs (R8, 2026-11-13): the mirror stores the same {name,title,phone,email,type}
  // shape the live transformer emits. This mapper used to drop the column, so a local answer lost
  // the names a live answer carries. Empty array = the mirror holds none (left ABSENT, not []),
  // so a caller can still try the stored raw SAM response (lib/sam/registered-poc.ts).
  const pocs = Array.isArray(r.points_of_contact)
    ? (r.points_of_contact as Array<Record<string, unknown>>)
        .filter((p) => p && typeof p === 'object' && str(p.name).trim())
        .map((p) => ({ name: str(p.name).trim(), title: str(p.title), phone: str(p.phone), email: str(p.email), type: str(p.type) }))
    : [];

  return {
    ueiSAM: str(r.uei),
    cageCode: str(r.cage_code),
    legalBusinessName: str(r.legal_business_name),
    dbaName: str(r.dba_name) || undefined,
    ...(str(r.entity_url).trim() ? { entityUrl: str(r.entity_url).trim() } : {}),
    // Honest provenance: derived from registration_expiry when present, so an
    // Active flag with a past expiry never reads Active (157k-row class, 2026-11-18).
    // Still AS OF `synced_at` — the caller receives `as_of` alongside it.
    registrationStatus: deriveRegistrationStatus(
      str(r.registration_status) || null,
      str(r.registration_expiry) || null,
    ),
    registrationExpirationDate: str(r.registration_expiry) || undefined,
    ...(typeof r.exclusion_flag === 'boolean' ? { hasExclusions: r.exclusion_flag } : {}),
    physicalAddress: {
      city: str(r.physical_city) || undefined,
      stateOrProvince: str(r.physical_state) || undefined,
      zipCode: str(r.physical_zip) || undefined,
      countryCode: str(r.physical_country) || undefined,
    },
    // Full NAICS list, primary flagged where the row records one.
    naicsList: naics.map((code) => ({ naicsCode: code, isPrimary: code === primary })),
    ...(primary ? { primaryNaics: primary } : {}),
    // Tri-state — an absent key means UNKNOWN, never false.
    ...(certState('8(a)') !== undefined ? { has8a: certState('8(a)') } : {}),
    ...(certState('HUBZone') !== undefined ? { hasHUBZone: certState('HUBZone') } : {}),
    ...(certState('SDVOSB') !== undefined ? { hasSDVOSB: certState('SDVOSB') } : {}),
    ...(certState('WOSB') !== undefined ? { hasWOSB: certState('WOSB') } : {}),
    ...(certs.length ? { businessTypes: certs } : {}),
    certificationStatus,
    ...(str(r.sam_url) ? { samUrl: str(r.sam_url) } : {}),
    ...(pocs.length ? { pointsOfContact: pocs } : {}),
  } as SAMEntity;
}

/**
 * UEI lookup that distinguishes absent vs registry unavailable.
 * Prefer this over `localEntityByUEI` when a null must not mean "does not exist".
 */
export type LocalEntityLookup =
  | { status: 'found'; hit: LocalEntityHit }
  | { status: 'absent' }
  | { status: 'unavailable'; detail: string };

export async function lookupLocalEntityByUEI(uei: string): Promise<LocalEntityLookup> {
  const sb = db();
  if (!sb) return { status: 'unavailable', detail: 'Supabase client unavailable' };
  if (!uei) return { status: 'absent' };
  const { data, error } = await sb
    .from('sam_entities')
    .select(LOCAL_ENTITY_COLUMNS)
    .eq('uei', uei.trim().toUpperCase())
    .limit(1);
  // ⚠️ Do not collapse query errors into "absent". A silent null is exactly what hid
  // the first version of this file naming a column that does not exist (`updated_at` —
  // the real one is `synced_at`): PostgREST fails the WHOLE query on one bad column name.
  if (error) {
    console.error('[sam-local-fallback] uei query failed:', error.message);
    return { status: 'unavailable', detail: error.message };
  }
  if (!data?.length) return { status: 'absent' };
  const row = data[0] as unknown as Record<string, unknown>;
  return {
    status: 'found',
    hit: toHit(row),
  };
}

/** Look a UEI up in the local mirror. Null = absent OR unavailable (legacy callers). */
export async function localEntityByUEI(uei: string): Promise<LocalEntityHit | null> {
  const r = await lookupLocalEntityByUEI(uei);
  return r.status === 'found' ? r.hit : null;
}

/**
 * Look a legal business name up in the local mirror.
 * Uses the legal-name stem so ", LLC" and "LLC" resolve to the same row.
 * Also searches DBA so a trade name is not reported as unregistered.
 */
/**
 * Whole-word name filters for the local mirror (Eric, 2026-11-25: name-only entity resolution, EFS Digital case).
 * The plain `%stem%` ILIKE matched INSIDE words: "EFS" returned CHIEFS, REEFS, DEFSEC, BELIEFS and filled the
 * 25-row cap with them, and the name path ignored the caller's state. The ILIKE stays as the index-friendly
 * prefilter (tokens in order, any separator); a POSIX word-boundary regex then keeps only whole-word matches.
 */
export function localNameFilters(name: string): { ilike: string; regex: string } | null {
  const stem = legalNameSearchStem(name).replace(/[%_]/g, '').trim() || name.replace(/[%_]/g, '').trim();
  const tokens = stem.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!tokens.length) return null;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    ilike: `%${tokens.join('%')}%`,
    regex: `\\m${tokens.map(esc).join('[^[:alnum:]]+')}\\M`,
  };
}

export async function lookupLocalEntitiesByName(name: string, limit = 10, state?: string): Promise<
  | { status: 'found'; hits: LocalEntityHit[] }
  | { status: 'absent' }
  | { status: 'unavailable'; detail: string }
> {
  const sb = db();
  if (!sb) return { status: 'unavailable', detail: 'Supabase client unavailable' };
  if (!name.trim()) return { status: 'absent' };
  const cap = Math.min(Math.max(limit, 1), 25);
  const f = localNameFilters(name);
  if (!f) return { status: 'absent' };
  const st = String(state ?? '').trim().toUpperCase();
  const byName = (col: 'legal_business_name' | 'dba_name') => {
    let q = sb.from('sam_entities').select(LOCAL_ENTITY_COLUMNS).ilike(col, f.ilike).filter(col, 'imatch', f.regex);
    if (/^[A-Z]{2}$/.test(st)) q = q.eq('physical_state', st);
    return q.limit(cap);
  };

  const { data: legal, error: legalErr } = await byName('legal_business_name');
  if (legalErr) {
    console.error('[sam-local-fallback] legal-name query failed:', legalErr.message);
    return { status: 'unavailable', detail: legalErr.message };
  }

  const { data: dba, error: dbaErr } = await byName('dba_name');
  if (dbaErr) {
    console.error('[sam-local-fallback] dba-name query failed:', dbaErr.message);
    return { status: 'unavailable', detail: dbaErr.message };
  }

  const byUei = new Map<string, LocalEntityHit>();
  for (const row of [...(legal || []), ...(dba || [])] as unknown as Record<string, unknown>[]) {
    const hit: LocalEntityHit = {
      entity: toSamEntity(row),
      asOf: typeof row.synced_at === 'string' ? row.synced_at : null,
    };
    const uei = hit.entity.ueiSAM || String(row.uei || '');
    if (!uei || byUei.has(uei)) continue;
    byUei.set(uei, hit);
    if (byUei.size >= cap) break;
  }
  if (byUei.size === 0) return { status: 'absent' };
  return { status: 'found', hits: [...byUei.values()] };
}

/**
 * Registrations whose SAM entityURL is on `domain` (bare host, e.g. "efsdigital.com"). The ILIKE is a prefilter;
 * the caller confirms the exact host. Most mirror rows hold no entityURL today: absence proves nothing.
 */
export async function lookupLocalEntitiesByWebsite(domain: string, limit = 10): Promise<
  | { status: 'found'; hits: LocalEntityHit[] }
  | { status: 'absent' }
  | { status: 'unavailable'; detail: string }
> {
  const sb = db();
  if (!sb) return { status: 'unavailable', detail: 'Supabase client unavailable' };
  const d = domain.replace(/[%_]/g, '').trim();
  if (!d) return { status: 'absent' };
  const { data, error } = await sb
    .from('sam_entities')
    .select(LOCAL_ENTITY_COLUMNS)
    .ilike('entity_url', `%${d}%`)
    .limit(Math.min(Math.max(limit, 1), 25));
  if (error) {
    console.error('[sam-local-fallback] website query failed:', error.message);
    return { status: 'unavailable', detail: error.message };
  }
  const hits = ((data || []) as unknown as Record<string, unknown>[]).map((row) => ({
    entity: toSamEntity(row),
    asOf: typeof row.synced_at === 'string' ? row.synced_at : null,
  }));
  return hits.length ? { status: 'found', hits } : { status: 'absent' };
}

export async function localEntitiesByName(name: string, limit = 10, state?: string): Promise<LocalEntityHit[]> {
  const r = await lookupLocalEntitiesByName(name, limit, state);
  return r.status === 'found' ? r.hits : [];
}

/** Longest a stored-copy search may run. Postgres stops a statement at 8 s; this also covers a hung connection. */
const LOCAL_SEARCH_TIMEOUT_MS = 9_000;

export type LocalEntitySearch =
  | { status: 'found'; hits: LocalEntityHit[]; truncated: boolean }
  | { status: 'absent' }
  | { status: 'unavailable'; detail: string };

const isActiveHit = (h: LocalEntityHit) => /^active$/i.test(h.entity.registrationStatus ?? '');

/** Active registrations first, then the latest expiry, then UEI so the order never depends on the query plan. */
function byActiveThenExpiry(a: LocalEntityHit, b: LocalEntityHit): number {
  return Number(isActiveHit(b)) - Number(isActiveHit(a))
    || (b.entity.registrationExpirationDate ?? '').localeCompare(a.entity.registrationExpirationDate ?? '')
    || a.entity.ueiSAM.localeCompare(b.entity.ueiSAM);
}

/** CAGE lookup in the stored copy (indexed). A list, because some CAGE codes sit on two registrations. */
export async function lookupLocalEntitiesByCage(cage: string): Promise<LocalEntitySearch> {
  const sb = db();
  if (!sb) return { status: 'unavailable', detail: 'Supabase client unavailable' };
  const code = cage.trim().toUpperCase();
  if (!code) return { status: 'absent' };
  const { data, error } = await sb
    .from('sam_entities')
    .select(LOCAL_ENTITY_COLUMNS)
    .eq('cage_code', code)
    .order('registration_expiry', { ascending: false, nullsFirst: false })
    .order('uei')
    .limit(26)
    .abortSignal(AbortSignal.timeout(LOCAL_SEARCH_TIMEOUT_MS));
  if (error) {
    console.error('[sam-local-fallback] cage query failed:', error.message);
    return { status: 'unavailable', detail: error.message };
  }
  const hits = ((data || []) as unknown as Record<string, unknown>[]).map(toHit).sort(byActiveThenExpiry);
  if (!hits.length) return { status: 'absent' };
  return { status: 'found', hits: hits.slice(0, 25), truncated: hits.length > 25 };
}

const LEGAL_ENDINGS = [
  ['l', 'l', 'l', 'p'], ['l', 'l', 'c'], ['l', 'l', 'p'], ['l', 'p'], ['p', 'c'],
  ...['incorporated', 'inc', 'llc', 'corporation', 'corp', 'company', 'co', 'ltd', 'limited', 'lp', 'llp', 'lllp', 'pllc', 'pc'].map((e) => [e]),
];
// ASCII on purpose: the same pattern text runs in Postgres and in JavaScript, so the two cannot drift apart.
const SEP = '[^a-z0-9]';
const NOT_WORD = `${SEP}+`;
/** Rows one name scan reads. A name matching fewer is ranked completely from that one scan. */
const NAME_SCAN_ROWS = 200;

/**
 * Filters for the ranked name search. Differs from `localNameFilters` on purpose: only TRAILING legal endings are
 * dropped ("Walsh Construction Company II" keeps its "Company"; dropping it mid-name found nothing), "&" and "and"
 * are the same, "The" at either end is optional, and accents are folded. `exact` is the whole name, give or take case, punctuation and legal ending.
 */
export function rankedNameFilters(name: string): { ilike: string; contains: string; exact: string } | null {
  let tokens = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  // A trailing "The" goes with the endings: SAM.gov stores "BOEING COMPANY, THE".
  for (let cut = true; cut;) {
    cut = false;
    for (const end of [...LEGAL_ENDINGS, ['the']]) {
      const left = tokens.slice(0, -end.length).join('');
      // Keep at least 2 characters, so "X Corp" stays searchable.
      if (left.length >= 2 && end.every((t, i) => tokens[tokens.length - end.length + i].toLowerCase() === t)) {
        tokens = tokens.slice(0, -end.length);
        cut = true;
        break;
      }
    }
  }
  if (tokens.length > 1 && tokens[0].toLowerCase() === 'the') tokens = tokens.slice(1);
  const words = tokens.filter((t) => t.toLowerCase() !== 'and');
  if (words.length) tokens = words;
  if (tokens.join('').length < 2) return null;
  const body = tokens.join(`${NOT_WORD}(and${NOT_WORD})?`);
  const endings = LEGAL_ENDINGS.map((e) => e.join(NOT_WORD)).join('|');
  return {
    ilike: `%${tokens.join('%')}%`,
    contains: `(^|${SEP})${body}(${SEP}|$)`,
    exact: `^${SEP}*(the${NOT_WORD})?${body}(${NOT_WORD}(${endings}|the|and))*${SEP}*$`,
  };
}

/**
 * Ranked name search of the stored copy: exact names first, then active registrations, then the rest.
 *
 * `lookupLocalEntitiesByName` caps the rows BEFORE anything is ranked, so for a common name the exact or active
 * company can be cut out. Here one scan reads the best NAME_SCAN_ROWS rows (active first) and ranks them; only when a
 * name matches more than that does a second query fetch the exact names, so the cap never hides one. `truncated` says
 * when lower-ranked rows were left out.
 */
export async function searchLocalEntitiesByNameRanked(name: string, limit = 10, state?: string): Promise<LocalEntitySearch> {
  const sb = db();
  if (!sb) return { status: 'unavailable', detail: 'Supabase client unavailable' };
  const f = rankedNameFilters(name);
  if (!f) return { status: 'absent' };
  const cap = Math.min(Math.max(Math.trunc(limit) || 1, 1), 25);
  const signal = AbortSignal.timeout(LOCAL_SEARCH_TIMEOUT_MS);
  // Both name columns in one pass: a name search is a full scan (~1.2 s measured 2026-12-24, no usable index), and
  // four separate queries took ~3 s. The filters hold only letters, digits and pattern signs, never a quote.
  const run = async (regex: string, rows: number) => {
    const either = ['legal_business_name', 'dba_name'].map((c) => `and(${c}.ilike."${f.ilike}",${c}.imatch."${regex}")`);
    let q = sb.from('sam_entities').select(LOCAL_ENTITY_COLUMNS).or(either.join(','));
    if (state) q = q.eq('physical_state', state);
    // Expiry order is active-first: no unexpired row has a stored status other than Active (checked 2026-12-24).
    const { data, error } = await q.order('registration_expiry', { ascending: false, nullsFirst: false }).order('uei').limit(rows).abortSignal(signal);
    if (error) console.error('[sam-local-fallback] ranked name query failed:', error.message);
    return { rows: (data || []) as unknown as Record<string, unknown>[], error };
  };
  const scan = await run(f.contains, NAME_SCAN_ROWS);
  if (scan.error) return { status: 'unavailable', detail: scan.error.message };
  const more = scan.rows.length === NAME_SCAN_ROWS ? await run(f.exact, cap + 1) : null;
  if (more?.error) return { status: 'unavailable', detail: more.error.message };

  const isExact = new RegExp(f.exact, 'i');
  const exact: LocalEntityHit[] = [];
  const rest: LocalEntityHit[] = [];
  const seen = new Set<string>();
  for (const row of [...(more?.rows ?? []), ...scan.rows]) {
    const uei = String(row.uei ?? '');
    if (!uei || seen.has(uei)) continue;
    seen.add(uei);
    (isExact.test(String(row.legal_business_name ?? '')) || isExact.test(String(row.dba_name ?? '')) ? exact : rest).push(toHit(row));
  }
  const hits = [...exact.sort(byActiveThenExpiry), ...rest.sort(byActiveThenExpiry)];
  if (!hits.length) return { status: 'absent' };
  return { status: 'found', hits: hits.slice(0, cap), truncated: hits.length > cap };
}
