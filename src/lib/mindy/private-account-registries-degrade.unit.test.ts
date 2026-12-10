/**
 * MINDY_PRIVATE_ACCOUNT_REGISTRIES missing / malformed / present, with NODE_ENV=production (CI runs as `test`, where
 * an unset variable reads as empty; these cases stub production so the unset and malformed paths are exercised).
 * Each consumer fails closed in its OWN way; nothing on a request, billing or cron path throws.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readPrivateAccountRegistries, privateAccountRegistries } from './private-account-registries';
import { advocateStatus, advocateAccountsOrNull, getAdvocateName } from './advocate-accounts';
import { compStatus, isCampaignExcludedEmail, privateRegistriesAvailable, specialAccountStatus, isExcludedFromMetrics } from './campaign-exclusions';
import { revokeBlockReason } from '@/lib/billing/revoke-app-tier-on-cancel';
import { classifySpecialAccount, computeVerdict } from '@/lib/admin/member-grants';
import { metricsRegistryUnavailable, METRICS_REGISTRY_UNAVAILABLE } from './metrics-registry-guard';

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

describe('registry checksum (#3093 item 1)', () => {
  it('matching counts are accepted', () => {
    prod(JSON.stringify({ ...JSON.parse(VALID), counts: { advocates: 1, compTestimonial: 1, internalCanaries: 1 } }));
    expect(readPrivateAccountRegistries()).toMatchObject({ ok: true });
  });
});

describe.each([
  ['missing', undefined, 'missing'],
  ['malformed JSON', '{not json', 'malformed'],
  ['wrong shape', JSON.stringify({ advocates: [] }), 'malformed'],
  ['invalid email', JSON.stringify({ advocates: [{ email: 'nope' }], compTestimonial: ['c@example.org'], internalCanaries: ['k@example.org'] }), 'malformed'],
  ['counts mismatch (truncated paste)', JSON.stringify({ advocates: [{ email: 'a@example.org' }], compTestimonial: ['comp@example.org'], internalCanaries: ['canary@example.org'], counts: { advocates: 5, compTestimonial: 1, internalCanaries: 1 } }), 'malformed'],
  ['counts unexpected extra key', JSON.stringify({ advocates: [{ email: 'a@example.org' }], compTestimonial: ['comp@example.org'], internalCanaries: ['canary@example.org'], counts: { advocates: 1, compTestimonial: 1, internalCanaries: 1, canaries: 3 } }), 'malformed'],
  ['duplicate advocate (case/whitespace variant)', JSON.stringify({ advocates: [{ email: 'a@example.org' }, { email: ' A@example.org' }], compTestimonial: ['comp@example.org'], internalCanaries: ['canary@example.org'], counts: { advocates: 2, compTestimonial: 1, internalCanaries: 1 } }), 'malformed'],
  ['duplicate compTestimonial (case/whitespace variant)', JSON.stringify({ advocates: [{ email: 'a@example.org' }], compTestimonial: ['comp@example.org', ' COMP@example.org'], internalCanaries: ['canary@example.org'], counts: { advocates: 1, compTestimonial: 2, internalCanaries: 1 } }), 'malformed'],
  ['duplicate canary (case/whitespace variant)', JSON.stringify({ advocates: [{ email: 'a@example.org' }], compTestimonial: ['comp@example.org'], internalCanaries: ['canary@example.org', ' CANARY@example.org'], counts: { advocates: 1, compTestimonial: 1, internalCanaries: 2 } }), 'malformed'],
  ['counts not an object', JSON.stringify({ advocates: [{ email: 'a@example.org' }], compTestimonial: ['comp@example.org'], internalCanaries: ['canary@example.org'], counts: 3 }), 'malformed'],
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
    // admin member grants: labelled unknown, never "not special" or ordinary no-Stripe-payment verdict
    const special = classifySpecialAccount('someone@example.org');
    expect(special).toMatchObject({ isSpecial: false, kind: 'unknown' });
    const verdict = computeVerdict(
      { email: 'someone@example.org', found: true, accessBriefings: true, accessTeam: false, tier: 'pro' },
      { found: false },
      special,
    );
    expect(verdict).toMatchObject({
      level: 'warn',
      requiresReason: true,
      headline: expect.stringMatching(/registry unavailable/i),
    });
    expect(verdict.detail).toMatch(/cannot tell whether this is a complimentary account/i);
    // metrics: fail loudly (neither "exclude everyone = 0" nor "count advocates as customers")
    expect(() => isExcludedFromMetrics('someone@example.org')).toThrow(/MINDY_PRIVATE_ACCOUNT_REGISTRIES/);
  });
});

it.each(['advocates', 'compTestimonial', 'internalCanaries'] as const)(
  'treats a registry with an empty %s roster as malformed',
  (key) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    prod(JSON.stringify({ ...JSON.parse(VALID), [key]: [] }));
    expect(readPrivateAccountRegistries()).toEqual({ ok: false, reason: 'malformed' });
    expect(privateRegistriesAvailable()).toBe(false);
  },
);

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

describe('admin metrics: UNKNOWN on a registry outage, never a fallback number', () => {
  it('the guard answers 503 "unavailable" when the registry is missing or malformed, and nothing when it is valid', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const raw of [undefined, '{bad']) {
      prod(raw);
      const res = metricsRegistryUnavailable();
      expect(res?.status).toBe(503);
      expect(await res!.json()).toMatchObject({ success: false, error: METRICS_REGISTRY_UNAVAILABLE, unavailable: true });
      vi.unstubAllEnvs();
    }
    prod(VALID);
    expect(metricsRegistryUnavailable()).toBeNull();
  });

  // Every API route that reaches isExcludedFromMetrics (directly or through a metrics library) must call the guard,
  // so no enclosing catch can turn the throw into "count all" or "0". A new metrics route fails this until it does.
  const METRIC_LIBS = ['@/lib/customer-health/load', '@/lib/analytics/email-map-converter', '@/lib/activation/load', '@/lib/mindy/upgrade-intent'];
  const routes: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f === 'route.ts') routes.push(p);
    }
  };
  walk(join(process.cwd(), 'src', 'app', 'api'));
  const reaching = routes.filter((p) => {
    const src = readFileSync(p, 'utf8');
    return src.includes('isExcludedFromMetrics(') || METRIC_LIBS.some((l) => src.includes(`'${l}'`));
  });

  it('finds the known metric entry points (11 admin routes + 2 crons)', () => {
    expect(reaching.length).toBeGreaterThanOrEqual(13);
  });
  it.each(reaching.map((p) => [p.slice(p.indexOf('src/app/api/'))]))('%s calls the guard after auth', (rel) => {
    const src = read(rel);
    expect(src).toMatch(/const registryGate = metricsRegistryUnavailable\(\);[^\n]*\n\s*if \(registryGate\) return registryGate;/);
  });
  it('the admin pages show the unavailable message, not a number', () => {
    expect(read('src/app/admin/dashboard/page.tsx')).toMatch(/if \(res\.status === 503\) \{[\s\S]{0,300}setData\(null\);[\s\S]{0,120}setError\(body\.message/);
    expect(read('src/app/admin/launch-command-center/page.tsx')).toContain('setMrrGoalError(data.message || data.error');
    const memberUi = read('src/components/admin/MemberAccessSection.tsx');
    expect(memberUi).toContain("special?.kind === 'unknown'");
    expect(memberUi).toContain('Comp/advocate status unknown');
  });
  it('the webhook retries (503) ONLY for the registry-unknown case: app path at once, Pro Member path after FHC runs', () => {
    const src = read('src/app/api/stripe-webhook/route.ts');
    expect(src).toMatch(/detail === ADVOCATE_REGISTRY_UNAVAILABLE\) \{\s*\n\s*await alertRegistryRetry\('Mindy app', appEmail\);[\s\S]{0,600}processedEvents\.delete\(event\.id\);\s*\n\s*return NextResponse\.json\(\{ received: false, action: 'app_access_retry'/);
    expect(src).toMatch(/membershipRegistryRetry = true;\s*\n\s*await alertRegistryRetry\('Pro Member \(Mindy Pro\)', email\);/);
    expect(src).toMatch(/return (?:await )?fhcResponse\(\{ received: true, action: `fhc_access_\$\{plan\.action\}`, plan \}\);/);
  });
});

describe('#3093 hardening', () => {
  it('the zero-alert nudge preview reports UNKNOWN (null + reason), never 0, when the registry is unavailable', () => {
    const src = read('src/app/api/cron/zero-alert-nudge/route.ts');
    expect(src).toMatch(/eligibleZeroAlertPrefilled: registryKnown \? queue\.length : null,/);
    expect(src).toMatch(/eligibleUnknownReason: 'exclusion_registry_unavailable'/);
  });
  it('the registry-retry alert is deduplicated per day (shouldSendAlert + dedupe), not sent on every Stripe retry', () => {
    const src = read('src/app/api/stripe-webhook/route.ts');
    expect(src).toMatch(/const gate = supabase \? await shouldSendAlert\(supabase, key, fingerprint\)/);
    expect(src).toMatch(/dedupe: \{ key, fingerprint \},/);
  });
});

describe('#3098 review round', () => {
  it('setup-invite preview and nudge execute report UNKNOWN remaining counts on an outage, never 0', () => {
    expect(read('src/app/api/cron/setup-invite-batch/route.ts')).toMatch(/needsSetupRemaining: registryKnown \? queue\.length : null,/);
    expect(read('src/app/api/cron/zero-alert-nudge/route.ts')).toMatch(/remainingAfter: registryKnownAfter \? Math\.max\(0, queue\.length - sent\) : null,/);
  });
  it('B1: the registry case does not ALSO fire the undeduplicated check-failed alert on each redelivery', () => {
    expect(read('src/app/api/stripe-webhook/route.ts')).toMatch(/\n\s*else if \(memPlan\.action === 'kept' && memPlan\.keep === 'check_failed'\) await alertCheckFailed/);
  });
  it('B2: the FHC revoke audit row is recorded once per Stripe event (a replay does not duplicate it)', () => {
    expect(read('src/app/api/stripe-webhook/route.ts')).toMatch(/\.select\('id'\)\.eq\('capability', 'fhc_membership'\)\.eq\('metadata->>event_id', event\.id\)/);
  });
  it('B3: every list rule is documented next to the env var', () => {
    const src = read('src/lib/mindy/private-account-registries.ts');
    for (const l of ['advocates:', 'compTestimonial:', 'internalCanaries:']) expect(src).toContain(l);
    expect(src).toMatch(/NON-EMPTY/);
  });
});

describe('every campaign-exclusion caller that reports a count says UNKNOWN on an outage', () => {
  // Any route that filters through isCampaignExcludedEmail and reports a count must check registry availability, or
  // an outage (which excludes everyone) reads as a confident 0.
  const CALLERS = [
    'src/app/api/admin/beta-conversion/route.ts',
    'src/app/api/cron/bootcamp-lifetime-offer/route.ts',
    'src/app/api/cron/setup-invite-batch/route.ts',
    'src/app/api/cron/upgrade-drip/route.ts',
    'src/app/api/cron/zero-alert-nudge/route.ts',
  ];
  it('the list of callers is complete', () => {
    const found = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) return walk(p);
        return f === 'route.ts' && readFileSync(p, 'utf8').includes('isCampaignExcludedEmail(') ? [p.slice(p.indexOf('src/app/api/'))] : [];
      });
    })(join(process.cwd(), 'src', 'app', 'api')).sort();
    expect(found).toEqual([...CALLERS].sort());
  });
  it.each(CALLERS.map((c) => [c]))('%s checks registry availability', (rel) => {
    expect(read(rel)).toMatch(/privateRegistriesAvailable\(\)/);
  });
  it('previews null their counts and execute runs are partial (not success) on an outage', () => {
    expect(read('src/app/api/cron/upgrade-drip/route.ts')).toMatch(/dueThisRun: registryKnown \? queue\.length : null,/);
    expect(read('src/app/api/cron/upgrade-drip/route.ts')).toMatch(/success: registryKnown,/);
    expect(read('src/app/api/cron/bootcamp-lifetime-offer/route.ts')).toMatch(/bootcampLeads: registryKnown \? leads\.size : null,/);
    expect(read('src/app/api/cron/bootcamp-lifetime-offer/route.ts')).toMatch(/eligibleRemaining: registryKnown \? queue\.length : null,/);
    expect(read('src/app/api/cron/setup-invite-batch/route.ts')).toMatch(/success: registryKnownAfter,/);
    expect(read('src/app/api/cron/zero-alert-nudge/route.ts')).toMatch(/success: registryKnownAfter,/);
  });
});

// The repo-wide name+phone guard lives in src/lib/privacy/no-person-phone-in-repo.unit.test.ts.

