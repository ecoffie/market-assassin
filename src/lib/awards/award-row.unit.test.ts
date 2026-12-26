/** The single-award read: Postgres only, blank stays blank, a miss is dated and saved, unreadable is never a miss. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => vi.fn());
vi.mock('@/lib/coverage/log-gap', () => ({ saveMissedKey: saved }));
vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));

import { awardRow, awardTable, fakeReadClient } from './__fixtures__/fake-award-table';
import { awardFromRow, notInAwardCopy, readAward } from './award-row';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const ID = 'CONT_AWD_36C24823P1623_3600_-NONE-_-NONE-';
const ORDER = 'CONT_AWD_75N91026F00001_7529_75N92020D00022_7529';
beforeEach(() => { awardTable.reset([awardRow()]); saved.mockReset(); });

describe('readAward', () => {
  it('by full id: a dated row, one read', async () => {
    const r = await readAward({ id: ID }, 'app');
    expect(r).toMatchObject({ state: 'found', asOf: '2026-12-08T09:20:00+00:00', note: null, award: { generatedId: ID, awardId: '36C24823P1623', recipientName: 'CITADEL FEDERAL SOLUTIONS LLC', obligated: 4307059.84, ceiling: 5000000 } });
    expect(awardTable.reads).toEqual([`contract_id=${ID}`]);
    expect(saved).not.toHaveBeenCalled();
  });

  it('a full id passed as the contract number is read as an id', async () => {
    expect((await readAward({ piid: ID }, 'mcp')).state).toBe('found');
    expect(awardTable.reads).toEqual([`contract_id=${ID}`]);
  });

  it('by contract number: found, and says another award outside the copy may share the number', async () => {
    const r = await readAward({ piid: ' 36c24823p1623 ' }, 'app');
    expect(r).toMatchObject({ state: 'found', matched: 1 });
    expect(r.state === 'found' && r.note).toMatch(/Another award outside the copy may share the number/);
  });

  it('several awards on one number → ambiguous; the parent picks one; a filter that fits none is excluded', async () => {
    awardTable.reset([
      awardRow({ contract_id: ORDER, piid: '75N91026F00001', incumbent_name: 'ILLUMINA, INC.', incumbent_uei: 'ILLUMINA0001' }),
      awardRow({ contract_id: 'CONT_AWD_75N91026F00001_7529_75N91020D00001_7529', piid: '75N91026F00001', incumbent_name: 'OTHER LAB INC', incumbent_uei: 'OTHERLAB0001' }),
    ]);
    const all = await readAward({ piid: '75N91026F00001' }, 'app');
    expect(all).toMatchObject({ state: 'ambiguous', matched: 2 });
    expect(all.state === 'ambiguous' && all.candidates.map((c) => c.parentPiid)).toEqual(['75N91020D00001', '75N92020D00022']);
    expect(await readAward({ piid: '75N91026F00001', parentPiid: '75N92020D00022' }, 'app')).toMatchObject({ state: 'found', matched: 2, award: { recipientName: 'ILLUMINA, INC.' } });
    expect(await readAward({ piid: '75N91026F00001', recipient: 'NO SUCH VENDOR' }, 'app')).toMatchObject({ state: 'excluded', matched: 2 });
    expect(saved).not.toHaveBeenCalled();
  });

  it('one award stored under both its number and its full id is one award, not two', async () => {
    awardTable.reset([awardRow(), awardRow({ contract_id: '36C24823P1623' })]);
    expect(await readAward({ piid: '36C24823P1623' }, 'app')).toMatchObject({ state: 'found', award: { generatedId: ID } });
    // A bare-number row for a DIFFERENT company is a different award.
    awardTable.reset([awardRow(), awardRow({ contract_id: '36C24823P1623', incumbent_name: 'SOMEONE ELSE LLC', incumbent_uei: 'SOMEONEELSE1' })]);
    expect((await readAward({ piid: '36C24823P1623' }, 'app')).state).toBe('ambiguous');
  });

  it('a missing row → dated by the newest load, and the key is saved', async () => {
    const r = await readAward({ piid: 'N0018921F3006' }, 'mcp');
    expect(r).toEqual({ state: 'not_in_copy', asOf: '2026-12-08T09:20:00+00:00' });
    expect(notInAwardCopy(r.state === 'not_in_copy' ? r.asOf : null)).toBe('Not in the copy as of 2026-12-08.');
    expect(notInAwardCopy(null)).toBe('Not in the copy as of an unknown date.');
    expect(saved).toHaveBeenCalledWith('award', 'N0018921F3006', 'mcp');
  });

  it('a full page of rows on one number is unavailable, not a trusted partial list', async () => {
    awardTable.reset(Array.from({ length: 200 }, (_, i) => awardRow({ contract_id: `CONT_AWD_36C24823P1623_${i}`, incumbent_uei: `UEI${i}` })));
    expect((await readAward({ piid: '36C24823P1623' }, 'app')).state).toBe('unavailable');
  });

  it('a legacy grouped row is not a contract, so it is a miss', async () => {
    awardTable.reset([awardRow({ contract_id: 'grouped-1', piid: 'GROUPED1', quality_flag: 'grouped_synthetic' })]);
    expect((await readAward({ id: 'grouped-1' }, 'app')).state).toBe('not_in_copy');
  });

  it('an unreadable table is unavailable, and nothing is saved', async () => {
    awardTable.error = { message: 'statement timeout' };
    expect(await readAward({ id: ID }, 'app')).toEqual({ state: 'unavailable', reason: 'statement timeout' });
    expect(saved).not.toHaveBeenCalled();
  });

  it('the fake refuses an un-time-boxed read, so the reads above were time-boxed', async () => {
    await expect(fakeReadClient().from('recompete_opportunities').select().abortSignal(undefined as never)).rejects.toThrow(/time-boxed/);
  });
});

describe('awardFromRow: a missing field stays blank', () => {
  it('an amount the row does not hold is null, never $0', () => {
    const a = awardFromRow(awardRow({ total_obligation: null, potential_total_value: null, set_aside_type: null }));
    expect(a).toMatchObject({ obligated: null, currentValue: null, ceilingSource: 'not_reported', setAsideDescription: null, popEnd: '2027-08-31', popPotentialEnd: null, fundingAccount: null, recipientCity: '' });
  });
  it('a ceiling equal to the obligation is an obligation copy, so not reported', () => {
    expect(awardFromRow(awardRow({ potential_total_value: 4307059.84 })).ceilingSource).toBe('not_reported');
  });
  it('a quarantined dollar figure is not shown', () => {
    expect(awardFromRow(awardRow({ quality_flag: 'implausible_value', total_obligation: 9e14, potential_total_value: 9e15 }))).toMatchObject({ obligated: null, ceilingSource: 'not_reported' });
  });
  it("the sync's 'Unknown' placeholders are blank, and a corrupt NAICS is blank", () => {
    expect(awardFromRow(awardRow({ incumbent_name: 'Unknown', awarding_agency: 'Unknown', naics_code: '[object Object]' }))).toMatchObject({ recipientName: '', awardingAgency: '', naicsCode: '' });
  });
  it('an order names its parent vehicle from its own id', () => {
    expect(awardFromRow(awardRow({ contract_id: ORDER }))).toMatchObject({ parentIdvPiid: '75N92020D00022', parentIdvId: 'CONT_IDV_75N92020D00022_7529' });
    expect(awardFromRow(awardRow())).toMatchObject({ parentIdvPiid: null, parentIdvId: null });
  });
});
