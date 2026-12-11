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
import { canonicalListingKey } from './canonical-listing';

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

  it('preserves non-Latin cities, keeps office city out of known work locations, and handles placeholder solicitation keys uniformly', async () => {
    expect(locLabel('東京', 'Japan')).toBe('東京, Japan');
    expect(formatPlaceOfPerformance({ pop_city: '東京', pop_state: null, pop_country: 'Japan' })).toBe('東京, JAPAN');
    expect(canonicalListingKey({ solicitation_number: 'N/A', notice_id: 'n1' })).toBe('nid:n1');
    expect(canonicalListingKey({ solicitation_number: 'NONE', notice_id: 'n2' })).toBe('nid:n2');
    expect(canonicalListingKey({ solicitation_number: '0', notice_id: 'n3' })).toBe('nid:n3');

    const rows: Row[] = [
      notice('tx-zero-same-office', 'Army Cybersecurity Support', 'Cybersecurity.', '2026-12-20', {
        pop_city: '0',
        pop_state: 'TX',
        office_address: { city: 'Houston', state: 'TX' },
        naics_code: '518210',
      }),
      notice('japan-foreign', 'Army Cybersecurity Support Japan', 'Cybersecurity.', '2026-12-21', {
        pop_city: '',
        pop_state: '',
        pop_country: 'Japan',
        office_address: { city: 'Arlington', state: 'VA' },
        naics_code: '518210',
      }),
    ];
    const r = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 10, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: client(rows) },
    );
    const byId = new Map(r.horizons.open_now.items.map((i) => [i.notice_id, i.location_label]));
    expect(byId.get('tx-zero-same-office')).toBe('TX');
    expect(byId.get('japan-foreign')).toBe('Japan');
  });

  it('uses canonical exact-phrase matching for hyphenated titles, breaks ties by retained deadline, and aligns unmapped & listing counts', async () => {
    const rows: Row[] = [
      // Hyphenated exact-phrase title ("Fire-alarm") must classify as title ahead of description-only mention
      notice('desc-only', 'Facility Renovation', 'Includes fire alarm inspection as incidental work.', '2026-12-12', {
        solicitation_number: 'SOL-DESC-1',
        naics_code: '236220',
      }),
      notice('hyphen-title', 'Fire-alarm installation and testing', 'Building safety upgrade.', '2026-12-28', {
        solicitation_number: 'SOL-HYPH-1',
        naics_code: '238210',
      }),
    ];
    const rExact = await findOpportunities(
      { query: '"fire alarm"', limit_per_horizon: 10, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: client(rows) },
    );
    expect(rExact.horizons.open_now.items.map((i) => i.notice_id)).toEqual(['hyphen-title', 'desc-only']);
    expect(rExact.horizons.open_now.items[0].match_location).toBe('title');

    // Retained deadline tie-break + unmapped listing count parity:
    // Original notice due 2026-12-15 (earlier in array) is superseded by Amendment due 2027-03-01.
    // An unrelated notice due 2027-02-01 must rank AHEAD of the March-1 amendment.
    const sibRows: Row[] = [
      notice('orig-1', 'Army Cybersecurity Engineering', 'Cybersecurity.', '2026-12-15', {
        solicitation_number: 'W912L527QA777',
        posted_date: '2026-12-01',
        map_lat: null,
        naics_code: '518210',
      }),
      notice('mid-other', 'Army Cybersecurity Engineering', 'Cybersecurity.', '2027-02-01', {
        solicitation_number: 'W912L527QA888',
        posted_date: '2026-12-02',
        map_lat: 38.9,
        naics_code: '518210',
      }),
      notice('amend-1', 'Army Cybersecurity Engineering', 'Cybersecurity.', '2027-03-01', {
        solicitation_number: 'W912L527QA777',
        posted_date: '2026-12-09',
        map_lat: null,
        naics_code: '518210',
      }),
    ];
    const rTie = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 10, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: client(sibRows) },
    );
    expect(rTie.horizons.open_now.items.map((i) => i.notice_id)).toEqual(['mid-other', 'amend-1']);
    expect(rTie.horizons.open_now.matched_count).toBe(2);
    expect(rTie.horizons.open_now.unmapped_count).toBe(1);
  });

  it('pulls qualifying later-deadline sibling amendments past the 500-row fetch cap before collapsing', async () => {
    const capFiller = Array.from({ length: 499 }, (_, i) => notice(`filler-${i}`, 'Army Cybersecurity Support', 'Cybersecurity.', '2027-01-10', {
      solicitation_number: `W912L527QA${String(i).padStart(3, '0')}`,
      posted_date: '2026-12-01',
      naics_code: '518210',
    }));
    const original = notice('cap-orig', 'Army Cybersecurity Original', 'Cybersecurity.', '2026-12-15', {
      solicitation_number: 'W912L527QACAP',
      posted_date: '2026-12-01',
      naics_code: '518210',
    });
    const lateAmendment = notice('cap-amend', 'Army Zero Trust Cybersecurity Amendment 02', 'Zero trust cybersecurity.', '2027-06-01', {
      solicitation_number: 'W912L527QACAP',
      posted_date: '2026-12-09',
      naics_code: '518210',
    });
    const allRows = [original, ...capFiller, lateAmendment];
    const makeCapClient = () => ({
      from: (table: string) => {
        let inSols: string[] | null = null;
        let lim: number | null = null;
        let head = false;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const chain: any = new Proxy(function () {}, {
          get: (_t, k) => {
            if (k === 'then') {
              return (res: (v: unknown) => unknown) => {
                if (table !== 'sam_opportunities') return res({ data: [], count: 0, error: null });
                if (head) return res({ data: null, count: 0, error: null });
                let out = inSols ? allRows.filter((r) => inSols!.includes(String(r.solicitation_number))) : allRows;
                if (lim != null) out = out.slice(0, lim);
                return res({ data: out, count: allRows.length, error: null });
              };
            }
            return (...args: unknown[]) => {
              if (k === 'select' && (args[1] as { head?: boolean } | undefined)?.head) head = true;
              if (k === 'in' && args[0] === 'solicitation_number') inSols = args[1] as string[];
              if (k === 'limit') lim = args[0] as number;
              return chain;
            };
          },
          apply: () => chain,
        });
        return chain;
      },
      rpc: () => Promise.resolve({ data: null, error: null }),
    });
    const rFirst = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 25, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: makeCapClient() as never },
    );
    expect(rFirst.horizons.open_now.items.map((i) => i.notice_id)).not.toContain('cap-orig');

    const rTail = await findOpportunities(
      { query: 'cybersecurity services', agency: 'Army', limit_per_horizon: 25, offset_per_horizon: 475, horizons: { open_now: true, coming_back: false, coming_soon: false } },
      { client: makeCapClient() as never },
    );
    const tailIds = rTail.horizons.open_now.items.map((i) => i.notice_id);
    expect(tailIds).toContain('cap-amend');
    expect(tailIds).not.toContain('cap-orig');
  });
});
