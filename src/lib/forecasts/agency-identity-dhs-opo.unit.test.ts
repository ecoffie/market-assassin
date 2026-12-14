/**
 * DHS Office of Procurement Operations (OPO) child identity (coverage loop, 2026-12-12).
 *
 * MEASURED 2026-12-12T18:53:34.447Z (read-only, BEGIN TRANSACTION READ ONLY, Eric's local session):
 * agency_forecasts has source_agency='DHS', bureau = "DHS HQ/OPO" exactly, 2 rows. No other DHS bureau or
 * contracting_office matched 'OPO%' or '%PROCUREMENT OPERATIONS%'. Sibling bureaus share the "DHS HQ/" prefix
 * (DHS HQ/MGMT 80, DHS HQ/CISA 79, DHS HQ/S&T 16, DHS HQ 14, …), so the anchor is the EXACT bureau string,
 * never a prefix or a component path.
 */
import { describe, it, expect } from 'vitest';
import {
  resolveForecastAgencies, forecastAgencyOrExpr, childAnchorExpr, FORECAST_CHILD_IDENTITIES,
} from './agency-identity';
import { checkChildFloors } from '@/lib/coverage/census-floor';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';
const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const opo = () => FORECAST_CHILD_IDENTITIES.find((x) => x.key === 'OPO');

describe('DHS OPO resolves as a DHS child identity', () => {
  it.each(['DHS OPO', 'Office of Procurement Operations', 'OPO', 'DHS Office of Procurement Operations'])(
    '%s → child OPO, no parent codes, nothing unresolved',
    (term) => {
      const r = resolveForecastAgencies(term);
      expect(childKeys(term)).toEqual(['OPO']);
      expect(r.codes).toEqual([]);
      expect(r.unresolved).toEqual([]);
    },
  );

  it('anchors on the exact bureau "DHS HQ/OPO", scoped to source_agency DHS first', () => {
    const c = opo()!;
    expect(c.parent).toBe('DHS');
    expect(c.parentSourceAgency).toBe('DHS');
    expect(c.anchor).toEqual({ kind: 'bureau_exact', values: ['DHS HQ/OPO'] });
    expect(c.auditedRows).toBe(2);
    expect(childAnchorExpr(c)).toBe('and(source_agency.eq.DHS,bureau.in.("DHS HQ/OPO"))');
    expect(expr('DHS OPO')).toMatch(/source_agency\.eq\.DHS/);
    expect(expr('DHS OPO')).not.toBe(expr('DHS'));
    expect(expr('DHS OPO')).not.toMatch(/ilike|like/);
  });

  it('is labelled thin (2 rows), never presented as comprehensive', () => {
    expect(opo()!.coverage).toBe('thin');
    expect(opo()!.note ?? '').toMatch(/THIN/);
  });

  it('never pulls a "DHS HQ/" sibling (MGMT, CISA, S&T, bare "DHS HQ")', () => {
    const census = [
      { source_agency: 'DHS', bureau: 'DHS HQ/OPO', rows: 2 },
      { source_agency: 'DHS', bureau: 'DHS HQ/MGMT', rows: 80 },
      { source_agency: 'DHS', bureau: 'DHS HQ/CISA', rows: 79 },
      { source_agency: 'DHS', bureau: 'DHS HQ/S&T', rows: 16 },
      { source_agency: 'DHS', bureau: 'DHS HQ', rows: 14 },
      { source_agency: 'DHS', bureau: 'DHS HQ/OPOX', rows: 999 },
      { source_agency: 'OPM', bureau: 'DHS HQ/OPO', rows: 500 },
    ];
    const [r] = checkChildFloors(census, [opo()!]);
    expect(r.measured).toBe(2);
    expect(r.verdict).toBe('ok');
    // The sibling names stay what they were: none of them resolves to OPO.
    for (const t of ['DHS HQ/MGMT', 'DHS HQ', 'CISA', 'S&T', 'MGMT']) {
      expect(childKeys(t), t).not.toContain('OPO');
    }
  });

  it('closes the coverage gap on the MCP surface', () => {
    for (const t of ['DHS OPO', 'Office of Procurement Operations']) {
      expect(forecastAgencyCoverage(t), t).toEqual({ coverage: 'ok', gaps: [] });
    }
  });

  it('the DHS parent is unchanged', () => {
    expect(resolveForecastAgencies('DHS').codes).toEqual(['DHS']);
    expect(expr('DHS')).toBe('source_agency.in.(DHS)');
  });
});
