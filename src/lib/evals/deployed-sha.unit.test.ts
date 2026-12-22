import { describe, it, expect } from 'vitest';
import { deployedShaFor } from './deployed-sha';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

/** A fake GitHub deployments API: Preview has two deployments (newest first), Production one. */
function fakeGithub(opts: { failAll?: boolean } = {}) {
  const calls: string[] = [];
  const fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push(url + (init?.headers?.authorization ? ' [auth]' : ''));
    if (opts.failAll) throw new Error('network down');
    const path = url.replace('https://api.github.com/repos/ecoffie/market-assassin/', '');
    const body: unknown =
      path.startsWith('deployments?environment=Preview') ? [{ id: 2, sha: SHA_B }, { id: 1, sha: SHA_A }]
      : path.startsWith('deployments?environment=Production') ? [{ id: 9, sha: 'c'.repeat(40) }]
      : path.startsWith('deployments/2/statuses') ? [{ state: 'success', environment_url: 'https://market-assassin-new-team.vercel.app' }]
      : path.startsWith('deployments/1/statuses') ? [{ state: 'success', environment_url: 'https://market-assassin-old-team.vercel.app' }]
      : path.startsWith('deployments/9/statuses') ? [{ state: 'success', environment_url: 'https://market-assassin-prod-team.vercel.app' }]
      : null;
    return { ok: body !== null, json: async () => body };
  };
  return { fetch, calls };
}

describe('deployedShaFor (#3034 item 2)', () => {
  it('a unique deployment URL resolves to the commit that deployment serves', async () => {
    const gh = fakeGithub();
    expect(await deployedShaFor('https://market-assassin-old-team.vercel.app/app?x=1', { fetch: gh.fetch })).toBe(SHA_A);
    expect(await deployedShaFor('https://market-assassin-new-team.vercel.app', { fetch: gh.fetch })).toBe(SHA_B);
  });

  it('a host no deployment lists (branch alias, custom domain) is unknown: null, never a guess', async () => {
    const gh = fakeGithub();
    expect(await deployedShaFor('https://market-assassin-git-some-branch-team.vercel.app', { fetch: gh.fetch })).toBeNull();
    expect(await deployedShaFor('https://getmindy.ai', { fetch: gh.fetch })).toBeNull();
  });

  it('no host, a non-URL, or a network failure is null and never throws', async () => {
    expect(await deployedShaFor(null)).toBeNull();
    expect(await deployedShaFor('not a url')).toBeNull();
    expect(await deployedShaFor('https://market-assassin-old-team.vercel.app', { fetch: fakeGithub({ failAll: true }).fetch })).toBeNull();
  });

  it('sends the token only when given, and stops at the first match', async () => {
    const gh = fakeGithub();
    await deployedShaFor('https://market-assassin-new-team.vercel.app', { fetch: gh.fetch, token: 't' });
    expect(gh.calls).toEqual([
      'https://api.github.com/repos/ecoffie/market-assassin/deployments?environment=Preview&per_page=10 [auth]',
      'https://api.github.com/repos/ecoffie/market-assassin/deployments/2/statuses?per_page=5 [auth]',
    ]);
  });
});
