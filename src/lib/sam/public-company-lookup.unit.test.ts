import { describe, expect, it } from 'vitest';
import { publicCertifications } from './public-company-lookup';
import type { SAMEntity } from './entity-api';

describe('publicCertifications: unknown is left out, never "no"', () => {
  const today = '2020-06-01';
  const rec = (program: string, status: string, exit_date: string | null = null) => ({ program, status, exit_date, sam_codes: ['A6'] });
  const certs = (records: unknown[], businessTypes: string[] = []) =>
    publicCertifications({ certificationStatus: records, businessTypes } as unknown as SAMEntity, today);
  it('lists what is in force, with its last day', () =>
    expect(certs([rec('8(a)', 'active', '2021-01-01'), rec('HUBZone', 'active')])).toEqual([
      { name: '8(a)', sba_certified: true, expires: '2021-01-01' }, { name: 'HUBZone', sba_certified: true },
    ]));
  it('silent, contradictory, ended and past-date records are left out', () =>
    expect(certs([rec('8(a)', 'not_established'), rec('HUBZone', 'inactive', '2019-01-01'), rec('EDWOSB', 'active', '2020-05-31')])).toEqual([]));
  it('an SBA program with no SAM.gov record behind the label is left out', () =>
    expect(certs([{ ...rec('8(a)', 'active'), sam_codes: [] }, { ...rec('WOSB', 'active'), sam_codes: [] }])).toEqual([{ name: 'WOSB' }]));
  it('a self-reported type is never labelled SBA-certified', () =>
    expect(certs([rec('WOSB', 'active')], ['WOSB', 'SDVOSB', 'VOSB'])).toEqual([{ name: 'WOSB' }, { name: 'SDVOSB' }, { name: 'VOSB' }]));
  it('no records at all is an empty list', () => expect(publicCertifications({} as SAMEntity, today)).toEqual([]));
});
