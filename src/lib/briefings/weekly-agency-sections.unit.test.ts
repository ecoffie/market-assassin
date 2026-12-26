import { describe, it, expect } from 'vitest';
import { boundWeeklySections } from './weekly-agency-sections';

const CONFIRMED = { agencies: ['Department of Commerce'], agenciesSource: 'user_confirmed' };

describe('boundWeeklySections', () => {
  it('unconfirmed: unchanged', () => {
    const r = boundWeeklySections({ teamingPlays: [{ x: 1 }], marketSignals: [{ y: 1 }], agencies: ['Department of Commerce'], agenciesSource: 'auto_seeded', keptSourceIds: new Set() });
    expect(r).toMatchObject({ applied: false, teamingPlays: [{ x: 1 }], marketSignals: [{ y: 1 }] });
  });
  it('confirmed but unresolvable: unchanged (same rule as the opportunities)', () => {
    const r = boundWeeklySections({ teamingPlays: [{ x: 1 }], marketSignals: [], agencies: ['IT services'], agenciesSource: 'user_confirmed', keptSourceIds: new Set() });
    expect(r.applied).toBe(false);
  });
  it('confirmed: an item with no structured tie is left out, whatever its wording says', () => {
    const r = boundWeeklySections({ ...CONFIRMED, teamingPlays: [{ strategyName: 'Department of Commerce play' } as object], marketSignals: [{ headline: 'Commerce news' } as object], keptSourceIds: new Set() });
    expect(r).toMatchObject({ applied: true, teamingPlays: [], marketSignals: [], droppedPlays: 1, droppedSignals: 1 });
  });
  it('confirmed: a structured tie keeps it (sourceId of a kept opportunity, or an accepted agency); another agency does not', () => {
    const r = boundWeeklySections({
      ...CONFIRMED,
      teamingPlays: [{ sourceId: 'KEPT-1' }, { sourceId: 'GONE-1' }, { agency: 'COMMERCE, DEPARTMENT OF' }, { agency: 'VETERANS AFFAIRS, DEPARTMENT OF' }],
      marketSignals: [{ agency: 'COMMERCE, DEPARTMENT OF', subAgency: 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION' }, { agency: 'SOCIAL SECURITY ADMINISTRATION' }],
      keptSourceIds: new Set(['KEPT-1']),
    });
    expect(r.teamingPlays).toEqual([{ sourceId: 'KEPT-1' }, { agency: 'COMMERCE, DEPARTMENT OF' }]);
    expect(r.marketSignals).toHaveLength(1);
  });
});
