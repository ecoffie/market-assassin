import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ resolve: (async () => ({ kind: 'not_found' })) as () => Promise<unknown> }));
vi.mock('@/lib/seo/contractor-resolve', async (orig) => ({ ...(await orig<object>()), resolveContractor: () => h.resolve() }));
vi.mock('@/lib/bigquery/recipients', async (orig) => ({ ...(await orig<object>()), getRollupBySlug: async (s: string) => ({ canonical_slug: s, child_ueis: ['UEI1', 'UEI2'] }) }));
import { contractorPageUrl, contractorPageUrlForUei, profileUrlFields, withCandidatePageUrls } from './profile-url';

const PAGE = 'https://getmindy.ai/contractors/2lyons-aerospace-llc';
afterEach(() => vi.restoreAllMocks());

it('a candidate gets a link only when it already carries its slug', () => {
  expect(withCandidatePageUrls([{ name: 'A', canonical_slug: '2lyons-aerospace-llc' }, { name: 'B' }])).toEqual([
    { name: 'A', canonical_slug: '2lyons-aerospace-llc', profile_url: PAGE }, { name: 'B' },
  ]);
});

it('only a real slug becomes a URL', () => {
  for (const bad of [undefined, null, '', '-x', 'A B', '../x', 'x?y', 7]) expect(contractorPageUrl(bad)).toBeNull();
});

it('fields are both present or both absent', () => {
  expect(profileUrlFields(null)).toEqual({});
  expect(Object.keys(profileUrlFields(PAGE))).toEqual(['profile_url', 'profile_url_note']);
});

it('by UEI: follows the page redirect to the parent, only when the parent holds that UEI', async () => {
  h.resolve = async () => ({ kind: 'redirect', slug: '2lyons-aerospace-llc' });
  expect(await contractorPageUrlForUei('UEI2', '2LYONS SUB LLC')).toBe(PAGE);
  expect(await contractorPageUrlForUei('UEI9', '2LYONS SUB LLC')).toBeNull();
});

it('by UEI: an unknown page, a missing name or an error gives no link', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const kind of ['not_found', 'unavailable']) {
    h.resolve = async () => ({ kind });
    expect(await contractorPageUrlForUei('UEI1', 'X LLC')).toBeNull();
  }
  h.resolve = async () => { throw new Error('cache down'); };
  expect(await contractorPageUrlForUei('UEI1', 'X LLC')).toBeNull();
  expect(await contractorPageUrlForUei('UEI1', null)).toBeNull();
});
