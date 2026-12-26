/**
 * MCP tool: lookup_sam_entity — the SAM.gov registration for a contractor, from Mindy's stored copy.
 *
 * Pass a UEI for an exact entity, or a company name to search. Returns the SAM entity
 * record: UEI/CAGE, legal name, registration status, NAICS, certifications (8(a),
 * HUBZone, etc.), location. This is the "is this vendor real, registered, and
 * set-aside eligible?" check.
 *
 * The tool reads the sam_entities mirror and never calls live SAM (`mirrorOnly`, Eric 2026-12-26). The live
 * path (src/lib/sam/entity-api.ts) stays for app callers that ask for it after a mirror miss, and for the
 * find_opportunities company anchor. Public SAM data (commodity, metered). credits: 5. `_meta` always ships;
 * `_ai_hint` OFF by default.
 */
import { getEntityByUEI, searchEntities, type SAMEntity } from '@/lib/sam/entity-api';
import { lookupLocalEntitiesByName, lookupLocalEntityByUEI } from '@/lib/sam/entity-local-fallback';
import { classifyNameHits } from '@/lib/contractor/name-resolution';
import { filterBlankPscList } from '@/lib/contractor/award-history-shape';
import { mcpFlags } from '@/lib/mcp/flags';
import { getReadClient } from '@/lib/supabase/server-clients';
import { lookupCachedEntityPocs, REGISTERED_POC_LABEL } from '@/lib/sam/registered-poc';
import {
  certFlag, downgradeOnExtractConflict, downgradeUncheckedPlaceholderNegatives, unestablishedPrograms,
  type CertProgram, type CertificationRecord,
} from '@/lib/sam/certification-status';
import { registrationPurposeReadiness, type RegistrationPurposeReadiness } from '@/lib/sam/registration-purpose';

type CertCrossCheck = 'not_needed' | 'checked' | 'unavailable';

/**
 * A live `not_listed` that rests only on SAM's single-blank placeholder is checked against the
 * stored SAM extract. If the extract shows the program, the negative becomes not_established
 * (certification-status.ts `downgradeOnExtractConflict`). Measured 2026-11-09: ≈201 of 28,181
 * placeholder firms carry a current 8(a) in the extract — without this they read "not 8(a)".
 * Only ever weakens a negative. An unreachable extract also weakens it (fail safe).
 */
async function reconcileCertsWithExtract(entity: SAMEntity): Promise<{ entity: SAMEntity; crossCheck: CertCrossCheck }> {
  const recs = entity.certificationStatus;
  if (!recs?.some((r) => r.status === 'not_listed' && r.reasons.includes('sam_placeholder_entry'))) {
    return { entity, crossCheck: 'not_needed' };
  }
  // FAIL SAFE: if the check cannot run, the placeholder negatives become not_established —
  // never a silent `false` (ChatGPT's projection drops _meta.certification_cross_check, so a
  // _meta marker alone would not reach that host).
  const unchecked = () => ({ entity: withRecords(entity, downgradeUncheckedPlaceholderNegatives(recs)), crossCheck: 'unavailable' as const });
  let shows: Partial<Record<CertProgram, boolean | 'conflicting'>> = {};
  try {
    const looked = await lookupLocalEntityByUEI(entity.ueiSAM);
    if (looked.status === 'unavailable') return unchecked();
    if (looked.status === 'found') {
      // active → the extract shows it. conflicting_extract_fields → the extract contradicts
      // itself about it (Jordon pattern); that is contradiction, not agreement with SAM's
      // placeholder, so it weakens the negative as well. Neither becomes a positive.
      shows = Object.fromEntries(
        (looked.hit.entity.certificationStatus || []).map((r) => [
          r.program,
          r.status === 'active' ? true : r.reasons.includes('conflicting_extract_fields') ? 'conflicting' : false,
        ]),
      ) as Partial<Record<CertProgram, boolean | 'conflicting'>>;
    }
  } catch (err) {
    console.warn('[mcp:lookup_sam_entity] extract cross-check unavailable:', err);
    return unchecked();
  }
  const { records, downgraded } = downgradeOnExtractConflict(recs, shows);
  if (!downgraded.length) return { entity, crossCheck: 'checked' };
  return { entity: withRecords(entity, records), crossCheck: 'checked' };
}

/** Replace the status records and recompute the tri-state flags from them (absent = unknown). */
function withRecords(entity: SAMEntity, records: CertificationRecord[]): SAMEntity {
  const next: SAMEntity = { ...entity, certificationStatus: records };
  const setFlag = (key: 'has8a' | 'hasHUBZone' | 'hasWOSB', v: boolean | undefined) => {
    if (v === undefined) delete next[key]; else next[key] = v;
  };
  setFlag('has8a', certFlag(records, '8(a)'));
  setFlag('hasHUBZone', certFlag(records, 'HUBZone'));
  const sbaWomen = certFlag(records, 'WOSB', 'EDWOSB');
  if (sbaWomen === true || entity.businessTypes?.includes('WOSB')) setFlag('hasWOSB', true);
  else if (sbaWomen === undefined) setFlag('hasWOSB', undefined);
  return next;
}

/** The assistant-facing sentence: an unknown certification must never read as "not certified". */
function certificationNote(records: CertificationRecord[] | undefined): string | undefined {
  const unknown = unestablishedPrograms(records || []);
  if (!unknown.length) return undefined;
  return `SAM.gov did not establish ${unknown.join(', ')} for this firm (see certification_status reasons). `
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

/** Evidence for a name miss: legal + DBA live + local mirror were checked (Monarch #14). */
export interface SamEntityReconciliation {
  outcome: 'not_found';
  sources_checked: Array<{
    source: 'sam_live_legal' | 'sam_live_dba' | 'local_registry';
    hits: number;
    status: 'ok' | 'unavailable' | 'skipped';
  }>;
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
    /** Where the answer came from. 'local_registry' means live SAM was unavailable and this
     *  is a CACHED registration — the consumer must say "as of <as_of>", never imply a live check. */
    source?: 'sam_live' | 'local_registry';
    /** When the local row was last refreshed from SAM. Present only for source='local_registry'. */
    as_of?: string | null;
    /** The returned mirror row's own synced_at. Present when the tool returns one company. */
    synced_at?: string | null;
    /** On a mirror miss: the newest synced_at in the mirror. null = the date could not be read. */
    mirror_as_of?: string | null;
    /** Set on a mirror miss: "we hold no row" is not an answer the caller pays for. */
    billing_outcome?: 'nonbillable_no_market';
    /**
     * When Mindy's copy of this registration (status, expiry, days left) was taken from SAM.gov:
     * the mirror row's synced_at, or the stored SAM response's fetched_at. null = unknown, never
     * "today". Present whenever `entity` is. A renewal made after this date does not show yet.
     */
    registration_as_of?: string | null;
    source_note?: string;
    /**
     * Whether a live placeholder negative was checked against the stored SAM extract.
     * `unavailable` = the check could not run, so placeholder negatives were made not_established.
     */
    certification_cross_check?: CertCrossCheck;
    /**
     * Where entity.pointsOfContact came from. sam_api_cache = the stored raw SAM response for this
     * UEI (dated by points_of_contact_as_of); none = no registered POC held. Never a live call
     * beyond the entity lookup itself.
     */
    points_of_contact_source?: 'sam_live' | 'local_registry' | 'sam_api_cache' | 'none';
    points_of_contact_as_of?: string | null;
    /** These are registered SAM POCs, not a designated small business liaison. */
    points_of_contact_label?: string;
    /**
     * found = unique entity. ambiguous = several hits, none selected.
     * not_found = both live and local agreed there is no row.
     * not_in_mirror = Mindy's copy has no row and SAM.gov was not asked — NOT "unregistered".
     * lookup_failed = the lookup itself failed — NOT "unregistered".
     * empty = no query.
     */
    lookup_status: 'found' | 'ambiguous' | 'not_found' | 'not_in_mirror' | 'lookup_failed' | 'empty';
    match_status?: string;
    /**
     * Present on name-mode `not_found` only. Documents that legal-name, DBA, and the
     * local mirror were consulted — so a prior claim that "Monarch Yachts" is a DBA of
     * a registered firm is reconciled as: sources currently return no match (not a
     * missed DBA classifier).
     */
    reconciliation?: SamEntityReconciliation;
  };
}

function mergeEntities(groups: SAMEntity[][]): SAMEntity[] {
  const byUei = new Map<string, SAMEntity>();
  for (const list of groups) {
    for (const e of list) {
      const uei = String(e.ueiSAM || '').trim().toUpperCase();
      if (!uei) continue;
      const prev = byUei.get(uei);
      if (!prev) {
        byUei.set(uei, e);
        continue;
      }
      // Live legal-name hits often omit dbaName. Overlay it from a later DBA/local row
      // so "Monarch Yachts" can unique-pick the same UEI.
      if (!prev.dbaName && e.dbaName) {
        byUei.set(uei, { ...prev, dbaName: e.dbaName });
      }
    }
  }
  return [...byUei.values()];
}

function pickUniqueEntity(
  name: string,
  matches: SAMEntity[],
  truncated = false, // more rows may exist than were read: an unseen one could also match, so do not pick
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
    matches.length + (truncated ? 1 : 0),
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

/** Mirror rows are dated by synced_at; SAM responses by the stored copy's fetched_at. Unknown stays null. */
function registrationAsOf(entity: SAMEntity, fromMirror: boolean, mirrorAsOf: string | null): string | null {
  return fromMirror ? mirrorAsOf : entity.recordAsOf ?? null;
}

/** The most rows the mirror name search returns (entity-local-fallback.ts caps it here too). */
const MIRROR_NAME_CAP = 25;

/** The newest synced_at in the mirror. null = unknown (unreadable or empty), never "today". */
async function newestMirrorSync(): Promise<string | null> {
  try {
    const { data, error } = await getReadClient()
      .from('sam_entities').select('synced_at').not('synced_at', 'is', null)
      .order('synced_at', { ascending: false }).limit(1);
    if (error) throw new Error(error.message);
    const v = data?.[0]?.synced_at;
    return typeof v === 'string' ? v : null;
  } catch (err) {
    console.warn('[mcp:lookup_sam_entity] mirror date unreadable:', err);
    return null;
  }
}

/**
 * `mirrorOnly` is the lookup_sam_entity tool: sam_entities only, never live SAM. `cacheOnly` is Ask Mindy research
 * mode. Neither set = live first, for app callers that already tried the mirror.
 */
export async function lookupSamEntity(input: SamEntityInput, opts: { cacheOnly?: boolean; mirrorOnly?: boolean } = {}): Promise<SamEntityResult> {
  const mirrorOnly = opts.mirrorOnly === true && !opts.cacheOnly;
  const uei = String(input.uei ?? '').trim().toUpperCase();
  const name = String(input.name ?? '').trim();
  const state = String(input.state ?? '').trim().toUpperCase();
  const limit = Math.min(Math.max(Number(input.limit) || 10, 1), 25);
  const mode: 'uei' | 'name' | 'empty' = uei ? 'uei' : name ? 'name' : 'empty';

  let entity: SAMEntity | null = null;
  let matches: SAMEntity[] = [];
  let degraded = false;
  let usedLocal = false;
  let localAsOf: string | null = null;
  // Each mirror hit's own synced_at, so the picked entity is dated by ITS row, not the first hit's.
  const localAsOfByUei = new Map<string, string | null>();
  let lookupStatus: SamEntityResult['_meta']['lookup_status'] = mode === 'empty' ? 'empty' : 'not_found';
  // Name-miss evidence (Monarch #14): count every source consulted before asserting absence.
  let liveLegalHits = 0;
  let liveDbaHits = 0;
  let liveDbaStatus: 'ok' | 'unavailable' | 'skipped' = mode === 'name' ? 'skipped' : 'skipped';
  let localHits = 0;
  let localStatus: 'ok' | 'unavailable' | 'skipped' = 'skipped';
  let mirrorAsOf: string | null = null;

  // The mirror lookup, shared by the tool, the live-failure fallback and research mode's cache-only path.
  const localLookup = async (): Promise<void> => {
    try {
      if (mode === 'uei') {
        const looked = await lookupLocalEntityByUEI(uei);
        if (looked.status === 'found') { entity = looked.hit.entity; localAsOf = looked.hit.asOf; usedLocal = true; lookupStatus = 'found'; localHits = 1; localStatus = 'ok'; }
        else if (looked.status === 'unavailable') { lookupStatus = 'lookup_failed'; localStatus = 'unavailable'; }
        else { localStatus = 'ok'; localHits = 0; }
      } else if (mode === 'name') {
        // The tool judges uniqueness over every row it can read, not the caller's limit: limit=1 must not make a
        // shared name look unique.
        const cap = mirrorOnly ? MIRROR_NAME_CAP : limit;
        const looked = await lookupLocalEntitiesByName(name, cap, state);
        if (looked.status === 'found') {
          for (const h of looked.hits) localAsOfByUei.set(String(h.entity.ueiSAM || '').toUpperCase(), h.asOf);
          matches = looked.hits.map((h) => h.entity);
          localHits = looked.hits.length;
          localStatus = 'ok';
          const picked = pickUniqueEntity(name, matches, mirrorOnly && looked.hits.length >= cap);
          lookupStatus = picked.status;
          entity = picked.entity;
          localAsOf = looked.hits[0]?.asOf ?? null;
          usedLocal = true;
        } else if (looked.status === 'unavailable') {
          lookupStatus = 'lookup_failed';
          localStatus = 'unavailable';
        } else {
          localStatus = 'ok';
          localHits = 0;
        }
      }
    } catch (fallbackErr) {
      lookupStatus = 'lookup_failed';
      localStatus = 'unavailable';
      console.error('[mcp:lookup_sam_entity] local fallback also failed:', fallbackErr);
    }
  };

  if (opts.cacheOnly) {
    // Research mode (Eric, 2026-11-25: "we have sam cache no need to make live calls"): the mirror only. A miss is a
    // cached-source miss; an unreadable mirror is lookup_failed + degraded, never "unregistered".
    await localLookup();
    if ((localStatus as string) === 'unavailable') degraded = true; // set inside localLookup (TS cannot see closure writes)
    usedLocal = true; // every answer on this path, including a miss, is the cache's
  } else if (mirrorOnly) {
    await localLookup();
    usedLocal = true;
    if ((localStatus as string) === 'unavailable') degraded = true; // set inside localLookup, as above
    else if (mode !== 'empty' && localHits === 0) {
      lookupStatus = 'not_in_mirror';
      mirrorAsOf = await newestMirrorSync();
    }
    const one = entity as SAMEntity | null;
    if (mode === 'name' && one) {
      localAsOf = localAsOfByUei.get(String(one.ueiSAM || '').toUpperCase()) ?? null; // its own row's date
      matches = [one, ...matches.filter((m) => m !== one)];
    } else if (mode === 'name') {
      const dates = [...localAsOfByUei.values()];
      localAsOf = dates.length && dates.every(Boolean) ? (dates as string[]).sort()[0] : null; // several rows: the oldest
    }
    matches = matches.slice(0, limit);
  } else {
    try {
      if (mode === 'uei') {
        entity = await getEntityByUEI(uei);
        if (entity) lookupStatus = 'found';
      } else if (mode === 'name') {
        const legal = await searchEntities({ legalBusinessName: name, stateCode: state || undefined, size: limit });
        liveLegalHits = (legal.entities || []).length;
        let dbaEntities: SAMEntity[] = [];
        try {
          const dba = await searchEntities({ dbaName: name, stateCode: state || undefined, size: limit });
          dbaEntities = dba.entities || [];
          liveDbaHits = dbaEntities.length;
          liveDbaStatus = 'ok';
        } catch (dbaErr) {
          liveDbaStatus = 'unavailable';
          console.warn('[mcp:lookup_sam_entity] DBA live search failed; legal-name results still used:', dbaErr);
        }
        matches = mergeEntities([legal.entities || [], dbaEntities]);
        const picked = pickUniqueEntity(name, matches);
        lookupStatus = picked.status;
        entity = picked.entity;
        const topUei = String(entity?.ueiSAM || '').trim();
        if (topUei) {
          const detail = await getEntityByUEI(topUei).catch(() => null);
          if (detail) {
            entity = detail;
            matches = matches.map((m) => (m.ueiSAM === topUei ? detail : m));
          }
        }
      }
    } catch (err) {
      degraded = true;
      console.error('[mcp:lookup_sam_entity] live SAM failed:', err);

      // ── LOCAL REGISTRY FALLBACK (DEFECT-7) ────────────────────────────────────────────────
      // Live SAM is down/throttled/rejected. We hold ~910K SAM entities locally, so a basic
      // identity lookup must not become unusable because SAM is having a bad day. Measured on
      // the failing case: the live path returned nothing while EIGHT matching rows sat in
      // `sam_entities`. Live SAM should ENRICH the record, not be its single point of failure.
      //
      // ⚠️ `degraded` STAYS TRUE on this path. The data is a CACHED registration, not a live
      // one — the caller must be able to say "as of <date>" instead of implying a fresh check.
      await localLookup();
    }
  }

  // ── CHAIN-1 (2026-08-25) + DBA uniqueness (2026-09-20) ────────────────────────────────
  // Empty live success is not absence. Ambiguous live legal-name hits are also not
  // absence of a DBA: "Monarch Yachts" can return several Monarch* legal names while
  // the DBA sits on one local/live row. Reconcile the mirror whenever the lookup
  // did not uniquely pick — never only when matches.length === 0.
  if (!opts.cacheOnly && !mirrorOnly && !degraded && lookupStatus !== 'found' && !usedLocal && mode !== 'empty') {
    try {
      if (mode === 'uei') {
        const looked = await lookupLocalEntityByUEI(uei);
        if (looked.status === 'found') { entity = looked.hit.entity; localAsOf = looked.hit.asOf; usedLocal = true; lookupStatus = 'found'; localHits = 1; localStatus = 'ok'; }
        else if (looked.status === 'unavailable') { degraded = true; lookupStatus = 'lookup_failed'; localStatus = 'unavailable'; }
        else { localStatus = 'ok'; localHits = 0; }
      } else {
        const looked = await lookupLocalEntitiesByName(name, limit, state);
        if (looked.status === 'found') {
          for (const h of looked.hits) localAsOfByUei.set(String(h.entity.ueiSAM || '').toUpperCase(), h.asOf);
          localHits = looked.hits.length;
          localStatus = 'ok';
          const liveUeis = new Set(matches.map((m) => String(m.ueiSAM || '').toUpperCase()).filter(Boolean));
          matches = mergeEntities([matches, looked.hits.map((h) => h.entity)]);
          const picked = pickUniqueEntity(name, matches);
          lookupStatus = picked.status;
          entity = picked.entity;
          const pickedUei = String(entity?.ueiSAM || '').toUpperCase();
          if (picked.status === 'found' && pickedUei && !liveUeis.has(pickedUei)) {
            usedLocal = true;
            localAsOf = looked.hits[0]?.asOf ?? null;
          } else if (matches.length > 0 && liveUeis.size === 0) {
            usedLocal = true;
            localAsOf = looked.hits[0]?.asOf ?? null;
          }
        } else if (looked.status === 'unavailable') {
          degraded = true;
          lookupStatus = 'lookup_failed';
          localStatus = 'unavailable';
        } else {
          localStatus = 'ok';
          localHits = 0;
        }
      }
      if (usedLocal) {
        console.warn(`[mcp:lookup_sam_entity] live SAM missed a unique pick for ${mode}="${mode === 'uei' ? uei : name}" — reconciled against the local registry, not reported as absent.`);
      }
    } catch (reconcileErr) {
      degraded = true;
      lookupStatus = 'lookup_failed';
      localStatus = 'unavailable';
      console.error('[mcp:lookup_sam_entity] local reconciliation failed:', reconcileErr);
    }
  }

  // Certification truth (2026-11-09): a live answer resting on SAM's placeholder is checked
  // against the stored extract. A local-registry answer IS the extract — nothing to check.
  let certCrossCheck: CertCrossCheck = 'not_needed';
  if (entity && !usedLocal) {
    const reconciled = await reconcileCertsWithExtract(entity);
    certCrossCheck = reconciled.crossCheck;
    if (reconciled.entity !== entity) {
      const before = entity;
      entity = reconciled.entity;
      matches = matches.map((m) => (m === before ? reconciled.entity : m));
    }
  }

  // Registered POCs (R8, 2026-11-13). The local path used to return no pointsOfContact even when
  // Mindy held them: the mirror column was not mapped, and the stored raw SAM response for the
  // UEI (sam_api_cache) was never consulted. Cache-only read, no live SAM call.
  let pocSource: 'sam_live' | 'local_registry' | 'sam_api_cache' | 'none' = 'none';
  let pocAsOf: string | null = null;
  if (entity) {
    if (entity.pointsOfContact?.some((p) => (p.name || '').trim())) {
      pocSource = usedLocal ? 'local_registry' : 'sam_live';
    } else if (usedLocal || degraded) {
      // Only when the answer did not come from a live SAM detail record: a live record without a
      // POC block is SAM's current answer, and an older cached block must not override it.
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
  const matchCount = mode === 'name' ? (mirrorOnly ? localHits : matches.length) : (entity ? 1 : 0);
  const grounded = matchCount > 0;
  if (mode !== 'empty' && lookupStatus === 'not_found' && grounded && matches.length === 1 && entity) {
    lookupStatus = 'found';
  }
  if (degraded && !grounded) lookupStatus = 'lookup_failed';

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

  const reconciliation: SamEntityReconciliation | undefined =
    mode === 'name' && lookupStatus === 'not_found' && opts.cacheOnly
      ? {
          outcome: 'not_found',
          sources_checked: [{ source: 'local_registry', hits: localHits, status: localStatus === 'skipped' ? 'unavailable' : localStatus }],
          note: 'Mindy\'s SAM cache (legal and DBA names, whole words) returned no unique match. Live SAM was not consulted (research mode). '
            + 'The business may be registered under a different legal name, or not registered.',
        }
      : mode === 'name' && lookupStatus === 'not_found'
      ? {
          outcome: 'not_found',
          sources_checked: [
            { source: 'sam_live_legal', hits: liveLegalHits, status: 'ok' },
            { source: 'sam_live_dba', hits: liveDbaHits, status: liveDbaStatus === 'skipped' ? 'unavailable' : liveDbaStatus },
            { source: 'local_registry', hits: localHits, status: localStatus === 'skipped' ? 'unavailable' : localStatus },
          ],
          note:
            'Live SAM legal-name search, live SAM DBA search, and the local sam_entities mirror all returned no unique match. '
            + 'This is not a missed DBA classifier — when a DBA row exists, lookup_sam_entity unique-picks it. '
            + 'A prior claim that this trade name maps to a registered entity is not supported by current sources.',
        }
      : undefined;

  // What the tool's answer rests on, said in the result itself (the _ai_hint is off by default). Dates stay in their
  // own fields: a sentence never tells the host to state how current Mindy's data is (no-data-date rule).
  const mirrorMeta: Partial<SamEntityResult['_meta']> = mode === 'empty' ? {}
    : lookupStatus === 'lookup_failed'
    ? { source_note: 'Mindy\'s copy of SAM.gov could not be read. SAM.gov was not asked. This is not evidence that the company is unregistered.' }
    : lookupStatus === 'not_in_mirror'
    ? {
        mirror_as_of: mirrorAsOf,
        billing_outcome: 'nonbillable_no_market',
        source_note: 'Mindy\'s copy of SAM.gov has no matching company, and the copy may be out of date. SAM.gov itself was not asked. The company may still be registered: do not say it is unregistered. Check SAM.gov.',
      }
    : {
        as_of: localAsOf,
        ...(lookupStatus === 'found' ? { synced_at: localAsOf } : {}),
        source_note: 'From Mindy\'s copy of SAM.gov. Registration details may be out of date (not re-verified just now); confirm on SAM.gov before relying on them. '
          + 'The copy does not hold PSC codes, street address, small-business size by NAICS or registration purpose: absent means not held, not "none".',
      };

  const result: SamEntityResult = {
    queried: { ...(uei ? { uei } : {}), ...(name ? { name } : {}), ...(state ? { state } : {}) },
    entity: entity
      ? {
          ...entity,
          // Defense in depth — blank PSC rows must never reach clients. The mirror holds no PSCs: leave the key
          // absent there, because an empty list reads as "registered for none".
          ...(mirrorOnly && !entity.pscList ? {} : { pscList: filterBlankPscList(entity.pscList) }),
        }
      : null,
    matches: matches.map((m) => ({
      ...m,
      ...(mirrorOnly && !m.pscList ? {} : { pscList: filterBlankPscList(m.pscList) }),
    })),
    ...(certProvenance.length ? { cert_provenance: certProvenance } : {}),
    ...(entity?.certificationStatus ? { certification_status: entity.certificationStatus } : {}),
    ...(certificationNote(entity?.certificationStatus) ? { certification_note: certificationNote(entity?.certificationStatus) } : {}),
    ...(registrationReadiness ? { registration_readiness: registrationReadiness } : {}),
    ...(entity ? { host_rules: [SAM_EXPIRY_AS_OF_RULE] } : {}),
    _meta: {
      grounded, degraded, match_count: matchCount, mode,
      // Where the answer came from. A consumer must not present a cached row as a live SAM
      // check — 'local' means "registered as of `as_of`", not "verified just now".
      source: usedLocal ? 'local_registry' : 'sam_live',
      lookup_status: lookupStatus,
      // Shared vocabulary with get_contractor_profile (resolution) and award history (match_status).
      match_status: lookupStatus === 'found' ? 'unique' : lookupStatus,
      ...(entity ? { certification_cross_check: certCrossCheck } : {}),
      ...(entity ? { registration_as_of: registrationAsOf(entity, usedLocal, localAsOfByUei.has(String(entity.ueiSAM || '').toUpperCase())
        ? localAsOfByUei.get(String(entity.ueiSAM || '').toUpperCase()) ?? null
        : localAsOf) } : {}),
      ...(entity ? {
        points_of_contact_source: pocSource,
        ...(pocSource === 'sam_api_cache' ? { points_of_contact_as_of: pocAsOf } : {}),
        ...(pocSource !== 'none' ? { points_of_contact_label: REGISTERED_POC_LABEL } : {}),
      } : {}),
      ...(mirrorOnly ? mirrorMeta
        : opts.cacheOnly
        ? { as_of: localAsOf, source_note: 'Served from Mindy\'s SAM cache (research mode: no live SAM call). Registration details may be out of date (not re-verified just now); confirm on SAM.gov before relying on them.' }
        : usedLocal ? { as_of: localAsOf, source_note: 'Live SAM was unavailable; served from Mindy\'s local SAM mirror. Registration details may be out of date (not re-verified just now); confirm on SAM.gov before relying on them.' } : {}),
      ...(reconciliation ? { reconciliation } : {}),
    },
  };

  if (mcpFlags.aiHint) {
    result._ai_hint = {
      summary: mirrorOnly && (degraded || lookupStatus === 'not_in_mirror')
        ? String(mirrorMeta.source_note)
        : degraded
        ? 'SAM.gov could not be reached (temporary error) — retry; do NOT state the entity is unregistered.'
        : mode === 'empty'
        ? 'No UEI or name supplied — nothing to look up.'
        : lookupStatus === 'lookup_failed'
        ? `SAM registration lookup failed for ${uei || name}. That is not evidence the business is unregistered.`
        : lookupStatus === 'ambiguous'
        ? `${matchCount} SAM matches for "${name}" — none selected. Name the legal entity or pass a UEI.`
        : grounded
        ? mode === 'uei'
          ? `${entity!.legalBusinessName || uei} — registration ${entity!.registrationStatus || 'unknown'}.`
          : `${matches.length} SAM match${matches.length === 1 ? '' : 'es'} for "${name}".`
        : `No SAM registration found for ${uei || name} after legal-name, DBA, and local-mirror checks. Do not invent a UEI; say current sources returned no match.`,
      how_to_use: grounded
        ? 'Cite registration status + certifications straight from the record. An Inactive/Expired registration means they cannot currently receive an award.'
        : 'No grounded entity; say the vendor is not found in current SAM/mirror sources rather than assuming they are unregistered forever.',
      key_caveats: [
        'Set-aside eligibility depends on the CURRENT registration status + certifications shown — not on past awards.',
        'SDVOSB is SAM SELF-IDENTIFIED, not the authoritative SBA VetCert determination. 8(a), HUBZone, and WOSB/EDWOSB when cert_provenance says "sba" come from SBA certifications listed in SAM.gov. See cert_provenance.',
        'certification_status "not_established" means UNKNOWN — never say the firm is not certified. An absent has8a/hasHUBZone/hasWOSB flag means the same. Repeat certification_note when present.',
        ...(registrationReadiness?.warning ? [registrationReadiness.warning] : []),
        ...(reconciliation
          ? ['See _meta.reconciliation for the legal / DBA / local hit counts that established this miss.']
          : []),
      ],
    };
  }

  return result;
}
