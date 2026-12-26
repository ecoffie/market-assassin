/**
 * MCP tool: lookup_sam_entity — a contractor's SAM.gov registration, read from Mindy's copy (`sam_entities`).
 *
 * Pass a UEI for an exact entity, or a company name to search. Returns UEI/CAGE, legal name, registration status,
 * NAICS, certifications (8(a), HUBZone, etc.) and location. The "is this vendor real, registered, and set-aside
 * eligible?" check.
 *
 * Postgres only, with no option to do otherwise: the SAM extract loads the table on a schedule, and nothing here calls
 * SAM.gov while someone is waiting. A row is a normal answer dated by its `synced_at`; a field the row does not hold
 * stays blank; a missing row says "not in the copy as of <date>" and its UEI is saved for the next ingest; an unreadable
 * table is `lookup_failed`, never "not registered". credits: 5. `_meta` always ships; `_ai_hint` OFF by default.
 */
import type { SAMEntity } from '@/lib/sam/entity-api';
import { lookupLocalEntitiesByName, lookupLocalEntityByUEI, notInSamCopy, samCopyDate } from '@/lib/sam/entity-local-fallback';
import { classifyNameHits } from '@/lib/contractor/name-resolution';
import { filterBlankPscList } from '@/lib/contractor/award-history-shape';
import { mcpFlags } from '@/lib/mcp/flags';
import { saveMissedKey } from '@/lib/coverage/log-gap';
import { lookupCachedEntityPocs, REGISTERED_POC_LABEL } from '@/lib/sam/registered-poc';
import { unestablishedPrograms, type CertProgram, type CertificationRecord } from '@/lib/sam/certification-status';
import { registrationPurposeReadiness, type RegistrationPurposeReadiness } from '@/lib/sam/registration-purpose';

/** The assistant-facing sentence: an unknown certification must never read as "not certified". */
function certificationNote(records: CertificationRecord[] | undefined): string | undefined {
  const unknown = unestablishedPrograms(records || []);
  if (!unknown.length) return undefined;
  return `Mindy's copy of SAM.gov does not establish ${unknown.join(', ')} for this firm (see certification_status reasons). `
    + 'That is UNKNOWN, not "not certified" — do not say the firm lacks these certifications. '
    + 'Confirm against the SBA certification record before stating set-aside eligibility.';
}

export interface SamEntityInput {
  /** 12-char SAM UEI for an exact lookup. */
  uei?: string;
  /** Company legal name to search (used when no UEI is given). */
  name?: string;
  /** Optional 2-letter state filter for name search. */
  state?: string;
  /** Max name-search matches (default 10, max 25). */
  limit?: number;
}

/** Evidence for a name miss: legal and DBA names in the copy were both searched. */
export interface SamEntityReconciliation {
  outcome: 'not_found';
  sources_checked: Array<{ source: 'local_registry'; hits: number; status: 'ok' }>;
  note: string;
}

export interface SamEntityResult {
  queried: { uei?: string; name?: string; state?: string };
  /** Exact entity when a UEI was given. */
  entity: SAMEntity | null;
  /** Name-search matches when no UEI was given. */
  matches: SAMEntity[];
  /**
   * Per-cert PROVENANCE (Eric #3, 2026-07-28) — so a consumer never presents a SAM SELF-IDENTIFIED
   * cert as if it were the authoritative SBA determination. 8(a)/HUBZone come from SBA-certified SAM
   * codes (A6/XX); SDVOSB/WOSB come from SAM's self-identified field, so they are NOT the authoritative
   * SBA VetCert status. Only present on a UEI lookup with a found entity.
   */
  cert_provenance?: Array<{ cert: string; source: 'sba' | 'self'; source_label: string; authoritative: boolean }>;
  /**
   * Per-program SBA certification status for `entity` (8(a)/HUBZone/WOSB/EDWOSB): active /
   * inactive / not_listed / not_established, SAM entry + exit dates, basis and reasons.
   * not_established is UNKNOWN — never "not certified". Mirrors entity.certificationStatus.
   */
  certification_status?: CertificationRecord[];
  /** Present only when some program is not_established — the sentence to repeat, not override. */
  certification_note?: string;
  /**
   * Whether SAM's registration PURPOSE covers contract awards (purposeOfRegistrationCode/Desc).
   * `warning` is present only when SAM positively lists an assistance-only purpose (Z1) — repeat it.
   * `contract_awards: 'unknown'` + `note` when the field is absent (e.g. a mirror record): never a
   * warning, never "registered". Present whenever `entity` is.
   */
  registration_readiness?: RegistrationPurposeReadiness;
  /** Present whenever `entity` is. Rules the host must follow when it repeats this record. */
  host_rules?: string[];
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    match_count: number;
    mode: 'uei' | 'name' | 'empty';
    /** Always Mindy's copy of SAM.gov (`sam_entities`). Say "as of <as_of>", never imply a live check. */
    source: 'local_registry';
    /** A hit: when that row was last loaded. A miss: when the copy was last loaded. null = unknown. */
    as_of?: string | null;
    /**
     * When Mindy's copy of this registration (status, expiry, days left) was taken from SAM.gov:
     * the row's synced_at. null = unknown, never
     * "today". Present whenever `entity` is. A renewal made after this date does not show yet.
     */
    registration_as_of?: string | null;
    source_note?: string;
    /**
     * Where entity.pointsOfContact came from. sam_api_cache = the stored raw SAM response for this
     * UEI (dated by points_of_contact_as_of); none = no registered POC held.
     */
    points_of_contact_source?: 'local_registry' | 'sam_api_cache' | 'none';
    points_of_contact_as_of?: string | null;
    /** These are registered SAM POCs, not a designated small business liaison. */
    points_of_contact_label?: string;
    /**
     * found = unique entity. ambiguous = several hits, none selected.
     * not_found = the copy was read and holds no match (as_of dates the copy). NOT "unregistered".
     * lookup_failed = the lookup itself failed — NOT "unregistered".
     * empty = no query.
     */
    lookup_status: 'found' | 'ambiguous' | 'not_found' | 'lookup_failed' | 'empty';
    match_status?: string;
    /** Present on name-mode `not_found` only: the legal and DBA names in the copy were both searched. */
    reconciliation?: SamEntityReconciliation;
  };
}

function pickUniqueEntity(
  name: string,
  matches: SAMEntity[],
): { entity: SAMEntity | null; status: 'found' | 'ambiguous' | 'not_found' } {
  const classified = classifyNameHits(
    name,
    matches.map((m) => ({
      name: m.legalBusinessName || '',
      uei: m.ueiSAM,
      total_obligated: 0,
      award_count: 0,
      dba: m.dbaName,
    })),
    matches.length,
  );
  if (classified.status === 'unique') {
    return { entity: matches.find((m) => m.ueiSAM === classified.uei) || null, status: 'found' };
  }
  if (classified.status === 'ambiguous') return { entity: null, status: 'ambiguous' };
  return { entity: null, status: 'not_found' };
}

/** The one host rule for any expiry / renewal statement (sam-expiry-as-of-date, 2026-12-10). */
export const SAM_EXPIRY_AS_OF_RULE =
  'When you state the SAM registration expiry or days left, say it is per Mindy\'s copy of SAM.gov as of ' +
  '_meta.registration_as_of (or "date of Mindy\'s copy unknown" when it is null), and add that a recent renewal ' +
  'may not show yet, so the company should check SAM.gov. Never present it as checked today.';

export async function lookupSamEntity(input: SamEntityInput): Promise<SamEntityResult> {
  const uei = String(input.uei ?? '').trim().toUpperCase();
  const name = String(input.name ?? '').trim();
  const state = String(input.state ?? '').trim().toUpperCase();
  const limit = Math.min(Math.max(Number(input.limit) || 10, 1), 25);
  const mode: 'uei' | 'name' | 'empty' = uei ? 'uei' : name ? 'name' : 'empty';

  let entity: SAMEntity | null = null;
  let matches: SAMEntity[] = [];
  let asOf: string | null = null;
  // Each hit's own synced_at, so the picked entity is dated by ITS row, not the first hit's.
  const asOfByUei = new Map<string, string | null>();
  let lookupStatus: SamEntityResult['_meta']['lookup_status'] = mode === 'empty' ? 'empty' : 'not_found';

  try {
    const looked = mode === 'uei' ? await lookupLocalEntityByUEI(uei)
      : mode === 'name' ? await lookupLocalEntitiesByName(name, limit, state)
      : null;
    if (looked?.status === 'unavailable') {
      lookupStatus = 'lookup_failed';
    } else if (looked?.status === 'found') {
      const hits = 'hit' in looked ? [looked.hit] : looked.hits;
      for (const h of hits) asOfByUei.set(String(h.entity.ueiSAM || '').toUpperCase(), h.asOf);
      asOf = hits[0]?.asOf ?? null;
      if (mode === 'uei') {
        entity = hits[0].entity;
        lookupStatus = 'found';
      } else {
        matches = hits.map((h) => h.entity);
        const picked = pickUniqueEntity(name, matches);
        lookupStatus = picked.status;
        entity = picked.entity;
      }
    }
  } catch (err) {
    lookupStatus = 'lookup_failed';
    console.error('[mcp:lookup_sam_entity] sam_entities read failed:', err);
  }
  // Degraded means one thing: the table could not be read. A dated row, or a dated miss, is a normal answer.
  const degraded = lookupStatus === 'lookup_failed';

  // Registered POCs (R8, 2026-11-13): the row's own, else the stored raw SAM response for the UEI (sam_api_cache, also
  // Postgres).
  let pocSource: 'local_registry' | 'sam_api_cache' | 'none' = 'none';
  let pocAsOf: string | null = null;
  if (entity) {
    if (entity.pointsOfContact?.some((p) => (p.name || '').trim())) {
      pocSource = 'local_registry';
    } else {
      try {
        const cached = await lookupCachedEntityPocs(entity.ueiSAM);
        if (cached.status === 'found') {
          const before = entity;
          entity = { ...entity, pointsOfContact: cached.pocs };
          matches = matches.map((m) => (m === before || m.ueiSAM === before.ueiSAM ? { ...m, pointsOfContact: cached.pocs } : m));
          pocSource = 'sam_api_cache';
          pocAsOf = cached.asOf;
        }
      } catch (pocErr) {
        console.warn('[mcp:lookup_sam_entity] cached POC read failed:', pocErr);
      }
    }
  }

  // Name search sets `entity` to the top match's full registration AND keeps every
  // hit in `matches`. Counting the detail record made _meta.match_count 1 while
  // matches held 18 (Tanaq family, 2026-09-16). UEI mode is one record or none.
  const matchCount = mode === 'name' ? matches.length : (entity ? 1 : 0);
  const grounded = matchCount > 0;
  if (mode !== 'empty' && lookupStatus === 'not_found' && grounded && matches.length === 1 && entity) {
    lookupStatus = 'found';
  }
  if (lookupStatus === 'not_found' && !grounded) {
    asOf = await samCopyDate();
    if (mode === 'uei') void saveMissedKey('entity', uei, 'mcp');
  }

  // Per-cert provenance (Eric #3) — spell out which certs are SBA-CERTIFIED vs SAM SELF-IDENTIFIED so a
  // consumer doesn't treat a self-cert as authoritative (the "hasSDVOSB:false" trust bug). Only for a
  // found entity's true flags.
  const certProvenance: NonNullable<SamEntityResult['cert_provenance']> = [];
  if (entity) {
    const add = (cert: string, on: boolean | undefined, source: 'sba' | 'self') => {
      if (on) certProvenance.push({
        cert, source,
        source_label: source === 'sba' ? 'SBA-certified' : 'SAM self-identified',
        authoritative: source === 'sba',
      });
    };
    const statusOf = (p: CertProgram) => entity!.certificationStatus?.find((r) => r.program === p)?.status;
    add('8(a)', entity.has8a, 'sba');       // SAM code A6 = SBA Certified 8(a)
    add('HUBZone', entity.hasHUBZone, 'sba'); // SAM code XX = SBA Certified HUBZone
    add('SDVOSB', entity.hasSDVOSB, 'self'); // SAM self-identified — NOT authoritative VetCert
    // WOSB is SBA-certified when SAM's SBA list carries it (A9 WOSB / A0 EDWOSB — measured on
    // GHFYLESVE2V5); otherwise the flag came from SAM's self-identified field.
    const sbaWomen = statusOf('WOSB') === 'active' || statusOf('EDWOSB') === 'active';
    add('WOSB', entity.hasWOSB, sbaWomen ? 'sba' : 'self');
    add('EDWOSB', statusOf('EDWOSB') === 'active', 'sba');
  }

  const registrationReadiness = entity
    ? registrationPurposeReadiness(entity.purposeOfRegistrationCode, entity.purposeOfRegistration)
    : undefined;

  const missNote = `${notInSamCopy(asOf)} That is not evidence the business is unregistered: a newer registration, or a different legal name, may not show here.`;
  const reconciliation: SamEntityReconciliation | undefined =
    mode === 'name' && lookupStatus === 'not_found' && !grounded
      ? { outcome: 'not_found', sources_checked: [{ source: 'local_registry', hits: 0, status: 'ok' }], note: `Legal and DBA names were both searched, whole words. ${missNote}` }
      : undefined;
  const entityAsOf = entity ? asOfByUei.get(String(entity.ueiSAM || '').toUpperCase()) ?? null : null;

  const result: SamEntityResult = {
    queried: { ...(uei ? { uei } : {}), ...(name ? { name } : {}), ...(state ? { state } : {}) },
    entity: entity
      ? {
          ...entity,
          // Defense in depth — blank PSC rows must never reach clients.
          pscList: filterBlankPscList(entity.pscList),
        }
      : null,
    matches: matches.map((m) => ({
      ...m,
      pscList: filterBlankPscList(m.pscList),
    })),
    ...(certProvenance.length ? { cert_provenance: certProvenance } : {}),
    ...(entity?.certificationStatus ? { certification_status: entity.certificationStatus } : {}),
    ...(certificationNote(entity?.certificationStatus) ? { certification_note: certificationNote(entity?.certificationStatus) } : {}),
    ...(registrationReadiness ? { registration_readiness: registrationReadiness } : {}),
    ...(entity ? { host_rules: [SAM_EXPIRY_AS_OF_RULE] } : {}),
    _meta: {
      grounded, degraded, match_count: matchCount, mode,
      source: 'local_registry',
      lookup_status: lookupStatus,
      // Shared vocabulary with get_contractor_profile (resolution) and award history (match_status).
      match_status: lookupStatus === 'found' ? 'unique' : lookupStatus,
      ...(mode === 'empty' || degraded ? {} : { as_of: entity ? entityAsOf : asOf }),
      ...(entity ? {
        registration_as_of: entityAsOf,
        points_of_contact_source: pocSource,
        ...(pocSource === 'sam_api_cache' ? { points_of_contact_as_of: pocAsOf } : {}),
        ...(pocSource !== 'none' ? { points_of_contact_label: REGISTERED_POC_LABEL } : {}),
      } : {}),
      ...(mode === 'empty' ? {} : {
        source_note: degraded
          ? 'Mindy\'s copy of SAM.gov could not be read just now. That is not evidence the business is unregistered.'
          : grounded
          ? 'From Mindy\'s copy of SAM.gov. Status, expiry and certifications may be out of date (not re-verified just now); confirm on SAM.gov before relying on them for an award.'
          : missNote,
      }),
      ...(reconciliation ? { reconciliation } : {}),
    },
  };

  if (mcpFlags.aiHint) {
    result._ai_hint = {
      summary: mode === 'empty'
        ? 'No UEI or name supplied — nothing to look up.'
        : degraded
        ? `Mindy's copy of SAM.gov could not be read for ${uei || name} — retry; do NOT state the entity is unregistered.`
        : lookupStatus === 'ambiguous'
        ? `${matches.length} SAM matches for "${name}" — none selected. Name the legal entity or pass a UEI.`
        : grounded
        ? mode === 'uei'
          ? `${entity!.legalBusinessName || uei} — registration ${entity!.registrationStatus || 'unknown'}.`
          : `${matches.length} SAM match${matches.length === 1 ? '' : 'es'} for "${name}".`
        : `${uei || name}: ${missNote} Do not invent a UEI.`,
      how_to_use: grounded
        ? 'Cite registration status + certifications straight from the record. An Inactive/Expired registration means they cannot currently receive an award.'
        : 'No grounded entity; repeat _meta.source_note (not in the copy), never that the vendor is not registered.',
      key_caveats: [
        'Set-aside eligibility depends on the CURRENT registration status + certifications shown — not on past awards.',
        'SDVOSB is SAM SELF-IDENTIFIED, not the authoritative SBA VetCert determination. 8(a), HUBZone, and WOSB/EDWOSB when cert_provenance says "sba" come from SBA certifications listed in SAM.gov. See cert_provenance.',
        'certification_status "not_established" means UNKNOWN — never say the firm is not certified. An absent has8a/hasHUBZone/hasWOSB flag means the same. Repeat certification_note when present.',
        ...(registrationReadiness?.warning ? [registrationReadiness.warning] : []),
        ...(reconciliation
          ? ['See _meta.reconciliation for what was searched.']
          : []),
      ],
    };
  }

  return result;
}
