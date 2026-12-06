import { describe, expect, it } from 'vitest';
import { SYNTHETIC_HEALTH_EMAIL_RE, isReservedTestDomain, reservedDomainBlock, syntheticHealthCheckEmail } from './reserved-domains';

describe('reserved test domains (RFC 2606 / 6761)', () => {
  it('matches example.com|net|org (and subdomains) and the .test/.example/.invalid/.localhost TLDs', () => {
    for (const e of ['a@example.com', 'a@mail.example.org', 'a@example.net', 'a@x.test', 'a@foo.example', 'a@bar.invalid', 'a@x.localhost', 'A@EXAMPLE.COM'])
      expect(isReservedTestDomain(e), e).toBe(true);
  });
  it('never matches a real domain, including look-alikes', () => {
    for (const e of ['eric@getmindy.ai', 'a@example.co', 'a@myexample.com', 'a@example.com.au', 'a@test.govcongiants.com', 'a@notexample.org'])
      expect(isReservedTestDomain(e), e).toBe(false);
  });
});

describe('syntheticHealthCheckEmail', () => {
  it('is unique per run, on example.com, and matches the cleanup pattern', () => {
    const a = syntheticHealthCheckEmail('signup', 1_795_964_000_000, 0.123);
    const b = syntheticHealthCheckEmail('signup', 1_795_964_000_001, 0.456);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^health-signup-1795964000000-[a-z0-9]+@example\.com$/);
    expect(isReservedTestDomain(a)).toBe(true);
    expect(SYNTHETIC_HEALTH_EMAIL_RE.test(a)).toBe(true);
  });
  it('the cleanup pattern never matches a real address', () => {
    for (const e of ['eric@getmindy.ai', 'health-signup-1-a@example.com', 'health-signup-1795964000000-a@getmindy.ai', 'x@example.com'])
      expect(SYNTHETIC_HEALTH_EMAIL_RE.test(e), e).toBe(false);
  });
});

describe('reservedDomainBlock (the sendEmail guard)', () => {
  it('blocks a reserved domain in production and preview; never a real address; inert outside a deployment', () => {
    expect(reservedDomainBlock('health-signup-1@example.com', 'production')).toBe('reserved_test_domain');
    expect(reservedDomainBlock('a@x.test', 'preview')).toBe('reserved_test_domain');
    expect(reservedDomainBlock('eric@getmindy.ai', 'production')).toBeNull();
    expect(reservedDomainBlock('a@example.com', undefined)).toBeNull(); // unit tests mock Resend with example.com
  });
});
