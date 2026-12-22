/**
 * Recompete detail enrichment — the shared per-row logic for filling
 * recompete_opportunities.psc_code / psc_description / description from USASpending's
 * award-DETAIL endpoint. Used by BOTH the one-time local drain
 * (scripts/backfill-recompete-detail.ts) AND the steady-state cron
 * (/api/cron/enrich-recompete-detail), so the fetch + field extraction never drift.
 *
 * WHY this exists at all: the recompete sync's source (spending_by_award SEARCH) returns
 * "Product or Service Code" / "Award Description" NULL even when requested — the DETAIL
 * endpoint (/api/v2/awards/<id>/) has them. Our contract_id column IS the
 * generated_internal_id that endpoint keys on. naics_description is already derived for
 * free at query time (query.ts + /api/recompete); this fills the two the code can't derive.
 *
 * ⚠️ THROTTLE (measured 2026-07-30): a short concurrency-5 burst is fine, but ~1000
 * SUSTAINED requests throttle our IP (RemoteDisconnected). So callers MUST pace: the cron
 * does a SMALL batch per tick (throttle never trips), the local drain runs serial + delay
 * + retry. resolveDetailFields retries a dropped connection (transient) before giving up.
 *
 * ⚠️ FAIL-LOUD: a transient fetch failure THROWS (DetailFetchError) — the caller leaves the
 * row's detail_checked_at NULL so a later tick/run retries it. A SUCCESSFUL fetch that
 * returned empty fields is stamped (honest empty; often the fields ARE present). An errored
 * fetch must NEVER be stamped as done — that permanently skips a row that has data.
 */
import { fetchAwardDetailChecked, resolvePiidToIdChecked, type PiidNarrowing } from '@/lib/usaspending/award-detail';

export interface RecompeteDetailFields {
  psc_code: string | null;
  psc_description: string | null;
  description: string | null;
}

/** Transient fetch failure (dropped connection / 5xx / null) — retry, do NOT stamp. */
export class DetailFetchError extends Error {
  constructor(public contractId: string) {
    super(`detail fetch failed for ${contractId} — transient, leave row NULL for retry`);
    this.name = 'DetailFetchError';
  }
}

/**
 * The PIID names several awards and the row's incumbent did not pick exactly one (#3465, Reviewer A on #3471). Not an
 * upstream failure: the row stays NULL (never stamped EMPTY, never stamped with another award's PSC) and the cron
 * counts it as unresolved, not failed, so ambiguous rows cannot push the job to `error`.
 */
export class DetailUnresolvedError extends DetailFetchError {
  constructor(contractId: string) {
    super(contractId);
    this.message = `PIID ${contractId} names several awards and the incumbent did not pick one — leave row NULL`;
    this.name = 'DetailUnresolvedError';
  }
}

/** Postgres rejects NUL in text columns — strip it from FPDS free text before writing. */
export function stripNul(s: string | null | undefined): string | null {
  if (s == null) return null;
  const cleaned = s.replace(/\x00/g, '').trim();
  return cleaned.length ? cleaned : null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Resolve the three detail fields for one contract_id, with retry-and-backoff on a
 * transient drop (the same id usually succeeds after a pause under the IP throttle).
 * Throws DetailFetchError after `maxRetries` exhausted.
 */
export async function resolveRecompeteDetail(
  contractId: string,
  opts: {
    maxRetries?: number;
    fetchDetail?: typeof fetchAwardDetailChecked;
    resolvePiid?: typeof resolvePiidToIdChecked;
    pauseMs?: (attempt: number) => number;
    /**
     * #3465: the row's own incumbent, used to pick the one award a shared raw PIID means (a task-order PIID can name
     * many awards). Without it, or if several still match, the row is left NULL (never stamped, never given another
     * award's fields).
     */
    narrowing?: PiidNarrowing;
  } = {},
): Promise<RecompeteDetailFields> {
  const maxRetries = opts.maxRetries ?? 3;
  const fetchDetail = opts.fetchDetail ?? fetchAwardDetailChecked;
  const resolvePiid = opts.resolvePiid ?? resolvePiidToIdChecked;
  const pauseMs = opts.pauseMs ?? ((attempt: number) => 500 * 2 ** (attempt - 1)); // 500ms, 1s, 2s, …
  const EMPTY: RecompeteDetailFields = { psc_code: null, psc_description: null, description: null };

  // ⚠️ contract_id is NOT always the generated_internal_id. For SOME rows it's the full
  // "CONT_AWD_<piid>_…" form the detail endpoint keys on; for MANY others it's a RAW PIID
  // (e.g. "FA824018C7218", "DESC0014664"), and the detail endpoint 404s on a raw PIID. When
  // the id lacks the CONT_AWD_/ASST_ prefix, resolve it to the real generated_internal_id first.
  //
  // Three answers, never two (unknown is never zero):
  //   found        → fetch the detail
  //   not_found    → a CONFIRMED miss (every upstream query answered, nothing matched): return
  //                  empty so the caller STAMPS it, instead of retrying it every tick forever
  //   unavailable  → an upstream failure: throw DetailFetchError so the row stays NULL and retries.
  //   ambiguous / capped → the PIID names several awards (#3465): throw too. Never stamp EMPTY, never pick one.
  //                  (Before 2026-12-03 an unavailable PIID lookup was stamped empty, permanently
  //                  skipping a row that may have data.)
  const isGeneratedId = /^(CONT_AWD_|CONT_IDV_|ASST_)/.test(contractId);
  let generatedId = contractId;
  if (!isGeneratedId) {
    const lookup = (narrowing: PiidNarrowing) => resolvePiid(contractId, undefined, narrowing).catch(
      (err: unknown) => ({ state: 'unavailable', reason: String(err) }) as const,
    );
    // Resolve once with NO narrowing (Reviewer A on #3471). A PIID that names one award enriches as before, whatever
    // the row's incumbent UEI or name says: a slightly different name must never block a unique award.
    let resolved = await lookup({});
    // A CONFIRMED miss is only matched === 0: USAspending has no award for this number.
    if (resolved.state === 'not_found' && (resolved.matched ?? 0) === 0) return EMPTY;
    if (resolved.state === 'unavailable') throw new DetailFetchError(contractId);
    // Only a PIID shared by several awards (ambiguous, or a capped search) is narrowed by the row's incumbent.
    if (resolved.state === 'ambiguous' || resolved.state === 'capped') {
      const n = opts.narrowing ?? {};
      if (!(n.recipientUei?.trim() || n.recipient?.trim() || n.parentPiid?.trim() || n.agency?.trim())) {
        throw new DetailUnresolvedError(contractId);
      }
      resolved = await lookup(n);
      if (resolved.state === 'unavailable') throw new DetailFetchError(contractId);
      // Still several, or the incumbent matched none of them: never pick one, never stamp EMPTY.
      if (resolved.state !== 'found') throw new DetailUnresolvedError(contractId);
    }
    if (resolved.state !== 'found') throw new DetailFetchError(contractId);
    generatedId = resolved.value;
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) await sleep(pauseMs(attempt));
    const detail = await fetchDetail(generatedId).catch(
      (err: unknown) => ({ state: 'unavailable', reason: String(err) }) as const,
    );
    if (detail.state === 'found') {
      return {
        psc_code: stripNul(detail.value.pscCode),
        psc_description: stripNul(detail.value.pscDescription),
        description: stripNul(detail.value.description),
      };
    }
    // HTTP 404 on the detail endpoint is a confirmed miss, not a transient: stamp it empty. Before
    // 2026-12-03 it was retried, thrown and left NULL, so the row was re-claimed at the top of every
    // value-ordered batch and kept the job at `partial` forever.
    if (detail.state === 'not_found') return EMPTY;
    // unavailable (non-2xx other than 404, dropped connection, parse error) → retry.
  }
  throw new DetailFetchError(contractId);
}

/** Terminal outcome of one execute run. A run where every attempted row failed is never a success. */
export function enrichOutcome(r: { attempted: number; stamped: number; failed: number }): 'success' | 'partial' | 'error' {
  if (r.attempted > 0 && r.stamped === 0 && r.failed > 0) return 'error';
  if (r.failed > 0) return 'partial';
  return 'success';
}

/** The enrichment cron's walk cursor: the last row a tick visited (Codex on #3471). */
export interface WalkCursor { v: number | null; id: string }

/** PostgREST `or` filter for rows strictly after `c` in (potential_total_value DESC NULLS LAST, contract_id ASC). */
export function afterCursorFilter(c: WalkCursor): string {
  const id = `"${c.id.replace(/["\\]/g, '')}"`;
  if (c.v == null) return `and(potential_total_value.is.null,contract_id.gt.${id})`;
  return `potential_total_value.lt.${c.v},and(potential_total_value.eq.${c.v},contract_id.gt.${id}),potential_total_value.is.null`;
}
