/**
 * Archive loader mapping (scripts/dod-announcements/load-archive.mts): deterministic ids, one synthetic announcement
 * per (date, article_id), unknown stays null, multiple awards never credited to one firm.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { archiveAnnouncementId, archiveAwardId, canonicalPiid, contractorFromCsv, joinContinuations, mapArchive, mapRawPages, ARCHIVE_CSV_VERSION, ARCHIVE_RAW_VERSION, type ArchiveCsvRow } from './archive';

// Fixed clock: the mapping never reads today's date; the dates below are fixed against this one.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-10T15:00:00Z')); });
afterAll(() => vi.useRealTimers());

const row = (o: Partial<ArchiveCsvRow>): ArchiveCsvRow => ({
  date: '2026-09-30', article_id: '4615442', service: 'DEFENSE LOGISTICS AGENCY', para: '52', company: 'SAP National Security Services',
  amount: '903000000', kind: 'new', piid: 'SP470126D0035', all_piids: 'SP470126D0035', ...o,
});
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
const SAP_PARA = 'SAP National Security Services, Newtown Square, Pennsylvania, has been awarded a maximum $903,000,000 indefinite-delivery/indefinite-quantity contract for cloud services. This was a sole-source acquisition. The performance completion date is Sept. 29, 2027. The contracting activity is the Defense Logistics Agency Information Operations, J6, Fort Belvoir, Virginia (SP4701-26-D-0035).';

describe('ids', () => {
  it('follow the ingest rules: sha(accepted:message:<message_id>) and sha(<announcement>:<ordinal>)', () => {
    const ann = archiveAnnouncementId('2026-09-30', '4615442');
    expect(ann).toBe(sha('accepted:message:<war-gov-archive.4615442.2026-09-30@archive.invalid>'));
    expect(ann).toMatch(/^[0-9a-f]{32}$/);
    expect(archiveAwardId(ann, 52)).toBe(sha(`${ann}:52`));
  });
  it('canonical contract numbers', () => {
    expect(canonicalPiid('SP470126D0035')).toBe('SP4701-26-D-0035');
    expect(canonicalPiid('')).toBeNull();
  });
});

describe('mapArchive', () => {
  it('CSV only: one announcement per (date, article_id); fields the CSV lacks stay null', () => {
    const m = mapArchive([row({}), row({ para: '53', company: 'Katmai Global Solutions LLC*', amount: '11991204', piid: 'SP470126C0040', all_piids: 'SP470126C0040' }), row({ date: '2026-10-01', article_id: '4615500', para: '2' })]);
    expect(m.announcements).toHaveLength(2);
    const ann = m.announcements[0];
    expect(ann).toMatchObject({ id: archiveAnnouncementId('2026-09-30', '4615442'), status: 'accepted', quarantine_reason: null, announcement_date: '2026-09-30', paragraphs_total: 2, paragraphs_parsed: 2, paragraphs_partial: 0, paragraphs_unparsed: 0, parser_version: ARCHIVE_CSV_VERSION });
    const [sap, katmai] = m.awardsByAnnouncement.get(ann.id)!;
    expect(sap).toMatchObject({
      id: archiveAwardId(ann.id, 52), ordinal: 52, announcement_date: '2026-09-30', component: 'DEFENSE LOGISTICS AGENCY', parse_status: 'parsed',
      contractors: [{ name: 'SAP National Security Services', small_business: false, location: null }], multiple_award: false,
      amount_usd: 903000000, action: 'award', contract_numbers: ['SP4701-26-D-0035'], primary_contract_number: 'SP4701-26-D-0035',
      completion_date: null, contracting_activity: null, work_locations: null, competed: null, offers_received: null,
    });
    expect(katmai.contractors).toEqual([{ name: 'Katmai Global Solutions LLC', small_business: true, location: null }]);
  });

  it('re-mapping gives the same ids (a re-run updates rows, never duplicates)', () => {
    const a = mapArchive([row({})]);
    const b = mapArchive([row({})]);
    expect(a.announcements[0].id).toBe(b.announcements[0].id);
    expect([...a.awardsByAnnouncement.values()][0][0].id).toBe([...b.awardsByAnnouncement.values()][0][0].id);
  });

  it('a multiple-award lead-in names no firm: contractors empty, multiple_award true, never one firm', () => {
    const m = mapArchive([row({ company: 'Twenty companies have each been awarded a contract modification', amount: '104065064', kind: 'modification', piid: 'HTC71114DCC05', all_piids: 'HTC71114DCC05 HTC71114DCC06' })]);
    const a = [...m.awardsByAnnouncement.values()][0][0];
    expect(a).toMatchObject({ contractors: [], multiple_award: true, parse_status: 'partial', action: 'modification', contract_numbers: ['HTC711-14-D-CC05', 'HTC711-14-D-CC06'] });
  });

  it('no amount or no contract number: null / empty, partial, never 0', () => {
    const m = mapArchive([row({ amount: '', piid: '', all_piids: '' })]);
    const a = [...m.awardsByAnnouncement.values()][0][0];
    expect(a.amount_usd).toBeNull();
    expect(a.contract_numbers).toEqual([]);
    expect(a.primary_contract_number).toBeNull();
    expect(a.parse_status).toBe('partial');
  });

  it('with the raw page: the full paragraph is parsed (location, buying command)', () => {
    const page = Array.from({ length: 53 }, (_, i) => (i === 52 ? SAP_PARA : `paragraph ${i}`));
    const m = mapArchive([row({})], new Map([['2026-09-30|4615442', page]]));
    const a = [...m.awardsByAnnouncement.values()][0][0];
    expect(a.parser_version).toBe(ARCHIVE_RAW_VERSION);
    expect(a.raw_text).toBe(SAP_PARA);
    expect(a.contractors[0]).toMatchObject({ name: 'SAP National Security Services', location: 'Newtown Square, Pennsylvania' });
    expect(a.contracting_activity).toContain('Defense Logistics Agency Information Operations');
    expect(a.contract_numbers).toContain('SP4701-26-D-0035');
    expect(m.announcements[0].body_text).toContain(SAP_PARA);
  });

  it('bad rows are skipped and reported; --since drops older rows', () => {
    const m = mapArchive([row({ date: 'x' }), row({ para: '' }), row({ date: '2020-01-02' }), row({})], null, { since: '2026-01-01' });
    expect(m.skipped.map((s) => s.reason)).toEqual(['bad date', 'bad para']);
    expect(m.announcements).toHaveLength(1);
  });

  it('CSV company parsing', () => {
    expect(contractorFromCsv('Three teams and six individual airlines have been awarded nine').multiple).toBe(true);
    expect(contractorFromCsv('The following companies are being awarded')).toEqual({ contractors: [], multiple: true });
    expect(contractorFromCsv('Lockheed Martin Corp.').contractors[0].name).toBe('Lockheed Martin Corp.');
  });
});

describe('awardFrom primary number (CSV fallback)', () => {
  const SOL = 'N40085-19-R-9148';
  const noPara = (c: Partial<ArchiveCsvRow>) => mapArchive([row(c)]).awardsByAnnouncement.values().next().value![0];

  it('keeps a valid contract number as the primary (CSV-only row)', () => {
    expect(noPara({}).primary_contract_number).toBe('SP4701-26-D-0035');
  });
  it('never returns a solicitation number as the primary (CSV-only row); it stays in contract_numbers', () => {
    const a = noPara({ piid: SOL, all_piids: SOL });
    expect(a.primary_contract_number).toBeNull();
    expect(a.primary_contract_number).not.toBe(SOL);
    expect(a.contract_numbers).toEqual([SOL]);
  });
  it('never falls back to a solicitation number when the raw paragraph has no primary', () => {
    const text = 'Acme Corp., Norfolk, Virginia, has been awarded a $5,000,000 contract for parts. Work will be performed in Norfolk, Virginia.';
    const raw = new Map([['2026-09-30|4615442', [text]]]);
    const first = (c: Partial<ArchiveCsvRow>) => [...mapArchive([row({ para: '0', ...c })], raw).awardsByAnnouncement.values()][0][0];
    expect(first({ piid: SOL, all_piids: SOL }).primary_contract_number).toBeNull();
    expect(first({}).primary_contract_number).toBe('SP4701-26-D-0035');
  });
});

describe('awardFrom primary number: solicitation shapes the CSV carries', () => {
  const only = (piid: string) => mapArchive([row({ piid, all_piids: piid })]).awardsByAnnouncement.values().next().value![0];
  it.each([
    ['all-letter DoDAAC', 'SPMELX16R0009'],
    ['digit-leading GSA code', '47QTCK-24-R-0001'],
    ['unhyphenated', 'N4008519R9148'],
    ['lower case', 'n40085-19-r-9148'],
    ['5-character serial', 'W912DY26R00012'],
    ['hyphenated, 5-character serial', 'W912DY-26-R-00012'],
  ])('%s is never the primary award number (it stays in contract_numbers)', (_label, piid) => {
    const a = only(piid);
    expect(a.primary_contract_number).toBeNull();
    expect(a.contract_numbers).toHaveLength(1);
  });
  it.each([
    ['all-letter DoDAAC award', 'SPMELX16D0009', 'SPMELX-16-D-0009'],
    ['digit-leading GSA award', '47QTCK-24-F-0001', '47QTCK-24-F-0001'],
    ['5-character serial award', 'W912DY26C00012', 'W912DY-26-C-00012'],
    ['unhyphenated award', 'N4008519D9148', 'N40085-19-D-9148'],
    ['lower-case award', 'n40085-19-c-9148', 'N40085-19-C-9148'],
  ])('%s still comes back as the primary', (_label, piid, expected) => {
    expect(only(piid).primary_contract_number).toBe(expected);
  });
});

describe('mapRawPages (primary input)', () => {
  const page = {
    date: '2026-09-30', article_id: '4615442',
    paragraphs: [
      'Contracts for Sept. 30, 2026',
      'DEFENSE LOGISTICS AGENCY',
      'General Electric Co., Cincinnati, Ohio, has been awarded a maximum $9,155,644 firm-fixed-price, one-',
      'year contract for engine parts. The contracting activity is the Defense Logistics Agency Aviation, Philadelphia, Pennsylvania (SPE4AX-26-D-0001).',
      SAP_PARA,
      'NAVY',
      'Alpha Corp., Norfolk, Virginia (N00024-26-D-4312); and Beta LLC,* San Diego, California (N00024-26-D-4313), are each awarded a $250,000,000 multiple-award contract. Naval Sea Systems Command, Washington, D.C., is the contracting activity.',
      '*Small business',
    ],
  };

  it('parses every award paragraph under its heading, with the same ids as the CSV path (ordinal = page index)', () => {
    const m = mapRawPages([page]);
    expect(m.announcements).toHaveLength(1);
    const ann = m.announcements[0];
    expect(ann.id).toBe(archiveAnnouncementId('2026-09-30', '4615442'));
    expect(ann.parser_version).toBe(ARCHIVE_RAW_VERSION);
    const awards = m.awardsByAnnouncement.get(ann.id)!;
    expect(awards.map((a) => [a.ordinal, a.component])).toEqual([[2, 'DEFENSE LOGISTICS AGENCY'], [4, 'DEFENSE LOGISTICS AGENCY'], [6, 'NAVY']]);
    const sap = awards[1];
    expect(sap.id).toBe(mapArchive([row({ para: '4' })]).awardsByAnnouncement.get(ann.id)![0].id);
    expect(sap).toMatchObject({ contractors: [{ name: 'SAP National Security Services', location: 'Newtown Square, Pennsylvania' }], amount_usd: 903000000, primary_contract_number: 'SP4701-26-D-0035' });
    const multi = awards[2];
    expect(multi.multiple_award).toBe(true);
    expect(multi.contractors.map((c) => c.name)).toEqual(['Alpha Corp.', 'Beta LLC']);
  });

  it('a paragraph split at a line break is joined back (hyphen joins without a space)', () => {
    const awards = [...mapRawPages([page]).awardsByAnnouncement.values()][0];
    expect(awards[0].raw_text).toContain('one-year contract for engine parts');
    expect(awards[0].primary_contract_number).toBe('SPE4AX-26-D-0001');
    expect(joinContinuations(['ARMY', 'nLogic LLC, has been awarded $9,000,000.'])).toEqual(['ARMY', 'nLogic LLC, has been awarded $9,000,000.']);
    expect(joinContinuations(['Ends a sentence.', 'iGov Technologies Inc. was awarded $1.'])).toEqual(['Ends a sentence.', 'iGov Technologies Inc. was awarded $1.']);
    expect(joinContinuations(['A task order', 'provides support.'])).toEqual(['A task order provides support.', null]);
  });

  it('bad pages are skipped and reported; a repeated page is counted once', () => {
    const m = mapRawPages([{ ...page, date: 'x' }, page, page]);
    expect(m.skipped).toEqual([{ line: 1, reason: 'bad date' }]);
    expect(m.duplicate_pages).toBe(1);
    expect(m.announcements).toHaveLength(1);
  });
});
