/**
 * THE single-award read: one row per award in Postgres `recompete_opportunities`, the same row and columns the public
 * /recompetes page serves (src/lib/seo/recompetes.ts). The app award panel, MCP get_award_detail, chat and the parent
 * vehicle lookup all read here. No USAspending or BigQuery call happens while someone waits
 * (src/lib/serving/request-reads-postgres.unit.test.ts); the scheduled sync fills the table.
 *
 *   found        a normal answer dated by the row's own `last_synced_at`. A field the row does not hold stays blank.
 *   ambiguous    the contract number names several awards in the copy. Nothing is chosen (#3465).
 *   excluded     the copy holds the number, but no award fits the caller's filters.
 *   not_in_copy  the table was read and has no such row. The key is saved for the next ingest. NOT "no such award":
 *                the table holds contracts in the recompete window, not every award.
 *   unavailable  the table could not be read. Never a miss.
 */
import { getReadClient } from '@/lib/supabase/server-clients';
import { RECOMPETE_COLUMNS } from '@/lib/seo/recompetes';
import { contractCeiling } from '@/lib/recompete/contract-value';
import { parseAwardLineage } from '@/lib/recompete/award-lineage';
import { cleanNaicsCode } from '@/lib/recompete/unverified-follow-on';
import { checkAwardRecord, isMaskedRecipient } from '@/lib/usaspending/record-checks';
import { matchesNarrowing, reportedAmount, type AwardCandidate, type AwardDetail, type PiidNarrowing } from '@/lib/usaspending/award-detail';
import { saveMissedKey, type MissedKeySurface } from '@/lib/coverage/log-gap';

export type AwardRead =
  | { state: 'found'; award: AwardDetail; asOf: string | null; matched: number; note: string | null }
  | { state: 'ambiguous'; candidates: AwardCandidate[]; matched: number; asOf: string | null }
  | { state: 'excluded'; matched: number; asOf: string | null }
  | { state: 'not_in_copy'; asOf: string | null }
  | { state: 'unavailable'; reason: string };

export interface AwardKey extends PiidNarrowing {
  /** USAspending generated id (CONT_AWD_… / CONT_IDV_…). Wins over `piid`. */
  id?: string | null;
  /** Contract number. One number can name several awards. */
  piid?: string | null;
}

type Row = Record<string, unknown>;

const READ_TIMEOUT_MS = 4_000;
/** Rows read for one contract number. The most seen is 28 awards sharing one number (#3465). A full page is refused, not trusted. */
const MAX_SHARED = 200;
/** Dollar figures the sync quarantined: shown as not reported, never as an amount. */
const BAD_VALUE_FLAGS = new Set(['implausible_value', 'placeholder_value', 'sentinel_value']);
/** Legacy "recipient + agency + NAICS" groups. Not a contract, so never an award. */
const NOT_A_CONTRACT = 'grouped_synthetic';

/** The one sentence for an award the copy does not hold. */
export function notInAwardCopy(asOf: string | null): string {
  return `Not in the copy as of ${asOf ? asOf.slice(0, 10) : 'an unknown date'}.`;
}
/** Why a miss is not "no such award". */
export const AWARD_COPY_SCOPE = 'Mindy\'s copy holds contracts nearing their end date, not every award, so this does not mean the award does not exist.';

const text = (v: unknown): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^unknown$/i.test(s) ? '' : s; // the sync writes 'Unknown' where the source gave no name
};
const date = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const synced = (r: Row): string | null => (typeof r.last_synced_at === 'string' ? r.last_synced_at : null);
const isGenerated = (id: string) => /^CONT_(AWD|IDV)_/i.test(id);
const lineage = (r: Row) => parseAwardLineage({ contract_id: r.contract_id as string, contract_type: r.contract_type as string | null });

/** Pure: one stored row → the shape every award surface renders. Blank stays blank. */
export function awardFromRow(r: Row): AwardDetail {
  const id = String(r.contract_id ?? '');
  const { parent_vehicle_id, parent_vehicle_piid } = lineage(r);
  const badValue = BAD_VALUE_FLAGS.has(String(r.quality_flag ?? ''));
  const obligated = badValue ? null : reportedAmount(r.total_obligation);
  const { ceiling } = badValue ? { ceiling: null } : contractCeiling(r as Parameters<typeof contractCeiling>[0]);
  const recipientName = text(r.incumbent_name);
  const award: AwardDetail = {
    awardId: text(r.piid) || id,
    generatedId: id,
    description: text(r.description),
    recipientName,
    recipientCity: '',
    recipientState: '',
    recipientCongressionalDistrict: '',
    recipientUei: text(r.incumbent_uei),
    obligated,
    currentValue: obligated,
    ceiling: ceiling ?? 0,
    ceilingSource: ceiling === null ? 'not_reported' : 'base_and_all_options',
    parentIdvId: parent_vehicle_id,
    parentIdvPiid: parent_vehicle_piid,
    popStart: date(r.period_of_performance_start),
    popEnd: date(r.period_of_performance_current_end),
    popPotentialEnd: null, // the row holds the current period's end only; options may run later
    naicsCode: cleanNaicsCode(r.naics_code as string | null) ?? '',
    naicsDescription: text(r.naics_description),
    pscCode: text(r.psc_code),
    pscDescription: text(r.psc_description),
    awardingAgency: text(r.awarding_agency),
    awardingSubAgency: text(r.awarding_sub_agency),
    awardingOffice: text(r.awarding_office),
    fundingAccount: null,
    usaSpendingUrl: isGenerated(id) ? `https://www.usaspending.gov/award/${encodeURIComponent(id)}` : '',
    multipleOrSingleAward: null,
    setAsideDescription: text(r.set_aside_enriched) || text(r.set_aside_type) || null,
    popCity: text(r.place_of_performance_city) || null,
    popState: text(r.place_of_performance_state) || null,
    popCountry: null,
    recipientMasked: isMaskedRecipient(recipientName),
  };
  award.recordChecks = checkAwardRecord({
    description: award.description, naicsCode: award.naicsCode, naicsDescription: award.naicsDescription,
    pscCode: award.pscCode, pscDescription: award.pscDescription, recipientName: award.recipientName,
    recipientCity: null, recipientState: null, popCity: award.popCity, popState: award.popState,
    awardingOffice: award.awardingOffice, offersReceived: null,
  });
  return award;
}

function candidateFromRow(r: Row): AwardCandidate {
  const a = awardFromRow(r);
  return {
    generatedId: a.generatedId, piid: a.awardId, parentPiid: a.parentIdvPiid,
    recipient: a.recipientName || null, recipientUei: a.recipientUei || null,
    awardingAgency: a.awardingAgency || null, awardingSubAgency: a.awardingSubAgency || null,
    description: a.description || null, startDate: a.popStart, endDate: a.popEnd, amount: a.obligated,
  };
}

/**
 * The older sync stored some awards under the bare contract number; the current one uses the generated id. The same award
 * can sit under both, which must not read as two awards.
 */
function dropLegacyDuplicates(rows: Row[]): Row[] {
  const who = (r: Row) => text(r.incumbent_uei).toUpperCase() || text(r.incumbent_name).toUpperCase();
  const full = rows.filter((r) => isGenerated(String(r.contract_id)));
  const names = new Set(full.flatMap((r) => [text(r.incumbent_uei).toUpperCase(), text(r.incumbent_name).toUpperCase()]).filter(Boolean));
  return rows.filter((r) => full.includes(r) || !names.has(who(r)));
}

/** When the copy was last loaded: the newest `last_synced_at`. Null = unknown (never "today"). Read only on a miss. */
async function awardCopyDate(): Promise<string | null> {
  try {
    const { data, error } = await getReadClient().from('recompete_opportunities').select('last_synced_at')
      .order('last_synced_at', { ascending: false, nullsFirst: false }).limit(1).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
    if (error) {
      console.error('[award-row] copy date read failed:', error.message);
      return null;
    }
    return data?.[0] ? synced(data[0] as Row) : null;
  } catch (err) {
    console.error('[award-row] copy date read failed:', (err as Error)?.message);
    return null;
  }
}

/** Read one award. Never throws. */
export async function readAward(key: AwardKey, surface: MissedKeySurface): Promise<AwardRead> {
  const given = String(key.id ?? '').trim();
  const piid = String(key.piid ?? '').trim().toUpperCase();
  const id = given || (isGenerated(piid) ? piid : '');
  if (!id && !piid) return { state: 'not_in_copy', asOf: null };
  try {
    const base = getReadClient().from('recompete_opportunities').select(RECOMPETE_COLUMNS);
    const { data, error } = await (id ? base.eq('contract_id', id) : base.eq('piid', piid))
      .order('contract_id').limit(id ? 1 : MAX_SHARED).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS));
    if (error) return { state: 'unavailable', reason: error.message };
    if (!id && (data?.length ?? 0) >= MAX_SHARED) return { state: 'unavailable', reason: `more than ${MAX_SHARED - 1} rows share this number` };
    const rows = dropLegacyDuplicates(((data ?? []) as unknown as Row[]).filter((r) => r.quality_flag !== NOT_A_CONTRACT));
    if (!rows.length) {
      void saveMissedKey('award', id || piid, surface);
      return { state: 'not_in_copy', asOf: await awardCopyDate() };
    }
    const left = id ? rows : rows.filter((r) => matchesNarrowing(candidateFromRow(r), key));
    if (!left.length) return { state: 'excluded', matched: rows.length, asOf: synced(rows[0]) };
    if (left.length > 1) return { state: 'ambiguous', candidates: left.map(candidateFromRow), matched: rows.length, asOf: synced(left[0]) };
    return {
      state: 'found', award: awardFromRow(left[0]), asOf: synced(left[0]), matched: rows.length,
      // The copy is not every award, so one hit on a contract number does not prove the number is unique.
      note: id || key.parentPiid?.trim() ? null : 'The copy holds one award with this contract number. Another award outside the copy may share the number.',
    };
  } catch (err) {
    return { state: 'unavailable', reason: (err as Error)?.message || String(err) };
  }
}
