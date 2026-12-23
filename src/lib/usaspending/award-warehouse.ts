/**
 * One award from Mindy's own BigQuery warehouse, for when live USAspending cannot answer.
 *
 * `award_detail_lookup` / `piid_lookup` are rebuilt every week by the awards ingest (src/lib/awards-ingest/
 * lookup-rebuild.ts). Each read here is one hash bucket (~10 MB billed). Live stays first: the warehouse is weekly and
 * lacks fields, so an answer from here is labelled (`dataSource`, `dataAsOf`, `notInWarehouse`) and never fills a gap
 * with a guess:
 *   - ceiling: NOT shown. The warehouse value is a stale per-row snapshot (issue #1858).
 *   - option end date, offers received, how it was competed, congressional district, funding account: not in the table.
 *
 * `piid_lookup` keeps ONE award per contract number (the largest), so it can never prove a number is unique (#3465).
 * `warehouseCandidateForPiid` therefore returns a CANDIDATE to confirm, never the award.
 */
import { bqQuery, BQ_TABLES, getTableLastModified } from '@/lib/bigquery/client';
import { classifyCompetition } from '@/lib/opportunities/competition-facts';
import { checkAwardRecord, isMaskedRecipient } from '@/lib/usaspending/record-checks';
import { fetchAwardDetailChecked, parentIdFromGeneratedId, parentPiidFromGeneratedId, reportedAmount, type AwardCandidate, type AwardDetail, type AwardLookup } from '@/lib/usaspending/award-detail';
import { withTimeout } from '@/lib/usaspending/with-timeout';

export const WAREHOUSE_TIMEOUT_MS = 4_000;
/**
 * Waits for one award a person asked for (MCP get_award_detail, /api/app/award-detail). USAspending was measured slow, not
 * down, on 2026-12-23: median 11 s for the contract search. Search + detail + DoD check (2.5 s) + parent (4 s) = 26.5 s,
 * inside the app route's maxDuration (35 s) and Ask Mindy's 45 s per tool.
 */
export const INTERACTIVE_PIID_SEARCH_BUDGET_MS = 12_000;
export const INTERACTIVE_AWARD_DETAIL_TIMEOUT_MS = 8_000;
/** A failure this quick is a refusal, not a slow source: worth one more try. Later than this, never retry. */
export const RETRY_REFUSAL_WITHIN_MS = 4_000;
/** The warehouse read starts beside a live call that has not answered by now, so the fallback adds little time. */
const WAREHOUSE_START_MS = 3_000;
const MAX_BYTES = String(100 * 1024 * 1024);

/** Fields a warehouse answer cannot give. Said in the answer, so "unknown" is never read as "none". */
export const NOT_IN_WAREHOUSE = [
  'ceiling', 'option end date', 'offers received', 'how it was competed', 'recipient congressional district', 'funding account',
] as const;

/** The warehouse holds actions from FY2016 on (scripts/usaspending-ingest/build-manifest.sh). An older award's sum is partial. */
const WAREHOUSE_FROM = '2015-10-01';

type Query = typeof bqQuery;
export interface WarehouseDeps { query?: Query; lastModified?: (table: string) => Promise<string | null>; timeoutMs?: number }

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
const AWARD_ID = /^CONT_(AWD|IDV)_[A-Z0-9_.\-]{4,180}$/i;

export async function warehouseAwardDetail(generatedId: string, deps: WarehouseDeps = {}): Promise<AwardLookup<AwardDetail>> {
  if (!AWARD_ID.test(generatedId)) return { state: 'not_found' };
  const query = deps.query ?? bqQuery;
  try {
    const [rows, builtAt] = await withTimeout(deps.timeoutMs ?? WAREHOUSE_TIMEOUT_MS, () => Promise.all([
      query<Record<string, unknown>>({
        maximumBytesBilled: MAX_BYTES,
        query: `
          SELECT award_id, piid, recipient_uei, recipient_name, recipient_city, recipient_state, awarding_agency,
            awarding_sub_agency, awarding_office, naics_code, naics_description, psc_code, psc_description, set_aside,
            obligation_amount, CAST(pop_start_date AS STRING) AS pop_start_date, CAST(pop_end_date AS STRING) AS pop_end_date,
            pop_state, pop_city, pop_country, description
          FROM ${BQ_TABLES.awardDetailLookup}
          WHERE bucket = MOD(MOD(FARM_FINGERPRINT(@id), 1024) + 1024, 1024) AND award_id = @id
          LIMIT 1`,
        params: { id: generatedId },
      }),
      (deps.lastModified ?? getTableLastModified)('award_detail_lookup'),
    ]));
    const r = rows[0];
    if (!r) return { state: 'not_found' };
    const piid = text(r.piid);
    // Started before the warehouse begins, or start unknown: its sum would be a partial total, so the total is unknown.
    const wholeHistory = text(r.pop_start_date) >= WAREHOUSE_FROM;
    const obligated = wholeHistory ? reportedAmount(r.obligation_amount) : null;
    const value: AwardDetail = {
      awardId: piid || generatedId,
      generatedId,
      description: text(r.description),
      recipientName: text(r.recipient_name),
      recipientCity: text(r.recipient_city),
      recipientState: text(r.recipient_state),
      recipientCongressionalDistrict: '',
      recipientUei: text(r.recipient_uei),
      obligated,
      currentValue: obligated,
      ceiling: 0,
      ceilingSource: 'not_reported',
      parentIdvId: parentIdFromGeneratedId(generatedId, piid),
      parentIdvPiid: parentPiidFromGeneratedId(generatedId, piid),
      popStart: text(r.pop_start_date) || null,
      popEnd: text(r.pop_end_date) || null,
      popPotentialEnd: null,
      naicsCode: text(r.naics_code),
      naicsDescription: text(r.naics_description),
      pscCode: text(r.psc_code),
      pscDescription: text(r.psc_description),
      awardingAgency: text(r.awarding_agency),
      awardingSubAgency: text(r.awarding_sub_agency),
      awardingOffice: text(r.awarding_office),
      fundingAccount: null,
      usaSpendingUrl: `https://www.usaspending.gov/award/${encodeURIComponent(generatedId)}`,
      multipleOrSingleAward: null,
      setAsideDescription: text(r.set_aside) || null,
      competition: classifyCompetition(null),
      popCity: text(r.pop_city) || null,
      popState: text(r.pop_state) || null,
      popCountry: text(r.pop_country) || null,
      dataSource: 'mindy_warehouse',
      dataAsOf: builtAt ? builtAt.slice(0, 10) : null,
      notInWarehouse: [...(wholeHistory ? [] : ['total obligated']), ...NOT_IN_WAREHOUSE],
    };
    value.recipientMasked = isMaskedRecipient(value.recipientName);
    value.recordChecks = checkAwardRecord({
      description: value.description, naicsCode: value.naicsCode, naicsDescription: value.naicsDescription,
      pscCode: value.pscCode, pscDescription: value.pscDescription, recipientName: value.recipientName,
      recipientCity: value.recipientCity, recipientState: value.recipientState, popCity: value.popCity, popState: value.popState,
      awardingOffice: value.awardingOffice, offersReceived: null,
    });
    // Offers are listed in notInWarehouse. "The record does not report them" would be a claim about the live record.
    value.recordChecks.not_checked = value.recordChecks.not_checked.filter((f) => f !== 'number_of_offers');
    return { state: 'found', value };
  } catch (err) {
    return { state: 'unavailable', reason: `warehouse: ${(err as Error)?.message || String(err)}` };
  }
}

/** The one award the warehouse keeps for a contract number: a candidate to confirm, never proof it is the only one. */
export async function warehouseCandidateForPiid(piid: string, deps: WarehouseDeps = {}): Promise<AwardCandidate | null> {
  const key = piid.trim().toUpperCase();
  if (!/^[A-Z0-9\-]{4,50}$/.test(key)) return null;
  try {
    const rows = await withTimeout(deps.timeoutMs ?? WAREHOUSE_TIMEOUT_MS, () => (deps.query ?? bqQuery)<Record<string, unknown>>({
      maximumBytesBilled: MAX_BYTES,
      query: `
        SELECT award_id, piid, recipient_name FROM ${BQ_TABLES.piidLookup}
        WHERE bucket = MOD(MOD(FARM_FINGERPRINT(@piid), 1024) + 1024, 1024) AND piid_upper = @piid
        LIMIT 1`,
      params: { piid: key },
    }));
    const generatedId = text(rows[0]?.award_id);
    if (!generatedId) return null;
    return {
      generatedId, piid: text(rows[0].piid) || key, parentPiid: parentPiidFromGeneratedId(generatedId, key),
      recipient: text(rows[0].recipient_name) || null, recipientUei: null, awardingAgency: null, awardingSubAgency: null,
      description: null, startDate: null, endDate: null, amount: null,
    };
  } catch (err) {
    console.error('[award-warehouse] contract-number lookup failed:', (err as Error)?.message || err);
    return null;
  }
}

/**
 * Live detail, else the same award from the warehouse. A live answer always wins, and a live 404 is never overruled.
 * When both fail, the live failure is returned (unavailable).
 */
export async function fetchAwardDetailOrWarehouse(
  generatedId: string,
  fetcher: typeof fetch = fetch,
  opts: { timeoutMs?: number; startMs?: number; warehouse?: typeof warehouseAwardDetail } = {},
): Promise<AwardLookup<AwardDetail>> {
  let stored: Promise<AwardLookup<AwardDetail>> | null = null;
  const start = () => (stored ??= (opts.warehouse ?? warehouseAwardDetail)(generatedId));
  const timer = setTimeout(start, opts.startMs ?? WAREHOUSE_START_MS);
  const ask = () => fetchAwardDetailChecked(generatedId, fetcher, { timeoutMs: opts.timeoutMs ?? INTERACTIVE_AWARD_DETAIL_TIMEOUT_MS });
  const startedAt = Date.now();
  let live = await ask();
  // One quick refusal (a 403 or 5xx) must not swap live data for the weekly copy: ask once more first.
  if (live.state === 'unavailable' && !live.timedOut && Date.now() - startedAt < RETRY_REFUSAL_WITHIN_MS) live = await ask();
  clearTimeout(timer);
  if (live.state !== 'unavailable') return live;
  console.error('[award-detail] USASpending unavailable, reading the warehouse:', live.reason);
  const w = await start();
  if (w.state === 'unavailable') console.error('[award-detail]', w.reason);
  return w.state === 'found' ? w : live;
}
