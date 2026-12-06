/**
 * Server-signed target snapshot (2026-12-05, Eric's decision after Codex round 2).
 *
 * The saved Total spend / window / scope / incumbents on a My Target List row must come from SERVER
 * data, never from client-supplied fields. /api/app/target-market-research builds one snapshot per
 * row from its own data, signs it at RESPONSE time (so cache hits get fresh signatures), and returns it
 * as `target_snapshot`. The save routes (/api/app/triage, /api/app/target-list) accept these fields
 * ONLY from a snapshot that verifies: valid signature, not expired, issued to the verified caller,
 * and for the very row being saved. Anything else saves the target normally with the four fields NULL.
 *
 * Token: base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, PURPOSE + "." + payloadB64)).
 * PURPOSE ('target-snapshot:v2'; v2 = the row key is a JSON tuple, not a "|"-joined string) is mixed into the MAC input, so a snapshot can never verify as an MI
 * session token (two-factor-session.ts signs the bare payload) or vice versa.
 * Secret: TWO_FACTOR_SECRET ONLY (high-entropy; set in Production + Preview). There is deliberately NO
 * ADMIN_PASSWORD fallback for signing or verifying: users receive these tokens, so a password-grade key would
 * hand them offline-guessable MAC material (Reviewers A + B on #3021; Eric chose "drop the fallback",
 * 2026-12-05). If TWO_FACTOR_SECRET is missing, no snapshot / undo receipt is issued (callers catch) and
 * saves store NULL — tracking still works. TTL: 24h.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import {
  MAX_TARGET_INCUMBENTS, MAX_SPEND_SCOPE_LEN, SAVABLE_TOTAL_BASES,
  type TargetSpendFields, type TargetIncumbent, type TotalSpendingBasis, type IncumbentMatchLevel,
} from './spend-incumbents';

export const TARGET_SNAPSHOT_PURPOSE = 'target-snapshot:v2';
export const TARGET_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_LEN = 8_000;
const MAX_NAME_LEN = 200;
const MAX_WINDOW_LEN = 80;
const BASES: ReadonlySet<string> = new Set(['office_sampled', 'agency_category', 'agency_sampled']);
const LEVELS: ReadonlySet<string> = new Set(['sub_agency', 'department']);

export interface TargetSnapshotPayload {
  v: 2;
  email: string;
  rowKey: string;
  basis: TotalSpendingBasis | null;
  total_spending: number | null;
  total_spending_window: string | null;
  total_spending_scope: string | null;
  incumbents: TargetIncumbent[];
  iat: number;
  exp: number;
}

export const NULL_SPEND_FIELDS: TargetSpendFields = Object.freeze({
  total_spending: null, total_spending_window: null, total_spending_scope: null, incumbents: null,
}) as TargetSpendFields;

const norm = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().toUpperCase() : '');

/**
 * The identity of the target row being SAVED: office name + sub-agency + agency + office code. The save
 * routes compute it from the values they actually insert (after any DoDAAC rename), so a snapshot for
 * one office can never attach its numbers to a differently resolved office.
 */
export function targetRowKey(f: { office_name?: unknown; sub_agency_name?: unknown; agency_name?: unknown; office_code?: unknown }): string {
  // A structured tuple, not a delimiter join: names can contain any character (including "|"), so a
  // joined string could shift a boundary between fields and verify for a different target. v2 tokens.
  return JSON.stringify([norm(f.office_name), norm(f.sub_agency_name), norm(f.agency_name), norm(f.office_code)]);
}

/** A TMR row's key, computed exactly as both save paths build office_name / sub_agency_name / agency_name. */
export function rowKeyForTmrRow(r: { contractingOffice?: string; name?: string; subAgency?: string; parentAgency?: string; officeId?: string }): string {
  return targetRowKey({
    office_name: r.contractingOffice || r.name,
    sub_agency_name: r.subAgency || null,
    agency_name: r.parentAgency || r.subAgency || r.name,
    office_code: r.officeId || null,
  });
}

function signingSecret(): string {
  const s = process.env.TWO_FACTOR_SECRET;
  if (!s) throw new Error('No target snapshot signing secret (TWO_FACTOR_SECRET)');
  return s;
}
function verifySecrets(): string[] {
  return [process.env.TWO_FACTOR_SECRET].filter((s): s is string => !!s);
}
/** Undo receipts: same signing, different purpose (never interchangeable with a snapshot), 10-min TTL. */
export const TARGET_UNDO_PURPOSE = 'target-undo:v1';
export const TARGET_UNDO_TTL_MS = 10 * 60 * 1000;

const mac = (secret: string, payloadB64: string, purpose: string = TARGET_SNAPSHOT_PURPOSE) =>
  createHmac('sha256', secret).update(`${purpose}.${payloadB64}`).digest('base64url');

function signWithPurpose(payload: TargetSnapshotPayload, purpose: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${mac(signingSecret(), body, purpose)}`;
}

export function signTargetSnapshot(payload: TargetSnapshotPayload): string {
  return signWithPurpose(payload, TARGET_SNAPSHOT_PURPOSE);
}

/**
 * An undo receipt for a deleted target: the deleted ROW's own four fields (read back from the database
 * by the DELETE), bound to the caller and the row's identity, valid for 10 minutes. Undo sends it back
 * and the POST restores from it; reposted plain fields are never trusted. Null if there is nothing to
 * restore or no secret.
 */
export function signTargetUndo(
  deleted: Record<string, unknown>,
  ctx: { email: string; now?: number },
): string | null {
  const now = ctx.now ?? Date.now();
  const payload = {
    v: 2 as const,
    email: ctx.email.toLowerCase().trim(),
    rowKey: targetRowKey({ office_name: deleted.office_name, sub_agency_name: deleted.sub_agency_name, agency_name: deleted.agency_name, office_code: deleted.office_code }),
    basis: deleted.total_spending != null ? ('agency_category' as const) : null,
    total_spending: typeof deleted.total_spending === 'string' ? Number(deleted.total_spending) : (deleted.total_spending as number | null) ?? null,
    total_spending_window: (deleted.total_spending_window as string | null) ?? null,
    total_spending_scope: (deleted.total_spending_scope as string | null) ?? null,
    incumbents: Array.isArray(deleted.incumbents) ? (deleted.incumbents as TargetIncumbent[]) : [],
    iat: now,
    exp: now + TARGET_UNDO_TTL_MS,
  };
  // Only issue a receipt for a well-formed payload (the same strict parser the POST applies).
  if (!parsePayload(payload)) return null;
  if (payload.total_spending === null && payload.incumbents.length === 0) return null;
  try {
    return signWithPurpose(payload, TARGET_UNDO_PURPOSE);
  } catch (err) {
    console.warn('[target-snapshot] could not sign undo receipt:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** The TMR row fields a snapshot is built from. */
export interface SnapshotSourceRow {
  officeId?: string;
  contractingOffice?: string;
  name?: string;
  subAgency?: string;
  parentAgency?: string;
  totalSpending?: number | null;
  /** The tier-specific authoritative total (TMR savedTotalSpending). The ONLY amount a snapshot carries. */
  savedTotalSpending?: number | null;
  totalSpendingBasis?: TotalSpendingBasis | null;
  totalSpendingWindow?: string | null;
  topPrimes?: Array<{ name: string; uei?: string | null; matched_level?: IncumbentMatchLevel; matched_name?: string }> | null;
}

/**
 * Build the payload from server data only. total_spending is set only for an 'agency_category' row
 * with a positive total, the row's stored window and the cache entry's stored scope; otherwise all
 * three are null. Incumbents carry what the prime list actually matched (matched_level/matched_name).
 */
export function buildTargetSnapshotPayload(
  row: SnapshotSourceRow,
  ctx: { email: string; scopeLabel: string | null; now?: number },
): TargetSnapshotPayload {
  const now = ctx.now ?? Date.now();
  const basis = row.totalSpendingBasis && BASES.has(row.totalSpendingBasis) ? row.totalSpendingBasis : null;
  // Never the displayed/ranking totalSpending: only the tier-specific savedTotalSpending.
  const total = typeof row.savedTotalSpending === 'number' && Number.isFinite(row.savedTotalSpending) && row.savedTotalSpending > 0 ? row.savedTotalSpending : null;
  const window = typeof row.totalSpendingWindow === 'string' && row.totalSpendingWindow.trim() ? row.totalSpendingWindow.trim().slice(0, MAX_WINDOW_LEN) : null;
  const scope = typeof ctx.scopeLabel === 'string' && ctx.scopeLabel.trim() && ctx.scopeLabel.length <= MAX_SPEND_SCOPE_LEN ? ctx.scopeLabel.trim() : null;
  const savable = !!basis && SAVABLE_TOTAL_BASES.has(basis) && total !== null && window !== null && scope !== null;
  const incumbents: TargetIncumbent[] = [];
  for (const p of row.topPrimes || []) {
    if (incumbents.length >= MAX_TARGET_INCUMBENTS) break;
    if (!p?.name || !p.matched_level || !LEVELS.has(p.matched_level) || !p.matched_name) continue;
    const e: TargetIncumbent = { name: p.name.slice(0, MAX_NAME_LEN), matched_level: p.matched_level, matched_name: p.matched_name.slice(0, MAX_NAME_LEN) };
    if (typeof p.uei === 'string' && /^[A-Z0-9]{12}$/.test(p.uei)) e.uei = p.uei;
    incumbents.push(e);
  }
  return {
    v: 2,
    email: ctx.email.toLowerCase().trim(),
    rowKey: rowKeyForTmrRow(row),
    basis,
    total_spending: savable ? total : null,
    total_spending_window: savable ? window : null,
    total_spending_scope: savable ? scope : null,
    incumbents,
    iat: now,
    exp: now + TARGET_SNAPSHOT_TTL_MS,
  };
}

/**
 * Sign a snapshot for a row. token null when there is no verified caller or no secret (never throws);
 * hasTotal says whether the issued snapshot actually carries a saved total (what the UI may promise).
 */
export function snapshotForRow(row: SnapshotSourceRow, ctx: { email: string | null; scopeLabel: string | null; now?: number }): { token: string | null; hasTotal: boolean } {
  if (!ctx.email) return { token: null, hasTotal: false };
  try {
    const payload = buildTargetSnapshotPayload(row, { email: ctx.email, scopeLabel: ctx.scopeLabel, now: ctx.now });
    return { token: signTargetSnapshot(payload), hasTotal: payload.total_spending !== null };
  } catch (err) {
    console.warn('[target-snapshot] could not sign snapshot:', err instanceof Error ? err.message : err);
    return { token: null, hasTotal: false };
  }
}

/** Sign a snapshot for a row; null when there is no verified caller or no secret (never throws). */
export function snapshotTokenForRow(row: SnapshotSourceRow, ctx: { email: string | null; scopeLabel: string | null; now?: number }): string | null {
  return snapshotForRow(row, ctx).token;
}

function strictIncumbents(v: unknown): TargetIncumbent[] | null {
  if (!Array.isArray(v) || v.length > MAX_TARGET_INCUMBENTS) return null;
  const out: TargetIncumbent[] = [];
  for (const item of v) {
    if (!item || typeof item !== 'object') return null;
    const o = item as Record<string, unknown>;
    if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > MAX_NAME_LEN) return null;
    if (typeof o.matched_level !== 'string' || !LEVELS.has(o.matched_level)) return null;
    if (typeof o.matched_name !== 'string' || !o.matched_name.trim() || o.matched_name.length > MAX_NAME_LEN) return null;
    const e: TargetIncumbent = { name: o.name, matched_level: o.matched_level as IncumbentMatchLevel, matched_name: o.matched_name };
    if (o.uei !== undefined) {
      if (typeof o.uei !== 'string' || !/^[A-Z0-9]{12}$/.test(o.uei)) return null;
      e.uei = o.uei;
    }
    out.push(e);
  }
  return out;
}

/** Strict payload shape check. Any deviation → null (the whole snapshot is rejected). */
function parsePayload(v: unknown): TargetSnapshotPayload | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  // v1 tokens (delimiter-joined row key) are rejected; they are also signed under the v1 purpose.
  if (o.v !== 2 || typeof o.email !== 'string' || typeof o.rowKey !== 'string') return null;
  if (typeof o.iat !== 'number' || typeof o.exp !== 'number' || !Number.isFinite(o.exp)) return null;
  if (o.basis !== null && (typeof o.basis !== 'string' || !BASES.has(o.basis))) return null;
  const total = o.total_spending;
  const window = o.total_spending_window;
  const scope = o.total_spending_scope;
  const allNull = total === null && window === null && scope === null;
  const allSet = typeof total === 'number' && Number.isFinite(total) && total > 0
    && typeof window === 'string' && !!window && window.length <= MAX_WINDOW_LEN
    && typeof scope === 'string' && !!scope && scope.length <= MAX_SPEND_SCOPE_LEN
    && o.basis === 'agency_category';
  if (!allNull && !allSet) return null;
  const incumbents = strictIncumbents(o.incumbents);
  if (!incumbents) return null;
  return {
    v: 2, email: o.email, rowKey: o.rowKey, basis: (o.basis as TotalSpendingBasis | null),
    total_spending: total as number | null, total_spending_window: window as string | null,
    total_spending_scope: scope as string | null, incumbents, iat: o.iat, exp: o.exp,
  };
}

export type SnapshotRejection = 'missing' | 'malformed' | 'bad_signature' | 'expired' | 'wrong_email' | 'wrong_row';

export function verifyTargetSnapshot(
  token: unknown,
  ctx: { email: string; rowKey: string; now?: number; purpose?: string },
): { ok: true; payload: TargetSnapshotPayload } | { ok: false; reason: SnapshotRejection } {
  const purpose = ctx.purpose ?? TARGET_SNAPSHOT_PURPOSE;
  if (typeof token !== 'string' || !token) return { ok: false, reason: 'missing' };
  if (token.length > MAX_TOKEN_LEN) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const [body, sig] = parts;
  const sigBuf = Buffer.from(sig);
  const signed = verifySecrets().some((secret) => {
    const expected = Buffer.from(mac(secret, body, purpose));
    return expected.length === sigBuf.length && timingSafeEqual(expected, sigBuf);
  });
  if (!signed) return { ok: false, reason: 'bad_signature' };
  let raw: unknown;
  try { raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'malformed' }; }
  const payload = parsePayload(raw);
  if (!payload) return { ok: false, reason: 'malformed' };
  if ((ctx.now ?? Date.now()) >= payload.exp) return { ok: false, reason: 'expired' };
  if (payload.email !== ctx.email.toLowerCase().trim()) return { ok: false, reason: 'wrong_email' };
  if (payload.rowKey !== ctx.rowKey) return { ok: false, reason: 'wrong_row' };
  return { ok: true, payload };
}

/**
 * What a save route persists for the four columns: the snapshot's values when it verifies, otherwise
 * all NULL. Never throws and never fails the save.
 */
export function spendFieldsFromSnapshot(
  token: unknown,
  ctx: { email: string; rowKey: string; logPrefix: string; now?: number; undoReceipt?: unknown },
): TargetSpendFields {
  let r = verifyTargetSnapshot(token, ctx);
  if (!r.ok && ctx.undoReceipt !== undefined && ctx.undoReceipt !== null) {
    const u = verifyTargetSnapshot(ctx.undoReceipt, { ...ctx, purpose: TARGET_UNDO_PURPOSE });
    if (u.ok) r = u;
    else if (u.reason !== 'missing') console.warn(`${ctx.logPrefix} target_undo rejected (${u.reason})`);
  }
  if (!r.ok) {
    if (r.reason !== 'missing') console.warn(`${ctx.logPrefix} target_snapshot rejected (${r.reason}); saving without spend/incumbents`);
    return { ...NULL_SPEND_FIELDS };
  }
  const p = r.payload;
  return {
    total_spending: p.total_spending,
    total_spending_window: p.total_spending_window,
    total_spending_scope: p.total_spending_scope,
    incumbents: p.incumbents.length ? p.incumbents : null,
  };
}
