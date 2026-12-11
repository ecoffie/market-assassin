import { describe, it, expect } from 'vitest';
import { safeReturnPath, withNativeFlag, nativeReturnUrl, isNativeApp } from './platform';
import { dailyAlertMessage } from '@/lib/push/messages';

describe('native app helpers', () => {
  it('only follows same-site relative paths', () => {
    expect(safeReturnPath('/welcome?x=1')).toBe('/welcome?x=1');
    for (const bad of ['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)', '', null, undefined, '/a\nb']) {
      expect(safeReturnPath(bad as string)).toBe('/app');
    }
  });

  it('rejects fragments, backslashes and DEL so tokens cannot ride a return path', () => {
    for (const bad of ['/welcome#access_token=abc', '/app#', '/a\\b', '/a\u007fb', '/a\u0000b']) {
      expect(safeReturnPath(bad)).toBe('/app');
    }
    expect(safeReturnPath(decodeURIComponent('%2Fapp%23access_token%3Dx%26refresh_token%3Dy'))).toBe('/app');
    expect(nativeReturnUrl('/welcome#access_token=abc', null)).toBe('ai.getmindy.app://auth?to=%2Fapp');
    expect(nativeReturnUrl('/welcome#access_token=abc', null)).not.toMatch(/%23|#/);
  });

  it('adds native=1 and keeps existing params', () => {
    const u = new URL(withNativeFlag('https://getmindy.ai/app/auth/callback?next=%2Fwelcome'));
    expect(u.searchParams.get('native')).toBe('1');
    expect(u.searchParams.get('next')).toBe('/welcome');
  });

  it('deep link carries only a safe path and a one-time code, never a fragment or token', () => {
    expect(nativeReturnUrl('/welcome', 'abc12345-6789')).toBe('ai.getmindy.app://auth?to=%2Fwelcome&code=abc12345-6789');
    expect(nativeReturnUrl('https://evil.com', null)).toBe('ai.getmindy.app://auth?to=%2Fapp');
    // A malformed or token-shaped value is dropped rather than forwarded.
    expect(nativeReturnUrl('/app', 'eyJhbGciOi.JIUzI1NiJ9.sig')).toBe('ai.getmindy.app://auth?to=%2Fapp');
    expect(nativeReturnUrl('/app', 'x')).not.toContain('#');
  });

  it('is not native outside the app', () => {
    expect(isNativeApp()).toBe(false);
  });

  it('push copy is singular/plural correct and opens alerts', () => {
    expect(dailyAlertMessage(1).title).toBe('🎯 1 new opportunity');
    expect(dailyAlertMessage(7).title).toBe('🎯 7 new opportunities');
    expect(dailyAlertMessage(7).url).toBe('/app?panel=alerts');
  });
});
