import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('./PreviewLinkClient', () => ({ default: () => null }));

import PreviewLinkPage from './page';

describe('/app/auth/preview-link', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('is a 404 in production', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(() => PreviewLinkPage()).toThrow('NEXT_NOT_FOUND');
  });
  it('is a 404 outside Vercel', () => {
    vi.stubEnv('VERCEL_ENV', '');
    expect(() => PreviewLinkPage()).toThrow('NEXT_NOT_FOUND');
  });
  it('renders on a preview', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(() => PreviewLinkPage()).not.toThrow();
  });
});
