import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  REQUIRED_SUPABASE_URL,
  parseKeyFile,
  validateKeyConfig,
  runVerificationSuite,
  runCli,
  evaluateVerdict,
  createRunGuard,
  cleanupAllTrackedResources,
} from '../../scripts/verify-supabase-api-keys.mjs';

const FAKE_PUB = 'sb_publishable_' + 'unit_test_0123456789abcdef';
const FAKE_SEC = 'sb_secret_' + 'unit_test_0123456789abcdef';
const FAKE_LEGACY = ['eyJhbGciOiJIUzI1NiJ9', 'eyJyb2xlIjoic2VydmljZV9yb2xlIn0', 'unit_test_sig_012345'].join('.');

function makeFakeClientFactory(overrides: {
  users?: Array<{ id: string; email: string }>;
  loseCreateReply?: boolean;
  refuseDeleteUser?: boolean;
  refuseDeleteFile?: boolean;
  onCreateUserStart?: (email: string) => void;
  onUploadStart?: (objectPath: string) => void;
  onRpc?: (name: string, args: unknown) => void;
} = {}) {
  const users = [...(overrides.users ?? [])];
  const files = new Map<string, Uint8Array>();
  let nextUserNum = 1;

  const state = {
    clientCalls: 0,
    generateLinkCalls: 0,
    createUserCalls: 0,
    deletedUserIds: [] as string[],
    uploadedPaths: [] as string[],
    downloadedPaths: [] as string[],
    removedPaths: [] as string[],
    dbInsertCalls: 0,
    rpcCalls: [] as Array<{ name: string; args: unknown }>,
    users,
    files,
  };

  const factory = () => {
    state.clientCalls += 1;
    return {
      from: () => ({
        select: () => ({ limit: async () => ({ data: [{ id: 1 }], error: null }) }),
        insert: async () => {
          state.dbInsertCalls += 1;
          return { error: null };
        },
        delete: () => ({ eq: async () => ({ error: null }) }),
      }),
      rpc: async (name: string, args: unknown) => {
        state.rpcCalls.push({ name, args });
        overrides.onRpc?.(name, args);
        return { data: [], error: null };
      },
      auth: {
        admin: {
          listUsers: async () => ({ data: { users: [...users] }, error: null }),
          generateLink: async () => {
            state.generateLinkCalls += 1;
            return { data: { properties: { action_link: 'https://secret.example/do-not-print-this-link' } }, error: null };
          },
          createUser: async (args: { email: string }) => {
            state.createUserCalls += 1;
            overrides.onCreateUserStart?.(args.email);
            const id = `00000000-0000-4000-8000-${String(nextUserNum++).padStart(12, '0')}`;
            users.push({ id, email: args.email });
            if (overrides.loseCreateReply) {
              return { data: { user: null }, error: { message: 'fetch failed' } };
            }
            return { data: { user: { id, email: args.email } }, error: null };
          },
          deleteUser: async (id: string) => {
            state.deletedUserIds.push(id);
            if (overrides.refuseDeleteUser) {
              return { error: { message: 'simulated deleteUser 500 refusal' } };
            }
            const idx = users.findIndex((u) => u.id === id);
            if (idx >= 0) users.splice(idx, 1);
            return { error: null };
          },
        },
      },
      storage: {
        from: (bucket: string) => ({
          list: async (dir = '', opts?: { search?: string }) => {
            const prefix = dir ? `${dir.replace(/\/+$/, '')}/` : '';
            const items = [...files.keys()]
              .filter((k) => k.startsWith(`${bucket}:${prefix}`))
              .map((k) => k.slice(`${bucket}:${prefix}`.length))
              .filter((name) => !name.includes('/'))
              .filter((name) => (!opts?.search ? true : name.includes(opts.search)))
              .map((name) => ({ name }));
            return { data: items, error: null };
          },
          upload: async (objectPath: string, body: Uint8Array) => {
            state.uploadedPaths.push(objectPath);
            overrides.onUploadStart?.(objectPath);
            files.set(`${bucket}:${objectPath}`, body);
            return { data: { path: objectPath }, error: null };
          },
          download: async (objectPath: string) => {
            state.downloadedPaths.push(objectPath);
            const bytes = files.get(`${bucket}:${objectPath}`);
            if (!bytes) return { data: null, error: { message: 'Object not found' } };
            return {
              data: {
                size: bytes.byteLength,
                text: async () => new TextDecoder().decode(bytes),
              },
              error: null,
            };
          },
          createSignedUrl: async (objectPath: string) => {
            if (!files.has(`${bucket}:${objectPath}`)) return { data: null, error: { message: 'Object not found' } };
            return { data: { signedUrl: 'https://secret.example/signed-never-print' }, error: null };
          },
          remove: async (paths: string[]) => {
            state.removedPaths.push(...paths);
            if (overrides.refuseDeleteFile) {
              return { data: null, error: { message: 'simulated storage remove 500 refusal' } };
            }
            for (const p of paths) files.delete(`${bucket}:${p}`);
            return { data: [], error: null };
          },
        }),
      },
      channel: () => ({
        subscribe: (cb: (status: string) => void) => {
          cb('SUBSCRIBED');
          return { topic: 'probe' };
        },
      }),
      removeChannel: async () => 'ok',
    };
  };

  return { factory, state };
}

function withTempKeyFile(content: string, fn: (filePath: string) => Promise<void> | void) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sb-key-test-'));
  const filePath = path.join(dir, '.env.test');
  writeFileSync(filePath, content, { mode: 0o600 });
  return Promise.resolve()
    .then(() => fn(filePath))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe('verify-supabase-api-keys safety guarantees', () => {
  it('parses git-ignored dotenv key files cleanly', () => {
    const parsed = parseKeyFile(`
      # comment
      NEXT_PUBLIC_SUPABASE_URL="${REQUIRED_SUPABASE_URL}"
      NEXT_PUBLIC_SUPABASE_ANON_KEY='${FAKE_PUB}'
      SUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}
    `);
    expect(parsed).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: REQUIRED_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    });
  });

  // Regression 2a (fails on 5b062ea5c): must refuse any URL except exact live Supabase URL before any request
  it('2a: refuses any URL other than exact krpyelfrbicmvsmwovti.supabase.co before creating any client', async () => {
    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: `${REQUIRED_SUPABASE_URL}/`,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: 'https://other-project.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: REQUIRED_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
    }).ok).toBe(true);

    // Code-only override works for stand-in tests
    expect(validateKeyConfig(
      {
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_PUB,
        SUPABASE_SERVICE_ROLE_KEY: FAKE_SEC,
      },
      { allowedUrl: 'http://127.0.0.1:54321' },
    ).ok).toBe(true);

    // CLI refuses before creating any client (0 requests)
    const { factory, state } = makeFakeClientFactory();
    const logs: string[] = [];
    const errs: string[] = [];
    await withTempKeyFile(
      `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${FAKE_PUB}\nSUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}\n`,
      async (filePath) => {
        const code = await runCli(['--env-file', filePath, '--full'], {
          createClientFn: factory as never,
          log: (l: string) => logs.push(l),
          errorLog: (l: string) => errs.push(l),
          registerSignals: false,
        });
        expect(code).not.toBe(0);
        expect(state.clientCalls).toBe(0);
        expect(errs.join('\n')).toContain('Refusing to send keys');
        expect(logs.at(-1)).toMatch(/^NOT READY to turn the old keys off/);
      },
    );
  });

  it('rejects swapped, bare-prefix, and legacy keys by default', () => {
    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: REQUIRED_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_SEC,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_PUB,
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: REQUIRED_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_',
      SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_',
    }).ok).toBe(false);

    expect(validateKeyConfig({
      NEXT_PUBLIC_SUPABASE_URL: REQUIRED_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: FAKE_LEGACY,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_LEGACY,
    }).ok).toBe(false);
  });

  // Regression 2b (fails on 5b062ea5c): prints disposable email before create, cleans up on lost reply,
  // prints ACCOUNT LEFT BEHIND and creates nothing more when delete is refused.
  it('2b: prints disposable address before create and looks up + deletes + confirms gone when create reply is lost', async () => {
    const logs: string[] = [];
    let loggedBeforeCreate = false;
    const { factory, state } = makeFakeClientFactory({
      loseCreateReply: true,
      onCreateUserStart: (email) => {
        loggedBeforeCreate = logs.some((line) => line.includes(email));
      },
    });

    const out = await runVerificationSuite({
      mode: 'plain supabase-js (unwrapped)',
      useWrapper: false,
      url: REQUIRED_SUPABASE_URL,
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      options: { testCreateUser: true },
      createClientFn: factory as never,
      log: (line: string) => logs.push(line),
    });

    expect(loggedBeforeCreate).toBe(true);
    expect(state.createUserCalls).toBe(1);
    expect(state.deletedUserIds).toHaveLength(1);
    expect(state.users).toHaveLength(0); // looked up, deleted, and confirmed gone
    const check = out.results.find((r: { name: string }) => r.name === 'create and delete a user');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toContain('was found, deleted, and confirmed gone');
    expect(logs.join('\n')).not.toContain('ACCOUNT LEFT BEHIND');
  });

  it('2b: prints ACCOUNT LEFT BEHIND with Dashboard instructions, creates no second account, and fails when delete is refused', async () => {
    const { factory, state } = makeFakeClientFactory({
      users: [{ id: 'support-1', email: 'support-test@example.com' }],
      refuseDeleteUser: true,
    });
    const logs: string[] = [];
    const errs: string[] = [];

    await withTempKeyFile(
      [
        `NEXT_PUBLIC_SUPABASE_URL=${REQUIRED_SUPABASE_URL}`,
        `NEXT_PUBLIC_SUPABASE_ANON_KEY=${FAKE_PUB}`,
        `SUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}`,
        'TEST_LINK_EMAIL=support-test@example.com',
      ].join('\n'),
      async (filePath) => {
        const code = await runCli(['--env-file', filePath, '--full'], {
          createClientFn: factory as never,
          log: (l: string) => logs.push(l),
          errorLog: (l: string) => errs.push(l),
          registerSignals: false,
        });
        expect(code).not.toBe(0);
        // Must NOT create a second account in wrapped suite OR upload a file after account left behind
        expect(state.createUserCalls).toBe(1);
        expect(state.uploadedPaths).toHaveLength(0);
        const output = logs.join('\n');
        expect(output).toContain('ACCOUNT LEFT BEHIND:');
        expect(output).toContain('Supabase Dashboard -> Authentication -> Users');
        expect(logs.at(-1)).toMatch(/^NOT READY to turn the old keys off/);
        expect(logs.at(-1)).toContain('ACCOUNT LEFT BEHIND');
      },
    );
  });

  it('2b: cleanupAllTrackedResources deletes active disposable user when stopped halfway', async () => {
    const { factory, state } = makeFakeClientFactory();
    const admin = factory();
    const email = 'sb-key-probe-interrupt@getmindy.invalid';
    await admin.auth.admin.createUser({ email });
    expect(state.users).toHaveLength(1);

    const guard = createRunGuard();
    guard.activeUsers.add({ admin, email, id: null, cleaned: false, cleanupPromise: null, cleanupResult: null });
    const logs: string[] = [];
    await cleanupAllTrackedResources(guard, (l: string) => logs.push(l));

    expect(state.users).toHaveLength(0);
    expect(guard.leftBehindAccounts).toHaveLength(0);
    expect(logs.join('\n')).toContain(`Cleanup confirmed: deleted disposable account ${email} and verified it is gone.`);
  });

  // Regression 2c (fails on 5b062ea5c): skipped required checks must end NOT READY with non-zero exit code
  it('2c: default read-only run ends NOT READY with non-zero exit code and names missing checks + preview sign-in reminder', async () => {
    const { factory, state } = makeFakeClientFactory();
    const logs: string[] = [];
    await withTempKeyFile(
      [
        `NEXT_PUBLIC_SUPABASE_URL=${REQUIRED_SUPABASE_URL}`,
        `NEXT_PUBLIC_SUPABASE_ANON_KEY=${FAKE_PUB}`,
        `SUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}`,
      ].join('\n'),
      async (filePath) => {
        const code = await runCli(['--env-file', filePath], {
          createClientFn: factory as never,
          log: (l: string) => logs.push(l),
          errorLog: (l: string) => logs.push(l),
          registerSignals: false,
        });
        expect(code).not.toBe(0);
        expect(state.createUserCalls).toBe(0);
        expect(state.uploadedPaths).toHaveLength(0);
        expect(state.generateLinkCalls).toBe(0);
        const lastLine = logs.at(-1) || '';
        expect(lastLine).toMatch(/^NOT READY to turn the old keys off/);
        expect(lastLine).toContain('sign-in link (not tested)');
        expect(lastLine).toContain('create and delete a user (not tested)');
        expect(lastLine).toContain('file upload (not tested)');
        expect(lastLine).toMatch(/sign-in on the preview still has to be tested by hand/i);
      },
    );
  });

  it('2c: --full run where all 10 required plain checks pass ends READY with exit code 0 and preview sign-in reminder', async () => {
    const { factory, state } = makeFakeClientFactory({
      users: [{ id: 'support-1', email: 'support-test@example.com' }],
    });
    const logs: string[] = [];
    await withTempKeyFile(
      [
        `NEXT_PUBLIC_SUPABASE_URL=${REQUIRED_SUPABASE_URL}`,
        `NEXT_PUBLIC_SUPABASE_ANON_KEY=${FAKE_PUB}`,
        `SUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}`,
        'TEST_LINK_EMAIL=support-test@example.com',
      ].join('\n'),
      async (filePath) => {
        const code = await runCli(['--env-file', filePath, '--full'], {
          createClientFn: factory as never,
          log: (l: string) => logs.push(l),
          errorLog: (l: string) => logs.push(l),
          registerSignals: false,
        });
        expect(code).toBe(0);
        expect(state.users).toEqual([{ id: 'support-1', email: 'support-test@example.com' }]);
        expect(state.files.size).toBe(0);
        expect(state.dbInsertCalls).toBe(0);
        const output = logs.join('\n');
        expect(output).not.toContain('do-not-print-this-link');
        expect(output).not.toContain('signed-never-print');
        const lastLine = logs.at(-1) || '';
        expect(lastLine).toBe('READY to turn the old keys off — sign-in on the preview still has to be tested by hand.');
      },
    );
  });

  // Regression 2d (fails on 5b062ea5c): never downloads TEST_STORAGE_PATH; uses disposable _key-test/ file with cleanup
  it('2d: ignores TEST_STORAGE_PATH and uploads/downloads/signs/deletes disposable _key-test/ file with zero DB writes', async () => {
    const logs: string[] = [];
    let loggedBeforeUpload = false;
    const { factory, state } = makeFakeClientFactory({
      onUploadStart: (objectPath) => {
        loggedBeforeUpload = logs.some((line) => line.includes(objectPath));
      },
    });

    const out = await runVerificationSuite({
      mode: 'plain supabase-js (unwrapped)',
      useWrapper: false,
      url: REQUIRED_SUPABASE_URL,
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      env: { TEST_STORAGE_PATH: 'customer/secret-proposal.pdf' },
      options: { testStorage: true },
      createClientFn: factory as never,
      log: (line: string) => logs.push(line),
    });

    expect(loggedBeforeUpload).toBe(true);
    expect(state.downloadedPaths).not.toContain('customer/secret-proposal.pdf');
    expect(state.uploadedPaths).toHaveLength(1);
    expect(state.uploadedPaths[0]).toMatch(/^_key-test\/probe-[0-9a-f]+\.txt$/);
    expect(state.removedPaths).toEqual(state.uploadedPaths);
    expect(state.files.size).toBe(0);
    expect(state.dbInsertCalls).toBe(0);
    for (const name of ['file upload', 'file download', 'file signed link', 'file delete']) {
      expect(out.results.find((r: { name: string }) => r.name === name)?.status).toBe('pass');
    }
  });

  it('2d: prints FILE LEFT BEHIND with Dashboard instructions, creates nothing more, and fails when storage delete is refused', async () => {
    const { factory, state } = makeFakeClientFactory({
      users: [{ id: 'support-1', email: 'support-test@example.com' }],
      refuseDeleteFile: true,
    });
    const logs: string[] = [];
    await withTempKeyFile(
      [
        `NEXT_PUBLIC_SUPABASE_URL=${REQUIRED_SUPABASE_URL}`,
        `NEXT_PUBLIC_SUPABASE_ANON_KEY=${FAKE_PUB}`,
        `SUPABASE_SERVICE_ROLE_KEY=${FAKE_SEC}`,
        'TEST_LINK_EMAIL=support-test@example.com',
      ].join('\n'),
      async (filePath) => {
        const code = await runCli(['--env-file', filePath, '--full'], {
          createClientFn: factory as never,
          log: (l: string) => logs.push(l),
          errorLog: (l: string) => logs.push(l),
          registerSignals: false,
        });
        expect(code).not.toBe(0);
        // Plain suite uploaded 1 file; wrapped suite must NOT upload a 2nd file or create a 2nd user
        expect(state.uploadedPaths).toHaveLength(1);
        expect(state.createUserCalls).toBe(1);
        const output = logs.join('\n');
        expect(output).toContain('FILE LEFT BEHIND: vault-assets/_key-test/');
        expect(output).toContain('Supabase Dashboard -> Storage -> vault-assets -> _key-test/');
        expect(logs.at(-1)).toMatch(/^NOT READY to turn the old keys off/);
        expect(logs.at(-1)).toContain('FILE LEFT BEHIND');
      },
    );
  });

  it('sign-in link refuses to run if TEST_LINK_EMAIL does not already exist in auth.users', async () => {
    const missing = makeFakeClientFactory({ users: [{ id: '1', email: 'other@example.com' }] });
    const r1 = await runVerificationSuite({
      mode: 'plain',
      useWrapper: false,
      url: REQUIRED_SUPABASE_URL,
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      env: { TEST_LINK_EMAIL: 'missing@example.com' },
      createClientFn: missing.factory as never,
      log: () => {},
    });
    expect(missing.state.generateLinkCalls).toBe(0);
    expect(r1.results.find((r: { name: string }) => r.name === 'sign-in link')?.status).toBe('fail');
  });

  it('custom --rpc does not send get_rag_chunks-specific default args', async () => {
    const { factory, state } = makeFakeClientFactory();
    await runVerificationSuite({
      mode: 'plain',
      useWrapper: false,
      url: REQUIRED_SUPABASE_URL,
      pubKey: FAKE_PUB,
      secretKey: FAKE_SEC,
      options: { rpcName: 'custom_probe_rpc' },
      createClientFn: factory as never,
      log: () => {},
    });
    expect(state.rpcCalls).toEqual([{ name: 'custom_probe_rpc', args: {} }]);
  });

  it('evaluateVerdict requires all 10 plain checks to pass', () => {
    const v = evaluateVerdict({
      plain: { results: [{ name: 'table read', status: 'pass', detail: '' }] },
      guard: createRunGuard(),
    });
    expect(v.ready).toBe(false);
    expect(v.missingOrFailed).toContain('rpc call (not tested)');
    expect(v.missingOrFailed).toContain('file delete (not tested)');
  });
});
