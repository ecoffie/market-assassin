/**
 * The archive loader and the contract-number lookup must spell one contract the same way (post-merge Codex finding on
 * #3193). Office codes that are all letters or start with a digit ("SPMELX", "47QTCK") are skipped by contractNumbers,
 * so the loader stored the raw value while the lookup searched only the compact form; both sources match by exact
 * array overlap, so the award could not be found by contract number in any spelling.
 */
import { describe, it, expect } from 'vitest';
import { canonicalPiid, mapRawPages } from './archive';
import { contractNumberCandidates, lookupAnnouncedByContractNumber, type DodAwardDbRow, type DodAwardsSource } from './lookup';
import { hyphenatedContractNumber, otherContractNumbers } from './parse';

const SHAPES: Array<[string, string[]]> = [
  ['digit-leading GSA code', ['47QTCK-24-F-0001', '47QTCK24F0001', '47qtck-24-f-0001', '47QTCK 24 F 0001']],
  ['all-letter DoDAAC', ['SPMELX-16-D-0009', 'SPMELX16D0009', 'spmelx16d0009']],
  ['letter in the serial', ['47QRAA-20-D-006C', '47QRAA-20-D006C', '47QRAA20D006C']],
  ['5-character serial', ['W912DY-26-C-00012', 'W912DY26C00012']],
  ['5-character serial with a letter', ['FA2291-24-C-B0008', 'FA229124CB0008']],
  ['5-character order serial', ['N00019-24-F-50291', 'N0001924F50291']],
  ['ordinary DoD number (unchanged)', ['SP4701-26-D-0035', 'SP470126D0035']],
];

const row = (numbers: string[]): DodAwardDbRow => ({
  id: 'a'.repeat(32), announcement_id: 'b'.repeat(32), announcement_date: '2025-03-31', component: 'DEFENSE LOGISTICS AGENCY', ordinal: 1,
  raw_text: 'Sample Federal Services, Sample City, Virginia, has been awarded a $1,000,000 contract for supplies.',
  parse_status: 'parsed', contractors: [{ name: 'Sample Federal Services', small_business: false, location: 'Sample City, Virginia' }],
  multiple_award: false, amount_usd: 1000000, action: 'award', contract_numbers: numbers, primary_contract_number: numbers[0] ?? null,
  modification_number: null, work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null, obligated_at_award_usd: null,
});
/** Exact array overlap, as both production sources match (`.overlaps('contract_numbers', …)` / `&& $1::text[]`). */
const overlapSource = (rows: DodAwardDbRow[]): DodAwardsSource => ({
  byContractNumbers: async (candidates) => rows.filter((r) => r.contract_numbers.some((n) => candidates.includes(n))),
  search: async () => [],
});

describe('archive loader and lookup agree on contract-number spelling', () => {
  it.each(SHAPES)('%s: every spelling stores one form, and every spelling looks that form up', (_label, spellings) => {
    const stored = new Set(spellings.map((s) => canonicalPiid(s)));
    expect(stored.size).toBe(1);
    const [form] = [...stored];
    for (const typed of spellings) expect(contractNumberCandidates(typed)).toContain(form);
  });

  it.each(SHAPES)('%s: a loaded award is found by contract number in any spelling (exact overlap source)', async (_label, spellings) => {
    const source = overlapSource([row([canonicalPiid(spellings[0])!])]);
    for (const typed of spellings) {
      const r = await lookupAnnouncedByContractNumber(source, typed);
      expect(r.state, typed).toBe('found');
    }
  });

  it('hyphenatedContractNumber covers only the 6-2-1-4+ shape', () => {
    expect(hyphenatedContractNumber('47QTCK24F0001')).toBe('47QTCK-24-F-0001');
    expect(hyphenatedContractNumber('SPMELX16D0009')).toBe('SPMELX-16-D-0009');
    expect(hyphenatedContractNumber('GS-35F-0119Y')).toBeNull();
    expect(hyphenatedContractNumber('P00004')).toBeNull();
    // An all-digit run of the same length is an amount, not a contract number (one appears in the archive CSV).
    expect(hyphenatedContractNumber('49000000000000')).toBeNull();
    expect(hyphenatedContractNumber('')).toBeNull();
    // Two numbers glued together: the serial would be 17 characters, past FAR 4.1603's 8.
    expect(hyphenatedContractNumber('47QRAD20D3050-H9224124F0044')).toBeNull();
  });

  it('otherContractNumbers finds only the shapes contractNumbers skips', () => {
    const text = 'Order 47QTCK-18-D-0009 and SPMELX16D0009 under SP4701-26-D-0035, task order FA2291-24-C-B0008, $1,250,000.';
    expect(otherContractNumbers(text)).toEqual(['47QTCK-18-D-0009', 'SPMELX-16-D-0009', 'FA2291-24-C-B0008']);
    expect(otherContractNumbers('Total $49,000,000,000,000 over 202503311234 days.')).toEqual([]);
    // Lines the archive glued together are not contract numbers.
    expect(otherContractNumbers('Sample LLC (W912LM-16-D-000122192-1214Hamline Construction, Inc.)')).toEqual([]);
    expect(otherContractNumbers('Sample Inc., Huntsville, Alabama (W56HZV-15-D-ER16URS Federal Services Inc.)')).toEqual([]);
    // Source typos with an extra character: unhyphenated, a digit where the instrument letter goes (Reviewer A on #3205).
    for (const typo of ['N00016724D0016', 'N00042119D0060', 'N00042123F0890', 'N00003022C2001', 'N32201518D0055', 'N689361919D0010', 'N32205165C3501'])
      expect(otherContractNumbers(`Sample Corp., Sample City, Virginia, is awarded a $9,000,000 contract (${typo}).`), typo).toEqual([]);
    // A hyphenated number with a digit there is a real agreement or other transaction, and stays.
    expect(otherContractNumbers('agreement (HR0011-16-3-00004) and other transaction FA8723-26-9-B0003')).toEqual(['HR0011-16-3-00004', 'FA8723-26-9-B0003']);
  });
});

describe('archive page path (mapRawPages) stores the skipped shapes', () => {
  const page = {
    date: '2025-03-31', article_id: '4100001',
    paragraphs: [
      'DEFENSE LOGISTICS AGENCY',
      'Sample Federal Services,* Sample City, Virginia, has been awarded a maximum $9,800,000 firm-fixed-price, indefinite-delivery/indefinite-quantity contract for valves. This was a competitive acquisition with three responses received. Location of performance is Virginia, with a March 31, 2028, ordering period end date. Defense Logistics Agency Land and Maritime, Columbus, Ohio, is the contracting activity (SPMELX-16-D-0009).',
      'Sample Systems Inc., Sample Town, Maryland, has been awarded a $4,500,000 firm-fixed-price order (47QTCK-18-D-0009) for spare parts. Work will be performed in Sample Town, Maryland, and is expected to be completed by March 2027. Defense Logistics Agency Aviation, Richmond, Virginia, is the contracting activity.',
      'AIR FORCE',
      'Sample Aerospace LLC, Sample Springs, Colorado, has been awarded a $2,100,000 cost-plus-fixed-fee contract for test support. Work will be performed at Sample Springs, Colorado, and is expected to be completed by March 31, 2027. Air Force Test Center, Edwards Air Force Base, California, is the contracting activity (FA2291-24-C-B0008).',
    ],
  };
  const awards = () => [...mapRawPages([page]).awardsByAnnouncement.values()].flat();

  it('each paragraph keeps its number in the hyphenated form, as primary when it closes the paragraph', () => {
    const got = awards().map((a) => [a.contract_numbers, a.primary_contract_number, a.parse_status]);
    expect(got).toEqual([
      [['SPMELX-16-D-0009'], 'SPMELX-16-D-0009', 'parsed'],
      [['47QTCK-18-D-0009'], null, 'parsed'],
      [['FA2291-24-C-B0008'], 'FA2291-24-C-B0008', 'parsed'],
    ]);
  });

  it.each([
    ['SPMELX-16-D-0009', 'SPMELX16D0009', 'spmelx-16-d-0009'],
    ['47QTCK-18-D-0009', '47QTCK18D0009', '47QTCK 18 D 0009'],
    ['FA2291-24-C-B0008', 'FA229124CB0008'],
  ])('a loaded award is found by any spelling of %s', async (...spellings) => {
    const loaded = awards().map((a) => ({ ...row(a.contract_numbers), raw_text: a.raw_text }));
    const source = overlapSource(loaded);
    for (const typed of spellings) {
      const r = await lookupAnnouncedByContractNumber(source, typed);
      expect(r.state, typed).toBe('found');
    }
  });
});
