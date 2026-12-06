import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/tool-errors', () => ({
  logToolError: vi.fn(() => Promise.resolve()),
  ToolNames: { AUTH_OAUTH: 'auth_oauth' },
  ErrorTypes: { VALIDATION: 'validation' },
}));

import { NextRequest } from 'next/server';
import { GET } from './route';

describe('/app/auth/callback native bounce', () => {
  it('web sign-in is unchanged (no bounce)', async () => {
    const res = await GET(new NextRequest('https://getmindy.ai/app/auth/callback?next=%2Fwelcome'));
    expect(new URL(res.headers.get('location')!).pathname).not.toBe('/app/auth/native-return');
  });

  it('native=1 bounces to native-return and drops the flag', async () => {
    const res = await GET(new NextRequest('https://getmindy.ai/app/auth/callback?native=1&next=%2Fwelcome'));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.pathname).toBe('/app/auth/native-return');
    const to = loc.searchParams.get('to')!;
    expect(to.startsWith('/')).toBe(true);
    expect(to).not.toContain('native=');
  });

  it('the PKCE code is lifted out of the destination and passed on its own', async () => {
    const res = await GET(new NextRequest('https://getmindy.ai/app/auth/callback?native=1&next=%2Fwelcome&code=abc12345-6789'));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.pathname).toBe('/app/auth/native-return');
    expect(loc.searchParams.get('code')).toBe('abc12345-6789');
    expect(loc.searchParams.get('to')).not.toContain('code=');
  });

  it('web sign-in still forwards its code to the destination (unchanged)', async () => {
    const res = await GET(new NextRequest('https://getmindy.ai/app/auth/callback?next=%2Fwelcome&code=abc12345-6789'));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.pathname).not.toBe('/app/auth/native-return');
    expect(loc.searchParams.get('code')).toBe('abc12345-6789');
  });

  it('native OAuth errors also come back to the app', async () => {
    const res = await GET(new NextRequest('https://getmindy.ai/app/auth/callback?native=1&error=access_denied&error_description=nope'));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.pathname).toBe('/app/auth/native-return');
    expect(loc.searchParams.get('to')!.startsWith('/app/sign-in-help')).toBe(true);
    expect(loc.searchParams.get('code')).toBeNull();
  });

  it('native OAuth errors keep provider reference codes (e.g. AADSTS65001) inside to, never lifted as a PKCE code', async () => {
    const res = await GET(new NextRequest(
      'https://getmindy.ai/app/auth/callback?native=1&error=access_denied&error_description=AADSTS65001%3A+The+user+or+administrator+has+not+consented',
    ));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.pathname).toBe('/app/auth/native-return');
    expect(loc.searchParams.get('code')).toBeNull();
    const to = loc.searchParams.get('to')!;
    expect(to.startsWith('/app/sign-in-help')).toBe(true);
    expect(to).toContain('code=AADSTS65001');
  });
});
