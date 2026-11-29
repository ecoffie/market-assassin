/**
 * Key separation with zero downtime (docs/engineering/key-separation-2026-11-29.md).
 *
 * Production starts with ADMIN_PASSWORD only. After CRM_TOKEN_ENC_KEY and MCP_OAUTH_SIGNING_SECRET are set:
 *   - CRM tokens encrypted under the admin password still decrypt; new writes use CRM_TOKEN_ENC_KEY;
 *   - MCP access tokens and doc-continuation tokens signed with the admin password still verify (overlap);
 *     new ones are signed with MCP_OAUTH_SIGNING_SECRET;
 *   - the re-encrypt plan/apply moves legacy rows and verifies them, printing refs only;
 *   - no key value appears in an error, a plan or a result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyRing } from './key-ring';
import { decryptSecret, decryptSecretDetailed, encryptSecret, sharedKeySource } from './secretbox';
import { apply, plan, ref, type CrmTokenRow } from './reencrypt-crm';
import { issueAccessToken, verifyAccessToken } from '../mcp/oauth/tokens';
import { issueContinuation, verifyContinuation } from '../mcp/doc-continuation';

const ADMIN = 'legacy-admin-password-0123456789';
const CRM = 'new-crm-token-enc-key-ABCDEFGHIJ0123456789';
const MCP = 'new-mcp-oauth-signing-secret-ZYXWVUT9876543210';
const KEYS = ['CRM_TOKEN_ENC_KEY', 'MCP_OAUTH_SIGNING_SECRET', 'ADMIN_PASSWORD'] as const;
let saved: Record<string, string | undefined>;

function setEnv(vals: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) {
    if (vals[k] === undefined) delete process.env[k];
    else process.env[k] = vals[k];
  }
}

beforeEach(() => { saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]])); });
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('keyRing', () => {
  it('current = dedicated when set, else the first legacy; accepted = all present, de-duplicated, current first', () => {
    expect(keyRing('A', ['B', 'C'], { C: 'c' })).toEqual({ current: 'c', accepted: ['c'], currentSource: 'C' });
    expect(keyRing('A', ['B', 'C'], { A: 'a', C: 'c' })).toEqual({ current: 'a', accepted: ['a', 'c'], currentSource: 'A' });
    expect(keyRing('A', ['B', 'C'], { A: 'x', B: 'x', C: 'c' })!.accepted).toEqual(['x', 'c']);
    expect(keyRing('A', ['B'], {})).toBeNull();
  });
});

describe('secretbox (CRM tokens)', () => {
  it('before the env change, behaviour is unchanged: encrypts with ADMIN_PASSWORD', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN });
    expect(sharedKeySource()).toBe('ADMIN_PASSWORD');
    expect(decryptSecret(encryptSecret('pit-123'))).toBe('pit-123');
  });

  it('warns (names only) when MCP_OAUTH_SIGNING_SECRET is set without CRM_TOKEN_ENC_KEY: the writer is not separated', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP });
    expect(sharedKeySource()).toBe('MCP_OAUTH_SIGNING_SECRET');
    encryptSecret('x');
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0]![0]);
    expect(msg).toContain('CRM_TOKEN_ENC_KEY');
    for (const k of [ADMIN, CRM, MCP]) expect(msg).not.toContain(k);
    warn.mockRestore();
  });

  it('a token encrypted under the admin password still decrypts after both new secrets are set (legacy position)', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN });
    const old = encryptSecret('pit-legacy');
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP, CRM_TOKEN_ENC_KEY: CRM });
    expect(decryptSecretDetailed(old)).toEqual({ plain: 'pit-legacy', keyIndex: 2 });
  });

  it('new writes use CRM_TOKEN_ENC_KEY: they decrypt at position 0 and NOT with the admin password alone', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP, CRM_TOKEN_ENC_KEY: CRM });
    expect(sharedKeySource()).toBe('CRM_TOKEN_ENC_KEY');
    const fresh = encryptSecret('pit-new');
    expect(decryptSecretDetailed(fresh)).toEqual({ plain: 'pit-new', keyIndex: 0 });
    setEnv({ ADMIN_PASSWORD: ADMIN });
    expect(() => decryptSecret(fresh)).toThrow(/no accepted key/);
  });

  it('a wrong-key or tampered ciphertext fails without echoing any key', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN, CRM_TOKEN_ENC_KEY: CRM });
    const blob = encryptSecret('x');
    const tampered = blob.slice(0, -4) + (blob.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    try { decryptSecret(tampered); expect.unreachable(); } catch (e) {
      const msg = String((e as Error).message);
      for (const k of [ADMIN, CRM, MCP]) expect(msg).not.toContain(k);
    }
  });

  it('a dedicated key (connected apps) is the only candidate for its own ciphertexts', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN, CRM_TOKEN_ENC_KEY: CRM });
    const k = { secret: 'connected-apps-key-0123456789abcdef', salt: 's', id: 'k1' };
    const blob = encryptSecret('t', k);
    expect(decryptSecret(blob, k)).toBe('t');
    expect(() => decryptSecret(blob)).toThrow(/another key id/);
  });
});

describe('MCP OAuth access tokens', () => {
  it('a token signed with the admin password still verifies after MCP_OAUTH_SIGNING_SECRET is set', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN });
    const { token } = issueAccessToken('pro@example.com', 'client-1');
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP });
    expect(verifyAccessToken(token)?.sub).toBe('pro@example.com');
  });

  it('new tokens are signed with MCP_OAUTH_SIGNING_SECRET (the admin password alone no longer verifies them)', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP });
    const { token } = issueAccessToken('pro@example.com', 'client-1');
    expect(verifyAccessToken(token)).not.toBeNull();
    setEnv({ ADMIN_PASSWORD: ADMIN });
    expect(verifyAccessToken(token)).toBeNull();
    setEnv({ MCP_OAUTH_SIGNING_SECRET: MCP }); // after the fallback is removed / the admin password rotates
    expect(verifyAccessToken(token)).not.toBeNull();
  });

  it('a token signed with an unknown secret is rejected', () => {
    setEnv({ ADMIN_PASSWORD: 'some-other-secret-abcdefghij' });
    const { token } = issueAccessToken('pro@example.com', 'client-1');
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP });
    expect(verifyAccessToken(token)).toBeNull();
  });
});

describe('doc-continuation tokens', () => {
  const ctx = { userEmail: 'pro@example.com', windows: [{ document_id: 'd1', offset: 0, limit: 20000 }] };
  it('old-secret tokens verify during the overlap; new ones use the new secret', () => {
    setEnv({ ADMIN_PASSWORD: ADMIN });
    const old = issueContinuation(ctx.userEmail, ctx.windows, 1)!;
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP });
    expect(verifyContinuation(old, ctx)).toEqual({ ok: true, page: 1 });
    const fresh = issueContinuation(ctx.userEmail, ctx.windows, 2)!;
    setEnv({ ADMIN_PASSWORD: ADMIN });
    expect(verifyContinuation(fresh, ctx)).toEqual({ ok: false, reason: 'bad_signature' });
  });
});

describe('re-encrypt plan / apply', () => {
  function seed(): CrmTokenRow[] {
    setEnv({ ADMIN_PASSWORD: ADMIN });
    const legacy = [{ owner_email: 'a@example.com', token_encrypted: encryptSecret('pit-a') }, { owner_email: 'b@example.com', token_encrypted: encryptSecret('pit-b') }];
    setEnv({ ADMIN_PASSWORD: ADMIN, MCP_OAUTH_SIGNING_SECRET: MCP, CRM_TOKEN_ENC_KEY: CRM });
    return [...legacy, { owner_email: 'c@example.com', token_encrypted: encryptSecret('pit-c') }, { owner_email: 'd@example.com', token_encrypted: 'v1:AAAA:BBBB:CCCC' }];
  }
  function memStore(rows: CrmTokenRow[]) {
    const m = new Map(rows.map((r) => [r.owner_email, r.token_encrypted]));
    return {
      m,
      store: {
        async compareAndSet(o: string, prev: string, next: string) { if (m.get(o) !== prev) return false; m.set(o, next); return true; },
        async read(o: string) { return m.get(o) ?? null; },
      },
    };
  }

  it('plan counts states and prints refs only (no email, token or key)', () => {
    const p = plan(seed());
    expect(p.counts).toEqual({ current: 1, legacy: 2, undecryptable: 1 });
    expect(p.encrypting_with).toBe('CRM_TOKEN_ENC_KEY');
    expect(p.sample_refs.legacy).toEqual([ref('a@example.com'), ref('b@example.com')]);
    const printable = JSON.stringify({ ...p, legacy: undefined });
    for (const s of ['a@example.com', 'pit-a', ADMIN, CRM, MCP]) expect(printable).not.toContain(s);
  });

  it('apply moves legacy rows to the current key, verifies by read-back, and skips rows changed meanwhile', async () => {
    const rows = seed();
    const p = plan(rows);
    const { m, store } = memStore(rows);
    m.set('b@example.com', 'changed-by-the-app'); // a concurrent save
    const r = await apply(p, store);
    expect(r).toEqual({ planned: 2, written: 1, skipped_changed: 1, verified: 1, failed_refs: [] });
    expect(decryptSecretDetailed(m.get('a@example.com')!)).toEqual({ plain: 'pit-a', keyIndex: 0 });
    expect(m.get('d@example.com')).toBe('v1:AAAA:BBBB:CCCC'); // undecryptable rows are never touched
  });

  it('refuses to run before CRM_TOKEN_ENC_KEY is set', async () => {
    setEnv({ ADMIN_PASSWORD: ADMIN });
    const p = plan([{ owner_email: 'a@example.com', token_encrypted: encryptSecret('x') }]);
    await expect(apply(p, memStore([]).store)).rejects.toThrow(/set it first/);
  });
});
