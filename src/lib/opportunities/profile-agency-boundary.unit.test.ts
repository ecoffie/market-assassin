import { describe, it, expect, beforeEach } from 'vitest';
import { loadProfileBoundary, readProfileScopeRow, resetAgencyPairsCache } from './profile-agency-boundary';

/** Scripted fake: records which tables were read and answers from a queue per table. */
function fakeDb(answers: Record<string, Array<{ data?: unknown; error?: unknown; throws?: boolean }>>) {
  const reads: string[] = [];
  const next = (t: string) => {
    const a = answers[t]?.shift();
    if (!a) throw new Error(`no scripted answer for ${t}`);
    if (a.throws) throw new Error('network down');
    return { data: a.data ?? null, error: a.error ?? null };
  };
  const db = {
    from: (t: string) => {
      const chain = {
        select: (cols: string) => { reads.push(`${t}:${cols}`); return chain; },
        eq: () => chain,
        maybeSingle: async () => next(t),
        range: async () => next(t),
      };
      return chain;
    },
  };
  return { db, reads };
}

const CONFIRMED = { naics_codes: ['541512'], agencies: ['Department of Transportation'], agencies_source: 'user_confirmed' };
const PAIRS = [
  { department: 'TRANSPORTATION, DEPARTMENT OF', sub_tier: 'FEDERAL AVIATION ADMINISTRATION' },
  { department: 'DEPT OF DEFENSE', sub_tier: 'U.S. TRANSPORTATION COMMAND (USTRANSCOM)' },
];

beforeEach(() => resetAgencyPairsCache());

describe('loadProfileBoundary', () => {
  it('a confirmed list: reads the pairs view and returns the exact predicate', async () => {
    const { db, reads } = fakeDb({ sam_active_agency_pairs: [{ data: PAIRS }] });
    const b = await loadProfileBoundary(db, CONFIRMED, 0);
    expect(b).toMatchObject({ state: 'applied', predicate: 'department.in.("TRANSPORTATION, DEPARTMENT OF")', acceptedPairs: 1 });
    expect(reads).toEqual(['sam_active_agency_pairs:department, sub_tier']);
  });
  it('an unconfirmed list never reads the pairs and applies no boundary', async () => {
    const { db, reads } = fakeDb({});
    expect(await loadProfileBoundary(db, { ...CONFIRMED, agencies_source: 'auto_seeded' }, 0)).toMatchObject({ state: 'not_confirmed', predicate: null });
    expect(reads).toEqual([]);
  });
  it('the view not yet deployed (migration not applied) → not_deployed, never "no agencies" and never zero', async () => {
    const { db } = fakeDb({ sam_active_agency_pairs: [{ error: { code: '42P01', message: 'relation "sam_active_agency_pairs" does not exist' } }] });
    expect(await loadProfileBoundary(db, CONFIRMED, 0)).toMatchObject({ state: 'not_deployed', predicate: null });
  });
  it('a failed read → unavailable; a thrown read → unavailable', async () => {
    const a = fakeDb({ sam_active_agency_pairs: [{ error: { code: '57014', message: 'canceling statement due to statement timeout' } }] });
    expect(await loadProfileBoundary(a.db, CONFIRMED, 0)).toMatchObject({ state: 'unavailable', predicate: null });
    const b = fakeDb({ sam_active_agency_pairs: [{ throws: true }] });
    expect(await loadProfileBoundary(b.db, CONFIRMED, 0)).toMatchObject({ state: 'unavailable', predicate: null });
  });
  it('the pairs are cached for five minutes, then read again', async () => {
    const { db, reads } = fakeDb({ sam_active_agency_pairs: [{ data: PAIRS }, { data: PAIRS }] });
    await loadProfileBoundary(db, CONFIRMED, 0);
    await loadProfileBoundary(db, CONFIRMED, 4 * 60_000);
    expect(reads).toHaveLength(1);
    await loadProfileBoundary(db, CONFIRMED, 6 * 60_000);
    expect(reads).toHaveLength(2);
  });
});

describe('readProfileScopeRow', () => {
  it('reads agencies with their provenance; before the agencies_source column exists, reads without them', async () => {
    const ok = fakeDb({ user_notification_settings: [{ data: CONFIRMED }] });
    expect((await readProfileScopeRow(ok.db, 'a@b.test')).data).toEqual(CONFIRMED);
    expect(ok.reads).toEqual(['user_notification_settings:naics_codes, location_states, agencies, agencies_source']);
    const old = fakeDb({ user_notification_settings: [
      { error: { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' } },
      { data: { naics_codes: ['541512'] } },
    ] });
    expect((await readProfileScopeRow(old.db, 'a@b.test')).data).toEqual({ naics_codes: ['541512'] });
  });
  it('any other error is returned, never read as an empty profile', async () => {
    const boom = { code: '57014', message: 'timeout' };
    const f = fakeDb({ user_notification_settings: [{ error: boom }] });
    expect(await readProfileScopeRow(f.db, 'a@b.test')).toEqual({ data: null, error: boom });
  });
});
