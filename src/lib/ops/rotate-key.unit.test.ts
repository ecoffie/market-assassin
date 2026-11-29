/**
 * Rotation runner: the order is mint → write → deploy → health → revoke; the old key is never revoked unless health
 * passed; any failure stops everything; a key value never appears in the report.
 */
import { describe, expect, it, vi } from 'vitest';
import { PROVIDERS, redact, rotate, type Steps } from './rotate-key';

const SECRET = 're_NEWSECRETVALUE_1234567890abcdef';

function steps(over: Partial<Steps> = {}): Steps & { calls: string[] } {
  const calls: string[] = [];
  const s: Steps = {
    mint: vi.fn(async () => { calls.push('mint'); return { value: SECRET, id: 'key_new' }; }),
    writeSecret: vi.fn(async (env: string) => { calls.push(`write:${env}`); }),
    waitForDeploy: vi.fn(async () => { calls.push('deploy'); return { dpl: 'dpl_1' }; }),
    health: vi.fn(async () => { calls.push('health'); return 'pass' as const; }),
    revoke: vi.fn(async (id: string) => { calls.push(`revoke:${id}`); }),
    now: () => '2026-11-29T10:00:00.000Z',
    ...over,
  };
  return Object.assign(s, { calls });
}

describe('rotate (resend, api mode)', () => {
  it('runs in order and revokes the named OLD key only after health passes', async () => {
    const s = steps();
    const r = await rotate(PROVIDERS.resend!, s, { revokeOldId: 'key_old' });
    expect(s.calls).toEqual(['mint', 'write:RESEND_API_KEY', 'deploy', 'health', 'revoke:key_old']);
    expect(r).toMatchObject({ completed: ['mint', 'write', 'deploy', 'health', 'revoke'], stopped_at: null, new_key_id: 'key_new', revoked_id: 'key_old' });
    expect(s.waitForDeploy).toHaveBeenCalledWith('2026-11-29T10:00:00.000Z'); // waits for a build after the write
  });

  it('health not pass → stops, never revokes, and says how to roll back', async () => {
    for (const h of ['fail', 'unknown'] as const) {
      const s = steps({ health: vi.fn(async () => h) });
      const r = await rotate(PROVIDERS.resend!, s, { revokeOldId: 'key_old' });
      expect(s.revoke).not.toHaveBeenCalled();
      expect(r.stopped_at).toBe('health');
      expect(r.next).toMatch(/NOT revoked/);
    }
  });

  it('no deploy within the timeout → stops before health, old key untouched', async () => {
    const s = steps({ waitForDeploy: vi.fn(async () => { throw new Error('timeout'); }) });
    const r = await rotate(PROVIDERS.resend!, s, { revokeOldId: 'key_old' });
    expect(s.health).not.toHaveBeenCalled();
    expect(s.revoke).not.toHaveBeenCalled();
    expect(r.next).toMatch(/next release build; a manual deploy needs Eric's OK \(release rule 15\)/);
  });

  it('a failed secret write stops before any deploy wait; the report says the new key exists at the provider', async () => {
    const s = steps({ writeSecret: vi.fn(async () => { throw new Error(`vercel failed for value ${SECRET}`); }) });
    const r = await rotate(PROVIDERS.resend!, s, { revokeOldId: 'key_old' });
    expect(r.stopped_at).toBe('write');
    expect(r.next).toMatch(/key_new exists at the provider/);
    expect(s.waitForDeploy).not.toHaveBeenCalled();
  });

  it('without --revoke-old-id it stops after a passing health check; it refuses to revoke the NEW key', async () => {
    const a = await rotate(PROVIDERS.resend!, steps(), { revokeOldId: null });
    expect(a).toMatchObject({ completed: ['mint', 'write', 'deploy', 'health'], stopped_at: 'revoke' });
    const s = steps();
    const b = await rotate(PROVIDERS.resend!, s, { revokeOldId: 'key_new' });
    expect(b.reason).toMatch(/NEW key/);
    expect(s.revoke).not.toHaveBeenCalled();
  });

  it('the secret never appears in any report, even when a step throws with it in the message', async () => {
    const leaky = steps({ writeSecret: vi.fn(async () => { throw new Error(`boom ${SECRET} and prefix ${SECRET.slice(0, 8)}`); }) });
    const r = await rotate(PROVIDERS.resend!, leaky, { revokeOldId: 'key_old' });
    const blob = JSON.stringify(r);
    expect(blob).not.toContain(SECRET);
    expect(blob).not.toContain(SECRET.slice(0, 8));
    const ok = JSON.stringify(await rotate(PROVIDERS.resend!, steps(), { revokeOldId: 'key_old' }));
    expect(ok).not.toContain(SECRET);
  });
});

describe('providers', () => {
  it('only Resend is automated; the rest are checklists that end in --verify', () => {
    expect(Object.values(PROVIDERS).filter((p) => p.mode === 'api').map((p) => p.credential)).toEqual(['resend']);
    for (const p of Object.values(PROVIDERS).filter((x) => x.mode === 'checklist')) {
      expect(p.checklist.join(' ')).toMatch(/flag-set|--verify|Console|Dashboard/);
      // Checklists never tell anyone to paste a key into chat, a PR or argv.
      expect(p.checklist.join(' ')).not.toMatch(/(?<!not )paste (it|the key) (into|in) (chat|the PR)/i);
    }
  });

  it('redact removes the value and its prefix', () => {
    expect(redact(`a ${SECRET} b ${SECRET.slice(0, 8)}`, SECRET)).toBe('a [redacted] b [redacted]');
    expect(redact('nothing', null)).toBe('nothing');
  });

  it('no checklist or message tells anyone to deploy production directly (release rule 15)', () => {
    for (const p of Object.values(PROVIDERS)) expect(p.checklist.join(' ')).not.toMatch(/\b[Dd]eploy production\b|, deploy,/);
  });
});
