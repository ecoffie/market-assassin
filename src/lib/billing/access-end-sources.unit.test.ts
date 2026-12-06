import { describe, expect, it } from 'vitest';
import { fetchActivePurchases } from './access-end-sources';
import { purchasesQuery } from './__test-helpers__/postgrest-purchases-mock';

const victim = { user_email: 'victim@example.com', bundle: 'ultimate-govcon-bundle', tier: null, status: 'completed', superseded_by: null };
const own = { user_email: 'me@example.com', bundle: null, tier: 'hunter_pro', status: 'completed', superseded_by: null };
const client = (rows: Record<string, unknown>[]) => ({ from: () => purchasesQuery(rows) });

describe('fetchActivePurchases: exact ownership, never a pattern', () => {
  it.each(['*@example.com', '%@example.com', '_ictim@example.com', 'victim@example.com%', '*'])(
    'an email containing wildcard characters (%s) gets NO other user\'s purchases',
    async (email) => {
      const { data, error } = await fetchActivePurchases(client([victim, own]), email, 'tier, bundle');
      expect(error).toBeNull();
      expect(data).toEqual([]);
    },
  );

  it('returns the owner\'s completed, non-superseded rows (exact, case-insensitive on the given spelling)', async () => {
    const rows = [own, { ...own, status: 'refunded' }, { ...own, superseded_by: 'p2' }];
    expect((await fetchActivePurchases(client(rows), 'Me@Example.com', 'tier, bundle')).data).toHaveLength(1);
    expect((await fetchActivePurchases(client(rows), 'me@example.com', 'tier, bundle')).data).toHaveLength(1);
  });

  it('an empty email returns nothing without querying', async () => {
    expect((await fetchActivePurchases({ from: () => { throw new Error('no query'); } }, '  ', 'tier')).data).toEqual([]);
  });
});
