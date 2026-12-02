/**
 * A completed /welcome/company that skips the NAICS suggestions writes
 * user_business_profiles and leaves user_notification_settings.naics_codes empty.
 * /api/access/check used to treat that as needsOnboarding forever, so a bare /app
 * in a new browser (no mindy_welcome_chosen) sent the account back to /welcome.
 *
 * Fixtures only. The handler runs against an in-memory table. Alert eligibility
 * stays on NAICS/keywords — this file does not widen those checks.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import vm from 'node:vm';
import { SIGNED_IN_APP_REDIRECT_JS } from '@/app/opportunity-map/app-shell';
import { shouldRouteToWelcome, WELCOME_CHOSEN_KEY } from '@/lib/mindy/welcome-gate';
import { onboardingRedirectPath } from '@/lib/mindy/sign-in-return';
import { hasDailyTargeting } from '@/lib/alerts/daily-pending';
import { hasNoProfileAtAll, userNeedsMindySetup } from '@/lib/alerts/profile-setup';

type Row = Record<string, unknown>;
const db: { settings: Row[]; business: Row[]; failTable: string | null; errorTable: string | null } = {
  settings: [],
  business: [],
  failTable: null,
  errorTable: null,
};

const TRIAL_ENDS = '2026-12-15T00:00:00.000Z';
const SKIPPED = 'skipped-naics@example.com';
const NEITHER = 'no-profile@example.com';
const CODES = 'has-codes@example.com';

function table(name: string) {
  if (db.failTable === name) throw new Error(`fixture refused ${name}`);
  const rows = name === 'user_notification_settings' ? db.settings
    : name === 'user_business_profiles' ? db.business
    : [];
  const filters: Array<(r: Row) => boolean> = [];
  const q: Record<string, unknown> = {
    select() { return q; },
    eq(column: string, value: unknown) { filters.push((r) => r[column] === value); return q; },
    maybeSingle() {
      if (db.errorTable === name) return Promise.resolve({ data: null, error: { message: 'timeout' } });
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      return Promise.resolve({ data: hit[0] ?? null, error: null });
    },
  };
  return q;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (name: string) => table(name) }) }));
vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => ({ ok: true as const }),
}));
vi.mock('@/lib/api-auth', () => ({
  verifyMIAccess: async () => ({ tier: 'free', isStaff: false, staffRole: 'none', sources: {} }),
  canSeePrototypeSurfaces: () => false,
}));
vi.mock('@/lib/access/resolve-access', () => ({
  resolveAccess: async () => ({ level: 'pro', trialEndsAt: TRIAL_ENDS, source: 'trial' }),
}));
vi.mock('@/lib/mindy/coach-access', () => ({
  resolveCoachAccess: async () => ({
    allowed: false, reason: 'not_coach', canAddClients: false, maxClients: 0, upgradeRequired: null,
  }),
}));

const { GET } = await import('./route');

async function check(email: string) {
  const res = await GET(new NextRequest(`https://getmindy.ai/api/access/check?email=${encodeURIComponent(email)}`));
  const body = await res.json();
  return { status: res.status, body };
}

function fakeToken(email: string): string {
  const b64 = Buffer.from(JSON.stringify({ email, exp: Date.now() + 86_400_000 })).toString('base64url');
  return `${b64}.sig`;
}

/** The standalone map's signed-in hop. localStorage has the session and no welcome-choice flag. */
function mapRedirectFor(token: string | null): string | null {
  const body = SIGNED_IN_APP_REDIRECT_JS.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  let target: string | null = null;
  const win: Record<string, unknown> = {};
  win.top = win;
  win.self = win;
  const storage = new Map<string, string>();
  if (token) storage.set('mi_beta_auth_token', token);
  vm.runInContext(body, vm.createContext({
    window: win,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    },
    location: { search: '', hash: '', replace: (u: string) => { target = u; } },
    Date, JSON, String, Number,
  }));
  expect(storage.has(WELCOME_CHOSEN_KEY)).toBe(false);
  return target;
}

beforeEach(() => {
  db.settings = [];
  db.business = [];
  db.failTable = null;
  db.errorTable = null;
});

describe('needsOnboarding after a skipped NAICS step', () => {
  it('is false for a business profile with empty naics_codes, and true when neither exists', async () => {
    const neither = await check(NEITHER);
    expect(neither.status).toBe(200);
    expect(neither.body.success).toBe(true);
    expect(neither.body.needsOnboarding).toBe(true);
    expect(neither.body.tier).toBe('pro');
    expect(neither.body.trialEndsAt).toBe(TRIAL_ENDS);
    expect(neither.body.accessSource).toBe('trial');
    expect(neither.body.access.mi_pro).toBe(true);

    db.settings = [{ user_email: SKIPPED, naics_codes: [] }];
    db.business = [{ user_email: SKIPPED, business_description: 'We build fences' }];
    const empty = await check(SKIPPED);
    expect(empty.status).toBe(200);
    expect(empty.body.needsOnboarding).toBe(false);
    expect(empty.body.tier).toBe('pro');
    expect(empty.body.trialEndsAt).toBe(TRIAL_ENDS);
    expect(empty.body.access.mi_pro).toBe(true);

    // Skip writes the description and does not touch naics, so the column stays null
    // and there may be no settings row at all.
    db.settings = [{ user_email: SKIPPED, naics_codes: null }];
    const nulled = await check(SKIPPED);
    expect(nulled.body.needsOnboarding).toBe(false);

    db.settings = [];
    const profileOnly = await check(SKIPPED);
    expect(profileOnly.body.needsOnboarding).toBe(false);
  });

  it('a blank or whitespace description with empty NAICS still needs onboarding', async () => {
    db.settings = [{ user_email: SKIPPED, naics_codes: [] }];
    for (const business_description of ['', '   \n\t', null]) {
      db.business = [{ user_email: SKIPPED, business_description }];
      const res = await check(SKIPPED);
      expect(res.body.needsOnboarding, JSON.stringify(business_description)).toBe(true);
      expect(res.body.tier).toBe('pro');
    }
  });

  it('a non-empty NAICS list still counts, with no business-profile row', async () => {
    db.settings = [{ user_email: CODES, naics_codes: ['238990'] }];
    db.business = [{ user_email: CODES, business_description: '   ' }];
    const coded = await check(CODES);
    expect(coded.body.needsOnboarding).toBe(false);
    expect(coded.body.tier).toBe('pro');
  });

  it('a failed settings read does not force onboarding', async () => {
    db.errorTable = 'user_notification_settings';
    const res = await check(NEITHER);
    expect(res.status).toBe(200);
    expect(res.body.needsOnboarding).toBe(false);
    expect(res.body.tier).toBe('pro');
    expect(res.body.access.mi_pro).toBe(true);
  });

  it('a profile lookup that throws or errors does not force onboarding', async () => {
    db.settings = [{ user_email: SKIPPED, naics_codes: [] }];
    db.business = [{ user_email: SKIPPED, business_description: 'We build fences' }];
    db.failTable = 'user_business_profiles';
    const thrown = await check(SKIPPED);
    expect(thrown.body.needsOnboarding).toBe(false);

    db.failTable = null;
    db.errorTable = 'user_business_profiles';
    const errored = await check(SKIPPED);
    expect(errored.body.needsOnboarding).toBe(false);
    expect(errored.body.tier).toBe('pro');
  });
});

describe('welcome → map → /app?panel=map for a skipped-NAICS account with no choice flag', () => {
  it('ends on /app?panel=map and never /welcome', async () => {
    db.settings = [{ user_email: SKIPPED, naics_codes: [] }];
    db.business = [{ user_email: SKIPPED, business_description: 'We build fences' }];

    const hopped = mapRedirectFor(fakeToken(SKIPPED));
    expect(hopped).toBe('/app?panel=map');
    const target = new URL(hopped!, 'https://getmindy.ai');

    const access = await check(SKIPPED);
    expect(access.body.needsOnboarding).toBe(false);

    const toWelcome = shouldRouteToWelcome({
      needsOnboarding: access.body.needsOnboarding,
      pathname: target.pathname,
      search: target.search,
      chosen: false,
    });
    const terminal = toWelcome ? onboardingRedirectPath(null) : `${target.pathname}${target.search}`;
    expect(terminal).toBe('/app?panel=map');
    expect(terminal).not.toContain('welcome');
    expect(onboardingRedirectPath(null)).toBe('/welcome');

    // The same account opening bare /app in a browser that never stored a choice
    // stays in the app. #2901 only bypassed ?panel= and mindy_welcome_chosen.
    expect(shouldRouteToWelcome({
      needsOnboarding: access.body.needsOnboarding,
      pathname: '/app',
      search: '',
      chosen: false,
    })).toBe(false);
  });
});

describe('alert eligibility is unchanged for an empty NAICS list', () => {
  const empty = { naics_codes: [] as string[], keywords: [] as string[] };

  it('daily alerts and setup nudges still treat empty codes as not targeted', () => {
    expect(hasDailyTargeting(empty)).toBe(false);
    expect(hasNoProfileAtAll(empty)).toBe(true);
    expect(userNeedsMindySetup(empty)).toBe(true);
  });
});
