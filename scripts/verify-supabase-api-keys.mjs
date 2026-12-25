#!/usr/bin/env node
/**
 * Operator verification harness for Supabase's new API key format (`sb_publishable_...`, `sb_secret_...`).
 *
 * IMPORTANT: Preview and production share the SAME live Supabase project (krpyelfrbicmvsmwovti.supabase.co).
 * A preview secret key opens live customer records. Therefore:
 *   - Before ANY network request, this script refuses unless NEXT_PUBLIC_SUPABASE_URL is exactly
 *     https://krpyelfrbicmvsmwovti.supabase.co (tests may pass a stand-in URL only in JS code, never via key file or flag).
 *   - By default this script ONLY READS. Because required opt-in checks are skipped in read-only mode,
 *     the script ends with NOT READY and exits non-zero.
 *   - It reads keys from a git-ignored file (default: `.env.supabase-key-test.local` in this checkout,
 *     override with `--env-file`) so no key ever enters terminal history.
 *   - It never prints any key, session token, OTP, generated sign-in link, or signed file URL.
 *   - It never adds a database row and never downloads an existing customer file.
 *   - `sign-in link` runs ONLY when `TEST_LINK_EMAIL` is set in the key file AND that email already exists
 *     in `auth.users` (so it can never create an account on the live database).
 *   - Disposable user and disposable `_key-test/` storage checks run ONLY with `--full` (or `--test-create-user`
 *     / `--test-storage`). Each disposable identifier is printed BEFORE creation, cleaned up and confirmed gone
 *     on success, failure, or interrupt (SIGINT/SIGTERM). If cleanup cannot confirm deletion, the script prints
 *     `ACCOUNT LEFT BEHIND` or `FILE LEFT BEHIND` with exact Dashboard deletion steps, creates nothing more, and fails.
 *   - Every skipped check is printed as `NOT TESTED` and NEVER counts toward a pass.
 *   - Ends with one plain READY or NOT READY line; NOT READY always exits non-zero.
 *
 * Usage:
 *   # Read-only check (ends NOT READY because opt-in write/cleanup checks are not run):
 *   node scripts/verify-supabase-api-keys.mjs
 *
 *   # Full deciding run (all 10 required checks with plain supabase-js + withOpaqueKeyFetch):
 *   node scripts/verify-supabase-api-keys.mjs --full
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { isOpaqueSupabaseKey, withOpaqueKeyFetch } from '../src/lib/supabase/api-key-headers.mjs';

export const REQUIRED_SUPABASE_URL = 'https://krpyelfrbicmvsmwovti.supabase.co';
export const DEFAULT_ENV_FILE = '.env.supabase-key-test.local';
export const CHECKOUT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_ENV_PATH = path.join(CHECKOUT_ROOT, DEFAULT_ENV_FILE);

export const REQUIRED_PLAIN_CHECKS = [
  'table read',
  'rpc call',
  'list users',
  'sign-in link',
  'create and delete a user',
  'file list',
  'file upload',
  'file download',
  'file signed link',
  'file delete',
];

const PREVIEW_SIGNIN_REMINDER = 'sign-in on the preview still has to be tested by hand';

/** Parse a dotenv-style key file without mutating process.env or logging values. */
export function parseKeyFile(content) {
  const out = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val.trim();
  }
  return out;
}

/**
 * Validate exact target URL + key pair direction BEFORE any network request.
 * `allowedUrl` defaults to the live Mindy Supabase URL and can only be overridden in JS code (never via key file or CLI flag).
 */
export function validateKeyConfig(env, { allowLegacy = false, allowedUrl = REQUIRED_SUPABASE_URL } = {}) {
  const url = (env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const pubKey = (env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  const secretKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url) {
    return { ok: false, error: 'Missing NEXT_PUBLIC_SUPABASE_URL in key file.' };
  }
  if (url !== allowedUrl) {
    return {
      ok: false,
      error: `Refusing to send keys to "${url}": NEXT_PUBLIC_SUPABASE_URL must be exactly "${allowedUrl}".`,
    };
  }
  if (!pubKey || !secretKey) {
    return {
      ok: false,
      error: 'Missing NEXT_PUBLIC_SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY in key file.',
    };
  }
  if (!allowLegacy) {
    if (!isOpaqueSupabaseKey(pubKey) || !pubKey.startsWith('sb_publishable_')) {
      return {
        ok: false,
        error: 'NEXT_PUBLIC_SUPABASE_ANON_KEY must be a valid sb_publishable_... key (refusing legacy or swapped key).',
      };
    }
    if (!isOpaqueSupabaseKey(secretKey) || !secretKey.startsWith('sb_secret_')) {
      return {
        ok: false,
        error: 'SUPABASE_SERVICE_ROLE_KEY must be a valid sb_secret_... key (refusing legacy or swapped key).',
      };
    }
  }
  return { ok: true, url, pubKey, secretKey };
}

async function findExistingUserByEmail(admin, email) {
  const target = email.trim().toLowerCase();
  const perPage = 1000;
  const maxPages = 100;
  for (let page = 1; page <= maxPages; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`listUsers lookup failed: ${error.message}`);
    const users = data?.users ?? [];
    const hit = users.find((u) => (u.email || '').trim().toLowerCase() === target);
    if (hit) return hit;
    if (users.length < perPage) return null;
  }
  throw new Error('listUsers pagination limit reached before end of user list; cannot confirm absence');
}

async function findStorageFile(admin, bucket, dir, fileName) {
  const { data, error } = await admin.storage.from(bucket).list(dir, { search: fileName, limit: 100 });
  if (error) throw new Error(`storage list lookup failed: ${error.message}`);
  return (data || []).find((item) => item?.name === fileName) || null;
}

/**
 * Look up a disposable account by email, delete it if present (or by knownId), and confirm via lookup that it is gone.
 * If deletion cannot be confirmed, logs `ACCOUNT LEFT BEHIND` with Dashboard deletion instructions and sets `guard.abortCreates`.
 */
async function cleanupDisposableUser(entry, guard, log) {
  if (entry.cleaned) return entry.cleanupResult;
  if (entry.cleanupPromise) return entry.cleanupPromise;

  entry.cleanupPromise = (async () => {
    const { admin, email } = entry;
    let deleteErrMsg = null;
    let foundBefore = null;
    let lookupBeforeErr = null;

    try {
      foundBefore = await findExistingUserByEmail(admin, email);
    } catch (err) {
      lookupBeforeErr = err instanceof Error ? err.message : String(err);
    }

    const targetId = foundBefore?.id || entry.id || null;
    if (targetId) {
      try {
        const { error: delErr } = await admin.auth.admin.deleteUser(targetId);
        if (delErr) deleteErrMsg = delErr.message;
      } catch (err) {
        deleteErrMsg = err instanceof Error ? err.message : String(err);
      }
    }

    let stillPresent = null;
    let confirmErr = null;
    try {
      stillPresent = await findExistingUserByEmail(admin, email);
    } catch (err) {
      confirmErr = err instanceof Error ? err.message : String(err);
    }

    const confirmedGone = !confirmErr && !stillPresent;
    if (confirmedGone) {
      entry.cleaned = true;
      guard.activeUsers.delete(entry);
      const existed = Boolean(foundBefore || entry.id);
      const result = {
        confirmedGone: true,
        existed,
        deleteErrMsg,
      };
      entry.cleanupResult = result;
      return result;
    }

    const reasons = [];
    if (deleteErrMsg) reasons.push(`deleteUser failed: ${deleteErrMsg}`);
    if (lookupBeforeErr) reasons.push(`initial lookup failed: ${lookupBeforeErr}`);
    if (confirmErr) reasons.push(`confirmation lookup failed: ${confirmErr}`);
    if (stillPresent) reasons.push(`account still exists in auth.users (id: ${stillPresent.id})`);
    const reason = reasons.join('; ') || 'unable to confirm account deletion';

    guard.abortCreates = true;
    guard.leftBehindAccounts.push({ email, reason });
    log(`ACCOUNT LEFT BEHIND: ${email}`);
    log(`  Where to delete: Supabase Dashboard -> Authentication -> Users -> search "${email}" -> Delete user`);
    log(`  Reason: ${reason}`);

    entry.cleaned = true;
    guard.activeUsers.delete(entry);
    const result = { confirmedGone: false, existed: true, reason };
    entry.cleanupResult = result;
    return result;
  })();

  return entry.cleanupPromise;
}

/**
 * Look up a disposable `_key-test/` storage object, remove it if present, and confirm via list that it is gone.
 * If deletion cannot be confirmed, logs `FILE LEFT BEHIND` with Dashboard deletion instructions and sets `guard.abortCreates`.
 */
async function cleanupDisposableFile(entry, guard, log) {
  if (entry.cleaned) return entry.cleanupResult;
  if (entry.cleanupPromise) return entry.cleanupPromise;

  entry.cleanupPromise = (async () => {
    const { admin, bucket, dir, fileName, path: objectPath } = entry;
    let removeErrMsg = null;
    let foundBefore = null;
    let lookupBeforeErr = null;

    try {
      foundBefore = await findStorageFile(admin, bucket, dir, fileName);
    } catch (err) {
      lookupBeforeErr = err instanceof Error ? err.message : String(err);
    }

    if (foundBefore || entry.uploaded || lookupBeforeErr) {
      try {
        const { error: remErr } = await admin.storage.from(bucket).remove([objectPath]);
        if (remErr) removeErrMsg = remErr.message;
      } catch (err) {
        removeErrMsg = err instanceof Error ? err.message : String(err);
      }
    }

    let stillPresent = null;
    let confirmErr = null;
    try {
      stillPresent = await findStorageFile(admin, bucket, dir, fileName);
    } catch (err) {
      confirmErr = err instanceof Error ? err.message : String(err);
    }

    const confirmedGone = !confirmErr && !stillPresent;
    if (confirmedGone) {
      entry.cleaned = true;
      guard.activeFiles.delete(entry);
      const existed = Boolean(foundBefore || entry.uploaded);
      const result = { confirmedGone: true, existed, removeErrMsg };
      entry.cleanupResult = result;
      return result;
    }

    const reasons = [];
    if (removeErrMsg) reasons.push(`storage remove failed: ${removeErrMsg}`);
    if (lookupBeforeErr) reasons.push(`initial list lookup failed: ${lookupBeforeErr}`);
    if (confirmErr) reasons.push(`confirmation list lookup failed: ${confirmErr}`);
    if (stillPresent) reasons.push(`file still exists at ${bucket}/${objectPath}`);
    const reason = reasons.join('; ') || 'unable to confirm file deletion';

    guard.abortCreates = true;
    guard.leftBehindFiles.push({ path: `${bucket}/${objectPath}`, reason });
    log(`FILE LEFT BEHIND: ${bucket}/${objectPath}`);
    log(`  Where to delete: Supabase Dashboard -> Storage -> ${bucket} -> ${dir}/ -> delete "${fileName}"`);
    log(`  Reason: ${reason}`);

    entry.cleaned = true;
    guard.activeFiles.delete(entry);
    const result = { confirmedGone: false, existed: true, reason };
    entry.cleanupResult = result;
    return result;
  })();

  return entry.cleanupPromise;
}

export function createRunGuard() {
  return {
    abortCreates: false,
    interrupted: false,
    interruptSignal: null,
    activeUsers: new Set(),
    activeFiles: new Set(),
    leftBehindAccounts: [],
    leftBehindFiles: [],
  };
}

export async function cleanupAllTrackedResources(guard, log) {
  for (const entry of [...guard.activeUsers]) {
    const res = await cleanupDisposableUser(entry, guard, log);
    if (res.confirmedGone) {
      log(
        res.existed
          ? `Cleanup confirmed: deleted disposable account ${entry.email} and verified it is gone.`
          : `Cleanup confirmed: disposable account ${entry.email} does not exist.`
      );
    }
  }
  for (const entry of [...guard.activeFiles]) {
    const res = await cleanupDisposableFile(entry, guard, log);
    if (res.confirmedGone) {
      log(
        res.existed
          ? `Cleanup confirmed: deleted disposable file ${entry.bucket}/${entry.path} and verified it is gone.`
          : `Cleanup confirmed: disposable file ${entry.bucket}/${entry.path} does not exist.`
      );
    }
  }
}

/**
 * Evaluate the final READY / NOT READY verdict and single-line summary.
 */
export function evaluateVerdict({ plain, wrapped = null, guard }) {
  const missingOrFailed = [];

  if (guard?.interrupted) {
    missingOrFailed.push(`stopped halfway (${guard.interruptSignal || 'interrupted'})`);
  }

  const plainMap = new Map((plain?.results || []).map((r) => [r.name, r]));
  for (const required of REQUIRED_PLAIN_CHECKS) {
    const res = plainMap.get(required);
    if (!res || res.status === 'not_tested') {
      missingOrFailed.push(`${required} (not tested)`);
    } else if (res.status !== 'pass') {
      missingOrFailed.push(`${required} (failed)`);
    }
  }

  for (const r of plain?.results || []) {
    if (!REQUIRED_PLAIN_CHECKS.includes(r.name) && r.status === 'fail') {
      missingOrFailed.push(`${r.name} (failed)`);
    }
  }

  if (wrapped) {
    for (const r of wrapped.results || []) {
      if (r.status === 'fail') {
        missingOrFailed.push(`wrapped ${r.name} (failed)`);
      }
    }
  }

  for (const acc of guard?.leftBehindAccounts || []) {
    missingOrFailed.push(`ACCOUNT LEFT BEHIND (${acc.email})`);
  }
  for (const f of guard?.leftBehindFiles || []) {
    missingOrFailed.push(`FILE LEFT BEHIND (${f.path})`);
  }

  const ready = missingOrFailed.length === 0;
  const line = ready
    ? `READY to turn the old keys off — ${PREVIEW_SIGNIN_REMINDER}.`
    : `NOT READY to turn the old keys off — missing or failed: ${missingOrFailed.join(', ')}. ${PREVIEW_SIGNIN_REMINDER[0].toUpperCase()}${PREVIEW_SIGNIN_REMINDER.slice(1)}.`;
  return { ready, missingOrFailed, line };
}

/**
 * Run one verification suite (either plain `supabase-js` or `withOpaqueKeyFetch`).
 * Refuses before creating any client if `url !== allowedUrl`.
 */
export async function runVerificationSuite({
  mode,
  useWrapper,
  url,
  pubKey,
  secretKey,
  allowedUrl = REQUIRED_SUPABASE_URL,
  env = {},
  options = {},
  guard = createRunGuard(),
  results = [],
  createClientFn = createClient,
  log = (line) => console.log(line),
}) {
  if (url !== allowedUrl) {
    throw new Error(`Refusing to send keys to "${url}": URL must be exactly "${allowedUrl}".`);
  }

  const readTable = options.readTable || 'data_sources';
  const rpcName = options.rpcName || 'get_rag_chunks';
  const rpcArgs = options.rpcArgs !== undefined
    ? options.rpcArgs
    : rpcName === 'get_rag_chunks'
      ? { q: 'test', doc_types_filter: null, limit_n: 1 }
      : {};
  const bucket = options.bucket || 'vault-assets';
  const linkEmail = (env.TEST_LINK_EMAIL || '').trim();
  const testCreateUser = Boolean(options.testCreateUser);
  const testStorage = Boolean(options.testStorage);
  const afterCreateUser = options.afterCreateUser; // test hook
  const afterUploadFile = options.afterUploadFile; // test hook

  log(`\n=== ${mode} ===`);
  const adminOpts = {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(useWrapper ? { global: { fetch: withOpaqueKeyFetch(secretKey) } } : {}),
  };
  const pubOpts = {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(useWrapper ? { global: { fetch: withOpaqueKeyFetch(pubKey) } } : {}),
  };
  const admin = createClientFn(url, secretKey, adminOpts);
  const pub = createClientFn(url, pubKey, pubOpts);

  const record = (name, status, detail = '') => {
    results.push({ name, status, detail });
    const tag = status === 'pass' ? 'PASS      ' : status === 'fail' ? 'FAIL      ' : 'NOT TESTED';
    log(`${tag}  ${name}${detail ? ` (${detail})` : ''}`);
  };
  const runCheck = async (name, fn) => {
    if (guard.interrupted) {
      record(name, 'not_tested', 'stopped halfway');
      return false;
    }
    try {
      const detail = await fn();
      record(name, 'pass', detail || '');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record(name, 'fail', msg);
      return false;
    }
  };

  // 1. table read (read-only)
  await runCheck('table read', async () => {
    const { data, error } = await admin.from(readTable).select('*').limit(1);
    if (error) throw new Error(error.message);
    return `${readTable}: ${(data || []).length} row(s)`;
  });

  // 2. rpc call (read-only)
  await runCheck('rpc call', async () => {
    const { error } = await admin.rpc(rpcName, rpcArgs);
    if (error) throw new Error(error.message);
    return rpcName;
  });

  // 3. list users (read-only)
  await runCheck('list users', async () => {
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (error) throw new Error(error.message);
    return `${data?.users?.length ?? 0} user(s)`;
  });

  // 4. sign-in link (existing support test account only; never creates a user or prints the link)
  if (guard.interrupted) {
    record('sign-in link', 'not_tested', 'stopped halfway');
  } else if (linkEmail) {
    await runCheck('sign-in link', async () => {
      const existing = await findExistingUserByEmail(admin, linkEmail);
      if (!existing) {
        throw new Error('TEST_LINK_EMAIL does not match an existing auth user; refusing to create a new account');
      }
      const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: linkEmail });
      if (error) throw new Error(error.message);
      if (!data?.properties?.action_link) throw new Error('missing action_link');
      return 'link generated for existing test account (redacted)';
    });
  } else {
    record('sign-in link', 'not_tested', 'set TEST_LINK_EMAIL to the existing support test account in key file');
  }

  // 5. create and delete a user (explicit opt-in only)
  if (guard.interrupted) {
    record('create and delete a user', 'not_tested', 'stopped halfway');
  } else if (!testCreateUser) {
    record('create and delete a user', 'not_tested', 'read-only default; pass --full (or --test-create-user) to opt in');
  } else if (guard.abortCreates) {
    record('create and delete a user', 'not_tested', 'aborted because a previous cleanup left a resource behind');
  } else {
    await runCheck('create and delete a user', async () => {
      const disposableEmail = `sb-key-probe-${randomBytes(8).toString('hex')}@getmindy.invalid`;
      const disposablePassword = `P!${randomBytes(18).toString('base64url')}9a`;
      const entry = { admin, email: disposableEmail, id: null, cleaned: false, cleanupPromise: null, cleanupResult: null };

      log(`Creating disposable test account: ${disposableEmail}`);
      guard.activeUsers.add(entry);

      let bodyErr = null;
      try {
        const { data, error } = await admin.auth.admin.createUser({
          email: disposableEmail,
          password: disposablePassword,
          email_confirm: true,
        });
        if (error) throw new Error(`createUser: ${error.message}`);
        const createdId = data?.user?.id;
        if (!createdId) throw new Error('createUser returned no user id');
        entry.id = createdId;
        if (afterCreateUser) await afterCreateUser(createdId, disposableEmail);
      } catch (err) {
        bodyErr = err instanceof Error ? err : new Error(String(err));
      } finally {
        await cleanupDisposableUser(entry, guard, log);
      }

      const cleanup = entry.cleanupResult;
      if (!cleanup?.confirmedGone) {
        const prefix = bodyErr ? `${bodyErr.message}; ` : '';
        throw new Error(`${prefix}ACCOUNT LEFT BEHIND: ${disposableEmail} (${cleanup?.reason || 'cleanup unconfirmed'})`);
      }
      if (bodyErr) {
        const note = cleanup.existed
          ? `disposable account ${disposableEmail} was found, deleted, and confirmed gone`
          : `confirmed ${disposableEmail} was not left behind`;
        throw new Error(`${bodyErr.message} (${note})`);
      }
      return `${disposableEmail} created, deleted, and confirmed gone`;
    });
  }

  // 6. file list (read-only)
  await runCheck('file list', async () => {
    const { data, error } = await admin.storage.from(bucket).list('', { limit: 1 });
    if (error) throw new Error(error.message);
    return `${bucket}: ${(data || []).length} item(s)`;
  });

  // 7-10. Disposable `_key-test/` file upload, download, signed link, and delete (no database row)
  if (guard.interrupted) {
    record('file upload', 'not_tested', 'stopped halfway');
    record('file download', 'not_tested', 'stopped halfway');
    record('file signed link', 'not_tested', 'stopped halfway');
    record('file delete', 'not_tested', 'stopped halfway');
  } else if (!testStorage) {
    const msg = 'read-only default; pass --full (or --test-storage) to opt in';
    record('file upload', 'not_tested', msg);
    record('file download', 'not_tested', msg);
    record('file signed link', 'not_tested', msg);
    record('file delete', 'not_tested', msg);
  } else if (guard.abortCreates) {
    const msg = 'aborted because a previous cleanup left a resource behind';
    record('file upload', 'not_tested', msg);
    record('file download', 'not_tested', msg);
    record('file signed link', 'not_tested', msg);
    record('file delete', 'not_tested', msg);
  } else {
    const fileName = `probe-${randomBytes(8).toString('hex')}.txt`;
    const disposablePath = `_key-test/${fileName}`;
    const payloadText = `supabase-api-key-probe ${fileName}\n`;
    const payloadBytes = new TextEncoder().encode(payloadText);
    const entry = {
      admin,
      bucket,
      dir: '_key-test',
      fileName,
      path: disposablePath,
      uploaded: false,
      cleaned: false,
      cleanupPromise: null,
      cleanupResult: null,
    };

    log(`Uploading disposable test file: ${bucket}/${disposablePath} (storage only; no database row)`);
    guard.activeFiles.add(entry);

    let uploadSucceeded = false;
    try {
      uploadSucceeded = await runCheck('file upload', async () => {
        const { error } = await admin.storage.from(bucket).upload(disposablePath, payloadBytes, {
          contentType: 'text/plain',
          upsert: false,
        });
        if (error) throw new Error(error.message);
        entry.uploaded = true;
        return `${bucket}/${disposablePath} (${payloadBytes.byteLength} bytes)`;
      });

      if (uploadSucceeded && !guard.interrupted) {
        let hookErr = null;
        if (afterUploadFile) {
          try {
            await afterUploadFile(disposablePath, bucket);
          } catch (err) {
            hookErr = err instanceof Error ? err.message : String(err);
          }
        }

        if (hookErr) {
          record('file download', 'fail', hookErr);
          record('file signed link', 'not_tested', 'skipped after file hook failure');
        } else {
          await runCheck('file download', async () => {
            const { data, error } = await admin.storage.from(bucket).download(disposablePath);
            if (error) throw new Error(error.message);
            if (!data) throw new Error('download returned empty body');
            const downloadedText = typeof data.text === 'function' ? await data.text() : String(data);
            if (downloadedText !== payloadText) {
              throw new Error(`downloaded content mismatch (${downloadedText.length} chars)`);
            }
            return `${payloadBytes.byteLength} bytes verified`;
          });

          await runCheck('file signed link', async () => {
            const { data, error } = await admin.storage.from(bucket).createSignedUrl(disposablePath, 60);
            if (error) throw new Error(error.message);
            if (!data?.signedUrl) throw new Error('missing signedUrl');
            return 'signed URL created (redacted)';
          });
        }
      } else {
        const reason = guard.interrupted ? 'stopped halfway' : 'skipped because file upload failed';
        record('file download', 'not_tested', reason);
        record('file signed link', 'not_tested', reason);
      }
    } finally {
      const cleanup = await cleanupDisposableFile(entry, guard, log);
      if (uploadSucceeded) {
        if (cleanup.confirmedGone) {
          record('file delete', 'pass', `${bucket}/${disposablePath} deleted and confirmed gone`);
        } else {
          record('file delete', 'fail', `FILE LEFT BEHIND: ${bucket}/${disposablePath} (${cleanup.reason})`);
        }
      } else if (!cleanup.confirmedGone) {
        record('file delete', 'fail', `FILE LEFT BEHIND: ${bucket}/${disposablePath} (${cleanup.reason})`);
      } else if (cleanup.existed) {
        record('file delete', 'pass', `${bucket}/${disposablePath} found after upload error, deleted, and confirmed gone`);
      } else {
        record('file delete', 'not_tested', 'confirmed file was not left behind after upload error');
      }
    }
  }

  // 11. Realtime channel subscribe (read-only)
  if (guard.interrupted) {
    record('realtime channel subscribe', 'not_tested', 'stopped halfway');
  } else if (options.skipRealtime) {
    record('realtime channel subscribe', 'not_tested', 'skipped by --skip-realtime');
  } else {
    await runCheck('realtime channel subscribe', async () => {
      const status = await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          pub.removeChannel(ch).catch(() => {}).finally(() => reject(new Error('timeout after 8s')));
        }, 8000);
        const ch = pub.channel('api_key_verify_probe');
        ch.subscribe((s) => {
          if (settled) return;
          if (s === 'SUBSCRIBED') {
            settled = true;
            clearTimeout(timer);
            pub.removeChannel(ch).catch(() => {}).finally(() => resolve(s));
          } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') {
            settled = true;
            clearTimeout(timer);
            pub.removeChannel(ch).catch(() => {}).finally(() => reject(new Error(s)));
          }
        });
      });
      return String(status);
    });
  }

  const passed = results.filter((r) => r.status === 'pass').length;
  const failed = results.filter((r) => r.status === 'fail').length;
  const notTested = results.filter((r) => r.status === 'not_tested').length;
  log(`Summary (${mode}): ${passed} passed, ${failed} failed, ${notTested} not tested`);
  return { results, passed, failed, notTested };
}

/**
 * CLI entrypoint. `allowedUrl` can only be overridden from JS test code, never via CLI flags or the key file.
 */
export async function runCli(
  argv = process.argv.slice(2),
  {
    allowedUrl = REQUIRED_SUPABASE_URL,
    createClientFn = createClient,
    log = (line) => console.log(line),
    errorLog = (line) => console.error(line),
    exitFn = (code) => process.exit(code),
    registerSignals = true,
  } = {}
) {
  const argVal = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };

  const envFile = argVal('--env-file') || DEFAULT_ENV_PATH;
  if (!existsSync(envFile)) {
    errorLog(`Key file not found: ${envFile}`);
    errorLog('Create that git-ignored file (chmod 600) with:');
    errorLog(`  NEXT_PUBLIC_SUPABASE_URL=${REQUIRED_SUPABASE_URL}`);
    errorLog('  NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_...');
    errorLog('  SUPABASE_SERVICE_ROLE_KEY=sb_secret_...');
    errorLog('  TEST_LINK_EMAIL=<existing-support-test-account-email>');
    return 2;
  }

  const fileEnv = parseKeyFile(readFileSync(envFile, 'utf8'));
  const allowLegacy = argv.includes('--allow-legacy');
  const validated = validateKeyConfig(fileEnv, { allowLegacy, allowedUrl });
  if (!validated.ok) {
    errorLog(validated.error);
    log(`NOT READY to turn the old keys off — ${validated.error} ${PREVIEW_SIGNIN_REMINDER[0].toUpperCase()}${PREVIEW_SIGNIN_REMINDER.slice(1)}.`);
    return 2;
  }

  const rpcArgsRaw = argVal('--rpc-args');
  let rpcArgs;
  if (rpcArgsRaw !== null) {
    try {
      rpcArgs = JSON.parse(rpcArgsRaw);
    } catch {
      errorLog('Invalid JSON passed to --rpc-args');
      return 2;
    }
  }

  const full = argv.includes('--full');
  const options = {
    readTable: argVal('--read-table') || 'data_sources',
    rpcName: argVal('--rpc') || 'get_rag_chunks',
    rpcArgs,
    bucket: argVal('--bucket') || 'vault-assets',
    testCreateUser: full || argv.includes('--test-create-user'),
    testStorage: full || argv.includes('--test-storage'),
    skipRealtime: argv.includes('--skip-realtime'),
  };

  const guard = createRunGuard();
  let signalHandling = false;
  const plainResults = [];
  const wrappedResults = [];
  let plain = { results: plainResults };
  let wrapped = null;

  const handleInterrupt = (sig) => {
    if (signalHandling) return;
    signalHandling = true;
    guard.interrupted = true;
    guard.interruptSignal = sig;
    guard.abortCreates = true;
    log(`\nInterrupted (${sig}) — cleaning up any disposable test resources before exiting...`);
    cleanupAllTrackedResources(guard, log)
      .catch((err) => {
        errorLog(`Cleanup error during ${sig}: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        const verdict = evaluateVerdict({
          plain,
          wrapped: wrappedResults.length ? { results: wrappedResults } : wrapped,
          guard,
        });
        log('');
        log(verdict.line);
        exitFn(130);
      });
  };

  if (registerSignals) {
    process.on('SIGINT', handleInterrupt);
    process.on('SIGTERM', handleInterrupt);
  }

  try {
    plain = await runVerificationSuite({
      mode: 'plain supabase-js (unwrapped)',
      useWrapper: false,
      url: validated.url,
      pubKey: validated.pubKey,
      secretKey: validated.secretKey,
      allowedUrl,
      env: fileEnv,
      options,
      guard,
      results: plainResults,
      createClientFn,
      log,
    });

    if (guard.abortCreates || guard.interrupted) {
      log('\nSkipping remaining suite because a test resource could not be confirmed deleted or the run was stopped.');
    } else {
      wrapped = await runVerificationSuite({
        mode: 'withOpaqueKeyFetch (wrapped)',
        useWrapper: true,
        url: validated.url,
        pubKey: validated.pubKey,
        secretKey: validated.secretKey,
        allowedUrl,
        env: fileEnv,
        options,
        guard,
        results: wrappedResults,
        createClientFn,
        log,
      });
    }
  } finally {
    await cleanupAllTrackedResources(guard, log);
    if (registerSignals) {
      process.off('SIGINT', handleInterrupt);
      process.off('SIGTERM', handleInterrupt);
    }
  }

  const verdict = evaluateVerdict({ plain, wrapped, guard });
  log('');
  log(verdict.line);
  return verdict.ready ? 0 : 1;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();

if (isMain) {
  runCli()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
