/**
 * Unknown-matrix and eligibility matching unit tests for `matchesEligibleSetAsides`
 * in `src/mcp/tools/expiring-contracts.ts` (S7 unknown-matrix + Step 44 unseen-12 AP-H1 regression).
 */
import { describe, it, expect } from 'vitest';
import { matchesEligibleSetAsides } from './expiring-contracts';

describe('matchesEligibleSetAsides — tri-state unknown matrix (S7)', () => {
  const elig = ['WOSB', 'EDWOSB', 'SB-Total', 'Full & Open'];

  it('returns null (unknown, never false) when set-aside, placeholder token, or eligible list is missing/empty', () => {
    expect(matchesEligibleSetAsides({}, elig)).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: null, competition: null }, elig)).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: '', competition: { set_aside_reported: null } }, elig)).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: '   ' }, elig)).toBeNull();
    for (const ph of ['UNKNOWN', 'Not Reported', 'N/A', 'NONE']) {
      expect(matchesEligibleSetAsides({ set_aside_type: ph }, elig)).toBeNull();
    }
    expect(matchesEligibleSetAsides({ set_aside_type: 'WOSB' }, [])).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: 'WOSB' }, ['  '])).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: 'WOSB' }, null)).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: 'WOSB' }, undefined)).toBeNull();
  });

  it('returns true for compatible set-asides including canonical FPDS and Vault aliases', () => {
    expect(matchesEligibleSetAsides({ set_aside_type: 'Full & Open (no set-aside)' }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ competition: { set_aside_reported: 'NO SET ASIDE USED.' } }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'WOSB' }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'SB-Total' }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'SMALL BUSINESS' }, ['SB-Total'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'SMALL BUSINESS SET ASIDE - PARTIAL' }, ['SB-Partial'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'SMALL BUSINESS SET ASIDE - PARTIAL' }, ['SB-Total'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(a) Sole Source' }, ['8(a)'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(A) SOLE-SOURCE' }, ['8(a)'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(A) WITH HUBZONE PREFERENCE' }, ['8(a)'])).toBe(true);
    expect(matchesEligibleSetAsides({ competition: { set_aside_reported: 'SDVOSBC' } }, ['SDVOSB'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE' }, ['Indian-SB'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'BUY INDIAN' }, ['Indian-SB'])).toBe(true);
  });

  it('returns false for confirmed incompatible set-asides (including 8(a) with HUBZone preference vs HUBZone-only)', () => {
    expect(matchesEligibleSetAsides({ set_aside_type: 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: 'BUY INDIAN' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(a) Sole Source' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(A) WITH HUBZONE PREFERENCE' }, ['HUBZone'])).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: 'SDVOSB' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: 'Full & Open (no set-aside)' }, ['WOSB'])).toBe(false);
  });
});
