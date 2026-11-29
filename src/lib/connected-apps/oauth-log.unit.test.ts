import { describe, it, expect, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { flowRef, logOAuth, ownerFields, reasonCode, returnPath, sanitizeProviderText, setOAuthLoggerForTest } from './oauth-log';

afterEach(() => setOAuthLoggerForTest(null));

describe('oauth-log', () => {
  it('owner reference is a 12-char sha256 prefix plus the domain, never the address', () => {
    const f = ownerFields(' Branden@Example.com ');
    expect(f.owner_ref).toBe(crypto.createHash('sha256').update('branden@example.com').digest('hex').slice(0, 12));
    expect(f.owner_domain).toBe('example.com');
    expect(JSON.stringify(f)).not.toContain('branden');
    expect(ownerFields('')).toEqual({});
  });

  it('flow reference is stable for the same state and never the state itself', () => {
    expect(flowRef('abc.def')).toBe(flowRef('abc.def'));
    expect(flowRef('abc.def')).not.toBe(flowRef('abc.deg'));
    expect(flowRef('abc.def')).toHaveLength(12);
    expect(flowRef(null)).toBeUndefined();
  });

  it('return path drops the query', () => {
    expect(returnPath('/opportunity-map?opp=1&token=x')).toBe('/opportunity-map');
    expect(returnPath('/app?panel=ask')).toBe('/app');
    expect(returnPath(undefined)).toBeUndefined();
  });

  it('reason codes keep only code characters and are capped', () => {
    expect(reasonCode('access_denied')).toBe('access_denied');
    expect(reasonCode('<script>x</script>')).not.toMatch(/[<>/]/);
    expect(reasonCode('x'.repeat(200))).toHaveLength(60);
    expect(reasonCode('')).toBe('unknown');
  });

  it('provider text keeps AADSTS codes and sentences, masks emails, token-shaped strings and control characters', () => {
    expect(sanitizeProviderText('AADSTS65001: The user or administrator has not consented.')).toBe('AADSTS65001: The user or administrator has not consented.');
    const s = sanitizeProviderText('user a.b@acme.com\nused ya29.a0AfH6SMBx1234567890abcdefghijklmnop and 1//0gLongRefreshTokenValue1234567890')!;
    expect(s).not.toContain('a.b@acme.com');
    expect(s).toContain('[email]');
    expect(s).not.toContain('ya29');
    expect(s).not.toContain('1//0g');
    expect(s).not.toMatch(/\n/);
    expect(sanitizeProviderText('x '.repeat(400))!.length).toBeLessThanOrEqual(300);
    expect(sanitizeProviderText(undefined)).toBeUndefined();
    expect(sanitizeProviderText('   ')).toBeUndefined();
  });

  it('one JSON line; ok at info, a cancel at warn, other failures at error; empty fields dropped', () => {
    const lines: Array<[string, string]> = [];
    setOAuthLoggerForTest((l, lvl) => lines.push([l, lvl]));
    logOAuth({ step: 'callback', outcome: 'ok', stage: 'connected', provider: 'google', granted_scopes: [] });
    logOAuth({ step: 'callback', outcome: 'error', stage: 'provider_redirect', reason: 'access_denied' });
    logOAuth({ step: 'callback', outcome: 'error', stage: 'token_exchange', reason: 'invalid_grant', provider_detail: undefined });
    expect(lines.map((l) => l[1])).toEqual(['info', 'warn', 'error']);
    const first = JSON.parse(lines[0][0]);
    expect(first).toEqual({ event: 'connected_apps.oauth', step: 'callback', outcome: 'ok', stage: 'connected', provider: 'google' });
    expect(JSON.parse(lines[2][0])).not.toHaveProperty('provider_detail');
  });

  it('a throwing logger never breaks the flow', () => {
    setOAuthLoggerForTest(() => { throw new Error('log sink down'); });
    expect(() => logOAuth({ step: 'start', outcome: 'ok', stage: 'consent_url' })).not.toThrow();
  });
});
