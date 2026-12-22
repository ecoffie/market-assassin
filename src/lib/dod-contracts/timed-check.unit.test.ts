/**
 * The time-boxed DoD checks shared by /api/app/award-detail and MCP get_award_detail: a check that runs past its box is
 * `unavailable` (never "nothing announced"), and the box's signal reaches the Supabase queries so they are cancelled
 * instead of running on in the background.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseDodAwardsSource, type DodAwardsSource } from './lookup';
import { timedAnnouncementForAward, timedResolveAnnounced } from './timed-check';

/** A PostgREST-shaped query that never answers until its abort signal fires, recording the signal it was given. */
function hangingClient() {
  const seen: AbortSignal[] = [];
  const query: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'overlaps', 'or', 'gte', 'lte', 'ilike', 'order', 'limit']) query[m] = () => query;
  let signal: AbortSignal | undefined;
  query.abortSignal = (s: AbortSignal) => { signal = s; seen.push(s); return query; };
  query.then = (resolve: (v: unknown) => void) => {
    const aborted = () => resolve({ data: null, error: { code: '20', message: 'AbortError' } });
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted);
  };
  return { client: { from: () => query } as unknown as SupabaseClient, seen };
}

const DEFENSE = { awardId: 'W912DW26FA094', awardingAgency: 'Department of Defense' } as Parameters<typeof timedAnnouncementForAward>[1];
const hung: DodAwardsSource = { byContractNumbers: () => new Promise(() => {}), search: () => new Promise(() => {}) };

describe('time-boxed DoD checks', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('the announcement check aborts its queries when the box runs out, and reads unavailable', async () => {
    const { client, seen } = hangingClient();
    const block = await timedAnnouncementForAward((signal) => supabaseDodAwardsSource(client, { signal }), DEFENSE, 'W912DW26FA094', 30);
    expect(block.check).toBe('unavailable');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.aborted)).toBe(true);
  });

  it('the announced-award check aborts its queries when the box runs out, and reads unavailable', async () => {
    const { client, seen } = hangingClient();
    const r = await timedResolveAnnounced((signal) => supabaseDodAwardsSource(client, { signal }), 'W912DW26FA094', 30);
    expect(r).toMatchObject({ check: 'unavailable', result_state: 'unavailable' });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.aborted)).toBe(true);
  });

  it('a source that ignores the signal still reads unavailable inside the box', async () => {
    const t0 = Date.now();
    expect((await timedAnnouncementForAward(() => hung, DEFENSE, 'W912DW26FA094', 30)).check).toBe('unavailable');
    expect((await timedResolveAnnounced(() => hung, 'W912DW26FA094', 30)).check).toBe('unavailable');
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  const VA = { awardId: 'X', awardingAgency: 'Department of Veterans Affairs' } as Parameters<typeof timedAnnouncementForAward>[1];

  it('a non-Defense award never reaches the source: not_applicable on the fast path', async () => {
    const sourceFor = vi.fn(() => hung);
    expect((await timedAnnouncementForAward(sourceFor, VA, 'X', 30)).check).toBe('not_applicable');
    expect(sourceFor).toHaveBeenCalledTimes(1);
  });

  it('the catch branch: a non-Defense award whose check fails is not_applicable, a Defense award is unavailable', async () => {
    const failing = vi.fn(() => { throw new Error('source setup failed'); });
    expect((await timedAnnouncementForAward(failing, VA, 'X', 30)).check).toBe('not_applicable');
    expect((await timedAnnouncementForAward(failing, DEFENSE, 'W912DW26FA094', 30)).check).toBe('unavailable');
    expect(failing).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it('the catch branch: a box with no time left reads not_applicable for non-Defense and unavailable for Defense', async () => {
    const sourceFor = vi.fn(() => hung);
    expect((await timedAnnouncementForAward(sourceFor, VA, 'X', 0)).check).toBe('not_applicable');
    expect((await timedAnnouncementForAward(sourceFor, DEFENSE, 'W912DW26FA094', 0)).check).toBe('unavailable');
    expect(sourceFor).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});
