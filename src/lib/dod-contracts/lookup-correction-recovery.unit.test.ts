/**
 * Reviewer B findings on #3364 (head e73d9aa92): the correction recovery gate, the "for <Firm>" correction wording with
 * the 50-row day scan, the parent vehicle read as the replaced number, and the fallback matcher's number normalization.
 * Each case is red on e73d9aa92.
 */
import { describe, it, expect } from 'vitest';
import { compact, lookupAnnouncedByContractNumber, resolveAnnouncedForContract, type DodAwardDbRow, type DodAwardsSource, type AnnouncedSearchFilters } from './lookup';
import { parseCorrection, parseParagraph } from './parse';

const row = (p: Partial<DodAwardDbRow>): DodAwardDbRow => ({
  id: 'r', announcement_id: 'a', announcement_date: '2025-10-14', component: 'NAVY', ordinal: 1,
  raw_text: 'Acme Ship Repair Inc., Norfolk, Virginia, is awarded a $9,000,000 firm-fixed-price contract for repair.',
  parse_status: 'parsed', contractors: [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }],
  multiple_award: false, amount_usd: 9000000, action: 'award', contract_numbers: ['N00024-26-C-7001'], primary_contract_number: 'N00024-26-C-7001',
  modification_number: null, work_locations: 'Norfolk, Virginia', completion_date: null, contracting_activity: null, competed: null, offers_received: null, obligated_at_award_usd: null,
  ...p,
});
const noteRow = (id: string, date: string, raw_text: string): DodAwardDbRow =>
  row({ id, announcement_date: date, parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null, raw_text });

/** A source whose number lookup answers by the candidates asked for, as the real one does. */
const byNumber = (map: Record<string, DodAwardDbRow[]>, extra: Partial<DodAwardsSource> & { fixes?: DodAwardDbRow[] } = {}): DodAwardsSource & { searchCalls: number } => {
  const s = {
    searchCalls: 0,
    byContractNumbers: async (cands: string[]) => {
      const keys = new Set(cands.map(compact));
      return Object.entries(map).filter(([k]) => keys.has(k)).flatMap(([, rows]) => rows);
    },
    byText: async () => extra.fixes ?? [],
    search: async (f: AnnouncedSearchFilters, limit: number) => { s.searchCalls += 1; return (extra.search ? extra.search(f, limit) : []); },
  };
  return s;
};

const LOCKHEED = [{ name: 'Lockheed Martin Corp.', location: 'Fort Worth, Texas', small_business: false }];
const MOD_TEXT = 'Lockheed Martin Corp., Lockheed Martin Aeronautics Co., Fort Worth, Texas, is awarded a $70,107,750 modification (P00001) to a cost-plus-fixed-fee, firm-fixed-price contract (N0001925C0080). This modification adds scope. Naval Air Systems Command, Patuxent River, Maryland, is the contracting activity.';
const MOD_FIX = 'CORRECTION: The contract announced on April 21, 2026, for Lockheed Martin Corp., Lockheed Martin Aeronautics Co., Fort Worth, Texas (N0001925C0080), for a $70,107,750 modification (P00001), was announced with an incorrect contract number. The correct contract number is N0001926C0115. The contracting activity is Naval Air Systems Command, Patuxent River, Maryland.';
const mod = row({ ...(parseParagraph(MOD_TEXT, 'NAVY', 13) as Partial<DodAwardDbRow>), id: 'm', announcement_date: '2026-04-21' });
const base = row({ id: 'base', announcement_date: '2026-04-20', contractors: LOCKHEED, amount_usd: 100000000, action: 'award', contract_numbers: ['N00019-26-C-0115'], primary_contract_number: 'N00019-26-C-0115' });

describe('P2-1: the recovery gate', () => {
  it('a modification correction recovers P00001 even when the base award is already on file under the corrected number', async () => {
    const src = byNumber({ N0001926C0115: [base], N0001925C0080: [mod] }, { fixes: [noteRow('fx', '2026-04-23', MOD_FIX)] });
    const res = await resolveAnnouncedForContract(src, 'N0001926C0115');
    expect(res.announced?.contract_number).toBe('N00019-26-C-0115');
    expect(res.related).toHaveLength(1);
    expect(res.related[0]).toMatchObject({ action: 'modification', modification_number: 'P00001' });
    expect(res.related[0].contract_numbers).toContain('N00019-26-C-0115');
    expect(res.unmatched_corrections).toBeUndefined();
  });

  it('the same correction reposted on two days attaches to the one recovered P00001, never a second row', async () => {
    const src = byNumber({ N0001925C0080: [mod] }, { fixes: [noteRow('fx1', '2026-04-23', MOD_FIX), noteRow('fx2', '2026-04-24', MOD_FIX)] });
    const res = await resolveAnnouncedForContract(src, 'N0001926C0115');
    expect(res.related).toHaveLength(1);
    expect(res.related[0].corrections).toHaveLength(2);
    expect(res.unmatched_corrections).toBeUndefined();
  });

  it('base-award recovery is not blocked by a delivery order that only references the number (no type-F own number)', async () => {
    const original = row({ id: 'o', contract_numbers: ['N00024-26-C-7001'], primary_contract_number: 'N00024-26-C-7001' });
    const referencing = row({ id: 'ref', announcement_date: '2025-10-30', action: 'order', amount_usd: 1000000, contract_numbers: ['N00024-26-C-7002'], primary_contract_number: 'N00024-26-C-7002',
      raw_text: 'Acme Ship Repair Inc., Norfolk, Virginia, is awarded a $1,000,000 delivery order (0035) to contract N00024-26-C-7002.' });
    const fix = noteRow('fx', '2025-10-20', 'CORRECTION: The $9,000,000 contract (N00024-26-C-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.');
    const src = byNumber({ N0002426C7002: [referencing], N0002426C7001: [original] }, { fixes: [fix] });
    const res = await resolveAnnouncedForContract(src, 'N0002426C7002');
    expect(res.announced).toMatchObject({ action: 'award', contract_number: 'N00024-26-C-7002' });
    expect(res.announced?.superseded_contract_numbers).toEqual(['N00024-26-C-7001']);
    expect(res.unmatched_corrections).toBeUndefined();
  });
});

describe('P2-2: "announced on <date>, for <Firm>," corrections and the day scan', () => {
  it('parseCorrection reads the firm after "for" (Navy/AF/DLA wording)', () => {
    expect(parseCorrection(MOD_FIX)?.contractor).toBe('Lockheed Martin Corp.');
    expect(parseCorrection('CORRECTION: The contract announced on Nov. 3, 2026, for Acme Supply Co., Columbus, Ohio (SPE7M1-26-D-0001), was announced with an incorrect contract number. The correct contract number is SPE7M1-26-D-0002.')?.contractor).toBe('Acme Supply Co.');
  });

  const FIX = 'CORRECTION: The contract announced on Oct. 14, 2025, for Acme Ship Repair Inc., Norfolk, Virginia (N00024-26-C-7001), was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.';
  const filler = (n: number) => row({ id: `f${n}`, ordinal: n, contractors: [{ name: `Filler ${n} LLC`, location: null, small_business: null }], contract_numbers: [`N00024-26-C-${String(8000 + n)}`], primary_contract_number: `N00024-26-C-${String(8000 + n)}` });
  const day = Array.from({ length: 70 }, (_, i) => (i + 1 === 60 ? row({ id: 'target', ordinal: 60 }) : filler(i + 1)));

  it('a target at ordinal 60 of a 70-row day is recovered by its old number, not lost to a 50-row scan', async () => {
    const src = byNumber({}, { fixes: [noteRow('fx', '2025-10-20', FIX)], search: (_f, limit) => day.slice(0, limit) });
    src.byContractNumbers = async (c) => (c.map(compact).includes('N0002426C7001') ? [day[59]] : []);
    const res = await resolveAnnouncedForContract(src, 'N0002426C7002');
    expect(res.announced?.contract_number).toBe('N00024-26-C-7002');
    expect(res.announced?.superseded_contract_numbers).toEqual(['N00024-26-C-7001']);
    expect(res.unmatched_corrections).toBeUndefined();
    expect(src.searchCalls).toBe(0);
  });

  it('only the row announced on the date the correction names is recovered', async () => {
    const wrongDay = row({ id: 'wd', announcement_date: '2025-09-01', amount_usd: 1000, raw_text: 'Acme Ship Repair Inc. other day.' });
    const src = byNumber({ N0002426C7001: [wrongDay] }, { fixes: [noteRow('fx', '2025-10-20', FIX)] });
    const res = await lookupAnnouncedByContractNumber(src, 'N0002426C7002');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards).toHaveLength(0);
    expect(res.unmatched_corrections).toHaveLength(1);
  });

  it('a leading "The" is never the firm search word: "The Boeing Co." does not take a correction about "Theta Marine"', async () => {
    const theta = row({ id: 'th', contractors: [{ name: 'Theta Marine Inc.', location: null, small_business: null }] });
    const fix = noteRow('fx', '2025-10-20', 'CORRECTION: The contract announced on Oct. 14, 2025, for The Boeing Co., St. Louis, Missouri (N00024-26-C-7001), was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.');
    const src = byNumber({ N0002426C7001: [theta] }, { fixes: [fix] });
    const res = await lookupAnnouncedByContractNumber(src, 'N0002426C7001');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards[0].corrections ?? []).toHaveLength(0);
    expect(res.unmatched_corrections).toHaveLength(1);
  });
});

describe('number recovery still honours the firm the notice names (Codex P2 on #3364, head f6f6a68a2)', () => {
  it('looked up by the CORRECTED number, Boeing\'s notice never renames Theta Marine\'s C7001', async () => {
    const theta = row({ id: 'th', contractors: [{ name: 'Theta Marine Inc.', location: null, small_business: null }] });
    const fix = noteRow('fx', '2025-10-20', 'CORRECTION: The contract announced on Oct. 14, 2025, for The Boeing Co., St. Louis, Missouri (N00024-26-C-7001), was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.');
    const src = byNumber({ N0002426C7001: [theta] }, { fixes: [fix] });
    const res = await lookupAnnouncedByContractNumber(src, 'N0002426C7002');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards).toHaveLength(0);
    expect(res.unmatched_corrections).toHaveLength(1);
  });

  it('the named firm\'s own award under the old number is still recovered by number', async () => {
    const boeing = row({ id: 'bo', contractors: [{ name: 'The Boeing Co.', location: 'St. Louis, Missouri', small_business: false }] });
    const fix = noteRow('fx', '2025-10-20', 'CORRECTION: The contract announced on Oct. 14, 2025, for The Boeing Co., St. Louis, Missouri (N00024-26-C-7001), was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.');
    const res = await lookupAnnouncedByContractNumber(byNumber({ N0002426C7001: [boeing] }, { fixes: [fix] }), 'N0002426C7002');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards[0]?.contract_numbers).toContain('N00024-26-C-7002');
    expect(res.awards[0]?.corrections).toHaveLength(1);
  });
});

describe('P2-3: the parent vehicle is never the replaced contract number', () => {
  const TEXT = 'CORRECTION: The $4,000,000 order against contract N00024-21-D-4312 (N00024-26-F-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-F-7002.';

  it('parseCorrection picks the order number, not the parent IDIQ listed before it', () => {
    expect(parseCorrection(TEXT)).toMatchObject({ correct_contract_number: 'N00024-26-F-7002', replaced_contract_number: 'N00024-26-F-7001' });
  });

  it('a solicitation number is never the replaced number', () => {
    const t = 'CORRECTION: The contract (solicitation N00024-26-R-0012, N00024-25-C-0001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-D-0002.';
    expect(parseCorrection(t)?.replaced_contract_number).toBe('N00024-25-C-0001');
  });

  it('looked up by the parent, the order is renamed and keeps its parent', async () => {
    const order = row({ id: 'ord', action: 'order', amount_usd: 4000000, contract_numbers: ['N00024-26-F-7001', 'N00024-21-D-4312'], primary_contract_number: 'N00024-26-F-7001' });
    const src = byNumber({ N0002421D4312: [order] }, { fixes: [noteRow('fx', '2025-10-20', TEXT)] });
    const res = await lookupAnnouncedByContractNumber(src, 'N0002421D4312');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards[0].contract_numbers).toEqual(['N00024-26-F-7002', 'N00024-21-D-4312']);
    expect(res.awards[0].superseded_contract_numbers).toEqual(['N00024-26-F-7001']);
    expect(res.unmatched_corrections).toBeUndefined();
  });
});

describe('P3-1: the fallback correction matcher compares compact numbers and superseded ones', () => {
  const AMOUNT_FIX = (n: string) => `CORRECTION: The contract (${n}) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with an incorrect amount. The correct amount is $10,000,000.`;

  it('a hyphenated number in the notice matches a compact stored number', async () => {
    const stored = row({ id: 's', contract_numbers: ['N0002426C7001'], primary_contract_number: 'N0002426C7001' });
    const src = byNumber({ N0002426C7001: [stored] }, { fixes: [noteRow('fx', '2025-10-20', AMOUNT_FIX('N00024-26-C-7001'))] });
    const res = await lookupAnnouncedByContractNumber(src, 'N0002426C7001');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards[0].corrections).toHaveLength(1);
    expect(res.unmatched_corrections).toBeUndefined();
  });

  it('a later notice naming a number an earlier correction superseded still finds the action', async () => {
    const renamed = 'CORRECTION: The $9,000,000 contract (N00024-26-C-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.';
    const src = byNumber({ N0002426C7001: [row({ id: 's' })] }, { fixes: [noteRow('f1', '2025-10-20', renamed), noteRow('f2', '2025-10-25', AMOUNT_FIX('N00024-26-C-7001'))] });
    const res = await lookupAnnouncedByContractNumber(src, 'N0002426C7001');
    if (res.state !== 'found') throw new Error(res.state);
    expect(res.awards[0].corrections).toHaveLength(2);
    expect(res.unmatched_corrections).toBeUndefined();
  });
});

describe('a non-number correction attaches only to the action it names, never a sibling under the same parent (Codex P2 on #3364, head 02ac7a8f2)', () => {
  const ACME = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
  const order = (id: string, own: string) => row({ id, action: 'order', contractors: ACME, amount_usd: 9000000,
    contract_numbers: [own, 'N00024-21-D-4312'], primary_contract_number: own, work_locations: `Norfolk, Virginia ${own}` });
  const notice = (named: string) => noteRow('fx', '2025-10-20', `CORRECTION: The $9,000,000 order (${named}) against contract N00024-21-D-4312 announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with an incorrect completion date. The correct completion date is June 30, 2027.`);

  it('a completion-date correction naming F7001 attaches to F7001 only, not same-value F7055', async () => {
    const src = byNumber({ N0002421D4312: [order('a', 'N00024-26-F-7001'), order('b', 'N00024-26-F-7055')] }, { fixes: [notice('N00024-26-F-7001')] });
    const r = await lookupAnnouncedByContractNumber(src, 'N0002421D4312');
    if (r.state !== 'found') throw new Error(r.state);
    const by = Object.fromEntries(r.awards.map((a) => [a.contract_number, a.corrections?.length ?? 0]));
    expect(by).toEqual({ 'N00024-26-F-7001': 1, 'N00024-26-F-7055': 0 });
  });

  it('a notice naming an order not on file stays unmatched, never given to a sibling', async () => {
    const src = byNumber({ N0002421D4312: [order('b', 'N00024-26-F-7055')] }, { fixes: [notice('N00024-26-F-7001')] });
    const r = await lookupAnnouncedByContractNumber(src, 'N0002421D4312');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards[0].corrections ?? []).toHaveLength(0);
    expect(r.unmatched_corrections).toHaveLength(1);
  });
});
