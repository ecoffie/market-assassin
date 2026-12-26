/**
 * THE company read: one row per UEI in `sam_entities`, loaded on a schedule from the SAM extract.
 *
 * Every request that needs a company (the MCP tool, the UEI check, chat, Vault prefill) reads it here. Request code
 * never calls SAM.gov (src/lib/serving/request-reads-postgres.unit.test.ts). A row is a normal answer dated by
 * `synced_at`. A field the row does not hold stays blank. A stale or missing row is fixed in the ingest, never by a
 * live call on the request.
 *
 * Three answers, never two (DEFECT-7, 2026-08-24): found, absent from the copy, and unreadable. An unreadable table is
 * `unavailable`, never "this company is not registered".
 *
 * The freshness column is `synced_at`, NOT `updated_at`: PostgREST fails the ENTIRE query on one unknown column.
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
}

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
  + 'registration_status, registration_expiry, exclusion_flag, sam_url, entity_url, points_of_contact, '
  + 'naics_small_business, synced_at';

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

  // SAM's per-NAICS size representation, verbatim ({"561720":"Y"|"N"|"E"}). A missing key = SAM did not say.
  const sizeByNaics = Object.fromEntries(
    Object.entries((r.naics_small_business && typeof r.naics_small_business === 'object' ? r.naics_small_business : {}) as Record<string, unknown>)
      .filter((e): e is [string, 'Y' | 'N' | 'E'] => e[1] === 'Y' || e[1] === 'N' || e[1] === 'E'),
  );

  const registrationStatus = deriveRegistrationStatus(str(r.registration_status) || null, str(r.registration_expiry) || null);

  return {
    ueiSAM: str(r.uei),
    cageCode: str(r.cage_code),
    legalBusinessName: str(r.legal_business_name),
    dbaName: str(r.dba_name) || undefined,
    ...(str(r.entity_url).trim() ? { entityUrl: str(r.entity_url).trim() } : {}),
    // Honest provenance: derived from registration_expiry when present, so an
    // Active flag with a past expiry never reads Active (157k-row class, 2026-11-18).
    // Still AS OF `synced_at` — the caller receives `as_of` alongside it.
    registrationStatus,
    ...(registrationStatus === 'Unknown' ? {} : { isActive: /^active$/i.test(registrationStatus) }),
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
    ...(Object.keys(sizeByNaics).length ? { certifications: { naicsSmallBusiness: sizeByNaics } } : {}),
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
    hit: { entity: toSamEntity(row), asOf: typeof row.synced_at === 'string' ? row.synced_at : null },
  };
}

/** When the copy was last loaded: the newest `synced_at`. Null = unknown (never "today"). Read only on a miss. */
export async function samCopyDate(): Promise<string | null> {
  const sb = db();
  if (!sb) return null;
  const { data, error } = await sb.from('sam_entities').select('synced_at').order('synced_at', { ascending: false, nullsFirst: false }).limit(1);
  if (error) {
    console.error('[sam-local-fallback] copy date query failed:', error.message);
    return null;
  }
  const v = (data?.[0] as { synced_at?: unknown } | undefined)?.synced_at;
  return typeof v === 'string' ? v : null;
}

/** The one sentence for a company the copy does not hold. It says what was checked, never "not registered". */
export function notInSamCopy(asOf: string | null): string {
  return `Not in the copy of SAM.gov as of ${asOf ? asOf.slice(0, 10) : 'an unknown date'}.`;
}

/** Companies by registered NAICS and/or CAGE, active registrations only. */
export async function lookupLocalEntitiesByCode(
  by: { naics?: string; cage?: string; state?: string; cert?: string },
  limit = 10,
): Promise<{ status: 'found'; hits: LocalEntityHit[] } | { status: 'absent' } | { status: 'unavailable'; detail: string }> {
  const sb = db();
  if (!sb) return { status: 'unavailable', detail: 'Supabase client unavailable' };
  const naics = String(by.naics ?? '').trim();
  const cage = String(by.cage ?? '').trim().toUpperCase();
  if (!naics && !cage) return { status: 'absent' };
  let q = sb.from('sam_entities').select(LOCAL_ENTITY_COLUMNS).eq('registration_status', 'Active')
    // Stored Active with a past expiry is not active (registration-status.ts).
    .or(`registration_expiry.is.null,registration_expiry.gte.${new Date().toISOString().slice(0, 10)}`);
  if (naics) q = q.contains('naics_codes', [naics]);
  if (cage) q = q.eq('cage_code', cage);
  if (by.cert) q = q.contains('certifications', [by.cert]);
  const st = String(by.state ?? '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(st)) q = q.eq('physical_state', st);
  const { data, error } = await q.limit(Math.min(Math.max(limit, 1), 25));
  if (error) {
    console.error('[sam-local-fallback] code query failed:', error.message);
    return { status: 'unavailable', detail: error.message };
  }
  const hits = ((data || []) as unknown as Record<string, unknown>[]).map((row) => ({
    entity: toSamEntity(row),
    asOf: typeof row.synced_at === 'string' ? row.synced_at : null,
  }));
  return hits.length ? { status: 'found', hits } : { status: 'absent' };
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
