/**
 * Regression tests for #3177 — find_opportunities Open now quality defects:
 * 1. Same-solicitation siblings collapse to one listing (keeping the latest).
 * 2. Junk city tokens ("0", ZIP-like "65900", "65900-1234", "N/A") never appear in location_label.
 * 3. Title and code matches (including direct market-term title hits like "Information Security" / "Zero Trust"
 *    and exact-phrase title hits) rank ahead of body-only passing mentions inside DIRECT_MATCH.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { findOpportunities, locLabel } from './find-opportunities';
import { formatPlaceOfPerformance } from './share-metadata';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
});
afterAll(() => vi.useRealTimers());

type Row = Record<string, unknown>;

const notice = (id: string, title: string, description: string, deadline: string, extra: Row = {}): Row => ({
  notice_id: id,
  solicitation_number: `SOL-${id}`,
  title,
  description,
  department: 'DEPT OF THE ARMY',
  sub_tier: 'DEPT OF THE ARMY',
  naics_code: '811310',
  psc_code: 'J073',
  notice_type: 'Combined Synopsis/Solicitation',
  response_deadline: deadline,
  posted_date: '2026-12-01',
  updated_at: '2026-12-01T00:00:00Z',
  ui_link: `https://sam.gov/opp/${id}`,
  pop_state: 'VA',
  pop_city: 'Fort Belvoir',
  pop_country: 'USA',
  office_address: null,
  ...extra,
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function client(rows: Row[]): any {
  const make = (table: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = new Proxy(function () {}, {
      get: (_t, k) => (k === 'then'
        ? (res: (v: unknown) => unknown) => res(table === 'sam_opportunities' ? { data: rows, count: rows.length, error: null } : { data: [], count: 0, error: null })
        : () => chain),
      apply: () => chain,
    });
    return chain;
  };
  return { from: (t: string) => make(t), rpc: () => make('rpc') };
}

describe('#3177 find_opportunities Open now quality', () => {
  it('collapses same-solicitation siblings and keeps the latest amendment', async () => {
    const rows: Row[] = [
      notice('8938ec0049f040509c7a8417601ffccc', 'Army Cybersecurity Support (Original)', 'Cybersecurity operations.', '2026-12-20', {
        solicitation_number: 'W912L527QA003',
        posted_date: '2026-12-01',
        updated_at: '2026-12-01T12:00:00Z',
        naics_code: '518210',
      }),
      notice('d00b6a2c21f84cfebac96eadd4ccd333', 'Army Cybersecurity Support (Amendment 01)', 'Cybersecurity operations amended.', '2026-12-22', {
        solicitation_number: 'w912l527qa003',
        posted_date: '2026-12-08',
        updated_at: '2026-12-08T15:00:00Z',
        naics_code: '518210',
      }),
      notice('other-notice', 'Army Cyber Defense Portal', 'Cyber defense.', '2026-12-25', {
        solicitation_number: 'W912L527QA099',
        posted_date: '2026-12-05',
        naics_code: '518210',
      }),
    ];
    const r = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 10, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: client(rows) },
    );
    const ids = r.horizons.open_now.items.map((i) => i.notice_id);
    expect(ids).toHaveLength(2);
    expect(ids).toContain('d00b6a2c21f84cfebac96eadd4ccd333');
    expect(ids).not.toContain('8938ec0049f040509c7a8417601ffccc');
  });

  it('never renders numeric or placeholder cities ("0, TX", "65900, NM") in location_label or share metadata', async () => {
    expect(locLabel('0', 'TX')).toBe('TX');
    expect(locLabel('65900', 'NM')).toBe('NM');
    expect(locLabel('65900-1234', 'NM')).toBe('NM');
    expect(locLabel('0', null)).toBeNull();
    expect(locLabel('N/A', 'VA')).toBe('VA');
    expect(locLabel('San Antonio', 'TX')).toBe('San Antonio, TX');

    expect(formatPlaceOfPerformance({ pop_city: '0', pop_state: 'TX', pop_country: 'USA' })).toBe('Texas');
    expect(formatPlaceOfPerformance({ pop_city: '65900', pop_state: 'NM', pop_country: 'USA' })).toBe('New Mexico');

    const rows: Row[] = [
      notice('52e0462b3cf54fda88d741d9f57ad8cb', 'Army Cybersecurity Operations', 'Cybersecurity.', '2026-12-20', {
        pop_city: '0',
        pop_state: 'TX',
        office_address: { city: 'Arlington', state: 'VA' },
        naics_code: '518210',
      }),
      notice('5d13351f919b46b1ae009930dbe07625', 'Army Network Security Engineering', 'Cybersecurity.', '2026-12-21', {
        pop_city: '65900',
        pop_state: 'NM',
        office_address: null,
        naics_code: '518210',
      }),
    ];
    const r = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 10, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: client(rows) },
    );
    const byId = new Map(r.horizons.open_now.items.map((i) => [i.notice_id, i.location_label]));
    expect(byId.get('52e0462b3cf54fda88d741d9f57ad8cb')).toBe('TX');
    expect(byId.get('5d13351f919b46b1ae009930dbe07625')).toBe('NM');
  });

  it('ranks title hits (including direct cyber terms like Information Security / Zero Trust) and code hits before description-only mentions inside DIRECT_MATCH', async () => {
    const rows: Row[] = [
      // Earlier deadline, description-only passing mention (kitchen equipment)
      notice('kitchen-desc-1', 'Kitchen Equipment Maintenance Services', 'Contractor must comply with Army cybersecurity requirements.', '2026-12-12', {
        naics_code: '811310',
        psc_code: 'J073',
      }),
      notice('kitchen-desc-2', 'Dining Facility Refrigeration Repair', 'Follow cybersecurity hygiene guidelines.', '2026-12-13', {
        naics_code: '811310',
        psc_code: 'J041',
      }),
      // Later deadline, direct market-term title hit (Information Security / Zero Trust)
      notice('infosec-title', 'Enterprise Information Security and Zero Trust Architecture', 'Zero trust engineering for Army networks.', '2026-12-28', {
        naics_code: '541512',
        psc_code: 'D307',
      }),
      // Later deadline, code-matched DIRECT_MATCH (PSC DJ01 / NAICS 518210)
      notice('code-direct-psc', 'Army Security Operations Monitoring', 'Continuous monitoring.', '2026-12-29', {
        naics_code: '541519',
        psc_code: 'DJ01',
      }),
      notice('code-direct-naics', 'Army Cloud Hosting Environment', 'Managed hosting.', '2026-12-30', {
        naics_code: '518210',
        psc_code: 'DA01',
      }),
    ];

    const r = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 10, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: client(rows) },
    );
    const items = r.horizons.open_now.items;
    const ids = items.map((i) => i.notice_id);
    // Title and code matches must occupy positions 0, 1, 2 — ahead of both description-only passing mentions.
    expect(new Set(ids.slice(0, 3))).toEqual(new Set(['infosec-title', 'code-direct-psc', 'code-direct-naics']));
    expect(new Set(ids.slice(3))).toEqual(new Set(['kitchen-desc-1', 'kitchen-desc-2']));
    const byId = new Map(items.map((i) => [i.notice_id, i.match_location]));
    expect(byId.get('infosec-title')).toBe('title');
    expect(byId.get('code-direct-psc')).toBe('codes');
    expect(byId.get('code-direct-naics')).toBe('codes');
    expect(byId.get('kitchen-desc-1')).toBe('description');
    expect(byId.get('kitchen-desc-2')).toBe('description');
  });
});
