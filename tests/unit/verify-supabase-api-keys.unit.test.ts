import { describe, it, expect } from 'vitest';
import { parseKeyFile, validateKeyConfig, runVerificationSuite } from '../../scripts/verify-supabase-api-keys.mjs';

const FAKE_PUB = 'sb_publishable_' + 'unit_test_0123456789abcdef';
const FAKE_SEC = 'sb_secret_' + 'unit_test_0123456789abcdef';
const FAKE_LEGACY = ['eyJhbGciOiJIUzI1NiJ9', 'eyJyb2xlIjoic2VydmljZV9yb2xlIn0', 'unit_test_sig_012345'].join('.');

function makeFakeClientFactory(overrides: {
  users?: Array<{ id: string; email: string }>;
  onGenerateLink?: (args: { type: string; email: string }) => void;
  onCreateUser?: (args: { email: string }) => string;
  onDeleteUser?: (id: string) => { error: { message: string } | null };
  onRpc?: (name: string, args: unknown) => void;
} = {}) {
  const state = {
    generateLinkCalls: 0,
    createUserCalls: 0,
    deletedUserIds: [] as string[],
    rpcCalls: [] as Array<{ name: string; args: unknown }>,
  };

  const factory = () => ({
    from: () => ({
      select: () => ({ limit: async () => ({ data: [{ id: 1 }], error: null }) }),
      insert: async () => ({ error: null }),
      delete: () => ({ eq: async () => ({ error: null }) }),
    }),
    rpc: async (name: string, args: unknown) => {
      state.rpcCalls.push({ name, args });
      overrides.onRpc?.(name, args);
      return { data: [], error: null };
    },
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: overrides.users ?? [] }, error: null }),
        generateLink: async (args: { type: string; email: string }) => {
          state.generateLinkCalls += 1;
          overrides.onGenerateLink?.(args);
          return { data: { properties: { action_link: 'https://secret.example/do-not-print-this-link' } }, error: null };
        },
        createUser: async (args: { email: string }) => {
          state.createUserCalls += 1;
          const id = overrides.onCreateUser ? overrides.onCreateUser(args) : '00000000-0000-4000-8000-000000000099';
          return { data: { user: { id, email: args.email } }, error: null };
        },
        deleteUser: async (id: string) => {
          state.deletedUserIds.push(id);
          return overrides.onDeleteUser ? overrides.onDeleteUser(id) : { error: null };
        },
      },
      signInWithPassword: async () => ({ data: { session: { access_token: 'secret-token-never-print' } }, error: null }),
    },
    storage: {
      from: () => ({
        list: async () => ({ data: [{ name: 'a.pdf' }], error: null }),
        download: async () => ({ data: { size: 12 }, error: null }),
        createSignedUrl: async () => ({ data: { signedUrl: 'https://secret.example/signed-never-print' }, error: null }),
      }),
    },
    channel: () => ({
      subscribe: (cb: (status: string) => void) => {
        cb('SUBSCRIBED');
        return { topic: 'probe' };
      },
    }),
    removeChannel: async () => 'ok',
  });

  return { factory, state };
}

describe('verify-supabase-api-keys safety guarantees', () => {
  it('parses git-ignored dotenv key files cleanly', () => {
    const parsed = parseKeyFile(`
      # comment
      NEXT_PUBLIC_SUPABASE_URL="https://example.supabase.co"
      NEXT_PUBLIC_SUPABASE_ANON_KEY='${FAKE_PUB}'
      SUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}
    `);
    expect(parsed).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    });
  });

  it('rejects swapped, bare-prefix, and legacy keys by default', () => {
    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_SEC,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_PUB,
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_',
      SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_',
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_LEGACY,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_LEGACY,
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    }).ok).toBe(true);
  });

  it('default run is strictly read-only and marks skipped checks as NOT TESTED (never counted as passed)', async () => {
    const { factory, state } = makeFakeClientFactory();
    const logs: string[] = [];
    const out = await runVerificationSuite({
      mode: 'plain supabase-js (unwrapped)',
      useWrapper: false,
      url: 'https://example.supabase.co',
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      createClientFn: factory as never,
      log: (line: string) => logs.push(line),
    });

    expect(state.generateLinkCalls).toBe(0);
    expect(state.createUserCalls).toBe(0);
    expect(out.failed).toBe(0);
    expect(out.passed).toBe(5); // table read, rpc, listUsers, storage list, realtime
    expect(out.notTested).toBe(6); // write, generateLink, createUser, password sign-in, download, signed URL
    expect(logs.join('\n')).toContain('NOT TESTED  auth.admin.generateLink');
    expect(logs.join('\n')).toContain('NOT TESTED  auth.admin.createUser + deleteUser cleanup');
  });

  it('generateLink refuses to run if TEST_LINK_EMAIL does not already exist in auth.users, and never prints the link when it does', async () => {
    const missing = makeFakeClientFactory({ users: [{ id: '1', email: 'other@example.com' }] });
    const logs1: string[] = [];
    const r1 = await runVerificationSuite({
      mode: 'plain',
      useWrapper: false,
      url: 'https://example.supabase.co',
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      env: { TEST_LINK_EMAIL: 'missing@example.com' },
      createClientFn: missing.factory as never,
      log: (line: string) => logs1.push(line),
    });
    expect(missing.state.generateLinkCalls).toBe(0);
    expect(r1.results.find((r: { name: string }) => r.name === 'auth.admin.generateLink')?.status).toBe('fail');

    const present = makeFakeClientFactory({ users: [{ id: '1', email: 'support-test@example.com' }] });
    const logs2: string[] = [];
    const r2 = await runVerificationSuite({
      mode: 'plain',
      useWrapper: false,
      url: 'https://example.supabase.co',
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      env: { TEST_LINK_EMAIL: 'support-test@example.com', TEST_STORAGE_PATH: 'doc.pdf' },
      createClientFn: present.factory as never,
      log: (line: string) => logs2.push(line),
    });
    expect(present.state.generateLinkCalls).toBe(1);
    expect(r2.results.find((r: { name: string }) => r.name === 'auth.admin.generateLink')?.status).toBe('pass');
    expect(logs2.join('\n')).not.toContain('do-not-print-this-link');
    expect(logs2.join('\n')).not.toContain('signed-never-print');
  });

  it('--test-create-user deletes the disposable user in finally even when a later step throws', async () => {
    const { factory, state } = makeFakeClientFactory();
    const out = await runVerificationSuite({
      mode: 'plain',
      useWrapper: false,
      url: 'https://example.supabase.co',
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      options: {
        testCreateUser: true,
        afterCreateUser: async () => {
          throw new Error('simulated failure after createUser');
        },
      },
      createClientFn: factory as never,
      log: () => {},
    });

    expect(state.createUserCalls).toBe(1);
    expect(state.deletedUserIds).toEqual(['00000000-0000-4000-8000-000000000099']);
    const check = out.results.find((r: { name: string }) => r.name === 'auth.admin.createUser + deleteUser cleanup');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toContain('simulated failure after createUser');
  });

  it('custom --rpc does not send get_rag_chunks-specific default args', async () => {
    const { factory, state } = makeFakeClientFactory();
    await runVerificationSuite({
      mode: 'plain',
      useWrapper: false,
      url: 'https://example.supabase.co',
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      options: { rpcName: 'custom_probe_rpc' },
      createClientFn: factory as never,
      log: () => {},
    });
    expect(state.rpcCalls).toEqual([{ name: 'custom_probe_rpc', args: {} }]);
  });
});
