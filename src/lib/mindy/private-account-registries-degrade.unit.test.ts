/**
 * MINDY_PRIVATE_ACCOUNT_REGISTRIES missing / malformed / present, with NODE_ENV=production (CI runs as `test`, where
 * an unset variable reads as empty; these cases stub production so the unset and malformed paths are exercised).
 * Each consumer fails closed in its OWN way; nothing on a request, billing or cron path throws.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { readPrivateAccountRegistries, privateAccountRegistries } from './private-account-registries';
import { advocateStatus, advocateAccountsOrNull, getAdvocateName } from './advocate-accounts';
import { compStatus, isCampaignExcludedEmail, privateRegistriesAvailable, specialAccountStatus, isExcludedFromMetrics } from './campaign-exclusions';
import { revokeBlockReason } from '@/lib/billing/revoke-app-tier-on-cancel';
import { classifySpecialAccount } from '@/lib/admin/member-grants';

const VALID = JSON.stringify({
  advocates: [{ email: 'Advocate@Example.org', name: 'Pat' }],
  compTestimonial: ['comp@example.org'],
  internalCanaries: ['canary@example.org'],
});
const prod = (raw: string | undefined) => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', raw ?? '');
};
const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, 'utf8');
const guardFacts = (email: string) => ({
  email, otherLiveAppSub: false, prepaidLive: false, purchases: [], classificationAccess: null, manualGrant: false, teamSeat: false,
});

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe.each([
  ['missing', undefined, 'missing'],
  ['malformed JSON', '{not json', 'malformed'],
  ['wrong shape', JSON.stringify({ advocates: [] }), 'malformed'],
  ['invalid email', JSON.stringify({ advocates: [{ email: 'nope' }], compTestimonial: [], internalCanaries: [] }), 'malformed'],
])('registry %s (production)', (_label, raw, reason) => {
  it('the safe read never throws and reports the reason; operator scripts still throw', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    prod(raw);
    expect(readPrivateAccountRegistries()).toEqual({ ok: false, reason });
    expect(() => privateAccountRegistries()).toThrow(/MINDY_PRIVATE_ACCOUNT_REGISTRIES is (missing|malformed)/);
  });
  it('each consumer degrades in its own way', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    prod(raw);
    expect(privateRegistriesAvailable()).toBe(false);
    // statuses are UNKNOWN (null), never "no"
    expect(advocateStatus('someone@example.org')).toBeNull();
    expect(compStatus('someone@example.org')).toBeNull();
    expect(advocateAccountsOrNull()).toBeNull();
    expect(getAdvocateName('someone@example.org')).toBeUndefined();
    expect(specialAccountStatus('someone@example.org')).toBeNull();
    // campaigns: unknown = excluded (nothing is sent)
    expect(isCampaignExcludedEmail('someone@example.org')).toBe(true);
    // revoke guard: unknown BLOCKS the revoke (never silently revokes an advocate's comp Pro)
    expect(revokeBlockReason(guardFacts('someone@example.org'))).toBe('guard_unknown:advocate_registry');
    // admin member grants: labelled unknown, never "not special"
    expect(classifySpecialAccount('someone@example.org')).toMatchObject({ isSpecial: false, kind: 'unknown' });
    // metrics: fail loudly (neither "exclude everyone = 0" nor "count advocates as customers")
    expect(() => isExcludedFromMetrics('someone@example.org')).toThrow(/MINDY_PRIVATE_ACCOUNT_REGISTRIES/);
  });
});

describe('registry present and valid (production)', () => {
  it('behaves exactly as the old lists did', () => {
    prod(VALID);
    expect(readPrivateAccountRegistries().ok).toBe(true);
    expect(advocateStatus('advocate@example.org')).toBe(true);
    expect(getAdvocateName('ADVOCATE@example.org')).toBe('Pat');
    expect(advocateStatus('someone@example.org')).toBe(false);
    expect(compStatus('comp@example.org')).toBe(true);
    expect(specialAccountStatus('canary@example.org')).toBe(true);
    expect(isCampaignExcludedEmail('someone@example.org')).toBe(false);
    expect(isCampaignExcludedEmail('comp@example.org')).toBe(true);
    expect(revokeBlockReason(guardFacts('advocate@example.org'))).toBe('advocate_account');
    expect(revokeBlockReason(guardFacts('someone@example.org'))).not.toBe('guard_unknown:advocate_registry');
    expect(classifySpecialAccount('advocate@example.org')).toMatchObject({ isSpecial: true, kind: 'advocate', name: 'Pat' });
    expect(isExcludedFromMetrics('someone@example.org')).toBe(false);
  });
});

describe('request, billing and cron wiring (source checks)', () => {
  it('the Stripe webhook passes the null-able status (unknown keeps access)', () => {
    const src = read('src/app/api/stripe-webhook/route.ts');
    expect(src.match(/isAdvocate: \(e\) => advocateStatus\(e\)/g)?.length).toBe(2);
    expect(src).not.toMatch(/isAdvocateAccount\(/);
  });
  it('the credit-grant cron skips ONLY the advocate segment when the registry is unavailable', () => {
    const src = read('src/app/api/cron/grant-mcp-pro-credits/route.ts');
    expect(src).toMatch(/const advocates = advocateAccountsOrNull\(\);/);
    expect(src).toMatch(/for \(const \{ email \} of advocates \?\? \[\]\)/);
  });
  it('member lookup shows unknown flags and makes no offer; entitlement sources report the read incomplete', () => {
    expect(read('src/app/api/admin/member-lookup/route.ts')).toMatch(/if \(flags\.advocate === null \|\| flags\.comp === null\) return \{ tier: 'unknown'/);
    expect(read('src/lib/entitlements/sources.ts')).toMatch(/if \(advocateIs === null\) failures\.push\('advocate_registry'\);/);
  });
  it('the beta-conversion metric answers 503 instead of counting with an unknown exclusion list', () => {
    expect(read('src/app/api/admin/beta-conversion/route.ts')).toMatch(/if \(!privateRegistriesAvailable\(\)\) \{\s*\n\s*return NextResponse\.json\(\{ success: false, error: 'exclusion_registry_unavailable' \}, \{ status: 503 \}\);/);
  });
});
