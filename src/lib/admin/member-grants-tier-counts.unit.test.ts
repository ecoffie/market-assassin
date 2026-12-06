/**
 * getTierCounts: an unknown count is null, never a fabricated 0 (CLAUDE.md rule 5).
 * Before: `return count || 0` with no error check, so a failed count read as "0 members" on the admin badges.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Res = { count: number | null; error: { message: string } | null };
const answers: Record<string, Res> = {};
let noClient = false;

function key(filters: Array<[string, unknown]>): string {
  return filters.map(([k]) => k).join(',') || 'all';
}
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const filters: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
        then: (ok: (r: Res) => unknown) => Promise.resolve(answers[key(filters)]).then(ok),
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/briefings/access', () => ({ grantBriefingsAccess: vi.fn(), revokeBriefingsAccess: vi.fn() }));
vi.mock('@/lib/app/workspace', () => ({ provisionTeamWorkspace: vi.fn() }));

beforeEach(() => {
  noClient = false;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  answers.all = { count: 100, error: null };
  answers.access_team = { count: 5, error: null };
  answers.access_briefings = { count: 30, error: null };
});

async function counts() {
  if (noClient) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { getTierCounts } = await import('./member-grants');
  return getTierCounts();
}

describe('getTierCounts', () => {
  it('measured counts derive pro and free', async () => {
    expect(await counts()).toEqual({ all: 100, team: 5, pro: 25, free: 70 });
  });

  it('a failed team count is unknown, and so are the tiers derived from it', async () => {
    answers.access_team = { count: null, error: { message: 'canceling statement due to statement timeout' } };
    expect(await counts()).toEqual({ all: 100, team: null, pro: null, free: null });
  });

  it('a missing count with no error is unknown, not 0', async () => {
    answers.all = { count: null, error: null };
    expect(await counts()).toEqual({ all: null, team: 5, pro: 25, free: null });
  });

  it('an error with a count present is still unknown', async () => {
    answers.access_briefings = { count: 0, error: { message: 'permission denied' } };
    expect(await counts()).toEqual({ all: 100, team: 5, pro: null, free: null });
  });

  it('no database client is unknown everywhere', async () => {
    noClient = true;
    expect(await counts()).toEqual({ all: null, team: null, pro: null, free: null });
  });

  it('a real zero stays zero', async () => {
    answers.access_team = { count: 0, error: null };
    expect(await counts()).toEqual({ all: 100, team: 0, pro: 30, free: 70 });
  });
});
