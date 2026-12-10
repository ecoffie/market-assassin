import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ uploads: [] as string[] }));
vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
import { fakeKv } from '@/lib/vault/fake-kv.testing';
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
  fakeKv.leases.clear();
  state.uploads.length = 0;
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/app/vault/team/resume honors the Vault deletion fence', () => {
  it('stores the resume and releases the fence when no deletion is running', async () => {
    const res = await POST(upload());
    expect(res.status).toBe(200);
    expect(state.uploads).toHaveLength(1);
    expect(fakeKv.leases.size).toBe(0);
  });

  it('stores no file while a complete Vault deletion holds the owner fence', async () => {
    expect((await acquireVaultWriteLease('owner@x.com')).ok).toBe(true);
    const res = await POST(upload());
    expect(res.status).toBe(409);
    expect(state.uploads).toHaveLength(0);
  });
});
