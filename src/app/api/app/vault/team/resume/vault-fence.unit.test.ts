import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ leases: new Map<string, string>(), uploads: [] as string[] }));
vi.mock('@vercel/kv', () => ({
  kv: {
    set: async (key: string, owner: string) => {
      if (state.leases.has(key)) return null;
      state.leases.set(key, owner);
      return 'OK';
    },
    eval: async (_lua: string, [key]: string[], [owner]: string[]) =>
      Number(state.leases.get(key) === owner && state.leases.delete(key)),
    get: async () => null,
    incr: async () => 1,
  },
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    storage: {
      getBucket: async () => ({ data: { name: 'vault-assets' } }),
      createBucket: async () => ({ error: null }),
      from: () => ({ upload: async (path: string) => { state.uploads.push(path); return { error: null }; } }),
    },
  }),
}));
vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_r: unknown, email: string) => ({ authenticated: true, email: email.toLowerCase() }),
}));
vi.mock('@/lib/sam/pdf-extract', () => ({
  extractPdf: async () => ({ text: 'Jane Doe, Program Manager, PMP. Ten years of federal program management experience.' }),
  extractDocx: async () => ({ text: '' }),
}));
vi.mock('@/lib/llm/call-llm', () => ({
  callLLM: async () => ({ text: '{"full_name":"Jane Doe","title":"Program Manager","years_experience":10,"certifications":["PMP"],"security_clearance":"","bio_short":"x"}' }),
}));

import { POST } from './route';
import { acquireVaultWriteLease } from '@/lib/vault/write-fence';

const upload = () => {
  const form = new FormData();
  form.set('email', 'owner@x.com');
  form.set('file', new File([Buffer.from('%PDF-1.4 resume')], 'cv.pdf', { type: 'application/pdf' }));
  return new NextRequest('http://localhost/api/app/vault/team/resume', { method: 'POST', body: form });
};

beforeEach(() => {
  state.leases.clear();
  state.uploads.length = 0;
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/app/vault/team/resume honors the Vault deletion fence', () => {
  it('stores the resume and releases the fence when no deletion is running', async () => {
    const res = await POST(upload());
    expect(res.status).toBe(200);
    expect(state.uploads).toHaveLength(1);
    expect(state.leases.size).toBe(0);
  });

  it('stores no file while a complete Vault deletion holds the owner fence', async () => {
    expect((await acquireVaultWriteLease('owner@x.com')).ok).toBe(true);
    const res = await POST(upload());
    expect(res.status).toBe(409);
    expect(state.uploads).toHaveLength(0);
  });
});
