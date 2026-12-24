/**
 * Warehouse backup for one award when live USAspending does not answer (2026-12-24).
 *
 * USAspending stays the first source for the award panel and MCP get_award_detail. When the live call is
 * UNAVAILABLE (timeout or 5xx, never a live 404), this reads Mindy's weekly BigQuery copy of USAspending through the
 * clustered lookup tables the weekly ingest rebuilds (piid_lookup, award_detail_lookup;
 * .github/workflows/bq-awards-ingest.yml "Rebuild award lookup tables") and returns the holder, the amount obligated
 * and the end date, with the date that copy was loaded.
 *
 * Rules:
 *  - Only fields the copy has are returned. Ceiling, parent vehicle and potential end date are not in the lookup
 *    tables, so they are absent (shown blank), never 0 and never guessed.
 *  - A bare contract number resolves through piid_lookup, which keeps ONE award per contract number (the one with the
 *    most obligated). The result says so: other awards that share the number are not listed.
 *  - "Not in the copy" is not "no such award": the caller still reports that live USAspending did not answer.
 *  - A failed or blocked warehouse read is `unavailable`, never `not_in_warehouse`.
 *
 * Cost: each read is pruned to one of 1,024 hash partitions (~10 MB billed measured on these tables, capped at
 * 100 MiB), and runs only after a live failure. Shared by /api/app/award-detail and MCP get_award_detail (rule 9).
 */
import { BQ_TABLES, bqJobOptions } from '@/lib/bigquery/client';
import { bqUnavailable, queryCached } from '@/lib/bigquery/cache';
import { awardLookupBuildVersion } from '@/lib/bigquery/awards';

export interface WarehouseAward {
  awardId: string;
  piid: string | null;
  recipientName: string | null;
  recipientUei: string | null;
  /** Sum of every obligation on the award in the copy. null when the copy has none recorded. */
  obligated: number | null;
  popStart: string | null;
  /** Current end date of the period of performance (not the potential end date with options). */
  popEnd: string | null;
  /** Newest action on the award in the copy: how recent this record is. */
  lastActionDate: string | null;
  awardingAgency: string | null;
  awardingSubAgency: string | null;
  awardingOffice: string | null;
  naicsDescription: string | null;
  pscDescription: string | null;
  description: string | null;
}

export type WarehouseAwardResult =
  | {
      state: 'found';
      award: WarehouseAward;
      /** When the copy was last loaded (lookup table rebuild time, ISO). null = unknown. */
      loaded_at: string | null;
      /** True when the number was resolved through piid_lookup, which keeps one award per contract number. */
      one_award_per_number: boolean;
      /** Fields the copy does not have: shown blank. */
      not_in_copy: Array<'ceiling' | 'parent_vehicle' | 'potential_end_date'>;
      label: string;
      note: string | null;
      /**
       * One plain sentence for chat and tools: holder, amount OBLIGATED TO DATE (never a ceiling), current end date,
       * newest transaction and load date. Missing values read "not reported", never 0.
       */
      summary: string;
    }
  | { state: 'not_in_warehouse'; loaded_at: string | null }
  | { state: 'unavailable'; reason: string };

export interface WarehouseAwardDeps {
  /** Award row by award_id (award_detail_lookup). `unknown` when the read failed or was blocked. */
  byId: (awardId: string) => Promise<{ rows: WarehouseRow[]; unknown: boolean }>;
  /** award_id by contract number (piid_lookup). */
  byPiid: (piidUpper: string) => Promise<{ rows: Array<{ award_id: string }>; unknown: boolean }>;
  loadedAt: () => Promise<string | null>;
}

export interface WarehouseRow {
  award_id: string;
  piid: string | null;
  recipient_name: string | null;
  recipient_uei: string | null;
  obligation_amount: number | string | null;
  action_date: string | null;
  pop_start_date: string | null;
  pop_end_date: string | null;
  awarding_agency: string | null;
  awarding_sub_agency: string | null;
  awarding_office: string | null;
  naics_description: string | null;
  psc_description: string | null;
  description: string | null;
}

/** Total time for the backup, so the route stays inside its maxDuration after the live attempts. */
export const WAREHOUSE_TIMEOUT_MS = 3500;
const MAX_BYTES = 100 * 1024 * 1024;
const TTL_SECONDS = 24 * 60 * 60;

const PIID_RE = /^[A-Z0-9_-]{3,40}$/;
const AWARD_ID_RE = /^[A-Za-z0-9_-]{3,120}$/;

function defaultDeps(): WarehouseAwardDeps {
  const labels = (family: string) => bqJobOptions({ feature: 'award_detail', tool: 'warehouse_backup', queryFamily: family, maximumBytesBilled: MAX_BYTES });
  return {
    async byId(awardId) {
      const cacheKey = `awards:warehouse-backup:detail:${awardId}`;
      const rows = await queryCached<WarehouseRow>({
        cacheKey,
        cacheOnly: false,
        cacheEmpty: false,
        ttlSeconds: TTL_SECONDS,
        ...labels('award_detail_lookup'),
        query: `
          SELECT award_id, piid, recipient_name, recipient_uei, obligation_amount,
            CAST(action_date AS STRING) AS action_date, CAST(pop_start_date AS STRING) AS pop_start_date,
            CAST(pop_end_date AS STRING) AS pop_end_date, awarding_agency, awarding_sub_agency, awarding_office,
            naics_description, psc_description, description
          FROM ${BQ_TABLES.awardDetailLookup}
          WHERE bucket = MOD(MOD(FARM_FINGERPRINT(@id), 1024) + 1024, 1024)
            AND award_id = @id
          LIMIT 1`,
        params: { id: awardId },
      });
      return { rows, unknown: bqUnavailable(cacheKey, rows.length) };
    },
    async byPiid(piidUpper) {
      const cacheKey = `awards:warehouse-backup:piid:${piidUpper}`;
      const rows = await queryCached<{ award_id: string }>({
        cacheKey,
        cacheOnly: false,
        cacheEmpty: false,
        ttlSeconds: TTL_SECONDS,
        ...labels('piid_lookup'),
        query: `
          SELECT award_id
          FROM ${BQ_TABLES.piidLookup}
          WHERE bucket = MOD(MOD(FARM_FINGERPRINT(@piid), 1024) + 1024, 1024)
            AND piid_upper = @piid
          LIMIT 1`,
        params: { piid: piidUpper },
      });
      return { rows, unknown: bqUnavailable(cacheKey, rows.length) };
    },
    loadedAt: () => awardLookupBuildVersion(),
  };
}

const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function toWarehouseAward(r: WarehouseRow): WarehouseAward {
  return {
    awardId: r.award_id,
    piid: str(r.piid),
    recipientName: str(r.recipient_name),
    recipientUei: str(r.recipient_uei),
    obligated: num(r.obligation_amount),
    popStart: str(r.pop_start_date),
    popEnd: str(r.pop_end_date),
    lastActionDate: str(r.action_date),
    awardingAgency: str(r.awarding_agency),
    awardingSubAgency: str(r.awarding_sub_agency),
    awardingOffice: str(r.awarding_office),
    naicsDescription: str(r.naics_description),
    pscDescription: str(r.psc_description),
    description: str(r.description),
  };
}

const fmtDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** Older than this, the label says the copy is more than a week old (the load is weekly). */
const WEEKLY_GRACE_DAYS = 9;

export function warehouseLabel(loadedAt: string | null, now: Date = new Date()): string {
  if (!loadedAt) return 'USAspending didn’t answer. From Mindy’s weekly copy of USAspending; load date unknown.';
  const ageDays = Math.floor((now.getTime() - new Date(loadedAt).getTime()) / 86_400_000);
  const stale = ageDays > WEEKLY_GRACE_DAYS ? ` (${ageDays} days ago, older than the weekly load should be)` : '';
  return `USAspending didn’t answer. From Mindy’s weekly copy of USAspending, loaded ${fmtDay(loadedAt)}${stale}.`;
}

const fmtUsd = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Eric 2026-12-24: the copy's amount is the sum obligated so far, not the award's ceiling, and its date is the newest
 * transaction, not today. Say both, with the load date, so no reader takes the figure for a live ceiling.
 */
export function warehouseSummary(a: WarehouseAward, loadedAt: string | null): string {
  const amount = a.obligated === null ? 'Amount obligated not reported' : `${fmtUsd(a.obligated)} obligated to date`;
  return [
    `${a.recipientName ?? 'Holder not reported'}.`,
    `${amount} (not the ceiling; the ceiling is not in Mindy’s copy).`,
    `Current end date ${a.popEnd ? fmtDay(a.popEnd) : 'not reported'}.`,
    `Newest transaction ${a.lastActionDate ? fmtDay(a.lastActionDate) : 'not reported'}.`,
    loadedAt ? `From Mindy’s weekly copy of USAspending, loaded ${fmtDay(loadedAt)}.` : 'From Mindy’s weekly copy of USAspending; load date unknown.',
  ].join(' ');
}

/**
 * Preview-only test switch (Eric 2026-12-24): `?usaspending=skip` on a Vercel Preview skips the live call so the
 * warehouse card can be seen while USAspending is up. The label says the call was skipped, never that it failed.
 */
export function previewSkipLabel(loadedAt: string | null): string {
  const load = loadedAt ? `loaded ${fmtDay(loadedAt)}` : 'load date unknown';
  return `Preview test: the live USAspending call was skipped on this preview. From Mindy’s weekly copy of USAspending, ${load}.`;
}

/** True only on a Vercel Preview with `usaspending=skip`. Production and local dev ignore the switch. */
export function previewSkipsLiveUsaspending(param: string | null, vercelEnv: string | undefined = process.env.VERCEL_ENV): boolean {
  return vercelEnv === 'preview' && param === 'skip';
}

export const ONE_PER_NUMBER_NOTE =
  'Mindy’s copy keeps one award per contract number (the one with the most obligated). If other awards share this number, they are not shown here.';

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => t && clearTimeout(t)),
    new Promise<'timeout'>((resolve) => { t = setTimeout(() => resolve('timeout'), ms); }),
  ]);
}

async function lookup(
  input: { id?: string | null; piid?: string | null },
  deps: WarehouseAwardDeps,
  now: Date,
): Promise<WarehouseAwardResult> {
  const rawId = str(input.id);
  const piidUpper = str(input.piid)?.toUpperCase() ?? null;
  const loadedP = deps.loadedAt().catch(() => null);

  let awardId: string | null = null;
  let onePerNumber = false;
  if (rawId) {
    if (!AWARD_ID_RE.test(rawId)) return { state: 'not_in_warehouse', loaded_at: await loadedP };
    awardId = rawId;
  } else if (piidUpper) {
    if (!PIID_RE.test(piidUpper)) return { state: 'not_in_warehouse', loaded_at: await loadedP };
    const p = await deps.byPiid(piidUpper);
    if (!p.rows.length) {
      if (p.unknown) return { state: 'unavailable', reason: 'warehouse contract-number read failed or was blocked' };
      return { state: 'not_in_warehouse', loaded_at: await loadedP };
    }
    awardId = p.rows[0].award_id;
    onePerNumber = true;
  } else {
    return { state: 'not_in_warehouse', loaded_at: await loadedP };
  }

  const d = await deps.byId(awardId);
  if (!d.rows.length) {
    if (d.unknown) return { state: 'unavailable', reason: 'warehouse award read failed or was blocked' };
    return { state: 'not_in_warehouse', loaded_at: await loadedP };
  }
  const loaded_at = await loadedP;
  const award = toWarehouseAward(d.rows[0]);
  return {
    state: 'found',
    award,
    loaded_at,
    one_award_per_number: onePerNumber,
    not_in_copy: ['ceiling', 'parent_vehicle', 'potential_end_date'],
    label: warehouseLabel(loaded_at, now),
    note: onePerNumber ? ONE_PER_NUMBER_NOTE : null,
    summary: warehouseSummary(award, loaded_at),
  };
}

/**
 * The award from Mindy's weekly copy, for use ONLY after live USAspending was unavailable. Prefer `id` (the full
 * award id) when known; a bare contract number is enough.
 */
export async function warehouseAwardFallback(
  input: { id?: string | null; piid?: string | null },
  opts: { deps?: WarehouseAwardDeps; timeoutMs?: number; now?: Date } = {},
): Promise<WarehouseAwardResult> {
  try {
    const r = await withTimeout(lookup(input, opts.deps ?? defaultDeps(), opts.now ?? new Date()), opts.timeoutMs ?? WAREHOUSE_TIMEOUT_MS);
    if (r === 'timeout') return { state: 'unavailable', reason: 'warehouse read timed out' };
    return r;
  } catch (err) {
    return { state: 'unavailable', reason: err instanceof Error ? err.message : String(err) };
  }
}
