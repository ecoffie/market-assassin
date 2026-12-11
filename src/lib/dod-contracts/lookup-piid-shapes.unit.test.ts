/**
 * The archive loader and the contract-number lookup must spell one contract the same way (post-merge Codex finding on
 * #3193). Office codes that are all letters or start with a digit ("SPMELX", "47QTCK") are skipped by contractNumbers,
 * so the loader stored the raw value while the lookup searched only the compact form; both sources match by exact
 * array overlap, so the award could not be found by contract number in any spelling.
 */
import { describe, it, expect } from 'vitest';
import { canonicalPiid } from './archive';
import { contractNumberCandidates, lookupAnnouncedByContractNumber, type DodAwardDbRow, type DodAwardsSource } from './lookup';
import { hyphenatedContractNumber } from './parse';

const SHAPES: Array<[string, string[]]> = [
  ['digit-leading GSA code', ['47QTCK-24-F-0001', '47QTCK24F0001', '47qtck-24-f-0001', '47QTCK 24 F 0001']],
  ['all-letter DoDAAC', ['SPMELX-16-D-0009', 'SPMELX16D0009', 'spmelx16d0009']],
  ['letter in the serial', ['47QRAA-20-D-006C', '47QRAA-20-D006C', '47QRAA20D006C']],
  ['5-character serial', ['W912DY-26-C-00012', 'W912DY26C00012']],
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
  });
});
