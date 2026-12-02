import { describe, it, expect } from 'vitest';
import { normalizeRequirement } from './normalizer';
import { marketScopeFromRequirement, requestedScopeMap } from './market-scope';
import { ACC_ORLANDO_PRESET, DHA_PRESET, NAVY_PRESET, VA_PRESET, WORKSPACE_DEMO_PRESETS } from './workspace-demo-presets';

describe('market research demo presets', () => {
  it('ACC-Orlando resolves to office W900KK, NAICS 541330 and PSC R425 through the real normalizer', () => {
    const { normalized } = normalizeRequirement({ ...ACC_ORLANDO_PRESET });
    const scope = marketScopeFromRequirement(normalized);
    expect(scope.contractingOfficeCode).toBe('W900KK');
    expect(scope.naics).toBe('541330');
    expect(scope.psc).toBe('R425');
    expect(requestedScopeMap(scope).contracting_office).toMatch(/^W900KK/);
  });

  it('ACC-Orlando claims no specific notice (no notice id or solicitation number)', () => {
    expect(ACC_ORLANDO_PRESET.notice_id).toBeUndefined();
    expect(ACC_ORLANDO_PRESET.solicitation_number).toBeUndefined();
  });

  it('DHA is unchanged and still normalizes', () => {
    expect(DHA_PRESET.notice_id).toBe('213a2fe3a447465e8f30699c9f056ec4');
    expect(normalizeRequirement({ ...DHA_PRESET }).normalized.naics).toBe('541512');
  });

  it('preset copy has no em dashes', () => {
    for (const { label, preset } of WORKSPACE_DEMO_PRESETS) {
      expect(`${label} ${Object.values(preset).join(' ')}`).not.toMatch(/—/);
    }
  });

  it.each([
    ['VA', VA_PRESET, '36C250', '541512', 'DA01'],
    ['Navy', NAVY_PRESET, 'N00024', '541330', 'R425'],
  ])('%s resolves to its public office code through the real normalizer', (_n, preset, code, naics, psc) => {
    const scope = marketScopeFromRequirement(normalizeRequirement({ ...preset }).normalized);
    expect(scope.contractingOfficeCode).toBe(code);
    expect(scope.naics).toBe(naics);
    expect(scope.psc).toBe(psc);
  });

  it('every pilot preset (ACC, VA, Navy) is an office scope with no notice claimed', () => {
    for (const p of [ACC_ORLANDO_PRESET, VA_PRESET, NAVY_PRESET]) {
      expect(p.notice_id).toBeUndefined();
      expect(p.solicitation_number).toBeUndefined();
    }
    expect(WORKSPACE_DEMO_PRESETS.map((p) => p.id)).toEqual(['dha', 'acc-orlando', 'va', 'navy']);
  });
});

