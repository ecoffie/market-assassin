/**
 * assess_market_depth certifications: an asserted program is not a held one (Agent 4 D3, 2026-11-28).
 * G3 showed Access Communications as 8(a) (its 8(a) expired 2026-09-11) and a SAM-listed WOSB as "SBA-certified".
 */
import { describe, it, expect } from 'vitest';
import { certificationCurrency } from './market-research';

const NOW = new Date('2026-11-28T12:00:00Z');

describe('certificationCurrency', () => {
  it('an 8(a) whose record expired AFTER the backfill reads expired (the stored "current" status is stale)', () => {
    const r = certificationCurrency(['8(a)', 'SDVOSB'], [{ certification_type: '8(a)', certification_expires_on: '2026-09-11', certification_status: 'current' }], NOW);
    expect(r.expired).toEqual(['8(a)']);
    expect(r.current).toEqual(['SDVOSB']);
    expect(r.status).toEqual([
      { program: '8(a)', status: 'expired', expires_on: '2026-09-11', note: '8(a) certification expired 2026-09-11 (not held)' },
      { program: 'SDVOSB', status: 'not_confirmed', expires_on: null, note: 'listed in SAM as SDVOSB; SBA certification not confirmed here' },
    ]);
  });
  it('a future expiry is current; the latest of several records wins', () => {
    const r = certificationCurrency(['8(a)'], [
      { certification_type: '8(a)', certification_expires_on: '2021-01-01' },
      { certification_type: '8(a)', certification_expires_on: '2029-08-14' },
    ], NOW);
    expect(r.status[0]).toEqual({ program: '8(a)', status: 'current', expires_on: '2029-08-14', note: 'SBA-certified 8(a) (record valid through 2029-08-14)' });
    expect(r.current).toEqual(['8(a)']);
  });
  it('an undated HUBZone (89% of tokens) or a not-backfilled firm is unknown and stays listed, never expired or current', () => {
    expect(certificationCurrency(['HUBZone'], [{ certification_type: 'HUBZone', certification_expires_on: null }], NOW).status[0]).toEqual({ program: 'HUBZone', status: 'unknown', expires_on: null, note: 'listed in SAM as HUBZone; no dated SBA record, certification not confirmed here' });
    const nb = certificationCurrency(['HUBZone', '8(a)'], null, NOW);
    expect(nb.status.map((s) => s.status)).toEqual(['unknown', 'unknown']);
    expect(nb.current).toEqual(['HUBZone', '8(a)']);
  });
  it('WOSB / SDVOSB / VOSB are not_confirmed: listed in SAM, never "self-certified", never "SBA-certified"', () => {
    const st = certificationCurrency(['WOSB', 'VOSB'], [], NOW).status;
    expect(st.map((s) => s.status)).toEqual(['not_confirmed', 'not_confirmed']);
    expect(st[0].note).toBe('listed in SAM as WOSB; SBA certification not confirmed here');
    for (const c of st) { expect(c.note).not.toMatch(/self-certified/i); expect(c.note).not.toMatch(/^SBA-certified/); }
  });
  it('empty in, empty out', () => {
    expect(certificationCurrency([], null, NOW)).toEqual({ current: [], expired: [], status: [] });
  });
  it('an EMPTY records array (877k of 966k rows) is unknown / not_confirmed, never "checked, none found"', () => {
    // Claude Local 2026-11-28: only 10,130 of 966,321 sam_entities rows hold a real record; 877k hold [].
    const r = certificationCurrency(['8(a)', 'HUBZone', 'WOSB'], [], NOW);
    expect(r.status.map((s) => s.status)).toEqual(['unknown', 'unknown', 'not_confirmed']);
    expect(r.expired).toEqual([]);
    expect(r.current).toEqual(['8(a)', 'HUBZone', 'WOSB']); // kept as listed, labelled not confirmed
    expect(r.status[0].note).toMatch(/not confirmed/);
  });
});

