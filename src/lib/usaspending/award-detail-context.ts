/**
 * Shared context helpers for award-detail surfaces (MCP get_award_detail and /api/app/award-detail, rule 9):
 *   1. recordChecksNote / buildRecordChecksBlock — plain-language framing of Mindy's record checks without
 *      claiming a clean automated check verified the record.
 *   2. fetchParentAwardContext — compact parent-vehicle (IDV) context for orders, cache-first, explicit
 *      `status: 'unknown'` on failure (never omitted silently, never zero).
 */
import { fetchAwardDetailChecked, type AwardDetail } from '@/lib/usaspending/award-detail';
import type { RecordChecks } from '@/lib/usaspending/record-checks';
import { getCached, setCached } from '@/lib/mcp/external-cache';

const PARENT_CACHE_API_TYPE = 'usaspending_parent_award';
const PARENT_MEMORY_TTL_MS = 60 * 60 * 1000; // 1h in-process
const PARENT_MEMORY_MAX_ENTRIES = 500;
const PARENT_SHARED_TTL_SECONDS = 24 * 3600; // 24h in mcp_external_cache
const PARENT_DESCRIPTION_MAX_CHARS = 300;

export interface ParentAwardPeriod {
  start: string | null;
  end: string | null;
  potential_end: string | null;
}

export interface ParentAwardContext {
  /** 'found' when the parent vehicle detail was fetched; 'unknown' when the order names a parent that could not be fetched. */
  status: 'found' | 'unknown';
  id: string | null;
  piid: string | null;
  recipient: string | null;
  naics_code: string | null;
  naics_description: string | null;
  psc_code: string | null;
  psc_description: string | null;
  description: string | null;
  period: ParentAwardPeriod | null;
  /** Present when status === 'unknown' (e.g. 'not_found', 'unavailable: detail HTTP 503', 'missing_parent_id'). */
  reason?: string;
}

export interface ParentAwardRef {
  id?: string | null;
  piid?: string | null;
  /** Optional child generated_internal_id to guard against self-referential parent links. */
  selfId?: string | null;
}

const _parentCache = new Map<string, { at: number; value: ParentAwardContext }>();

function cacheDisabledByEnv(): boolean {
  return String(process.env.MCP_EXTERNAL_CACHE || '').toLowerCase() === 'off';
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed.length ? trimmed : null;
}

function compactDescription(value: string | null | undefined): string | null {
  const cleaned = cleanText(value);
  if (!cleaned) return null;
  if (cleaned.length <= PARENT_DESCRIPTION_MAX_CHARS) return cleaned;
  return `${cleaned.slice(0, PARENT_DESCRIPTION_MAX_CHARS - 3).trimEnd()}...`;
}

function putInMemoryCache(id: string, value: ParentAwardContext): void {
  if (cacheDisabledByEnv()) return;
  if (_parentCache.size >= PARENT_MEMORY_MAX_ENTRIES) {
    const oldest = _parentCache.keys().next().value;
    if (oldest !== undefined) _parentCache.delete(oldest);
  }
  _parentCache.set(id, { at: Date.now(), value });
}

/** Test helper to reset the in-process parent-award cache between cases. */
export function clearParentAwardCache(): void {
  _parentCache.clear();
}

/**
 * One plain-language note for hosts and callers: which fields Mindy compared, any rule issues found,
 * what could not be checked, and what is passed through unverified.
 *
 * When no automated rule flagged an issue, the wording states only that no conflict was found between
 * the compared fields — never "verified", "no problems", or "no conflicts found" — and explicitly notes
 * that this does not show the codes, place, or dates are right for the work described.
 */
export function recordChecksNote(c: RecordChecks): string {
  const notChecked = c.not_checked?.length
    ? ` The record does not report enough for these, so they are unknown: not reported, so not checked: ${c.not_checked.join(', ')}.`
    : '';
  const passedThrough = `Shown as reported and NOT verified: ${c.passed_through.join(', ')}. USAspending records contain errors; do not present an unverified field as confirmed.`;

  if (c.issues.length) {
    const checked = c.checked.length
      ? `Mindy checked ${c.checked.join(', ')} against the rest of the record.`
      : 'Mindy could not check any field against the rest of the record.';
    const found = `${c.issues.length} problem${c.issues.length === 1 ? '' : 's'} found in this USAspending record: ${c.issues.map((i) => `${i.field} (${i.status}${i.likely ? `; likely ${i.likely}` : ''})`).join('; ')}. Report each as "the record says X; the evidence points to Y".`;
    return `${checked} ${found}${notChecked} ${passedThrough}`;
  }

  const compared = c.checked.length
    ? `Mindy compared ${c.checked.join(', ')} against the rest of the record; no conflict was found between them. This does not show the codes, place, or dates are right for the work described.`
    : 'Mindy could not check any field against the rest of the record.';
  return `${compared}${notChecked} ${passedThrough}`;
}

export function buildRecordChecksBlock(
  c: RecordChecks | null | undefined,
): (RecordChecks & { note: string }) | null {
  return c ? { ...c, note: recordChecksNote(c) } : null;
}

export function compactParentAward(
  detail: AwardDetail,
  fallback?: { id?: string | null; piid?: string | null },
): ParentAwardContext {
  const start = cleanText(detail.popStart);
  const end = cleanText(detail.popEnd);
  // AwardDetail.popPotentialEnd falls back to the end date when USAspending reports no potential end, so a value
  // equal to `end` cannot be told apart from "not reported". Only a date past `end` is a reported potential end.
  const rawPotentialEnd = cleanText(detail.popPotentialEnd);
  const potentialEnd = rawPotentialEnd && rawPotentialEnd !== end ? rawPotentialEnd : null;
  const period: ParentAwardPeriod | null = start || end || potentialEnd
    ? { start, end, potential_end: potentialEnd }
    : null;
  // AwardDetail.awardId falls back to the generated id when the record has no PIID/FAIN/URI; that is not a PIID.
  const awardIdIsPiid = cleanText(detail.awardId) !== cleanText(detail.generatedId);
  return {
    status: 'found',
    id: cleanText(detail.generatedId) ?? cleanText(fallback?.id),
    piid: awardIdIsPiid ? cleanText(detail.awardId) : cleanText(fallback?.piid),
    recipient: cleanText(detail.recipientName),
    naics_code: cleanText(detail.naicsCode),
    naics_description: cleanText(detail.naicsDescription),
    psc_code: cleanText(detail.pscCode),
    psc_description: cleanText(detail.pscDescription),
    description: compactDescription(detail.description),
    period,
  };
}

export function unknownParentAward(
  parent: { id?: string | null; piid?: string | null },
  reason: string,
): ParentAwardContext {
  return {
    status: 'unknown',
    id: cleanText(parent.id),
    piid: cleanText(parent.piid),
    recipient: null,
    naics_code: null,
    naics_description: null,
    psc_code: null,
    psc_description: null,
    description: null,
    period: null,
    reason,
  };
}

/**
 * Time limit for the optional parent-award detail fetch (#3469 follow-up). The parent is context, not the answer:
 * a stalled USAspending call must never hold the child award hostage. Well under the app route's 20 s maxDuration
 * (and the MCP tool's own budget), so the child award still returns, with parent_award.status: 'unknown'.
 */
export const PARENT_FETCH_TIMEOUT_MS = 4_000;

/**
 * Fetch compact parent-vehicle context for an order under an IDV/vehicle.
 * - Standalone contracts (no parent id or piid) → returns null with zero fetches.
 * - Orders with a parent id → cache-first (in-process 1h TTL → mcp_external_cache 24h TTL → USAspending detail).
 * - Orders whose parent cannot be fetched (missing id, 404, 5xx, network error) → returns `status: 'unknown'`
 *   with a reason and is NEVER cached, NEVER omitted silently, and NEVER zero.
 */
export async function fetchParentAwardContext(
  parent: ParentAwardRef,
  opts: { fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<ParentAwardContext | null> {
  const parentId = cleanText(parent.id);
  const parentPiid = cleanText(parent.piid);
  if (!parentId && !parentPiid) return null;

  if (!parentId) {
    return unknownParentAward({ id: null, piid: parentPiid }, 'missing_parent_id');
  }
  if (parent.selfId && cleanText(parent.selfId) === parentId) {
    return unknownParentAward({ id: parentId, piid: parentPiid }, 'self_reference');
  }

  // 1. In-process cache (hit only for confirmed 'found' entries)
  if (!cacheDisabledByEnv()) {
    const mem = _parentCache.get(parentId);
    if (mem && Date.now() - mem.at < PARENT_MEMORY_TTL_MS) {
      return mem.value;
    }
    if (mem) _parentCache.delete(parentId);
  }

  // 2. Shared external cache (degrades to null when unconfigured or MCP_EXTERNAL_CACHE=off)
  const shared = await getCached<ParentAwardContext>(PARENT_CACHE_API_TYPE, { id: parentId });
  if (shared && shared.status === 'found') {
    putInMemoryCache(parentId, shared);
    return shared;
  }

  // 3. Upstream USAspending detail fetch (single-award, never recurses), time-boxed: on timeout the request is
  //    aborted and the parent reads 'unknown' (never cached), so the child award is returned regardless.
  const timeoutMs = opts.timeoutMs ?? PARENT_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const baseFetch = opts.fetcher ?? fetch;
  // Each request is cancelled by this box OR by the caller's own per-attempt signal (withTimeout), never just one.
  const timedFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    baseFetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal,
    })) as typeof fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, timeoutMs);
  });
  try {
    // The race also covers a fetcher that ignores the abort signal and never settles. The detail fetch gets the same
    // budget, so its own retry never plans past this box. Whichever side gives up on time (this timer, or the detail
    // fetch's own TimeoutError) reads as a timeout; any other failure keeps its own reason. The finally below aborts
    // every request still open when this returns.
    const res = await Promise.race([fetchAwardDetailChecked(parentId, timedFetch, { timeoutMs }), timedOut]);
    if (res === 'timeout' || (res.state === 'unavailable' && res.timedOut)) {
      console.warn(`[award-detail] parent award fetch timed out after ${timeoutMs}ms: ${parentId}`);
      return unknownParentAward({ id: parentId, piid: parentPiid }, `unavailable: timeout after ${timeoutMs}ms`);
    }
    if (res.state === 'found') {
      const ctx = compactParentAward(res.value, { id: parentId, piid: parentPiid });
      putInMemoryCache(parentId, ctx);
      await setCached(PARENT_CACHE_API_TYPE, { id: parentId }, ctx, PARENT_SHARED_TTL_SECONDS);
      return ctx;
    }
    if (res.state === 'not_found') {
      return unknownParentAward({ id: parentId, piid: parentPiid }, 'not_found');
    }
    return unknownParentAward({ id: parentId, piid: parentPiid }, `unavailable: ${res.reason}`);
  } catch (err) {
    if (controller.signal.aborted) {
      return unknownParentAward({ id: parentId, piid: parentPiid }, `unavailable: timeout after ${timeoutMs}ms`);
    }
    console.error('[award-detail] parent award fetch failed:', err);
    return unknownParentAward({ id: parentId, piid: parentPiid }, 'unavailable: fetch_error');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
