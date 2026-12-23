import { describe, it, expect } from 'vitest';
import { newerVersionFrom, newerVersionNote } from './newer-version';
import type { CanonicalSolicitation } from './resolve-solicitation';

const fam = (notice_id: string, posted_date: string | null, deadline: string | null): CanonicalSolicitation => ({
  queried: 'X', notice: { notice_id, posted_date, solicitation_number: 'X' } as CanonicalSolicitation['notice'],
  status: 'open', response_deadline: deadline, amendment: 'Amd 0003', matched_by: 'solicitation_number', identifiers: [],
  version_count: 8, source: 'sam_opportunities', deadline_conflict: true, deadline_conflict_reasons: [], lot_deadlines: [], notice_ids: [],
} as unknown as CanonicalSolicitation);

describe('newerVersionFrom', () => {
  const exact = { notice_id: 'old', solicitation_number: 'X', posted_date: '2025-06-02T00:00:00Z' };
  it('discloses a different, later-posted family version with the family counts', () => {
    const v = newerVersionFrom(exact, fam('new', '2025-06-11T00:00:00Z', '2025-06-16T21:00:00Z'))!;
    expect(v).toMatchObject({ notice_id: 'new', response_deadline: '2025-06-16T21:00:00Z', family_version_count: 8, family_deadline_conflict: true });
    expect(newerVersionNote(v)).toBe('This is an older version of this solicitation. A newer amendment was posted on 2025-06-11; its response deadline is 2025-06-16.');
  });
  it('no claim when the family current IS the record, is not later, or there is no solicitation number', () => {
    expect(newerVersionFrom(exact, fam('old', '2025-06-11T00:00:00Z', null))).toBeNull();
    expect(newerVersionFrom(exact, fam('new', '2025-06-01T00:00:00Z', null))).toBeNull();
    expect(newerVersionFrom({ ...exact, solicitation_number: null }, fam('new', '2025-06-11T00:00:00Z', null))).toBeNull();
    expect(newerVersionFrom(exact, null)).toBeNull();
  });
  // Codex round 8 on #3607: the canonical version wins posted_date ties by notice_id, so a tie is still a later version.
  it('a family version posted at the same moment with a different notice_id is still the later version', () => {
    expect(newerVersionFrom(exact, fam('zz-canonical', exact.posted_date, null))?.notice_id).toBe('zz-canonical');
  });
  it('an unstated deadline is said as such, never invented', () => {
    expect(newerVersionNote(newerVersionFrom(exact, fam('new', '2025-06-11T00:00:00Z', null))!)).toMatch(/deadline is not stated/);
  });
});
