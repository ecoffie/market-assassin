/**
 * One-shot operations Eric approves from Orbital.
 *
 * #2890 owns the Approve button and POST /api/admin/orbital/approve. This module does not
 * render that button and does not replace that route. After #2890 has accepted the owner
 * session, its handler calls runApprovedOperation(itemId, approver) for an operation item.
 *
 * The client may send only an operation id. The URL, method, and params live in ALLOWLIST.
 * CRON_SECRET is read from the environment here and is never returned, stored, or logged.
 *
 * One approval runs at most once. The claim is a conditional state change on orbital_status
 * (ready → running, or an insert of running). A row already running or done is not run again.
 */
import { randomUUID } from 'node:crypto';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { orbitalOwnerEmails, ownerMfaOk } from '@/lib/orbital/owner-auth';
import { stripEmails } from '@/lib/orbital/state';

export const SYNC_GOV_BUYER_ENTITIES_ID = 'sync-gov-buyer-entities';

const RESULT_LIMIT = 500;
const RESULT_SCAN = 8_000;
const SECRET_MIN = 8;

export interface FixedOperation {
  id: typeof SYNC_GOV_BUYER_ENTITIES_ID;
  method: 'GET';
  path: '/api/cron/sync-gov-buyer-data';
  /** Serialized query. Not taken from the client. */
  query: 'pull=entities';
  params: { readonly pull: 'entities' };
}

/** The only operation this runner will call. Params are fixed here. */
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

export interface OperationApprover {
  /** Supabase user id when the approve handler has one. */
  id?: string | null;
  /** Owner email. Required, and it must be in ORBITAL_OWNER_EMAILS. */
  email?: string | null;
  /** Must be aal2. The approve handler reads this from the access token. */
  aal?: string | null;
}

export interface OperationEvidence {
  item_id: string;
  orbital_key: string;
  operation_id: string;
  params: { pull: 'entities' };
  approver: string;
  approved_at: string;
  http_status: number | null;
  result: string;
}

export type OperationRejectionCode =
  | 'not-owner'
  | 'not-allowlisted'
  | 'rejected-client'
  | 'replay'
  | 'in-flight'
  | 'misconfigured';

export type ApprovedOperationResult =
  | { ok: true; evidence: OperationEvidence }
  | { ok: false; code: OperationRejectionCode; message: string };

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
  /**
   * Write `row` only when the stored row's state (and claim id, when given) still match.
   * One statement. A miss means someone else owns the row.
   */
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
  /** Test override. Production reads process.env.CRON_SECRET. #2890 must not pass this. */
  cronSecret?: string;
}

const CLIENT_KEYS = new Set(['operationId']);

export function operationItemKey(operationId: string): string {
  return `item:${operationId}`;
}

/** Current deployment, else the configured site URL, else this machine. Never a hard-coded production host. */
export function operationOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const vercel = env.VERCEL_URL?.trim();
  if (vercel) return `https://${vercel.replace(/^https?:\/\//, '').replace(/\/$/, '')}`;
  const site = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (site) return site.replace(/\/$/, '');
  return 'http://127.0.0.1:3000';
}

/** Remove the cron secret, bearer tokens, emails, and phone numbers, then keep the first 500 characters. */
export function redactOperationText(text: string, secret: string | undefined): string {
  let s = text.slice(0, RESULT_SCAN);
  if (secret && secret.length >= SECRET_MIN) {
    s = s.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) s = s.split(encoded).join('[redacted]');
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

function ownerGate(approver: OperationApprover | null | undefined): { ok: true; email: string } | { ok: false; message: string } {
  const email = approver?.email?.trim().toLowerCase() ?? '';
  if (!email || !orbitalOwnerEmails().has(email)) {
    return { ok: false, message: email ? 'This account is not in ORBITAL_OWNER_EMAILS.' : 'Sign in with the owner account. The admin password is not accepted here.' };
  }
  const mfa = ownerMfaOk(approver?.aal ?? null);
  if (!mfa.ok) return { ok: false, message: mfa.reason };
  return { ok: true, email };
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

function approverIdentity(approver: OperationApprover, email: string, secret: string): string {
  const id = approver.id?.trim() ?? '';
  const raw = id && !id.includes('@') && id.length <= 80 ? id : email;
  return raw.split(secret).join('[redacted]').slice(0, 200);
}

function writerActor(identity: string): string {
  if (!identity || identity.includes('@') || identity.length > 80) return 'owner';
  return identity;
}

function operationUrl(origin: string, op: FixedOperation): string {
  return `${origin.replace(/\/$/, '')}${op.path}?${op.query}`;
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

/** orbital_status via the service role. The claim filter is part of the update, not a prior read. */
export function supabaseOperationStore(client?: { from(table: string): StatusTable }): OperationStore {
  // supabase-js builders are thenable; the cast is the call shape this store uses.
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

async function claimRun(store: OperationStore, row: OrbitalItemRow, secret: string): Promise<{ ok: true } | { ok: false; code: 'replay' | 'in-flight'; message: string }> {
  const ready = await store.compareAndSet(row.key, { state: 'ready' }, row);
  if (ready === 'updated') return { ok: true };
  const inserted = await store.insert(row);
  if (inserted === 'inserted') return { ok: true };
  if (typeof inserted === 'object') {
    return { ok: false, code: 'in-flight', message: redactOperationText(`Could not claim the operation: ${inserted.error}`, secret) };
  }
  const cur = await store.read(row.key);
  if (cur?.state === 'running') return { ok: false, code: 'in-flight', message: 'This operation is already running.' };
  if (cur?.state === 'done') return { ok: false, code: 'replay', message: 'This operation already ran. A replayed approval is rejected.' };
  if (cur) return { ok: false, code: 'replay', message: redactOperationText(`This operation item is ${cur.state} and was not run.`, secret) };
  return { ok: false, code: 'in-flight', message: 'Could not claim the operation.' };
}

function evidenceFrom(row: OrbitalItemRow, httpStatus: number | null, result: string): OperationEvidence {
  const params = row.data.params as { pull: 'entities' };
  return {
    item_id: String(row.data.operation_id),
    orbital_key: row.key,
    operation_id: String(row.data.operation_id),
    params: { pull: params.pull },
    approver: String(row.data.approver),
    approved_at: String(row.data.approved_at),
    http_status: httpStatus,
    result,
  };
}

/**
 * Run the allowlisted operation for this Orbital item.
 *
 * `itemId` is the operation id (`sync-gov-buyer-entities`). `approver` is the session #2890
 * already checked. `clientBody`, when present, may be `{ operationId }` and nothing else.
 */
export async function runApprovedOperation(
  itemId: string,
  approver: OperationApprover | null | undefined,
  clientBody?: unknown,
  deps?: OperationDeps,
): Promise<ApprovedOperationResult> {
  const owner = ownerGate(approver);
  if (!owner.ok) return { ok: false, code: 'not-owner', message: owner.message };

  const client = clientRejection(itemId, clientBody);
  if (client) return { ok: false, code: client.code, message: client.message };

  const op = allowlisted(itemId);
  if (!op) return { ok: false, code: 'not-allowlisted', message: 'That operation id is not on the allowlist.' };

  const secret = deps?.cronSecret ?? process.env.CRON_SECRET ?? '';
  if (secret.length < SECRET_MIN) {
    return { ok: false, code: 'misconfigured', message: 'CRON_SECRET is not set, so the operation was not called.' };
  }

  const origin = deps?.origin ?? operationOrigin();
  const url = operationUrl(origin, op);
  if (url.includes(secret) || url.includes(encodeURIComponent(secret))) {
    return { ok: false, code: 'misconfigured', message: 'Refusing to call an operation URL that contains the cron secret.' };
  }

  const now = (deps?.now ?? (() => new Date().toISOString()))();
  const identity = approverIdentity(approver ?? {}, owner.email, secret);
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
      run_state: 'running',
    },
    updated_at: now,
    updated_by: writerActor(identity),
  };

  const store = deps?.store ?? supabaseOperationStore();
  let claim: Awaited<ReturnType<typeof claimRun>>;
  try {
    claim = await claimRun(store, row, secret);
  } catch (err) {
    return { ok: false, code: 'misconfigured', message: redactOperationText(err instanceof Error ? err.message : String(err), secret) };
  }
  if (!claim.ok) return claim;

  const fetchImpl = deps?.fetch ?? fetch;
  let httpStatus: number | null = null;
  let result: string;
  try {
    const response = await fetchImpl(url, {
      method: op.method,
      headers: { authorization: `Bearer ${secret}` },
      cache: 'no-store',
      redirect: 'manual',
    });
    httpStatus = response.status;
    result = redactOperationText(await response.text(), secret);
  } catch (err) {
    result = redactOperationText(err instanceof Error ? err.message : String(err), secret);
  }

  const finishedAt = (deps?.now ?? (() => new Date().toISOString()))();
  const done: OrbitalItemRow = {
    ...row,
    state: 'done',
    updated_at: finishedAt,
    data: { ...row.data, run_state: 'done', http_status: httpStatus, result },
  };
  if (JSON.stringify(done.data).includes(secret)) {
    done.data = { ...done.data, result: '[redacted]' };
  }

  try {
    const wrote = await store.compareAndSet(row.key, { state: 'running', claimId }, done);
    if (wrote !== 'updated') {
      return { ok: false, code: 'in-flight', message: 'The operation finished but the evidence row was no longer ours.' };
    }
  } catch (err) {
    return { ok: false, code: 'misconfigured', message: redactOperationText(err instanceof Error ? err.message : String(err), secret) };
  }

  return { ok: true, evidence: evidenceFrom(done, httpStatus, String(done.data.result)) };
}
