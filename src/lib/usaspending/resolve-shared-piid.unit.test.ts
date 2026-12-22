/**
 * #3465 Spec v2: a contract number (PIID) shared by many awards is never resolved to one silently.
 * Fixtures: public USAspending spending_by_award, captured read-only 2026-12-14 (19 and 28 awards). No network.
 */
import { describe, expect, it } from 'vitest';
import {
  PIID_SEARCH_MAX_PAGES,
  agencyInitials,
  agencyMatches,
  matchesNarrowing,
  parentPiidFromGeneratedId,
  resolvePiidToIdChecked,
} from './award-detail';
import {
  GM_ID, ILLUMINA_ID, RMF_IDS, SHARED_A, SHARED_B, UNIQUE, fakeUsaspending, rowsFor,
} from './__fixtures__/shared-piid/fake-usaspending';

describe('the two PIIDs from #3465 are ambiguous, with every award listed', () => {
  it(`${SHARED_A} → ambiguous, 19 candidates (the old limit-10 keyword search saw 10)`, async () => {
    const { fetcher, calls } = fakeUsaspending();
    const r = await resolvePiidToIdChecked(SHARED_A, fetcher);
    expect(r.state).toBe('ambiguous');
    if (r.state !== 'ambiguous') return;
    expect(r.candidates).toHaveLength(19);
    expect(r.matched).toBe(19);
    expect(r.capped).toBe(false);
    expect(r.candidates.map((c) => c.recipient)).toContain('ILLUMINA, INC.');
    // Searched by exact award id, 100 per page, in both type groups.
    expect(calls.every((b) => b.filters.award_ids?.[0] === SHARED_A && !b.filters.keywords && b.limit === 100)).toBe(true);
    expect(calls.some((b) => b.filters.award_type_codes.some((c: string) => c.startsWith('IDV_')))).toBe(true);
  });

  it(`${SHARED_B} → ambiguous, 28 candidates, each with its parent vehicle`, async () => {
    const r = await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher);
    expect(r.state).toBe('ambiguous');
    if (r.state !== 'ambiguous') return;
    expect(r.candidates).toHaveLength(28);
    expect(new Set(r.candidates.map((c) => c.parentPiid)).size).toBe(28);
  });

  it('agency alone does not narrow them (all NIH): still ambiguous', async () => {
    const r = await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { agency: 'NIH' });
    expect(r.state).toBe('ambiguous');
    if (r.state === 'ambiguous') expect(r.candidates).toHaveLength(28);
  });
});

describe('narrowing picks the one award only when one is left', () => {
  it('parent vehicle → Illumina under 75N92020D00022', async () => {
    const r = await resolvePiidToIdChecked(SHARED_A, fakeUsaspending().fetcher, { parentPiid: '75N92020D00022' });
    expect(r).toMatchObject({ state: 'found', value: ILLUMINA_ID, matched: 19 });
    if (r.state === 'found') expect(r.candidate?.recipient).toBe('ILLUMINA, INC.');
  });

  it('parent vehicle → General & Mechanical Services under 75N99022A00018 (past the old 10-row cut-off)', async () => {
    const idx = rowsFor(SHARED_B).findIndex((x) => x.generated_internal_id === GM_ID);
    expect(idx).toBeGreaterThanOrEqual(10);
    const r = await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { parentPiid: '75N99022A00018' });
    expect(r).toMatchObject({ state: 'found', value: GM_ID });
  });

  it('recipient name or UEI narrows too', async () => {
    expect(await resolvePiidToIdChecked(SHARED_A, fakeUsaspending().fetcher, { recipient: 'Illumina' })).toMatchObject({ state: 'found', value: ILLUMINA_ID });
    const uei = rowsFor(SHARED_B).find((x) => x.generated_internal_id === GM_ID)!['Recipient UEI'];
    expect(await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { recipientUei: uei })).toMatchObject({ state: 'found', value: GM_ID });
  });

  it('RMF Engineering holds two orders with this number under two parents: the vendor alone stays ambiguous', async () => {
    const r = await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { recipient: 'RMF Engineering' });
    expect(r.state).toBe('ambiguous');
    if (r.state === 'ambiguous') expect(r.candidates.map((c) => c.generatedId).sort()).toEqual([...RMF_IDS].sort());
    expect(await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { recipient: 'RMF Engineering', parentPiid: '75N99026D00019' }))
      .toMatchObject({ state: 'found', value: RMF_IDS[0] });
  });

  it('a filter that removes every match on a complete search is not_found, with how many the number matched', async () => {
    expect(await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { parentPiid: 'NOPE00000' })).toEqual({ state: 'not_found', matched: 28 });
  });

  it('matchesNarrowing: agency matches the sub-agency by acronym or name', () => {
    const c = { generatedId: 'x', piid: 'p', parentPiid: null, recipient: 'A', recipientUei: null, awardingAgency: 'Department of Health and Human Services', awardingSubAgency: 'National Institutes of Health', description: null, startDate: null, endDate: null, amount: null };
    expect(matchesNarrowing(c, { agency: 'NIH' })).toBe(true);
    expect(matchesNarrowing(c, { agency: 'national institutes of health' })).toBe(true);
    expect(matchesNarrowing(c, { agency: 'VA' })).toBe(false);
    expect(matchesNarrowing(c, { parentPiid: 'NONE' })).toBe(true); // standalone award
  });
});

describe('Reviewer B on #3471: agency acronyms and empty keys', () => {
  const cand = (agency: string, sub: string | null = null, uei: string | null = null) => ({ generatedId: 'x', piid: 'p', parentPiid: null, recipient: 'A', recipientUei: uei, awardingAgency: agency, awardingSubAgency: sub, description: null, startDate: null, endDate: null, amount: null });

  it('initials keep OF and also drop the leading "Department of": DOD, DOJ, HHS and VA match', () => {
    expect(agencyInitials('Department of Defense')).toContain('DOD');
    expect(agencyInitials('Department of Justice')).toContain('DOJ');
    expect(agencyInitials('Department of Health and Human Services')).toContain('HHS');
    expect(agencyInitials('Department of Veterans Affairs')).toContain('VA');
    expect(matchesNarrowing(cand('Department of Defense', 'Department of the Navy'), { agency: 'DOD' })).toBe(true);
    expect(matchesNarrowing(cand('Department of Health and Human Services', 'National Institutes of Health'), { agency: 'HHS' })).toBe(true);
    expect(matchesNarrowing(cand('Department of Veterans Affairs'), { agency: 'VA' })).toBe(true);
    expect(matchesNarrowing(cand('Department of Veterans Affairs'), { agency: 'DOD' })).toBe(false);
  });

  it('HHS on the PR\'s own 28-award fixture keeps every award (all HHS/NIH), not a false not_found', async () => {
    const r = await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, { agency: 'HHS' });
    expect(r.state).toBe('ambiguous');
    if (r.state === 'ambiguous') expect(r.candidates).toHaveLength(28);
  });

  it('a key that normalizes to nothing is not a filter: it neither matches only null-UEI rows nor removes every award', async () => {
    // recipient_uei "---" used to match any candidate whose UEI is null; agency "The" / "---" matched every candidate.
    expect(matchesNarrowing(cand('Department of Defense', null, 'ABC123'), { recipientUei: '---' })).toBe(true);
    for (const n of [{ agency: '---' }, { agency: 'The' }, { recipientUei: '---' }, { recipient: 'Inc.' }, { parentPiid: '--' }]) {
      const r = await resolvePiidToIdChecked(SHARED_B, fakeUsaspending().fetcher, n);
      expect(r.state).toBe('ambiguous');
      if (r.state === 'ambiguous') expect(r.candidates).toHaveLength(28);
    }
  });
});

describe('Reviewer A on #3471: more acronyms, whole-word acronyms, standalone parent on a capped search', () => {
  it('USDA, USAF and USN (and NAVY, ARMY, DHS, GSA, NASA) match their departments', () => {
    expect(agencyMatches('Department of Agriculture', 'USDA')).toBe(true);
    expect(agencyMatches('Department of the Air Force', 'USAF')).toBe(true);
    expect(agencyMatches('Department of the Navy', 'USN')).toBe(true);
    expect(agencyMatches('Department of the Navy', 'Navy')).toBe(true);
    expect(agencyMatches('Department of the Army', 'ARMY')).toBe(true);
    expect(agencyMatches('Department of Homeland Security', 'DHS')).toBe(true);
    expect(agencyMatches('General Services Administration', 'GSA')).toBe(true);
    expect(agencyMatches('National Aeronautics and Space Administration', 'NASA')).toBe(true);
    expect(agencyMatches('Department of Agriculture', 'USAF')).toBe(false);
  });

  it('a short acronym matches whole words or an acronym, never a substring ("VA" is not in NAVAL)', () => {
    expect(agencyMatches('Naval Sea Systems Command', 'VA')).toBe(false);
    expect(agencyMatches('Department of the Navy', 'VA')).toBe(false);
    expect(agencyMatches('Department of Veterans Affairs', 'VA')).toBe(true);
    expect(agencyMatches('Veterans Health Administration', 'VA')).toBe(false);
    expect(agencyMatches('National Institutes of Health', 'NIH')).toBe(true);
    // A longer name still matches as a substring of the full name.
    expect(agencyMatches('National Institutes of Health', 'institutes of health')).toBe(true);
  });

  it('a capped search with one candidate left is never promoted to found by parent_piid NONE / -NONE-', async () => {
    for (const parentPiid of ['NONE', '-NONE-']) {
      const r = await resolvePiidToIdChecked(SHARED_A, fakeUsaspending({ alwaysHasNext: true }).fetcher, { parentPiid, recipient: 'Illumina' });
      expect(r.state, parentPiid).not.toBe('found');
    }
    const real = await resolvePiidToIdChecked(SHARED_A, fakeUsaspending({ alwaysHasNext: true }).fetcher, { parentPiid: '75N92020D00022' });
    expect(real.state).toBe('found');
  });
});

describe('unchanged and edge states', () => {
  it('a unique PIID is found as before', async () => {
    expect(await resolvePiidToIdChecked(UNIQUE, fakeUsaspending().fetcher)).toMatchObject({ state: 'found', value: 'CONT_AWD_N0002496F4060_9700_-NONE-_-NONE-', matched: 1 });
  });

  it('a full generated id passes straight through with no search', async () => {
    const { fetcher, calls } = fakeUsaspending();
    expect(await resolvePiidToIdChecked(` ${GM_ID} `, fetcher)).toMatchObject({ state: 'found', value: GM_ID });
    expect(await resolvePiidToIdChecked('cont_idv_x_1', fetcher)).toMatchObject({ state: 'found' });
    expect(calls).toHaveLength(0);
  });

  it('rows whose Award ID is not exactly the PIID are ignored', async () => {
    const noise = [{ 'Award ID': `${UNIQUE}X`, generated_internal_id: 'CONT_AWD_OTHER_1_-NONE-_-NONE-' }];
    expect(await resolvePiidToIdChecked(UNIQUE, fakeUsaspending({ noise }).fetcher)).toMatchObject({ state: 'found', matched: 1 });
  });

  it('pages until done: 28 awards over three pages are all collected', async () => {
    const { fetcher, calls } = fakeUsaspending({ pageSize: 10 });
    const r = await resolvePiidToIdChecked(SHARED_B, fetcher);
    expect(r).toMatchObject({ state: 'ambiguous', matched: 28 });
    expect(calls.filter((b) => !b.filters.award_type_codes[0].startsWith('IDV_')).map((b) => b.page)).toEqual([1, 2, 3]);
    expect(await resolvePiidToIdChecked(SHARED_B, fakeUsaspending({ pageSize: 10 }).fetcher, { parentPiid: '75N99022A00018' })).toMatchObject({ state: 'found', value: GM_ID });
  });

  it('a search past the cap is never found and never not_found', async () => {
    const capped = () => fakeUsaspending({ alwaysHasNext: true });
    const one = await resolvePiidToIdChecked(SHARED_A, capped().fetcher, { recipient: 'Illumina' });
    expect(one.state).toBe('capped');
    const none = await resolvePiidToIdChecked(SHARED_A, capped().fetcher, { recipient: 'Nobody At All' });
    expect(none.state).toBe('capped');
    const many = await resolvePiidToIdChecked(SHARED_A, capped().fetcher);
    expect(many).toMatchObject({ state: 'ambiguous', capped: true });
    // Named parent vehicle (USAspending's own key for an order) is the one exception.
    expect(await resolvePiidToIdChecked(SHARED_A, capped().fetcher, { parentPiid: '75N92020D00022' })).toMatchObject({ state: 'found', value: ILLUMINA_ID });
    const { fetcher, calls } = capped();
    await resolvePiidToIdChecked(SHARED_A, fetcher);
    expect(calls.filter((b) => !b.filters.award_type_codes[0].startsWith('IDV_'))).toHaveLength(PIID_SEARCH_MAX_PAGES);
  });

  it('a failed or thrown group makes the answer unavailable, never found or not_found', async () => {
    expect((await resolvePiidToIdChecked(UNIQUE, fakeUsaspending({ failGroup: 'idvs' }).fetcher)).state).toBe('unavailable');
    expect((await resolvePiidToIdChecked(UNIQUE, fakeUsaspending({ failGroup: 'contracts' }).fetcher)).state).toBe('unavailable');
    expect((await resolvePiidToIdChecked(UNIQUE, fakeUsaspending({ throwGroup: 'idvs' }).fetcher)).state).toBe('unavailable');
  });

  it('parentPiidFromGeneratedId reads USAspending\'s key', () => {
    expect(parentPiidFromGeneratedId(ILLUMINA_ID, SHARED_A)).toBe('75N92020D00022');
    expect(parentPiidFromGeneratedId('CONT_AWD_N0002496F4060_9700_-NONE-_-NONE-', UNIQUE)).toBeNull();
    expect(parentPiidFromGeneratedId('ASST_X', 'X')).toBeNull();
  });
});
