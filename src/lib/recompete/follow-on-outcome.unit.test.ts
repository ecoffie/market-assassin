/**
 * Recompete outcome (Track B2 step 5), dark: reads only through the #3153 guard. With VERIFIED_FOLLOW_ON_SOURCES = [] every
 * outcome is unknown and nothing is queried; a verified source lights it up; an unverified source never does.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  followOnOutcome, loadVerifiedFollowOns, outcomesFor, unknownOutcome, UNKNOWN_OUTCOME_LABEL, FOLLOW_ON_OUTCOME_RULE, FOLLOW_ON_LOOKUP_LIMIT,
  type FollowOnLinkRow,
} from './follow-on-outcome';
import { VERIFIED_FOLLOW_ON_SOURCES } from './unverified-follow-on';

const V2 = 'usaspending_followon_v2';
const parent = { piid: 'W912DY20C0001', incumbent_uei: 'ABCDEFGH1234' };
const link = (over: Partial<FollowOnLinkRow> = {}): FollowOnLinkRow => ({
  predecessor_piid: 'W912DY20C0001', piid: 'W912DY25C0007', incumbent_name: 'Same Co LLC', incumbent_uei: 'ABCDEFGH1234',
  data_source: V2, period_of_performance_start: '2025-10-01', ...over,
});

function fakeClient(rows: FollowOnLinkRow[]) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const builder: Record<string, unknown> = {};
  for (const m of ['select', 'in']) builder[m] = (...args: unknown[]) => { calls.push({ method: m, args }); return builder; };
  builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
  const from = vi.fn((table: string) => { calls.push({ method: 'from', args: [table] }); return builder; });
  return { client: { from } as never, from, calls };
}

describe('today: no verified source', () => {
  it('the verified list is empty on main', () => {
    expect(VERIFIED_FOLLOW_ON_SOURCES).toEqual([]);
  });

  it('every outcome is unknown, even with a matching v2 link in hand', () => {
    const o = followOnOutcome(parent, [link()]);
    expect(o).toEqual(unknownOutcome('no follow-on source is verified yet'));
    expect(o.label).toBe(UNKNOWN_OUTCOME_LABEL);
  });

  it('the loader does not touch the database', async () => {
    const { client, from } = fakeClient([link()]);
    expect(await loadVerifiedFollowOns(client, ['W912DY20C0001'])).toEqual([]);
    expect(from).not.toHaveBeenCalled();
    const outs = await outcomesFor(client, [parent]);
    expect(outs.map((o) => o.status)).toEqual(['unknown']);
    expect(from).not.toHaveBeenCalled();
  });
});

describe('once a source is verified (fixture)', () => {
  const verified = [V2];

  it('kept: the follow-on is held by the same UEI', () => {
    const o = followOnOutcome(parent, [link()], verified);
    expect(o).toMatchObject({ status: 'kept', label: 'Kept by the incumbent', follow_on_piid: 'W912DY25C0007' });
  });

  it('lost: names the winner', () => {
    const o = followOnOutcome(parent, [link({ incumbent_uei: 'ZZZZZZZZ9999', incumbent_name: 'Winner Inc' })], verified);
    expect(o).toMatchObject({ status: 'lost', label: 'Lost to Winner Inc', winner_name: 'Winner Inc', winner_uei: 'ZZZZZZZZ9999' });
  });

  it('a missing UEI on either side is unknown, never a guess from the name', () => {
    expect(followOnOutcome(parent, [link({ incumbent_uei: null })], verified).status).toBe('unknown');
    expect(followOnOutcome({ piid: parent.piid, incumbent_uei: null }, [link()], verified).status).toBe('unknown');
  });

  it('an unverified source never lights it up, even when passed in', () => {
    for (const src of ['usaspending_followon', 'usaspending-sync', 'something_else', null]) {
      expect(followOnOutcome(parent, [link({ data_source: src })], verified).status).toBe('unknown');
    }
  });

  it('a link for another contract is ignored; the earliest verified follow-on wins', () => {
    expect(followOnOutcome(parent, [link({ predecessor_piid: 'OTHER' })], verified).status).toBe('unknown');
    const o = followOnOutcome(parent, [
      link({ piid: 'LATE', period_of_performance_start: '2026-06-01', incumbent_uei: 'ZZZZZZZZ9999', incumbent_name: 'Late Co' }),
      link({ piid: 'EARLY', period_of_performance_start: '2025-10-01' }),
    ], verified);
    expect(o).toMatchObject({ status: 'kept', follow_on_piid: 'EARLY' });
  });

  it('the loader queries once, filtered to the verified sources and these contract numbers', async () => {
    const { client, from, calls } = fakeClient([link()]);
    const outs = await outcomesFor(client, [parent, { piid: 'NOLINK', incumbent_uei: 'X' }], verified);
    expect(from).toHaveBeenCalledTimes(1);
    expect(calls).toContainEqual({ method: 'in', args: ['predecessor_piid', ['W912DY20C0001', 'NOLINK']] });
    expect(calls).toContainEqual({ method: 'in', args: ['data_source', [V2]] });
    expect(outs.map((o) => o.status)).toEqual(['kept', 'unknown']);
  });

  it('a query error is unknown, never a claim', async () => {
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'in']) builder[m] = () => builder;
    builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: { message: 'boom' } });
    const outs = await outcomesFor({ from: () => builder } as never, [parent], verified);
    expect(outs[0].status).toBe('unknown');
  });
});

describe('copy', () => {
  it('unknown never reads as "not recompeted", "no follow-on" or zero', () => {
    const texts = [UNKNOWN_OUTCOME_LABEL, unknownOutcome('x').label];
    for (const t of texts) expect(t.toLowerCase()).not.toMatch(/not recompeted|no follow-on|\b0\b|none/);
    expect(FOLLOW_ON_OUTCOME_RULE).toMatch(/Never say "not recompeted", "no follow-on" or zero for unknown/);
  });
});

describe('basis says what the lookup actually did (Reviewer A, #3236 note 2)', () => {
  const verified = [V2];

  it('a failed query: every parent is unknown with basis "follow-on lookup failed"', async () => {
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'in']) builder[m] = () => builder;
    builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: { message: 'boom' } });
    const outs = await outcomesFor({ from: () => builder } as never, [parent], verified);
    expect(outs[0]).toMatchObject({ status: 'unknown', basis: 'follow-on lookup failed' });
  });

  it('a thrown query is the same', async () => {
    const outs = await outcomesFor({ from: () => { throw new Error('network'); } } as never, [parent], verified);
    expect(outs[0]).toMatchObject({ status: 'unknown', basis: 'follow-on lookup failed' });
  });

  it('parents past the per-query limit read "not looked up", never "no verified follow-on link"', async () => {
    const { client, calls } = fakeClient([]);
    const many = Array.from({ length: FOLLOW_ON_LOOKUP_LIMIT + 2 }, (_, i) => ({ piid: `P${i}`, incumbent_uei: 'X' }));
    const outs = await outcomesFor(client, many, verified);
    const inCall = calls.find((c) => c.method === 'in' && c.args[0] === 'predecessor_piid');
    expect((inCall!.args[1] as string[]).length).toBe(FOLLOW_ON_LOOKUP_LIMIT);
    expect(outs[0].basis).toBe('no verified follow-on link for this contract');
    expect(outs[FOLLOW_ON_LOOKUP_LIMIT].basis).toMatch(/^not looked up/);
    expect(outs[FOLLOW_ON_LOOKUP_LIMIT + 1]).toMatchObject({ status: 'unknown' });
  });

  it('today (no verified source): the basis still says no source is verified, and nothing is queried', async () => {
    const { client, from } = fakeClient([link()]);
    const outs = await outcomesFor(client, [parent]);
    expect(outs[0].basis).toBe('no follow-on source is verified yet');
    expect(from).not.toHaveBeenCalled();
  });
});
