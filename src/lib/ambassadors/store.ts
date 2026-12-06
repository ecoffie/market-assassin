/**
 * Mindy Ambassadors — storage.
 *
 * Kept in Vercel KV (the same store as access codes), not a Postgres table: the program had to work
 * the moment it deployed, and new tables here need a hand-run migration (owner, 2026-11-13: "do it
 * on your own ... use whatever work around u need"). Volume is tiny (applications, by hand).
 *
 *   ambassador:app:<email>  → AmbassadorRow (JSON)
 *   ambassador:index        → set of every applicant email
 *
 *   ambassador:usage:<email>:<YYYY-MM> → credits of free calls used that UTC month (counter)
 *
 * Lifecycle: pending → approved | rejected; approved → removed (by hand) | ended (term over).
 * Approving grants free Pro (member-grants, the same path as a staff grant) and the metered MCP
 * edge charges an approved ambassador 0 credits (src/lib/mcp/metered.ts) up to
 * AMBASSADOR_MONTHLY_CREDIT_CAP a month; past the cap their calls bill like anyone's.
 *
 * Term (owner, 2026-11-16): twelve months from approval (`decided_at`). A notice email goes out at
 * day TERM_NOTICE_DAY, and at day TERM_DAYS the daily job /api/cron/ambassador-terms revokes the
 * Pro grant and marks the row `ended`.
 *
 * The program has NO referral link (owner, 2026-11-16): the referral program is a separate program
 * and is not called "ambassador". `referral_code` stays on the row type only so rows written before
 * that decision still read.
 */
import { kv } from '@vercel/kv';
import { AMBASSADOR_MONTHLY_CREDIT_CAP } from './cap';
import type { AmbassadorApplication } from './application';

export type AmbassadorStatus = 'pending' | 'approved' | 'rejected' | 'removed' | 'ended';

export interface AmbassadorRow {
  email: string;
  name: string;
  company: string | null;
  /** Section 9 of the program document (applications from 2026-11-13 on). */
  post_url?: string | null;
  uei?: string | null;
  last_event?: string | null;
  pursuit?: string | null;
  want_to_find?: string | null;
  /** When they ticked "I meet all six requirements and will disclose on every post." */
  attested_at?: string | null;
  /** First-version form fields. Kept so rows saved before 2026-11-13 still read and render. */
  role?: string | null;
  linkedin_url?: string | null;
  website_url?: string | null;
  audience?: string | null;
  why?: string | null;
  promote_plan?: string | null;
  status: AmbassadorStatus;
  /** Legacy: rows approved before 2026-11-16 got a referral code. Never set now. */
  referral_code: string | null;
  /** When the day-TERM_NOTICE_DAY "your term is ending" email went out. */
  term_notice_sent_at?: string | null;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
}

const norm = (e: string) => e.trim().toLowerCase();
const KEY = (email: string) => `ambassador:app:${norm(email)}`;
const INDEX = 'ambassador:index';
const PENDING_REVOKE_KEY = (email: string) => `ambassador:pending-revoke:${norm(email)}`;
const PENDING_REVOKES_INDEX = 'ambassador:pending-revokes';

/**
 * Write-ahead marker persisted BEFORE the term job revokes Pro (Reviewer B on #2084).
 * If the final compare-and-set throws while KV is unavailable and an admin concurrently renewed the ambassador,
 * the renewed row's `decided_at` is no longer due on the next tick — this marker ensures the next tick still
 * reconciles the renewed term and restores Pro instead of skipping it.
 */
export type PendingTermRevokePhase = 'revoke' | 'restore_attempted';

/**
 * How long a live term-expiry runner holds exclusive ownership of a per-account pending-revoke WAL marker.
 * Strictly greater than `/api/cron/ambassador-terms` `maxDuration = 120`s so an overlapping tick can never
 * reclaim or clear a live runner's marker while it is still revoking Pro.
 */
export const PENDING_REVOKE_LEASE_MS = 5 * 60 * 1000;

/**
 * Minimum remaining lease required right before `applyMemberGrant('revoke')` runs. If a paused runner wakes up
 * after its lease expired (or too close to expiry for revoke to settle safely), its pre-revoke fence aborts
 * before touching Pro so no reclaimed/renewed grant can ever be revoked by a stale runner.
 */
export const PENDING_REVOKE_FENCE_MIN_REMAINING_MS = 60 * 1000;

export interface PendingTermRevoke {
  email: string;
  selected_decided_at: string;
  run_id: string;
  started_at: string;
  /** Epoch ms until which the owning run holds an active lease; 0 means explicitly released after a finished attempt. */
  lease_expires_at_ms?: number;
  /** Durable recovery phase: `'restore_attempted'` means renewal recovery may have granted Pro and must recheck/undo if removed. */
  phase?: PendingTermRevokePhase;
}

/**
 * True ONLY when a pending-revoke marker's lease is provably expired (or explicitly released with `0`).
 * Legacy markers without `lease_expires_at_ms` fall back to canonical UTC `started_at + leaseMs` (matching
 * the Redis Lua comparison). Malformed or non-UTC timestamps fail closed (`false`) so an overlapping runner
 * never reclaims on an unknown lease state.
 */
const CANONICAL_UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export function isPendingTermRevokeLeaseExpired(
  rec: PendingTermRevoke,
  nowMs: number = Date.now(),
  leaseMs: number = PENDING_REVOKE_LEASE_MS,
): boolean {
  if (rec.lease_expires_at_ms !== undefined) {
    if (typeof rec.lease_expires_at_ms !== 'number' || !Number.isFinite(rec.lease_expires_at_ms)) {
      return false;
    }
    return rec.lease_expires_at_ms <= nowMs;
  }
  if (typeof rec.started_at !== 'string' || !CANONICAL_UTC_ISO_RE.test(rec.started_at)) return false;
  const startedMs = Date.parse(rec.started_at);
  if (!Number.isFinite(startedMs)) return false;
  return startedMs + leaseMs <= nowMs;
}

/**
 * Atomically claim the per-account pending-revoke marker before revoking Pro (Reviewer B on #2084).
 * Never overwrites a live owner's marker, never overwrites a marker from another overlapping run, and NEVER
 * overwrites a marker already in `phase: 'restore_attempted'`. A subsequent tick may reclaim a stale
 * `phase: 'revoke'` marker for the exact same expired term ONLY when its lease has expired (or was explicitly
 * released) AND the caller presents the prior `run_id` + `selected_decided_at` it just reconciled as `same_term`.
 */
const RECORD_PENDING_REVOKE_LUA = `
local raw = redis.call('GET', KEYS[1])
if raw then
  if ARGV[3] == '' then
    return 0
  end
  local ok, cur = pcall(cjson.decode, raw)
  if not ok or type(cur) ~= 'table' then
    return 0
  end
  if cur.phase == 'restore_attempted' or cur.run_id ~= ARGV[3] or cur.selected_decided_at ~= ARGV[4] then
    return 0
  end
  local nowMs = tonumber(ARGV[5])
  if not nowMs then
    return 0
  end
  if cur.lease_expires_at_ms ~= nil then
    if type(cur.lease_expires_at_ms) ~= 'number' or cur.lease_expires_at_ms > nowMs then
      return 0
    end
  else
    if type(cur.started_at) ~= 'string' or cur.started_at == '' or cur.started_at > ARGV[6] then
      return 0
    end
  end
end
redis.call('SADD', KEYS[2], ARGV[2])
redis.call('SET', KEYS[1], ARGV[1])
return 1
`;

/**
 * Atomic pre-revoke fence: verifies in a single KV evaluation that THIS run still owns the active `revoke`
 * lease with enough budget remaining AND that the ambassador row is still `approved` for the exact same term
 * (`selected_decided_at`). Blocks a paused/stale runner from revoking a renewed grant after another run
 * reclaimed and closed the old term.
 */
const VERIFY_PENDING_REVOKE_FENCE_LUA = `
local rawPending = redis.call('GET', KEYS[1])
if not rawPending then return 0 end
local okPending, pending = pcall(cjson.decode, rawPending)
if not okPending or type(pending) ~= 'table' then return 0 end
local minLeaseUntil = tonumber(ARGV[3])
if not minLeaseUntil then return 0 end
local pendingPhase = pending.phase or 'revoke'
if pending.run_id ~= ARGV[1] or pending.selected_decided_at ~= ARGV[2] or pendingPhase ~= 'revoke' or type(pending.lease_expires_at_ms) ~= 'number' or pending.lease_expires_at_ms < minLeaseUntil then
  return 0
end
local rawRow = redis.call('GET', KEYS[2])
if not rawRow then return 0 end
local okRow, row = pcall(cjson.decode, rawRow)
if not okRow or type(row) ~= 'table' then return 0 end
if row.status ~= 'approved' or row.decided_at ~= ARGV[2] then return 0 end
return 1
`;

/**
 * Atomically claim an expired/released pending-revoke WAL marker for recovery by rotating `run_id` to this
 * tick's fresh UUID and acquiring a new active lease, while preserving its `phase` and `selected_decided_at`.
 * Ensures two overlapping recovery ticks reading the same stale marker (in either `'revoke'` or
 * `'restore_attempted'` phase) never share a `run_id` and can never clear or release each other's live lease.
 */
const CLAIM_PENDING_RECOVERY_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, cur = pcall(cjson.decode, raw)
if not ok or type(cur) ~= 'table' then return 0 end
local curPhase = cur.phase or 'revoke'
if cur.run_id ~= ARGV[1] or curPhase ~= ARGV[6] then return 0 end
local nowMs = tonumber(ARGV[3])
local nextLeaseUntil = tonumber(ARGV[4])
if not nowMs or not nextLeaseUntil then return 0 end
if cur.lease_expires_at_ms ~= nil then
  if type(cur.lease_expires_at_ms) ~= 'number' or cur.lease_expires_at_ms > nowMs then return 0 end
else
  if type(cur.started_at) ~= 'string' or cur.started_at == '' or cur.started_at > ARGV[5] then
    return 0
  end
end
cur.run_id = ARGV[2]
cur.phase = curPhase
cur.lease_expires_at_ms = nextLeaseUntil
redis.call('SET', KEYS[1], cjson.encode(cur))
return 1
`;

const MARK_PENDING_RESTORE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or rec.run_id ~= ARGV[1] or rec.phase == 'restore_attempted' then
  return 0
end
local leaseUntil = tonumber(ARGV[2])
if not leaseUntil then return 0 end
rec.phase = 'restore_attempted'
rec.lease_expires_at_ms = leaseUntil
redis.call('SET', KEYS[1], cjson.encode(rec))
return 1
`;

const RELEASE_PENDING_REVOKE_LEASE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or rec.run_id ~= ARGV[1] then
  return 0
end
rec.lease_expires_at_ms = 0
redis.call('SET', KEYS[1], cjson.encode(rec))
return 1
`;

const CLEAR_PENDING_REVOKE_LUA = `
local raw = redis.call('GET', KEYS[1])
if raw then
  local ok, rec = pcall(cjson.decode, raw)
  if ok and type(rec) == 'table' and rec.run_id ~= ARGV[1] then
    return 0
  end
end
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[2], ARGV[2])
return 1
`;

export async function recordPendingTermRevoke(
  email: string,
  selectedDecidedAt: string,
  runId: string,
  reclaim?: { runId: string; selectedDecidedAt: string },
  nowMs: number = Date.now(),
): Promise<boolean> {
  const e = norm(email);
  const rec: PendingTermRevoke = {
    email: e,
    selected_decided_at: selectedDecidedAt,
    run_id: runId,
    started_at: new Date(nowMs).toISOString(),
    lease_expires_at_ms: nowMs + PENDING_REVOKE_LEASE_MS,
    phase: 'revoke',
  };
  const staleBeforeIso = new Date(nowMs - PENDING_REVOKE_LEASE_MS).toISOString();
  try {
    const claimed = await kv.eval(
      RECORD_PENDING_REVOKE_LUA,
      [PENDING_REVOKE_KEY(e), PENDING_REVOKES_INDEX],
      [
        JSON.stringify(rec),
        e,
        reclaim?.runId ?? '',
        reclaim?.selectedDecidedAt ?? '',
        String(nowMs),
        staleBeforeIso,
      ],
    );
    return Number(claimed) === 1;
  } catch (err) {
    throw new Error(`ambassadors pending-revoke write failed: ${(err as Error).message}`);
  }
}

export async function verifyPendingTermRevokeFence(
  email: string,
  expectedRunId: string,
  expectedSelectedDecidedAt: string,
  nowMs: number = Date.now(),
  minRemainingMs: number = PENDING_REVOKE_FENCE_MIN_REMAINING_MS,
): Promise<boolean> {
  const e = norm(email);
  try {
    const valid = await kv.eval(
      VERIFY_PENDING_REVOKE_FENCE_LUA,
      [PENDING_REVOKE_KEY(e), KEY(e)],
      [expectedRunId, expectedSelectedDecidedAt, String(nowMs + minRemainingMs)],
    );
    return Number(valid) === 1;
  } catch (err) {
    throw new Error(`ambassadors pending-revoke fence check failed: ${(err as Error).message}`);
  }
}

export async function claimPendingTermRevokeForRecovery(
  email: string,
  expectedRunId: string,
  newRunId: string,
  expectedPhase: PendingTermRevokePhase,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const e = norm(email);
  const staleBeforeIso = new Date(nowMs - PENDING_REVOKE_LEASE_MS).toISOString();
  try {
    const claimed = await kv.eval(
      CLAIM_PENDING_RECOVERY_LUA,
      [PENDING_REVOKE_KEY(e)],
      [
        expectedRunId,
        newRunId,
        String(nowMs),
        String(nowMs + PENDING_REVOKE_LEASE_MS),
        staleBeforeIso,
        expectedPhase,
      ],
    );
    return Number(claimed) === 1;
  } catch (err) {
    throw new Error(`ambassadors pending-revoke recovery claim failed: ${(err as Error).message}`);
  }
}

export async function markPendingTermRevokeRestoreAttempted(
  email: string,
  expectedRunId: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const e = norm(email);
  try {
    const updated = await kv.eval(
      MARK_PENDING_RESTORE_LUA,
      [PENDING_REVOKE_KEY(e)],
      [expectedRunId, String(nowMs + PENDING_REVOKE_LEASE_MS)],
    );
    return Number(updated) === 1;
  } catch (err) {
    throw new Error(`ambassadors pending-revoke phase update failed: ${(err as Error).message}`);
  }
}

export async function releasePendingTermRevokeLease(email: string, expectedRunId: string): Promise<boolean> {
  const e = norm(email);
  try {
    const released = await kv.eval(RELEASE_PENDING_REVOKE_LEASE_LUA, [PENDING_REVOKE_KEY(e)], [expectedRunId]);
    return Number(released) === 1;
  } catch (err) {
    throw new Error(`ambassadors pending-revoke lease release failed: ${(err as Error).message}`);
  }
}

export async function listPendingTermRevokes(): Promise<PendingTermRevoke[]> {
  let emails: string[];
  try {
    emails = ((await kv.smembers(PENDING_REVOKES_INDEX)) as string[]) ?? [];
  } catch (err) {
    throw new Error(`ambassadors pending-revokes list failed: ${(err as Error).message}`);
  }
  const rows: PendingTermRevoke[] = [];
  for (let i = 0; i < emails.length; i += 100) {
    const chunk = emails.slice(i, i + 100);
    let got: Array<PendingTermRevoke | null>;
    try {
      got = chunk.length ? await kv.mget<PendingTermRevoke[]>(...chunk.map(PENDING_REVOKE_KEY)) : [];
    } catch (err) {
      throw new Error(`ambassadors pending-revokes read failed: ${(err as Error).message}`);
    }
    for (let j = 0; j < chunk.length; j++) {
      const r = got[j];
      const validPhase = r?.phase === undefined || r.phase === 'revoke' || r.phase === 'restore_attempted';
      const validLease = r?.lease_expires_at_ms === undefined || (typeof r.lease_expires_at_ms === 'number' && Number.isFinite(r.lease_expires_at_ms));
      if (!r || typeof r !== 'object' || !r.email || !r.selected_decided_at || !r.run_id || !validPhase || !validLease) {
        throw new Error(`ambassadors pending-revokes inconsistent: missing or malformed marker for ${chunk[j]}`);
      }
      rows.push(r);
    }
  }
  return rows;
}

export async function clearPendingTermRevoke(email: string, expectedRunId: string): Promise<boolean> {
  const e = norm(email);
  try {
    const cleared = await kv.eval(CLEAR_PENDING_REVOKE_LUA, [PENDING_REVOKE_KEY(e), PENDING_REVOKES_INDEX], [expectedRunId, e]);
    return Number(cleared) === 1;
  } catch (err) {
    throw new Error(`ambassadors pending-revoke clear failed: ${(err as Error).message}`);
  }
}

export async function getAmbassador(email: string): Promise<AmbassadorRow | null> {
  try {
    return (await kv.get<AmbassadorRow>(KEY(email))) ?? null;
  } catch (err) {
    throw new Error(`ambassadors read failed: ${(err as Error).message}`);
  }
}

async function put(row: AmbassadorRow): Promise<void> {
  try {
    await kv.set(KEY(row.email), row);
    await kv.sadd(INDEX, row.email);
  } catch (err) {
    throw new Error(`ambassadors write failed: ${(err as Error).message}`);
  }
  ambassadorCache.delete(row.email);
}

/**
 * Save an application. A new applicant, or one previously rejected/removed, becomes `pending`.
 * An approved ambassador's row is never downgraded by re-applying; a pending one is refreshed.
 */
export async function saveApplication(a: AmbassadorApplication): Promise<{ status: 'saved' | 'already_ambassador' }> {
  const existing = await getAmbassador(a.email);
  if (existing?.status === 'approved') return { status: 'already_ambassador' };
  const now = new Date().toISOString();
  await put({
    email: norm(a.email),
    name: a.name,
    company: a.company || null,
    post_url: a.postUrl,
    uei: a.uei,
    last_event: a.lastEvent,
    pursuit: a.pursuit,
    want_to_find: a.wantToFind,
    attested_at: now,
    status: 'pending',
    referral_code: existing?.referral_code ?? null,
    decided_at: null,
    decided_by: null,
    decision_note: null,
    created_at: existing?.created_at ?? now,
    updated_at: now,
  });
  return { status: 'saved' };
}

/** Every application of one status (or all), newest first. */
export async function listAmbassadors(status?: AmbassadorStatus): Promise<AmbassadorRow[]> {
  let emails: string[];
  try {
    emails = ((await kv.smembers(INDEX)) as string[]) ?? [];
  } catch (err) {
    throw new Error(`ambassadors list failed: ${(err as Error).message}`);
  }
  const rows: AmbassadorRow[] = [];
  for (let i = 0; i < emails.length; i += 100) {
    const chunk = emails.slice(i, i + 100);
    const got = chunk.length ? await kv.mget<AmbassadorRow[]>(...chunk.map(KEY)) : [];
    for (const r of got) if (r) rows.push(r);
  }
  return rows
    .filter((r) => !status || r.status === status)
    .sort((x, y) => (y.created_at || '').localeCompare(x.created_at || ''));
}

export async function setDecision(email: string, status: Exclude<AmbassadorStatus, 'pending'>, by: string, note: string | null): Promise<AmbassadorRow> {
  const row = await getAmbassador(email);
  if (!row) throw new Error(`no ambassador application for ${norm(email)}`);
  const now = new Date().toISOString();
  const next: AmbassadorRow = {
    ...row,
    status,
    decided_at: now,
    decided_by: by,
    decision_note: note,
    updated_at: now,
    // A fresh approval starts a fresh twelve months, so the old term notice no longer applies.
    ...(status === 'approved' ? { term_notice_sent_at: null } : {}),
  };
  await put(next);
  return next;
}

/**
 * Compare-and-set for the term job: atomically mark the row `ended` ONLY if it is still `approved` with the
 * `decided_at` the run selected. A re-approval during the run changes `decided_at`, so it wins and this
 * returns null (nothing written). One Lua script, so no write can land between the check and the set.
 */
const END_TERM_IF_UNCHANGED_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, row = pcall(cjson.decode, raw)
if not ok or type(row) ~= 'table' then return 0 end
if row.status ~= 'approved' or row.decided_at ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1
`;

export async function endTermIfUnchanged(email: string, expectedDecidedAt: string, by: string, note: string | null): Promise<AmbassadorRow | null> {
  const row = await getAmbassador(email);
  if (!row || row.status !== 'approved' || row.decided_at !== expectedDecidedAt) return null;
  const now = new Date().toISOString();
  const next: AmbassadorRow = { ...row, status: 'ended', decided_at: now, decided_by: by, decision_note: note, updated_at: now };
  let swapped: unknown;
  try {
    swapped = await kv.eval(END_TERM_IF_UNCHANGED_LUA, [KEY(row.email)], [expectedDecidedAt, JSON.stringify(next)]);
  } catch (err) {
    throw new Error(`ambassadors write failed: ${(err as Error).message}`);
  }
  ambassadorCache.delete(row.email);
  return Number(swapped) === 1 ? next : null;
}

// ── Is this caller an approved ambassador? (read on every metered MCP call) ────────────────
// Cached per instance for 60s so the billing path adds at most one small read a minute per user.
// On a read error it answers false (cached too): the call is billed normally, never given away.
const AMBASSADOR_CACHE_MS = 60_000;
const ambassadorCache = new Map<string, { value: boolean; expires: number }>();

export async function isApprovedAmbassador(email: string | null | undefined): Promise<boolean> {
  const key = norm(email || '');
  if (!key) return false;
  const hit = ambassadorCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  let value = false;
  try {
    const row = await kv.get<AmbassadorRow>(KEY(key));
    value = row?.status === 'approved';
  } catch (err) {
    console.error('[ambassadors] status read failed, billing normally:', (err as Error).message);
  }
  ambassadorCache.set(key, { value, expires: Date.now() + AMBASSADOR_CACHE_MS });
  return value;
}

/** Test hook. */
export function clearAmbassadorCache(): void {
  ambassadorCache.clear();
}

/** Record that the term-ending notice went out (so the daily job sends it once). */
export async function markTermNoticeSent(email: string): Promise<void> {
  const row = await getAmbassador(email);
  if (!row) throw new Error(`no ambassador application for ${norm(email)}`);
  const now = new Date().toISOString();
  await put({ ...row, term_notice_sent_at: now, updated_at: now });
}

// ── The twelve-month term (owner, 2026-11-16: "end at 12") ────────────────────────────────
export const TERM_DAYS = 365;
export const TERM_NOTICE_DAY = 335;
const DAY_MS = 86_400_000;

/** Where an approved ambassador is in their term. `null` when there is no approval date. */
export function termStatus(decidedAt: string | null | undefined, now: Date = new Date()): { day: number; endsAt: Date; due: 'none' | 'notice' | 'end' } | null {
  if (!decidedAt) return null;
  const start = new Date(decidedAt);
  if (Number.isNaN(start.getTime())) return null;
  const day = Math.floor((now.getTime() - start.getTime()) / DAY_MS);
  const endsAt = new Date(start.getTime() + TERM_DAYS * DAY_MS);
  return { day, endsAt, due: day >= TERM_DAYS ? 'end' : day >= TERM_NOTICE_DAY ? 'notice' : 'none' };
}

// ── The monthly fair-use cap (owner, 2026-11-16: "max at 5,000") ──────────────────────────
// An approved ambassador's calls are free until their free usage this UTC month would pass the
// cap; from then on the call bills normally (their own balance, or the usual "out of credits"
// refusal). Usage is counted at each tool's list price on successful free calls only.
//
// RESERVE, THEN REFUND (Reviewer B on #2084, the #3054 pattern). The price is added to the
// month's counter with one atomic INCRBY BEFORE the call runs; a call that would pass the cap
// gives its reservation back at once and bills. Parallel calls at cap-1 therefore cannot all go
// free: each sees the counter after its own reservation. A call that does not succeed refunds
// its reservation (refundAmbassadorCall), so only successful calls count.
// FAIL CLOSED: a KV error, or a stored counter that is not a number, means the call is not
// covered and bills normally. Nothing is ever given away on an unknown counter.
export { AMBASSADOR_MONTHLY_CREDIT_CAP };
const USAGE_KEY = (email: string, now: Date) => `ambassador:usage:${norm(email)}:${now.toISOString().slice(0, 7)}`;
const USAGE_TTL_S = 40 * 86_400; // a month's counter outlives the month, then expires

/**
 * Free credits this ambassador has used this UTC month. `null` when the stored counter is not a
 * number (unknown, never 0). Throws on a read error.
 */
export async function ambassadorMonthUsage(email: string, now: Date = new Date()): Promise<number | null> {
  const v = await kv.get<number | string>(USAGE_KEY(email, now));
  if (v === null || v === undefined) return 0;
  const n = typeof v === 'number' ? v : /^-?\d+$/.test(String(v).trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** A covered call's hold on this month's counter. Refund it when the call does not succeed. */
export interface AmbassadorReservation { key: string; price: number }

/**
 * Does the ambassador program cover this call? Reserves the call's list price on this month's
 * counter and returns the reservation only for an APPROVED ambassador whose usage, including this
 * call, stays within the cap. Returns null (bill normally) for everyone else, past the cap, on any
 * KV error, and on a non-numeric counter (Redis INCRBY refuses one).
 */
export async function reserveAmbassadorCall(email: string | null | undefined, price: number, now: Date = new Date()): Promise<AmbassadorReservation | null> {
  if (!email || price <= 0) return null;
  if (!(await isApprovedAmbassador(email))) return null;
  const key = USAGE_KEY(email, now);
  let after: number;
  try {
    after = Number(await kv.incrby(key, price));
  } catch (err) {
    console.error('[ambassadors] usage reservation failed, billing normally:', (err as Error).message);
    return null;
  }
  if (!Number.isFinite(after)) {
    console.error('[ambassadors] usage counter is not a number, billing normally');
    return null;
  }
  const reservation = { key, price };
  try {
    await kv.expire(key, USAGE_TTL_S);
  } catch (err) {
    console.error('[ambassadors] usage counter expiry not set:', (err as Error).message);
  }
  if (after > AMBASSADOR_MONTHLY_CREDIT_CAP) {
    await refundAmbassadorCall(reservation);
    return null;
  }
  return reservation;
}

/**
 * Gives a reservation back (the call was refused, failed or degraded, or passed the cap). Never
 * throws. A failed refund leaves the credits counted, which errs toward billing, never toward free.
 */
export async function refundAmbassadorCall(reservation: AmbassadorReservation): Promise<void> {
  try {
    await kv.decrby(reservation.key, reservation.price);
  } catch (err) {
    console.error('[ambassadors] usage refund failed (counted, not free):', (err as Error).message);
  }
}
