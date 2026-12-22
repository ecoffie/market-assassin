import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock @vercel/kv BEFORE importing the module under test.
// vi.hoisted ensures the mock reference survives hoisting.
const { mget, get } = vi.hoisted(() => ({ mget: vi.fn(), get: vi.fn() }));
vi.mock('@vercel/kv', () => ({ kv: { mget, get, sadd: vi.fn(), zincrby: vi.fn() } }));

import { coldSectionContractorSlugs, confirmedDeadContractorSlugs } from './contractor-links';

// The module reads DATA_VERSION from '@/lib/bigquery/cache' and builds
// keys like `bq:<version>:rollup:by-slug:<slug>:v2-merged`. We only need
// to match substrings, so the real DATA_VERSION is fine.

describe('confirmedDeadContractorSlugs', () => {
  beforeEach(() => {
    mget.mockReset();
  });

  it('marks a slug dead when all three cache keys are cached empty []', async () => {
    // rollup [], recipient [], canonical []
    mget.mockResolvedValueOnce([[]]);
    mget.mockResolvedValueOnce([[]]);
    mget.mockResolvedValueOnce([[]]);
    const dead = await confirmedDeadContractorSlugs(['dead-co']);
    expect([...dead]).toEqual(['dead-co']);
  });

  it('does NOT mark a slug dead when the rollup key has a cached profile (hit)', async () => {
    mget.mockResolvedValueOnce([[{ rollup_name: 'Live Co', last_action_date: '2026-08-01' }]]);
    const dead = await confirmedDeadContractorSlugs(['live-co']);
    expect(dead.size).toBe(0);
    // Should not even check recipient or canonical keys.
    expect(mget).toHaveBeenCalledTimes(1);
  });

  it('does NOT mark a slug dead when the rollup is empty but the recipient key has a hit', async () => {
    mget.mockResolvedValueOnce([[]]); // rollup empty
    mget.mockResolvedValueOnce([[{ recipient_name: 'Single Co' }]]); // recipient hit
    const dead = await confirmedDeadContractorSlugs(['single-co']);
    expect(dead.size).toBe(0);
    expect(mget).toHaveBeenCalledTimes(2); // no canonical check needed
  });

  it('does NOT mark a slug dead when the canonical-alias key points at a parent', async () => {
    mget.mockResolvedValueOnce([[]]); // rollup empty
    mget.mockResolvedValueOnce([[]]); // recipient empty
    mget.mockResolvedValueOnce([[{ canonical_slug: 'parent-co' }]]); // canonical has alias
    const dead = await confirmedDeadContractorSlugs(['child-co']);
    expect(dead.size).toBe(0);
  });

  it('does NOT mark a slug dead when any key is cold (null — never visited)', async () => {
    mget.mockResolvedValueOnce([null]); // rollup cold
    const dead = await confirmedDeadContractorSlugs(['cold-co']);
    expect(dead.size).toBe(0);
    expect(mget).toHaveBeenCalledTimes(1);
  });

  it('does NOT mark a slug dead when rollup is empty but recipient is cold', async () => {
    mget.mockResolvedValueOnce([[]]); // rollup cached empty
    mget.mockResolvedValueOnce([null]); // recipient cold
    const dead = await confirmedDeadContractorSlugs(['half-cold']);
    expect(dead.size).toBe(0);
  });

  it('fails OPEN (returns empty set) on a KV error', async () => {
    mget.mockRejectedValueOnce(new Error('KV down'));
    const dead = await confirmedDeadContractorSlugs(['any-co']);
    expect(dead.size).toBe(0);
  });

  it('handles mixed slugs: live, dead, and cold in one batch', async () => {
    // rollup: live-co has a hit, dead-co and cold-co are empty/cold
    mget.mockResolvedValueOnce([[{ rollup_name: 'Live Co' }], [], null]);
    // recipient: dead-co is empty, cold-co is cold (but cold-co was already filtered —
    // only dead-co needs the recipient check because its rollup was [])
    mget.mockResolvedValueOnce([[]]);
    // canonical: dead-co is empty
    mget.mockResolvedValueOnce([[]]);
    const dead = await confirmedDeadContractorSlugs(['live-co', 'dead-co', 'cold-co']);
    expect([...dead]).toEqual(['dead-co']);
  });

  it('returns an empty set for an empty input', async () => {
    const dead = await confirmedDeadContractorSlugs([]);
    expect(dead.size).toBe(0);
    expect(mget).not.toHaveBeenCalled();
  });

  it('deduplicates slugs', async () => {
    mget.mockResolvedValueOnce([[{ rollup_name: 'Co' }]]);
    const dead = await confirmedDeadContractorSlugs(['co', 'co', 'co']);
    expect(dead.size).toBe(0);
    // One mget call for the unique slug.
    expect(mget).toHaveBeenCalledTimes(1);
    expect(mget.mock.calls[0]).toHaveLength(1);
  });
});

describe('coldSectionContractorSlugs', () => {
  const cached = (k: string) => (k.includes('rollup:by-slug:co:') ? [{ rollup_uei: 'U', canonical_slug: 'co', child_ueis: ['U'] }] : null);
  beforeEach(() => {
    mget.mockReset();
    get.mockReset().mockImplementation(async (k: string) => cached(k));
  });

  it('flags a cached company with cold sections, and not one that is not cached at all (unknown)', async () => {
    mget.mockImplementation(async (...keys: string[]) => keys.map(() => null));
    expect([...(await coldSectionContractorSlugs(['co', 'co', 'never-seen', '']))]).toEqual(['co']);
  });

  it('keeps a company whose section is cached, even as an empty answer', async () => {
    mget.mockImplementation(async (...keys: string[]) => keys.map(() => []));
    expect((await coldSectionContractorSlugs(['co'])).size).toBe(0);
  });

  it('fails OPEN when the company or its sections cannot be read', async () => {
    mget.mockRejectedValue(new Error('KV down'));
    expect((await coldSectionContractorSlugs(['co'])).size).toBe(0);
    get.mockRejectedValue(new Error('KV down'));
    expect((await coldSectionContractorSlugs(['co'])).size).toBe(0);
  });
});
