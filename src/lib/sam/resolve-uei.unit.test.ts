/**
 * resolveUei reads `sam_entities` only. Three answers: found (dated), not in the copy (dated, UEI saved for the next
 * ingest), and unavailable. An unreadable table is never "invalid UEI" and never "not registered".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const h = vi.hoisted(() => ({ looked: vi.fn(), copyDate: vi.fn(), saved: vi.fn() }));
vi.mock('./entity-local-fallback', async (orig) => ({ ...(await orig<object>()), lookupLocalEntityByUEI: h.looked, samCopyDate: h.copyDate }));
vi.mock('@/lib/coverage/log-gap', () => ({ saveMissedKey: h.saved }));

const { resolveUei, ueiMessage, isWellFormedUei } = await import('./resolve-uei');

const UEI = 'C126Y284ZBC6';
const HIT = { status: 'found', hit: { entity: { ueiSAM: UEI, legalBusinessName: 'JAM SYSTEMS LLC', registrationStatus: 'Active' }, asOf: '2026-08-24T02:00:00Z' } };

beforeEach(() => { h.looked.mockReset(); h.saved.mockReset(); h.copyDate.mockReset(); h.copyDate.mockResolvedValue('2026-11-30T04:00:00Z'); });

describe('resolveUei', () => {
  it('a stored company is a normal answer, dated by its row', async () => {
    h.looked.mockResolvedValue(HIT);
    const r = await resolveUei(`  ${UEI.toLowerCase()} `);
    expect(h.looked).toHaveBeenCalledWith(UEI);
    expect(r).toMatchObject({ resolution: 'found', asOf: '2026-08-24T02:00:00Z', entity: { legalBusinessName: 'JAM SYSTEMS LLC' } });
    expect(r).not.toHaveProperty('degraded');
    expect(ueiMessage(r)).toContain('2026-08-24');
    expect(h.saved).not.toHaveBeenCalled();
  });

  it('a missing company says "not in the copy as of <date>" and saves the UEI', async () => {
    h.looked.mockResolvedValue({ status: 'absent' });
    const r = await resolveUei(UEI);
    expect(r).toMatchObject({ resolution: 'not_found', entity: null, asOf: '2026-11-30T04:00:00Z' });
    expect(ueiMessage(r)).toContain('Not in the copy of SAM.gov as of 2026-11-30.');
    expect(ueiMessage(r)).not.toMatch(/not registered|does not exist|invalid/i);
    expect(h.saved).toHaveBeenCalledWith('entity', UEI, 'app');
  });

  it('an unknown copy date is said to be unknown, never today', async () => {
    h.looked.mockResolvedValue({ status: 'absent' }); h.copyDate.mockResolvedValue(null);
    expect(ueiMessage(await resolveUei(UEI))).toContain('as of an unknown date');
  });

  it.each([
    ['reported unreadable', () => h.looked.mockResolvedValue({ status: 'unavailable', detail: 'db down' })],
    ['thrown', () => h.looked.mockRejectedValue(new Error('db down'))],
  ])('an unreadable table (%s) is unavailable: our problem, and nothing is saved', async (_l, arrange) => {
    arrange();
    const r = await resolveUei(UEI);
    expect(r).toMatchObject({ resolution: 'unavailable', entity: null });
    const msg = ueiMessage(r);
    expect(msg).toMatch(/problem on our side/i);
    expect(msg).not.toMatch(/invalid|not registered|does not exist|not in the copy/i);
    expect(h.saved).not.toHaveBeenCalled();
  });

  it.each(['TOOSHORT', '', 'THIRTEENCHARS'])('%s → malformed without a read', async (v) => {
    expect((await resolveUei(v)).resolution).toBe('malformed');
    expect(h.looked).not.toHaveBeenCalled();
  });

  it('accepts I and O — rejecting a real UEI is worse than accepting a fake one', () => {
    expect(isWellFormedUei('IIIIOOOO1234')).toBe(true);
  });
});
