/**
 * One-shot operations Eric approves from Orbital.
 *
 * POST /api/admin/orbital/run-operation calls runApprovedOperation. #2890's approve route
 * stays a PR-commit approval and is not branched. The client may send only an operation id.
 * The URL, method, and params live in ALLOWLIST.
 *
 * The claim row is orbital_status key `op:<id>`. validateStatusWrite only emits `item:`,
 * `agent:`, and `batch`, so the status route cannot overwrite or delete this row.
 * CRON_SECRET is read here and is never returned, stored, or logged.
 *
 * TODO(#2890): Max will extract the owner-session checks into a shared helper. This module
 * and the run-operation route call orbitalOwnerEmails and ownerMfaOk directly until that lands.
 */
import { randomUUID } from 'node:crypto';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { githubAppConfigured, installationToken } from '@/lib/orbital/github-app';
import { orbitalOwnerEmails, ownerMfaOk } from '@/lib/orbital/owner-auth';
import { stripEmails } from '@/lib/orbital/state';

export const SYNC_GOV_BUYER_ENTITIES_ID = 'sync-gov-buyer-entities';
export const OPERATION_ABORT_MS = 280_000;
export const OPERATION_ISSUE = 2888;

const RESULT_LIMIT = 500;
const RESULT_SCAN = 8_000;
const SECRET_MIN = 8;

export interface FixedOperation {
  id: typeof SYNC_GOV_BUYER_ENTITIES_ID;
  method: 'GET';
  path: '/api/cron/sync-gov-buyer-data';
  query: 'pull=entities';
  params: { readonly pull: 'entities' };
}

export const SYNC_GOV_BUYER_ENTITIES: FixedOperation = {
  id: SYNC_GOV_BUYER_ENTITIES_ID,
  method: 'GET',
  path: '/api/cron/sync-gov-buyer-data',
  query: 'pull=entities',
  params: { pull: 'entities' },
};

const ALLOWLIST: Record<string, FixedOperation> = {
  [SYNC_GOV_BUYER_ENTITIES.id]: SYNC_GOV_BUYER_ENTITIES,
};

export type OperationOutcome = 'ok' | 'rejected-not-run' | 'failed' | 'unknown';

export interface OperationApprover {
  /** Supabase user id when the caller has one. An email is never stored. */
  id?: string | null;
  /** Used only to check ORBITAL_OWNER_EMAILS. Not written to the row or the evidence. */
  email?: string | null;
  /** Must be aal2. The route reads this from the access token after verifyUserSession. */
  aal?: string | null;
}

export interface OperationEvidence {
  item_id: string;
  orbital_key: string;
  operation_id: string;
  params: { pull: 'entities' };
  /** User id, or the literal `owner`. Never an email. */
  approver: string;
  approved_at: string;
  outcome: Exclude<OperationOutcome, 'rejected-not-run'>;
  http_status: number | null;
  result: string;
}

export type OperationRejectionCode =
  | 'not-owner'
  | 'not-allowlisted'
  | 'rejected-client'
  | 'replay'
  | 'in-flight'
  | 'misconfigured'
  | 'evidence-not-saved';

export type ApprovedOperationResult =
  | { ok: true; evidence: OperationEvidence }
  | { ok: false; code: 'evidence-not-saved'; message: string; evidence: OperationEvidence }
  | { ok: false; code: Exclude<OperationRejectionCode, 'evidence-not-saved'>; message: string; outcome: 'rejected-not-run' };

export interface OrbitalItemRow {
  key: string;
  kind: 'item';
  state: string;
  job: string | null;
  data: Record<string, unknown>;
  updated_at: string;
  updated_by: string | null;
}

export interface OperationStore {
  /** Write `row` only when state (and claim id, when given) still match. One statement. */
  compareAndSet(key: string, expect: { state: string; claimId?: string }, row: OrbitalItemRow): Promise<'updated' | 'miss'>;
  /** Insert. A primary-key collision is `conflict` and must not overwrite. */
  insert(row: OrbitalItemRow): Promise<'inserted' | 'conflict' | { error: string }>;
  read(key: string): Promise<OrbitalItemRow | null>;
}

export interface OperationDeps {
  store?: OperationStore;
  fetch?: typeof fetch;
  origin?: string;
  now?: () => string;
  /** Test override. Production reads process.env.CRON_SECRET. The route must not pass this. */
  cronSecret?: string;
  /** Test override. Production uses AbortSignal.timeout(OPERATION_ABORT_MS). */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

const CLIENT_KEYS = new Set(['operationId']);
const TERMINAL = new Set(['ok', 'failed', 'unknown', 'done']);

export function operationItemKey(operationId: string): string {
  return `op:${operationId}`;
}

/** Pinned site URL. The deployment hostname is not used: that host answers with a login wall. */
export function operationOrigin(env: NodeJS.ProcessEnv = process.env): { ok: true; origin: string } | { ok: false; message: string } {
  const raw = (env.NEXT_PUBLIC_SITE_URL || env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  const production = env.NODE_ENV === 'production';
  if (!raw) {
    if (production) return { ok: false, message: 'Refusing to call the operation without an https site URL.' };
    return { ok: true, origin: 'http://127.0.0.1:3000' };
  }
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { return { ok: false, message: 'The site URL is not a valid origin.' }; }
  const origin = url.origin;
  if (production) {
    if (url.protocol !== 'https:') return { ok: false, message: 'Refusing a non-https origin in production.' };
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1') {
      return { ok: false, message: 'Refusing a loopback origin in production.' };
    }
  }
  return { ok: true, origin };
}

export function redactOperationText(text: string, secret: string | undefined): string {
  let s = text.slice(0, RESULT_SCAN);
  if (secret && secret.length >= SECRET_MIN) {
    s = s.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) s = s.split(encoded).join('[redacted]');
    const jsonEsc = JSON.stringify(secret).slice(1, -1);
    if (jsonEsc !== secret) s = s.split(jsonEsc).join('[redacted]');
  }
  s = s.replace(/bearer\s+\S+/gi, 'Bearer [redacted]');
  s = s.replace(/\b(?:authorization|x-admin-password)\b\s*[:=]\s*\S+/gi, '[redacted]');
  s = stripEmails(s);
  s = s.replace(/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/g, '[phone removed]');
  return s.slice(0, RESULT_LIMIT);
}

function allowlisted(itemId: string): FixedOperation | null {
  if (!Object.prototype.hasOwnProperty.call(ALLOWLIST, itemId)) return null;
  return ALLOWLIST[itemId] ?? null;
}

function ownerGate(approver: OperationApprover | null | undefined): { ok: true } | { ok: false; message: string } {
  const email = approver?.email?.trim().toLowerCase() ?? '';
  if (!email || !orbitalOwnerEmails().has(email)) {
    return { ok: false, message: email ? 'This account is not in ORBITAL_OWNER_EMAILS.' : 'Sign in with the owner account. The admin password is not accepted here.' };
  }
  const mfa = ownerMfaOk(approver?.aal ?? null);
  if (!mfa.ok) return { ok: false, message: mfa.reason };
  return { ok: true };
}

function clientRejection(itemId: string, body: unknown): { code: 'rejected-client' | 'not-allowlisted'; message: string } | null {
  if (body == null) return null;
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { code: 'rejected-client', message: 'The client may send only an operation id.' };
  }
  const rec = body as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!CLIENT_KEYS.has(key)) {
      return { code: 'rejected-client', message: 'The client may send only an operation id. URL, method, and params are fixed on the server.' };
    }
  }
  if (!('operationId' in rec)) return null;
  if (typeof rec.operationId !== 'string') {
    return { code: 'rejected-client', message: 'The client may send only an operation id.' };
  }
  if (rec.operationId !== itemId) {
    return { code: 'rejected-client', message: 'The operation id does not match this Orbital item.' };
  }
  if (!allowlisted(rec.operationId)) {
    return { code: 'not-allowlisted', message: 'That operation id is not on the allowlist.' };
  }
  return null;
}

/** User id when it is not an email. Otherwise the literal `owner`. */
export function approverLabel(approver: OperationApprover | null | undefined, secret?: string): string {
  const id = approver?.id?.trim() ?? '';
  if (!id || id.includes('@') || id.length > 80) return 'owner';
  if (secret && secret.length >= SECRET_MIN && id.includes(secret)) return 'owner';
  return id;
}

function operationUrl(origin: string, op: FixedOperation): string {
  return `${origin.replace(/\/$/, '')}${op.path}?${op.query}`;
}

function rejected(code: Exclude<OperationRejectionCode, 'evidence-not-saved'>, message: string): ApprovedOperationResult {
  return { ok: false, code, message, outcome: 'rejected-not-run' };
}

export function memoryOperationStore(seed?: OrbitalItemRow[]): OperationStore {
  const rows = new Map<string, OrbitalItemRow>();
  for (const row of seed ?? []) rows.set(row.key, structuredClone(row));
  return {
    compareAndSet(key, expect, row) {
      const cur = rows.get(key);
      if (!cur || cur.state !== expect.state) return Promise.resolve('miss');
      if (expect.claimId && cur.data.claim_id !== expect.claimId) return Promise.resolve('miss');
      rows.set(key, structuredClone(row));
      return Promise.resolve('updated');
    },
    insert(row) {
      if (rows.has(row.key)) return Promise.resolve('conflict');
      rows.set(row.key, structuredClone(row));
      return Promise.resolve('inserted');
    },
    read(key) {
      const row = rows.get(key);
      return Promise.resolve(row ? structuredClone(row) : null);
    },
  };
}

interface StatusQuery {
  eq(column: string, value: string): StatusQuery;
  select(columns: string): Promise<{ data: Array<{ key: string }> | null; error: { message: string } | null }>;
}

interface StatusTable {
  update(row: OrbitalItemRow): StatusQuery;
  insert(row: OrbitalItemRow): Promise<{ error: { code?: string; message: string } | null }>;
  select(columns: string): {
    eq(column: string, value: string): {
      maybeSingle(): Promise<{ data: OrbitalItemRow | null; error: { message: string } | null }>;
    };
  };
}

export function supabaseOperationStore(client?: { from(table: string): StatusTable }): OperationStore {
  const db = client ?? (getWriteClient() as unknown as { from(table: string): StatusTable });
  const table = () => db.from('orbital_status');
  return {
    async compareAndSet(key, expect, row) {
      let query = table().update(row).eq('key', key).eq('state', expect.state);
      if (expect.claimId) query = query.eq('data->>claim_id', expect.claimId);
      const { data, error } = await query.select('key');
      if (error) throw new Error(error.message);
      return data && data.length === 1 ? 'updated' : 'miss';
    },
    async insert(row) {
      const { error } = await table().insert(row);
      if (!error) return 'inserted';
      if (error.code === '23505') return 'conflict';
      return { error: error.message };
    },
    async read(key) {
      const { data, error } = await table().select('key,kind,state,job,data,updated_at,updated_by').eq('key', key).maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    },
  };
}

/** Insert is the claim. There is no `ready` row to transition from. */
async function claimRun(store: OperationStore, row: OrbitalItemRow, secret: string): Promise<{ ok: true } | { ok: false; code: 'replay' | 'in-flight'; message: string }> {
  const inserted = await store.insert(row);
  if (inserted === 'inserted') return { ok: true };
  if (typeof inserted === 'object') {
    return { ok: false, code: 'in-flight', message: redactOperationText(`Could not claim the operation: ${inserted.error}`, secret) };
  }
  const cur = await store.read(row.key);
  if (cur?.state === 'running') return { ok: false, code: 'in-flight', message: 'This operation is already running.' };
  if (cur && TERMINAL.has(cur.state)) return { ok: false, code: 'replay', message: 'This operation already ran. A replayed approval is rejected.' };
  if (cur) return { ok: false, code: 'replay', message: redactOperationText(`This operation item is ${cur.state} and was not run.`, secret) };
  return { ok: false, code: 'in-flight', message: 'Could not claim the operation.' };
}

function evidenceFrom(row: OrbitalItemRow, httpStatus: number | null, result: string, outcome: OperationEvidence['outcome']): OperationEvidence {
  const params = row.data.params as { pull: 'entities' };
  return {
    item_id: String(row.data.operation_id),
    orbital_key: row.key,
    operation_id: String(row.data.operation_id),
    params: { pull: params.pull },
    approver: String(row.data.approver),
    approved_at: String(row.data.approved_at),
    outcome,
    http_status: httpStatus,
    result,
  };
}

async function readPrefix(response: Response, max = RESULT_SCAN): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (bytes < max) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const room = max - bytes;
      const slice = value.byteLength > room ? value.subarray(0, room) : value;
      parts.push(slice);
      bytes += slice.byteLength;
      if (value.byteLength > room) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function classify(status: number | null, threw: boolean): OperationEvidence['outcome'] {
  if (threw || status == null) return 'unknown';
  if (status >= 200 && status < 300) return 'ok';
  return 'failed';
}

function scrub(data: Record<string, unknown>, secret: string): Record<string, unknown> {
  if (!secret || secret.length < SECRET_MIN) return data;
  if (!JSON.stringify(data).includes(secret) && !JSON.stringify(data).includes(JSON.stringify(secret).slice(1, -1))) return data;
  return { ...data, result: '[redacted]' };
}

/**
 * Run the allowlisted operation.
 * `itemId` is the operation id. `clientBody`, when present, may be `{ operationId }` and nothing else.
 */
export async function runApprovedOperation(
  itemId: string,
  approver: OperationApprover | null | undefined,
  clientBody?: unknown,
  deps?: OperationDeps,
): Promise<ApprovedOperationResult> {
  const env = deps?.env ?? process.env;
  const owner = ownerGate(approver);
  if (!owner.ok) return rejected('not-owner', owner.message);

  const client = clientRejection(itemId, clientBody);
  if (client) return rejected(client.code, client.message);

  const op = allowlisted(itemId);
  if (!op) return rejected('not-allowlisted', 'That operation id is not on the allowlist.');

  const secret = deps?.cronSecret ?? env.CRON_SECRET ?? '';
  if (secret.length < SECRET_MIN) {
    return rejected('misconfigured', 'CRON_SECRET is not set, so the operation was not called.');
  }

  const origin = deps?.origin != null
    ? (env.NODE_ENV === 'production' ? operationOrigin({ ...env, NEXT_PUBLIC_SITE_URL: deps.origin, VERCEL_PROJECT_PRODUCTION_URL: '' }) : { ok: true as const, origin: deps.origin })
    : operationOrigin(env);
  if (!origin.ok) return rejected('misconfigured', origin.message);
  const url = operationUrl(origin.origin, op);
  if (url.includes(secret) || url.includes(encodeURIComponent(secret))) {
    return rejected('misconfigured', 'Refusing to call an operation URL that contains the cron secret.');
  }

  const now = (deps?.now ?? (() => new Date().toISOString()))();
  const identity = approverLabel(approver, secret);
  const claimId = randomUUID();
  const row: OrbitalItemRow = {
    key: operationItemKey(op.id),
    kind: 'item',
    state: 'running',
    job: op.id,
    data: {
      operation_id: op.id,
      params: { pull: op.params.pull },
      method: op.method,
      path: op.path,
      approver: identity,
      approved_at: now,
      claim_id: claimId,
      outcome: 'unknown',
    },
    updated_at: now,
    updated_by: identity,
  };

  const store = deps?.store ?? supabaseOperationStore();
  let claim: Awaited<ReturnType<typeof claimRun>>;
  try {
    claim = await claimRun(store, row, secret);
  } catch (err) {
    return rejected('misconfigured', redactOperationText(err instanceof Error ? err.message : String(err), secret));
  }
  if (!claim.ok) return rejected(claim.code, claim.message);

  const fetchImpl = deps?.fetch ?? fetch;
  const signal = deps?.signal ?? AbortSignal.timeout(OPERATION_ABORT_MS);
  let httpStatus: number | null = null;
  let threw = false;
  let raw = '';
  try {
    const response = await fetchImpl(url, {
      method: op.method,
      headers: { authorization: `Bearer ${secret}` },
      cache: 'no-store',
      redirect: 'manual',
      signal,
    });
    httpStatus = response.status;
    raw = await readPrefix(response);
  } catch (err) {
    threw = true;
    raw = err instanceof Error ? err.message : String(err);
  }
  const outcome = classify(httpStatus, threw);
  const result = redactOperationText(raw, secret);
  const finishedAt = (deps?.now ?? (() => new Date().toISOString()))();
  const done: OrbitalItemRow = {
    ...row,
    state: outcome,
    updated_at: finishedAt,
    data: scrub({ ...row.data, outcome, http_status: httpStatus, result }, secret),
  };
  const evidence = evidenceFrom(done, httpStatus, String(done.data.result), outcome);

  try {
    const wrote = await store.compareAndSet(row.key, { state: 'running', claimId }, done);
    if (wrote !== 'updated') {
      return { ok: false, code: 'evidence-not-saved', message: 'The operation finished but the evidence row was no longer ours.', evidence };
    }
  } catch (err) {
    return {
      ok: false,
      code: 'evidence-not-saved',
      message: redactOperationText(err instanceof Error ? err.message : String(err), secret),
      evidence,
    };
  }

  return { ok: true, evidence };
}

/** Best-effort comment on #2888. A failed post does not change the claim row. No email, no secret. */
export async function postOperationEvidence(
  evidence: OperationEvidence,
  deps?: { fetch?: typeof fetch; token?: string | null },
): Promise<{ posted: boolean }> {
  let token = deps?.token;
  if (token === undefined) {
    if (!githubAppConfigured()) return { posted: false };
    try { token = await installationToken(); } catch { return { posted: false }; }
  }
  if (!token) return { posted: false };
  const secret = process.env.CRON_SECRET;
  const body = redactOperationText([
    `Orbital operation ${evidence.operation_id}`,
    `params: pull=${evidence.params.pull}`,
    `approved_at: ${evidence.approved_at}`,
    `approver: ${evidence.approver}`,
    `outcome: ${evidence.outcome}`,
    `http_status: ${evidence.http_status ?? 'none'}`,
    `result: ${evidence.result}`,
  ].join('\n'), secret);
  const repo = process.env.ORBITAL_GITHUB_REPO || 'ecoffie/market-assassin';
  const fetchImpl = deps?.fetch ?? fetch;
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues/${OPERATION_ISSUE}/comments`, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'mindy-orbital-owner',
      },
      body: JSON.stringify({ body }),
    });
    return { posted: res.status === 201 };
  } catch {
    return { posted: false };
  }
}
