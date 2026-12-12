/**
 * The Maps recompete drawer's outcome rides the existing recompete-detail fetch (no new round). Read through the #3153
 * guard: with no verified follow-on source it is unknown and the database is not queried.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/opportunities/opp-intel', () => ({ buildOppIntel: vi.fn(async () => ({ agency: null, pricing: null })) }));
vi.mock('@/lib/opportunities/buyer-behavior', () => ({ computeBuyerBehavior: vi.fn(async () => ({ grounded: false })) }));
const getReadClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient }));

import { GET } from './route';
import { UNKNOWN_OUTCOME_LABEL } from '@/lib/recompete/follow-on-outcome';

const req = (qs: string) => ({ nextUrl: new URL(`https://x.test/api/app/recompete-detail?${qs}`) }) as unknown as import('next/server').NextRequest;

describe('recompete-detail follow_on_outcome', () => {
  beforeEach(() => getReadClient.mockReset());

  it('unknown, with no database call, while no follow-on source is verified', async () => {
    const res = await GET(req('naics=541512&agency=Department%20of%20the%20Army&title=X&piid=W912DY20C0001&uei=ABCDEFGH1234'));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.follow_on_outcome).toMatchObject({ status: 'unknown', label: UNKNOWN_OUTCOME_LABEL });
    expect(getReadClient).not.toHaveBeenCalled();
  });

  it('still answers unknown when there is no intel key and no contract number', async () => {
    const body = await (await GET(req(''))).json();
    expect(body.follow_on_outcome).toMatchObject({ status: 'unknown' });
    expect(getReadClient).not.toHaveBeenCalled();
  });
});
