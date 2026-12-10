/**
 * Archive loader mapping (scripts/dod-announcements/load-archive.mts): deterministic ids, one synthetic announcement
 * per (date, article_id), unknown stays null, multiple awards never credited to one firm.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { archiveAnnouncementId, archiveAwardId, canonicalPiid, contractorFromCsv, mapArchive, ARCHIVE_CSV_VERSION, ARCHIVE_RAW_VERSION, type ArchiveCsvRow } from './archive';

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
