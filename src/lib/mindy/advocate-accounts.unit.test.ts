import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advocateAccounts, getAdvocateName, isAdvocateAccount } from './advocate-accounts';

describe('private advocate registry', () => {
  beforeEach(() => {
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', JSON.stringify({
      advocates: [{ email: '  DEMO-OPERATOR@example.com  ', name: 'Demo Operator' }],
      compTestimonial: ['comp@example.org'],
      internalCanaries: ['canary@example.org'],
    }));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses the configured demo account and preserves its display name', () => {
    expect(advocateAccounts()).toEqual([{ email: 'demo-operator@example.com', name: 'Demo Operator' }]);
    expect(isAdvocateAccount(' DEMO-OPERATOR@EXAMPLE.COM ')).toBe(true);
    expect(getAdvocateName(' DEMO-OPERATOR@EXAMPLE.COM ')).toBe('Demo Operator');
    expect(isAdvocateAccount('signup-only@example.com')).toBe(false);
    expect(isAdvocateAccount('someone@example.com')).toBe(false);
    expect(isAdvocateAccount('')).toBe(false);
    expect(isAdvocateAccount(undefined)).toBe(false);
    expect(isAdvocateAccount(null)).toBe(false);
  });

  it('rejects malformed configuration without including private input in the error', () => {
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', '{private');
    expect(() => advocateAccounts()).toThrow(/^MINDY_PRIVATE_ACCOUNT_REGISTRIES is malformed$/);
  });

  it('fails closed when production configuration is missing', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', undefined);
    expect(() => advocateAccounts()).toThrow('MINDY_PRIVATE_ACCOUNT_REGISTRIES is missing');
  });
});
