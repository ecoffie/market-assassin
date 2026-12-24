import { describe, it, expect, vi } from 'vitest';
import { spendCeilingState, pastCeiling, ceilingNotice, createTurnCosts, endTurnHold } from './spend-ceiling';
import { INTERNAL_TEAM_EMAILS } from '@/lib/access/staff-role';

const read = (usd: number, complete: boolean) => vi.fn(async () => ({ usd, complete }));

describe('monthly spending ceiling', () => {
  it('under, over and exactly at the ceiling', async () => {
    expect(await spendCeilingState('a@example.com', { read: read(14.99, true), ceilingUsd: 15 })).toBe('under');
    expect(await spendCeilingState('a@example.com', { read: read(15, true), ceilingUsd: 15 })).toBe('over');
    expect(await spendCeilingState('a@example.com', { read: read(900, true), ceilingUsd: 15 })).toBe('over');
  });

  it('a partial read already past the ceiling is over; a partial read below it is unknown (never zero) and alerts', async () => {
    const alert = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await spendCeilingState('a@example.com', { read: read(40, false), ceilingUsd: 15, alert })).toBe('over');
    expect(alert).not.toHaveBeenCalled();
    expect(await spendCeilingState('a@example.com', { read: read(3, false), ceilingUsd: 15, alert })).toBe('unknown');
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('staff and the internal team are exempt and never read; no email is unknown', async () => {
    const r = read(9999, true);
    const internal = [...INTERNAL_TEAM_EMAILS][0];
    expect(internal).toBeTruthy();
    expect(await spendCeilingState(internal, { read: r, ceilingUsd: 15 })).toBe('exempt');
    expect(r).not.toHaveBeenCalled();
    expect(await spendCeilingState(null, { read: r })).toBe('unknown');
  });

  it('only over and unknown move the turn; the notice names the reset month', () => {
    expect(['exempt', 'under', 'over', 'unknown', null].map((s) => pastCeiling(s as never))).toEqual([false, false, true, true, false]);
    expect(ceilingNotice('over', new Date('2025-12-24T01:00:00Z'))).toBe("You've reached this month's limit for in-depth answers, so this answer uses Mindy's standard model. The limit resets on Jan 1.");
    expect(ceilingNotice('over', new Date('2025-01-31T23:00:00Z'))).toMatch(/resets on Feb 1\.$/);
    expect(ceilingNotice('unknown')).toBe("Mindy couldn't check this month's usage just now, so this answer uses Mindy's standard model.");
    expect(ceilingNotice('under')).toBeNull();
    expect(ceilingNotice('exempt')).toBeNull();
  });
});

describe('a turn\'s hold is released only after its cost rows are saved (createTurnCosts, endTurnHold)', () => {
  const decision = () => { const d = { state: 'under' as const, released: 0, release: async () => { d.released += 1; } }; return d; };
  const later = <T,>(v: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(v), ms));

  it('no cost rows: released at once', async () => {
    const d = decision();
    await endTurnHold(d, createTurnCosts());
    expect(d.released).toBe(1);
  });
  it('every row saved: released after the last one lands', async () => {
    const order: string[] = [];
    const save = async () => { await later(0, 20); order.push('saved'); return true; };
    const costs = createTurnCosts();
    costs.track(save());
    costs.track(save());
    await endTurnHold({ state: 'under', release: async () => { order.push('release'); } }, costs);
    expect(order).toEqual(['saved', 'saved', 'release']);
  });
  it('a row that failed, threw, or did not land in time keeps the hold', async () => {
    for (const save of [async () => false, async () => { throw new Error('x'); }, () => later(true, 200)]) {
      const d = decision();
      const costs = createTurnCosts();
      costs.track((save as () => Promise<boolean>)());
      await endTurnHold(d, costs, 50);
      expect(d.released).toBe(0);
    }
  });
  it('no decision (the ceiling did not apply): nothing to release', async () => {
    await expect(endTurnHold(null, createTurnCosts())).resolves.toBeUndefined();
  });
});
