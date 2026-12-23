import { describe, expect, it } from 'vitest';
import { previewSignInOrigin, previewSignInPageEnabled, previewSignInUrl } from './preview-signin';

describe('previewSignInOrigin', () => {
  it('production keeps the existing link', () => {
    expect(previewSignInOrigin({ VERCEL_ENV: 'production', VERCEL_BRANCH_URL: 'market-assassin-git-main-x.vercel.app', VERCEL_URL: 'a.vercel.app' })).toBeNull();
  });
  it('outside Vercel keeps the existing link', () => {
    expect(previewSignInOrigin({})).toBeNull();
    expect(previewSignInOrigin({ VERCEL_ENV: 'development', VERCEL_URL: 'a.vercel.app' })).toBeNull();
  });
  it('a preview uses its branch address first', () => {
    expect(previewSignInOrigin({ VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'market-assassin-git-feat-x-team.vercel.app', VERCEL_URL: 'market-assassin-abc123-team.vercel.app' }))
      .toBe('https://market-assassin-git-feat-x-team.vercel.app');
  });
  it('a preview without a branch address uses its deployment address', () => {
    expect(previewSignInOrigin({ VERCEL_ENV: 'preview', VERCEL_URL: 'market-assassin-abc123-team.vercel.app' })).toBe('https://market-assassin-abc123-team.vercel.app');
  });
  it('never links to a host outside vercel.app', () => {
    for (const host of ['getmindy.ai', 'evil.example.com', 'x.vercel.app.evil.com', 'a/b.vercel.app', 'https://x.vercel.app']) {
      expect(previewSignInOrigin({ VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: host })).toBeNull();
    }
  });
});

describe('previewSignInUrl', () => {
  it('points at the preview sign-in page with the one-time token hash', () => {
    const url = new URL(previewSignInUrl('https://p.vercel.app', 'abc&def'));
    expect(url.origin).toBe('https://p.vercel.app');
    expect(url.pathname).toBe('/app/auth/preview-link');
    expect(url.searchParams.get('token_hash')).toBe('abc&def');
    expect(url.searchParams.get('type')).toBe('magiclink');
  });
});

describe('previewSignInPageEnabled', () => {
  it('answers only on a preview', () => {
    expect(previewSignInPageEnabled({ VERCEL_ENV: 'preview' })).toBe(true);
    expect(previewSignInPageEnabled({ VERCEL_ENV: 'production' })).toBe(false);
    expect(previewSignInPageEnabled({})).toBe(false);
  });
});
