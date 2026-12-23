import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const generateLink = vi.fn();
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { admin: { generateLink } } }) }));
vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/mindy/known-accounts', () => ({ ensureAuthUserForEmail: vi.fn(), findAuthUserByEmail: vi.fn(), isKnownMindyAccount: vi.fn() }));

import { generateMagicLinkSignIn } from './magic-link-signin';

const ACTION = 'https://project.supabase.co/auth/v1/verify?token=t&type=magiclink&redirect_to=https://getmindy.ai/app';

describe('generateMagicLinkSignIn', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role');
    generateLink.mockResolvedValue({ data: { properties: { action_link: ACTION, hashed_token: 'hash123' } }, error: null });
  });
  afterEach(() => { vi.unstubAllEnvs(); generateLink.mockReset(); });

  it('production: the existing link, unchanged', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_BRANCH_URL', 'market-assassin-git-main-team.vercel.app');
    expect(await generateMagicLinkSignIn('t@example.com')).toBe(ACTION);
  });

  it('a preview: its own sign-in page with the token hash', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_BRANCH_URL', 'market-assassin-git-feat-team.vercel.app');
    expect(await generateMagicLinkSignIn('t@example.com'))
      .toBe('https://market-assassin-git-feat-team.vercel.app/app/auth/preview-link?token_hash=hash123&type=magiclink');
  });

  it('a preview without a token hash fails instead of falling back to production', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_BRANCH_URL', 'market-assassin-git-feat-team.vercel.app');
    generateLink.mockResolvedValue({ data: { properties: { action_link: ACTION } }, error: null });
    await expect(generateMagicLinkSignIn('t@example.com')).rejects.toThrow('preview sign-in link');
  });
});
