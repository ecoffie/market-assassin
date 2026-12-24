#!/usr/bin/env node
/**
 * Operator verification harness for Supabase's new API key format (`sb_publishable_...`, `sb_secret_...`).
 *
 * Exercises table read, optional write+cleanup to a scratch row, RPC, auth.admin (listUsers + generateLink),
 * password sign-in, storage (list, download, createSignedUrl), and realtime channel subscription with BOTH
 * vanilla `supabase-js` and `withOpaqueKeyFetch` so any gateway behavior is measured rather than assumed.
 *
 * Safety:
 *   - Never prints any key, token, or action link.
 *   - Refuses legacy `eyJ...` keys by default (pass `--allow-legacy` only for baseline comparison on non-prod).
 *   - Write test is opt-in (`--write-table <table> --write-json '<json>' --delete-col <col> --delete-val <val>`).
 *   - Password sign-in test runs only when TEST_SIGNIN_EMAIL and TEST_SIGNIN_PASSWORD are set in the environment.
 *
 * Usage:
 *   NEXT_PUBLIC_SUPABASE_URL=... NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_... \
 *     SUPABASE_SERVICE_ROLE_KEY=sb_secret_... node scripts/verify-supabase-api-keys.mjs
 */
import { createClient } from '@supabase/supabase-js';
import { isOpaqueSupabaseKey, withOpaqueKeyFetch } from '../src/lib/supabase/api-key-headers.mjs';

const args = process.argv.slice(2);
const argVal = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const pubKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
const secretKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const allowLegacy = args.includes('--allow-legacy');

if (!url || !pubKey || !secretKey) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(2);
}

if (!allowLegacy && (!isOpaqueSupabaseKey(pubKey) || !isOpaqueSupabaseKey(secretKey))) {
  console.error('Refusing non-opaque key: set sb_publishable_... and sb_secret_... values before running.');
  process.exit(2);
}

const readTable = argVal('--read-table') || 'data_sources';
const rpcName = argVal('--rpc') || 'get_rag_chunks';
const bucket = argVal('--bucket') || 'vault-assets';
const storagePath = argVal('--storage-path') || '';
const linkEmail = (process.env.TEST_LINK_EMAIL || 'support-test@getmindy.invalid').trim();
const signInEmail = (process.env.TEST_SIGNIN_EMAIL || '').trim();
const signInPassword = process.env.TEST_SIGNIN_PASSWORD || '';

async function check(label, fn) {
  try {
    const detail = await fn();
    console.log(`PASS  ${label}${detail ? ` (${detail})` : ''}`);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`FAIL  ${label} (${msg})`);
    return false;
  }
}

async function runSuite(mode, useWrapper) {
  console.log(`\n=== ${mode} ===`);
  const adminOpts = {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(useWrapper ? { global: { fetch: withOpaqueKeyFetch(secretKey) } } : {}),
  };
  const pubOpts = {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(useWrapper ? { global: { fetch: withOpaqueKeyFetch(pubKey) } } : {}),
  };
  const admin = createClient(url, secretKey, adminOpts);
  const pub = createClient(url, pubKey, pubOpts);

  let ok = true;

  ok = (await check('table read', async () => {
    const { data, error } = await admin.from(readTable).select('*').limit(1);
    if (error) throw new Error(error.message);
    return `${readTable}: ${(data || []).length} row(s)`;
  })) && ok;

  const writeTable = argVal('--write-table');
  const writeJson = argVal('--write-json');
  const deleteCol = argVal('--delete-col');
  const deleteVal = argVal('--delete-val');
  if (writeTable && writeJson && deleteCol && deleteVal) {
    ok = (await check('table write + cleanup', async () => {
      const payload = JSON.parse(writeJson);
      const { error: insErr } = await admin.from(writeTable).insert(payload);
      if (insErr) throw new Error(`insert: ${insErr.message}`);
      const { error: delErr } = await admin.from(writeTable).delete().eq(deleteCol, deleteVal);
      if (delErr) throw new Error(`cleanup delete: ${delErr.message}`);
      return `${writeTable} insert+delete`;
    })) && ok;
  } else {
    console.log('SKIP  table write (pass --write-table, --write-json, --delete-col, --delete-val on non-prod)');
  }

  ok = (await check('rpc call', async () => {
    const { error } = await admin.rpc(rpcName, { q: 'test', doc_types_filter: null, limit_n: 1 });
    if (error) throw new Error(error.message);
    return rpcName;
  })) && ok;

  ok = (await check('auth.admin.listUsers', async () => {
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (error) throw new Error(error.message);
    return `${data?.users?.length ?? 0} user(s)`;
  })) && ok;

  ok = (await check('auth.admin.generateLink', async () => {
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: linkEmail });
    if (error) throw new Error(error.message);
    if (!data?.properties?.action_link) throw new Error('missing action_link');
    return 'link generated';
  })) && ok;

  if (signInEmail && signInPassword) {
    ok = (await check('password sign-in', async () => {
      const { data, error } = await pub.auth.signInWithPassword({ email: signInEmail, password: signInPassword });
      if (error) throw new Error(error.message);
      if (!data?.session?.access_token) throw new Error('missing access_token');
      return 'session issued';
    })) && ok;
  } else {
    console.log('SKIP  password sign-in (set TEST_SIGNIN_EMAIL and TEST_SIGNIN_PASSWORD)');
  }

  ok = (await check('storage list', async () => {
    const { data, error } = await admin.storage.from(bucket).list('', { limit: 1 });
    if (error) throw new Error(error.message);
    return `${bucket}: ${(data || []).length} item(s)`;
  })) && ok;

  if (storagePath) {
    ok = (await check('storage download', async () => {
      const { data, error } = await admin.storage.from(bucket).download(storagePath);
      if (error) throw new Error(error.message);
      return `${data?.size ?? 0} bytes`;
    })) && ok;

    ok = (await check('storage signed URL', async () => {
      const { data, error } = await admin.storage.from(bucket).createSignedUrl(storagePath, 60);
      if (error) throw new Error(error.message);
      if (!data?.signedUrl) throw new Error('missing signedUrl');
      return 'signed URL created';
    })) && ok;
  } else {
    console.log('SKIP  storage download + signed URL (pass --storage-path <path>)');
  }

  ok = (await check('realtime channel subscribe', async () => {
    const status = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout after 8s')), 8000);
      const ch = pub.channel('api_key_verify_probe').subscribe((s) => {
        if (s === 'SUBSCRIBED') {
          clearTimeout(timer);
          pub.removeChannel(ch).finally(() => resolve(s));
        } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
          clearTimeout(timer);
          pub.removeChannel(ch).finally(() => reject(new Error(s)));
        }
      });
    });
    return String(status);
  })) && ok;

  return ok;
}

const vanillaOk = await runSuite('vanilla supabase-js', false);
const wrappedOk = await runSuite('withOpaqueKeyFetch', true);
process.exit(vanillaOk && wrappedOk ? 0 : 1);
