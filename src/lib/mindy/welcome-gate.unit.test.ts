/**
 * /welcome → "Open the Map" must STAY on the map for a signed-in new account (2026-12-01).
 *
 * The loop: /welcome → /opportunity-map → (signed in) /app?panel=map → needsOnboarding → /welcome.
 * These tests replay the real hop the map makes (SIGNED_IN_APP_REDIRECT_JS, executed) and feed its
 * destination to the /app gate, so the chain itself is under test, not just each link.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { SIGNED_IN_APP_REDIRECT_JS } from '@/app/opportunity-map/app-shell';
import {
  appUrlNamesDestination,
  encodeWelcomeChosen,
  shouldRouteToWelcome,
  WELCOME_CHOSEN_KEY,
  welcomeChosenBy,
} from './welcome-gate';

const NEW_USER = 'new.account@example.com';

function fakeToken(email: string): string {
  const b64 = Buffer.from(JSON.stringify({ email, exp: Date.now() + 86_400_000 })).toString('base64url');
  return `${b64}.sig`;
}

/** Run the map's signed-in redirect script for a standalone map URL; return where it sends the user. */
function mapRedirectFor(search: string, token: string | null): string | null {
  const body = SIGNED_IN_APP_REDIRECT_JS.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  let target: string | null = null;
  const win: Record<string, unknown> = {};
  win.top = win;
  win.self = win;
  const ctx = vm.createContext({
    window: win,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    localStorage: { getItem: (k: string) => (k === 'mi_beta_auth_token' ? token : null) },
    location: { search, hash: '', replace: (u: string) => { target = u; } },
    Date, JSON, String, Number,
  });
  vm.runInContext(body, ctx);
  return target;
}

describe('the reported loop: signed-in new account opens the Map from /welcome', () => {
  it('the map hands a signed-in visitor to /app?panel=map (the hop that met the gate)', () => {
    expect(mapRedirectFor('', fakeToken(NEW_USER))).toBe('/app?panel=map');
    expect(mapRedirectFor('', null)).toBeNull(); // signed out: stays — why the signed-out repro passed
  });

  it('/app does NOT send that arrival back to /welcome, even with no profile and no choice stored', () => {
    const target = new URL(mapRedirectFor('', fakeToken(NEW_USER))!, 'https://getmindy.ai');
    expect(shouldRouteToWelcome({
      needsOnboarding: true,
      pathname: target.pathname,
      search: target.search,
      chosen: false,
    })).toBe(false);
  });

  it('a map link carrying a record (?opp=) is not swallowed either', () => {
    const target = new URL(mapRedirectFor('?opp=abc123', fakeToken(NEW_USER))!, 'https://getmindy.ai');
    expect(target.search).toBe('?panel=map&opp=abc123');
    expect(shouldRouteToWelcome({ needsOnboarding: true, pathname: target.pathname, search: target.search, chosen: false })).toBe(false);
  });
});

describe('the router still catches an account that arrived with no intent', () => {
  it('bare /app, no profile, nothing chosen → /welcome (unchanged)', () => {
    expect(shouldRouteToWelcome({ needsOnboarding: true, pathname: '/app', search: '', chosen: false })).toBe(true);
  });
  it('/app?next=… still goes through /welcome, which carries next (existing contract)', () => {
    expect(shouldRouteToWelcome({ needsOnboarding: true, pathname: '/app', search: '?next=%2Flearn', chosen: false })).toBe(true);
  });
  it('a profiled account never goes, and /app/onboarding never re-routes', () => {
    expect(shouldRouteToWelcome({ needsOnboarding: false, pathname: '/app', search: '', chosen: false })).toBe(false);
    expect(shouldRouteToWelcome({ needsOnboarding: true, pathname: '/app/onboarding', search: '', chosen: false })).toBe(false);
  });
  it('an empty ?panel= is not a destination', () => {
    expect(appUrlNamesDestination('?panel=')).toBe(false);
    expect(appUrlNamesDestination('?panel=vault')).toBe(true);
  });
});

describe('once chosen, never routed back', () => {
  it('a choice made as this account counts; bare /app then stays in the app', () => {
    const stored = encodeWelcomeChosen(NEW_USER.toUpperCase(), 'explore_map', 1);
    expect(welcomeChosenBy(stored, NEW_USER)).toBe(true);
    expect(shouldRouteToWelcome({ needsOnboarding: true, pathname: '/app', search: '', chosen: true })).toBe(false);
  });
  it('a choice made before /welcome knew the user counts for whoever signs in', () => {
    expect(welcomeChosenBy(encodeWelcomeChosen(null, 'connect_mcp', 1), NEW_USER)).toBe(true);
  });
  it('another account\'s choice, junk, or nothing does not count', () => {
    expect(welcomeChosenBy(encodeWelcomeChosen('someone.else@example.com', 'explore_map', 1), NEW_USER)).toBe(false);
    expect(welcomeChosenBy('not json', NEW_USER)).toBe(false);
    expect(welcomeChosenBy(JSON.stringify({ email: null }), NEW_USER)).toBe(false);
    expect(welcomeChosenBy(null, NEW_USER)).toBe(false);
  });
});

describe('wiring', () => {
  const app = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
  const link = readFileSync(join(process.cwd(), 'src/app/welcome/choice-link.tsx'), 'utf8');
  it('/app decides through the shared gate with the live URL and the stored choice', () => {
    expect(app).toContain('shouldRouteToWelcome({');
    expect(app).toContain('search: window.location.search,');
    expect(app).toContain('welcomeChosenBy(localStorage.getItem(WELCOME_CHOSEN_KEY), userEmail)');
    expect(app).not.toMatch(/accessData\?\.needsOnboarding\s*\n\s*&& typeof window/);
  });
  it('every /welcome choice records the marker before navigating', () => {
    expect(link).toContain(`localStorage.setItem(WELCOME_CHOSEN_KEY, encodeWelcomeChosen(`);
    expect(WELCOME_CHOSEN_KEY).toBe('mindy_welcome_chosen');
  });
});
