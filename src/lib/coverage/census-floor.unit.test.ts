import { describe, it, expect } from 'vitest';
import { checkChildFloors } from './census-floor';
import { FORECAST_CHILD_IDENTITIES } from '@/lib/forecasts/agency-identity';

const kid = (k: string) => FORECAST_CHILD_IDENTITIES.filter((c) => c.key === k);

describe('checkChildFloors — the verify:forecast-agency verdicts from a stored census', () => {
  it('ok when the anchored bureau rows are at/above the audit and below the parent', () => {
    const census = [{ source_agency: 'DOJ', bureau: 'FBI-1549', rows: 170 }, { source_agency: 'DOJ', bureau: 'BOP-1540', rows: 420 }];
    expect(checkChildFloors(census, kid('FBI'))).toEqual([{ key: 'FBI', parent: 'DOJ', audited: 164, measured: 170, parentRows: 590, verdict: 'ok' }]);
  });

  it('below_audit when the anchor lost rows (a renamed bureau value)', () => {
    const census = [{ source_agency: 'DOJ', bureau: 'FBI', rows: 170 }, { source_agency: 'DOJ', bureau: 'BOP-1540', rows: 420 }];
    expect(checkChildFloors(census, kid('FBI'))[0]).toMatchObject({ measured: 0, verdict: 'below_audit' });
  });

  it('sums every spelling of a multi-value anchor (BOR has two)', () => {
    const census = [
      { source_agency: 'DOI', bureau: 'U.S. Bureau of Reclamation', rows: 903 },
      { source_agency: 'DOI', bureau: 'Bureau of Reclamation', rows: 200 },
      { source_agency: 'DOI', bureau: 'Department of the Interior', rows: 3871 },
    ];
    expect(checkChildFloors(census, kid('BOR'))[0]).toMatchObject({ measured: 1103, verdict: 'ok' });
  });

  it('bureau_component counts the component and its "/…" path only, never a prefix lookalike', () => {
    const census = [
      { source_agency: 'DHS', bureau: 'ICE', rows: 100 }, { source_agency: 'DHS', bureau: 'ICE/ERO', rows: 70 },
      { source_agency: 'DHS', bureau: 'ICEBREAKER', rows: 999 }, { source_agency: 'DHS', bureau: 'CBP', rows: 500 },
    ];
    expect(checkChildFloors(census, kid('ICE'))[0]).toMatchObject({ measured: 170, verdict: 'ok' });
  });

  it('another publisher\'s identical bureau value never counts (scoped to the parent source_agency)', () => {
    const census = [{ source_agency: 'Treasury', bureau: 'FBI-1549', rows: 999 }, { source_agency: 'DOJ', bureau: 'BOP-1540', rows: 10 }];
    expect(checkChildFloors(census, kid('FBI'))[0]).toMatchObject({ measured: 0, verdict: 'below_audit' });
  });

  it('reaudit on large growth (> max(25, 50%)), matching the verify script', () => {
    const census = [{ source_agency: 'DOJ', bureau: 'FBI-1549', rows: 300 }, { source_agency: 'DOJ', bureau: 'BOP-1540', rows: 420 }];
    expect(checkChildFloors(census, kid('FBI'))[0].verdict).toBe('reaudit');
  });

  it('not_subset when the child equals its whole parent', () => {
    const census = [{ source_agency: 'DOJ', bureau: 'FBI-1549', rows: 170 }];
    expect(checkChildFloors(census, kid('FBI'))[0].verdict).toBe('not_subset');
  });

  it('office_code children are not_checkable from a bureau census — reported as unknown, never 0', () => {
    const r = checkChildFloors([{ source_agency: 'NAVY', bureau: 'X', rows: 5 }], kid('NAVFAC'))[0];
    expect(r).toMatchObject({ measured: null, verdict: 'not_checkable' });
  });

  it('covers every registered child', () => {
    expect(checkChildFloors([]).map((r) => r.key)).toEqual(FORECAST_CHILD_IDENTITIES.map((c) => c.key));
  });
});
