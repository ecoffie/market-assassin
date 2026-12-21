import { describe, expect, it, vi } from 'vitest';
import { getDistrictProfileTool } from './district-profile';
import type { DistrictProfile } from '@/lib/district-profile/profile';

const NOW = new Date('2026-12-20T00:00:00Z');
const unavailable = (req: { district: { state: string; district: string; label: string; atLarge: boolean }; basis?: 'current' | 'original' }): DistrictProfile => ({
  status: 'unavailable', reason: 'not built',
  district: { state: req.district.state, district: req.district.district, label: req.district.label, at_large: req.district.atLarge },
  basis: req.basis ?? 'current', basis_meaning: '', fiscal_years: { from: 2021, to: 2025 }, data_quality: [], sources: [], built_at: null,
});

describe('get_district_contracting_profile', () => {
  it('refuses an unreadable district before any read', async () => {
    const fetch = vi.fn();
    const r = await getDistrictProfileTool({ congressional_district: 'Gotham-9' }, NOW, fetch);
    expect(fetch).not.toHaveBeenCalled();
    expect(r._meta.result_state).toBe('not_reported');
  });

  it('parses the district and passes basis and years through', async () => {
    const fetch = vi.fn(async (req) => unavailable(req));
    await getDistrictProfileTool({ congressional_district: 'ms 2', district_basis: 'original', from_fy: 2022, to_fy: 2024 }, NOW, fetch);
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ district: expect.objectContaining({ state: 'MS', district: '02' }), basis: 'original', fromFy: 2022, toFy: 2024 }), NOW);
  });

  it('reports a bad basis or year range in ignored_args and uses the defaults', async () => {
    const fetch = vi.fn(async (req) => unavailable(req));
    const r = await getDistrictProfileTool({ congressional_district: 'AK-AL', district_basis: 'both', from_fy: 2010, to_fy: 2012 }, NOW, fetch);
    expect(fetch.mock.calls[0][0].basis).toBe('current');
    expect(fetch.mock.calls[0][0].fromFy).toBeUndefined();
    expect(fetch.mock.calls[0][0].toFy).toBeUndefined();
    expect((r._meta.ignored_args as Array<{ arg: string }>).map((i) => i.arg)).toEqual(['district_basis', 'from_fy/to_fy']);
  });

  it('a year that is not a number is reported, not silently dropped', async () => {
    const fetch = vi.fn(async (req) => unavailable(req));
    const r = await getDistrictProfileTool({ congressional_district: 'MS-02', from_fy: 'last year' }, NOW, fetch);
    expect((r._meta.ignored_args as Array<{ arg: string }>).map((i) => i.arg)).toEqual(['from_fy/to_fy']);
    expect(fetch.mock.calls[0][0].fromFy).toBeUndefined();
  });

  it('unavailable is never presented as $0', async () => {
    const r = await getDistrictProfileTool({ congressional_district: 'NC-06' }, NOW, async (req) => unavailable(req));
    expect(r._meta).toMatchObject({ result_state: 'unavailable', grounded: false });
    expect(r._ai_hint).toMatch(/do not report \$0/);
  });
});
