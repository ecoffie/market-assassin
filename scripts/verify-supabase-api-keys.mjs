#!/usr/bin/env node
/**
 * Operator verification harness for Supabase's new API key format (`sb_publishable_...`, `sb_secret_...`).
 *
 * IMPORTANT: Preview and production share the SAME live Supabase project (krpyelfrbicmvsmwovti.supabase.co).
 * A preview secret key opens live customer records. Therefore:
 *   - By default this script ONLY READS.
 *   - It reads keys from a git-ignored file (default: `.env.supabase-key-test.local`, override with `--env-file`)
 *     so no key ever enters terminal history.
 *   - It never prints any key, session token, OTP, or generated sign-in link.
 *   - `auth.admin.generateLink` runs ONLY when `TEST_LINK_EMAIL` is set in the key file AND that email already
 *     exists in `auth.users` (so it can never create an account on the live database).
 *   - `auth.admin.createUser` runs ONLY with explicit `--test-create-user`, uses a disposable `.invalid` address,
 *     and always deletes the created user in `finally`, even if a later step throws.
 *   - Every skipped check is printed as `NOT TESTED` and NEVER counts toward a pass.
 *
 * Tests BOTH plain `@supabase/supabase-js` (first — the deciding test for all unwrapped createClient() sites)
 * and `withOpaqueKeyFetch`.
 *
 * Usage:
 *   # 1. Create git-ignored .env.supabase-key-test.local (chmod 600) with:
 *   #      NEXT_PUBLIC_SUPABASE_URL=https://krpyelfrbicmvsmwovti.supabase.co
 *   #      NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_...
 *   #      SUPABASE_SERVICE_ROLE_KEY=sb_secret_...
 *   #    Optional (same file):
 *   #      TEST_LINK_EMAIL=<existing-support-test-account-email>
 *   #      TEST_STORAGE_PATH=<existing-object-path-in-bucket>
 *   #      TEST_SIGNIN_EMAIL=<existing-support-test-account-email>
 *   #      TEST_SIGNIN_PASSWORD=<password-for-support-test-account>
 *   # 2. Read-only run:
 *   #      node scripts/verify-supabase-api-keys.mjs
 *   # 3. Full deciding run (includes disposable createUser + guaranteed deleteUser cleanup):
 *   #      node scripts/verify-supabase-api-keys.mjs --test-create-user
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { isOpaqueSupabaseKey, withOpaqueKeyFetch } from '../src/lib/supabase/api-key-headers.mjs';

export const DEFAULT_ENV_FILE = '.env.supabase-key-test.local';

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

/** Validate required URL + key pair direction (prevents swapped or legacy keys by default). */
export function validateKeyConfig(env, { allowLegacy = false } = {}) {
  const url = (env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const pubKey = (env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  const secretKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !pubKey || !secretKey) {
    return {
      ok: false,
      error: 'Missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY in key file.',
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
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`listUsers lookup failed: ${error.message}`);
    const users = data?.users ?? [];
    const hit = users.find((u) => (u.email || '').trim().toLowerCase() === target);
    if (hit) return hit;
    if (users.length < perPage) return null;
  }
  return null;
}

/**
 * Run one suite (either plain `supabase-js` or `withOpaqueKeyFetch`).
 * Returns structured per-check results where every check is `'pass' | 'fail' | 'not_tested'`.
 */
export async function runVerificationSuite({
  mode,
  useWrapper,
  url,
  pubKey,
  secretKey,
  env = {},
  options = {},
  createClientFn = createClient,
  log = (line) => console.log(line),
}) {
  const readTable = options.readTable || 'data_sources';
  const rpcName = options.rpcName || 'get_rag_chunks';
  const rpcArgs = options.rpcArgs !== undefined
    ? options.rpcArgs
    : rpcName === 'get_rag_chunks'
      ? { q: 'test', doc_types_filter: null, limit_n: 1 }
      : {};
  const bucket = options.bucket || 'vault-assets';
  const storagePath = (options.storagePath || env.TEST_STORAGE_PATH || '').trim();
  const linkEmail = (env.TEST_LINK_EMAIL || '').trim();
  const signInEmail = (env.TEST_SIGNIN_EMAIL || '').trim();
  const signInPassword = env.TEST_SIGNIN_PASSWORD || '';
  const testCreateUser = Boolean(options.testCreateUser);
  const afterCreateUser = options.afterCreateUser; // test hook to verify cleanup even when a later step fails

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

  const results = [];
  const record = (name, status, detail = '') => {
    results.push({ name, status, detail });
    const tag = status === 'pass' ? 'PASS      ' : status === 'fail' ? 'FAIL      ' : 'NOT TESTED';
    log(`${tag}  ${name}${detail ? ` (${detail})` : ''}`);
  };
  const runCheck = async (name, fn) => {
    try {
      const detail = await fn();
      record(name, 'pass', detail || '');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record(name, 'fail', msg);
    }
  };

  // 1. Table read (read-only)
  await runCheck('table read', async () => {
    const { data, error } = await admin.from(readTable).select('*').limit(1);
    if (error) throw new Error(error.message);
    return `${readTable}: ${(data || []).length} row(s)`;
  });

  // 2. Table write + cleanup (explicit opt-in only)
  if (options.writeTable && options.writeJson && options.deleteCol && options.deleteVal) {
    await runCheck('table write + cleanup', async () => {
      const payload = JSON.parse(options.writeJson);
      const { error: insErr } = await admin.from(options.writeTable).insert(payload);
      if (insErr) throw new Error(`insert: ${insErr.message}`);
      try {
        if (options.afterWrite) await options.afterWrite();
      } finally {
        const { error: delErr } = await admin
          .from(options.writeTable)
          .delete()
          .eq(options.deleteCol, options.deleteVal);
        if (delErr) throw new Error(`cleanup delete failed: ${delErr.message}`);
      }
      return `${options.writeTable} insert+delete`;
    });
  } else {
    record('table write + cleanup', 'not_tested', 'read-only default; pass --write-table/--write-json/--delete-col/--delete-val');
  }

  // 3. RPC call (read-only)
  await runCheck('rpc call', async () => {
    const { error } = await admin.rpc(rpcName, rpcArgs);
    if (error) throw new Error(error.message);
    return rpcName;
  });

  // 4. auth.admin.listUsers (read-only)
  await runCheck('auth.admin.listUsers', async () => {
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (error) throw new Error(error.message);
    return `${data?.users?.length ?? 0} user(s)`;
  });

  // 5. auth.admin.generateLink (explicit existing support test account only; never creates a user or prints link)
  if (linkEmail) {
    await runCheck('auth.admin.generateLink', async () => {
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
    record('auth.admin.generateLink', 'not_tested', 'set TEST_LINK_EMAIL to the existing support test account in key file');
  }

  // 6. auth.admin.createUser + guaranteed deleteUser cleanup (explicit opt-in only)
  if (testCreateUser) {
    await runCheck('auth.admin.createUser + deleteUser cleanup', async () => {
      const disposableEmail = `sb-key-probe-${randomBytes(8).toString('hex')}@getmindy.invalid`;
      const disposablePassword = `P!${randomBytes(18).toString('base64url')}9a`;
      const { data, error } = await admin.auth.admin.createUser({
        email: disposableEmail,
        password: disposablePassword,
        email_confirm: true,
      });
      if (error) throw new Error(`createUser: ${error.message}`);
      const createdId = data?.user?.id;
      if (!createdId) throw new Error('createUser returned no user id');

      let bodyErr = null;
      let cleanupErr = null;
      try {
        if (afterCreateUser) await afterCreateUser(createdId);
      } catch (e) {
        bodyErr = e instanceof Error ? e : new Error(String(e));
      } finally {
        const { error: delErr } = await admin.auth.admin.deleteUser(createdId);
        if (delErr) {
          cleanupErr = new Error(`cleanup deleteUser(${createdId}) failed: ${delErr.message}`);
        }
      }
      if (bodyErr && cleanupErr) throw new Error(`${bodyErr.message}; ${cleanupErr.message}`);
      if (cleanupErr) throw cleanupErr;
      if (bodyErr) throw bodyErr;
      return 'disposable user created and deleted';
    });
  } else {
    record('auth.admin.createUser + deleteUser cleanup', 'not_tested', 'read-only default; pass --test-create-user to opt in');
  }

  // 7. Password sign-in (explicit test credentials in key file only)
  if (signInEmail && signInPassword) {
    await runCheck('password sign-in', async () => {
      const { data, error } = await pub.auth.signInWithPassword({ email: signInEmail, password: signInPassword });
      if (error) throw new Error(error.message);
      if (!data?.session?.access_token) throw new Error('missing access_token');
      return 'session issued (redacted)';
    });
  } else {
    record('password sign-in', 'not_tested', 'set TEST_SIGNIN_EMAIL and TEST_SIGNIN_PASSWORD in key file');
  }

  // 8. Storage list (read-only)
  await runCheck('storage list', async () => {
    const { data, error } = await admin.storage.from(bucket).list('', { limit: 1 });
    if (error) throw new Error(error.message);
    return `${bucket}: ${(data || []).length} item(s)`;
  });

  // 9 & 10. Storage download + signed URL (read-only when object path is provided)
  if (storagePath) {
    await runCheck('storage download', async () => {
      const { data, error } = await admin.storage.from(bucket).download(storagePath);
      if (error) throw new Error(error.message);
      return `${data?.size ?? 0} bytes`;
    });

    await runCheck('storage signed URL', async () => {
      const { data, error } = await admin.storage.from(bucket).createSignedUrl(storagePath, 60);
      if (error) throw new Error(error.message);
      if (!data?.signedUrl) throw new Error('missing signedUrl');
      return 'signed URL created (redacted)';
    });
  } else {
    record('storage download', 'not_tested', 'set TEST_STORAGE_PATH in key file or pass --storage-path <path>');
    record('storage signed URL', 'not_tested', 'set TEST_STORAGE_PATH in key file or pass --storage-path <path>');
  }

  // 11. Realtime channel subscribe (read-only)
  if (options.skipRealtime) {
    record('realtime channel subscribe', 'not_tested', 'skipped by --skip-realtime');
  } else {
    await runCheck('realtime channel subscribe', async () => {
      const status = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout after 8s')), 8000);
        const ch = pub.channel('api_key_verify_probe');
        ch.subscribe((s) => {
          if (s === 'SUBSCRIBED') {
            clearTimeout(timer);
            pub.removeChannel(ch).finally(() => resolve(s));
          } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') {
            clearTimeout(timer);
            pub.removeChannel(ch).finally(() => reject(new Error(s)));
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

async function main() {
  const args = process.argv.slice(2);
  const argVal = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
  };

  const envFile = argVal('--env-file') || DEFAULT_ENV_FILE;
  if (!existsSync(envFile)) {
    console.error(`Key file not found: ${envFile}`);
    console.error('Create that git-ignored file (chmod 600) with:');
    console.error('  NEXT_PUBLIC_SUPABASE_URL=https://krpyelfrbicmvsmwovti.supabase.co');
    console.error('  NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_...');
    console.error('  SUPABASE_SERVICE_ROLE_KEY=sb_secret_...');
    console.error('Optional keys in the same file: TEST_LINK_EMAIL, TEST_STORAGE_PATH, TEST_SIGNIN_EMAIL, TEST_SIGNIN_PASSWORD');
    process.exit(2);
  }

  const fileEnv = parseKeyFile(readFileSync(envFile, 'utf8'));
  const allowLegacy = args.includes('--allow-legacy');
  const validated = validateKeyConfig(fileEnv, { allowLegacy });
  if (!validated.ok) {
    console.error(validated.error);
    process.exit(2);
  }

  const rpcArgsRaw = argVal('--rpc-args');
  let rpcArgs;
  if (rpcArgsRaw !== null) {
    try {
      rpcArgs = JSON.parse(rpcArgsRaw);
    } catch {
      console.error('Invalid JSON passed to --rpc-args');
      process.exit(2);
    }
  }

  const options = {
    readTable: argVal('--read-table') || 'data_sources',
    rpcName: argVal('--rpc') || 'get_rag_chunks',
    rpcArgs,
    bucket: argVal('--bucket') || 'vault-assets',
    storagePath: argVal('--storage-path') || '',
    testCreateUser: args.includes('--test-create-user'),
    writeTable: argVal('--write-table'),
    writeJson: argVal('--write-json'),
    deleteCol: argVal('--delete-col'),
    deleteVal: argVal('--delete-val'),
    skipRealtime: args.includes('--skip-realtime'),
  };

  const plain = await runVerificationSuite({
    mode: 'plain supabase-js (unwrapped)',
    useWrapper: false,
    url: validated.url,
    pubKey: validated.pubKey,
    secretKey: validated.secretKey,
    env: fileEnv,
    options,
  });

  const wrapped = await runVerificationSuite({
    mode: 'withOpaqueKeyFetch (wrapped)',
    useWrapper: true,
    url: validated.url,
    pubKey: validated.pubKey,
    secretKey: validated.secretKey,
    env: fileEnv,
    options,
  });

  const totalFailed = plain.failed + wrapped.failed;
  const totalNotTested = plain.notTested + wrapped.notTested;
  if (totalFailed > 0) process.exit(1);
  if (totalNotTested > 0) {
    console.log('\nNote: one or more checks were NOT TESTED (they do not count as passes).');
  }
  process.exit(0);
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
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
