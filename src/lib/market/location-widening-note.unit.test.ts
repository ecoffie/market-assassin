import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { locationWideningNote, pickLocationWidening } from './location-widening-note';

describe('locationWideningNote', () => {
  it("says nothing when the search stayed in the user's state (tier 1)", () => {
    expect(locationWideningNote({ location_tier: 1, searched_state: 'FL' })).toBeNull();
  });

  it('says nothing when the tier or state is unknown', () => {
    expect(locationWideningNote(null)).toBeNull();
    expect(locationWideningNote({ location_tier: null, searched_state: 'FL' })).toBeNull();
    expect(locationWideningNote({ location_tier: 3, searched_state: null })).toBeNull();
  });

  it('names the bordering-state widening (tier 2)', () => {
    expect(locationWideningNote({ location_tier: 2, searched_state: 'FL' })).toBe(
      'Few results in FL, so we widened the search to FL and its bordering states.',
    );
  });

  it('names the regional widening (tier 3)', () => {
    expect(locationWideningNote({ location_tier: 3, searched_state: 'FL' })).toBe(
      'Few results in FL, so we widened the search to FL, its bordering states, and the states next to those.',
    );
  });

  it('names the nationwide widening (tier 4)', () => {
    expect(locationWideningNote({ location_tier: 4, searched_state: 'FL' })).toBe(
      'Few results in FL, so we widened the search nationwide.',
    );
  });
});

describe('pickLocationWidening', () => {
  it('takes the widest tier either find-agencies pass used', () => {
    expect(pickLocationWidening(
      { locationTier: 2, searchedState: 'FL' },
      { locationTier: 4, searchedState: 'FL' },
    )).toEqual({ location_tier: 4, searched_state: 'FL' });
  });

  it('returns nulls when neither pass reports a tier (unknown, not tier 1)', () => {
    expect(pickLocationWidening({}, { success: false })).toEqual({ location_tier: null, searched_state: null });
  });
});

describe('wiring: find-agencies locationTier reaches the Market Research table', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('target-market-research returns location_tier + searched_state on live and cached responses', () => {
    const src = read('src/app/api/app/target-market-research/route.ts');
    expect(src).toContain('pickLocationWidening(findData, totalData)');
    expect(src.match(/location_tier:/g)?.length ?? 0).toBeGreaterThanOrEqual(3); // live, cache write, cache hit
    // A ZIP-only search is its own cache row, so another location's widening note is never served.
    expect(src).toContain('${zipSuffix}');
  });

  it('the agency table renders the note from the response', () => {
    const src = read('src/components/app/panels/MarketResearchPanel.tsx');
    expect(src).toContain('setLocationNote(locationWideningNote(data))');
    expect(src).toContain('data-testid="location-widening-note"');
  });
});
