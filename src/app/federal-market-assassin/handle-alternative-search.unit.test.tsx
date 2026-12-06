// @vitest-environment jsdom
/**
 * Federal Market Assassin — handleAlternativeSearch filter-removal tests.
 *
 * Renders the REAL FederalMarketAssassinPage in jsdom (fetch mocked) and clicks
 * real alternative-search options produced by `generateAlternativeSearchOptions`:
 *   - "Remove Business Type Filter" (`businessType: null, veteranStatus: null`)
 *     clears businessType + veteranStatus while preserving NAICS, ZIP, and other inputs.
 *   - "Expand to All Locations" (`zipCode: null`) clears zipCode while preserving other filters.
 *   - "Keep NAICS Only" clears businessType, veteranStatus, and zipCode while keeping NAICS.
 *   - "Keep Business Type Only" clears naicsCode + zipCode while keeping businessType + veteranStatus.
 *   - "Expand to 541xx Industry" replaces naicsCode with "541" while keeping all other filters.
 */
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlternativeSearchOption, CoreInputs } from '@/types/federal-market-assassin';
import { generateAlternativeSearchOptions } from '@/lib/utils/usaspending-helpers';
import { shouldShowBusinessTypeSetAsideClaim } from '@/components/federal-market-assassin/reports/ReportsDisplay';

const INITIAL_INPUTS: CoreInputs = {
  businessType: 'Women Owned',
  veteranStatus: 'Veteran Owned',
  naicsCode: '541512',
  zipCode: '22030',
  pscCode: 'D302',
  goodsOrServices: 'Services',
  excludeDOD: true,
};

const mockRouter = { replace: vi.fn(), push: vi.fn() };
const mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock('@/lib/briefings/capture-search', () => ({
  captureMarketAssassinSearch: vi.fn(),
}));

vi.mock('@/components/federal-market-assassin/forms/CoreInputForm', () => ({
  default: ({ onSubmit }: { onSubmit: (inputs: CoreInputs) => void }) => (
    <button data-testid="submit-initial" type="button" onClick={() => onSubmit(INITIAL_INPUTS)}>
      Submit Initial Search
    </button>
  ),
}));

vi.mock('@/components/federal-market-assassin/tables/AgencySelectionTable', () => ({
  default: ({
    agencies,
    selectedAgencies,
    onSelectionChange,
    onGenerateReports,
    alternativeSearches,
    onAlternativeSearch,
    hasSetAsideFilter,
  }: {
    agencies: Array<{ id: string; name: string }>;
    selectedAgencies: string[];
    onSelectionChange: (ids: string[]) => void;
    onGenerateReports: () => void;
    alternativeSearches?: AlternativeSearchOption[];
    onAlternativeSearch?: (alt: AlternativeSearchOption) => void;
    hasSetAsideFilter?: boolean;
  }) => (
    <div data-testid="agency-table" data-has-set-aside-filter={String(hasSetAsideFilter)}>
      {agencies.map((a) => (
        <button
          key={a.id}
          data-testid={`select-agency-${a.id}`}
          type="button"
          onClick={() => onSelectionChange([...selectedAgencies, a.id])}
        >
          Select {a.name}
        </button>
      ))}
      <button data-testid="generate-reports" type="button" onClick={onGenerateReports}>
        Generate Reports
      </button>
      {(alternativeSearches || []).map((alt, i) => (
        <button
          key={alt.label}
          data-testid={`alt-${i}`}
          data-label={alt.label}
          type="button"
          onClick={() => onAlternativeSearch?.(alt)}
        >
          {alt.label}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('@/components/federal-market-assassin/reports/ReportsDisplay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/federal-market-assassin/reports/ReportsDisplay')>();
  return {
    ...actual,
    default: () => <div data-testid="reports-display" />,
  };
});

vi.mock('@/components/federal-market-assassin/ui/KittLoader', () => ({
  default: () => <div data-testid="kitt-loader" />,
}));

import FederalMarketAssassinPage from './page';
import { applyAlternativeSearchFilters } from './alternative-search';
import { validateReportInputs } from '@/lib/validate';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let findAgencyPayloads: Array<Record<string, unknown>>;
let generateReportPayloads: Array<Record<string, unknown>>;
let mockInitialSetAsideApplied: boolean | undefined;

async function mountAndTriggerNoResults(
  alternatives: AlternativeSearchOption[],
  initialAgencies: Array<{ id: string; name: string }> = [],
) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);

  localStorage.setItem(
    'marketAssassinAccess',
    JSON.stringify({
      hasAccess: true,
      tier: 'premium',
      expiresAt: Date.now() + 86_400_000,
      email: 'test-user@invalid.test',
    }),
  );

  findAgencyPayloads = [];
  generateReportPayloads = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/verify-ma-tier') {
        return new Response(JSON.stringify({ hasAccess: true, tier: 'premium', email: 'test-user@invalid.test' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/usaspending/find-agencies') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        findAgencyPayloads.push(body);
        if (findAgencyPayloads.length === 1) {
          return new Response(
            JSON.stringify({
              agencies: initialAgencies,
              alternativeSearches: alternatives,
              ...(mockInitialSetAsideApplied !== undefined ? { setAsideFilterApplied: mockInitialSetAsideApplied } : {}),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            agencies: [{ id: 'a1', name: 'GSA' }],
            alternativeSearches: undefined,
            setAsideFilterApplied: Boolean(body.businessType || (body.veteranStatus && body.veteranStatus !== 'Not Applicable')),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/reports/generate-all') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        generateReportPayloads.push(body);
        const validation = validateReportInputs(body);
        if (!validation.valid) {
          return new Response(
            JSON.stringify({ success: false, error: validation.errors.join('; ') }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ success: true, report: { metadata: { inputs: body.inputs } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }),
  );

  await act(async () => {
    root.render(<FederalMarketAssassinPage />);
  });
  await act(async () => {
    await Promise.resolve();
  });

  const submitBtn = host.querySelector('[data-testid="submit-initial"]') as HTMLButtonElement | null;
  expect(submitBtn).not.toBeNull();

  await act(async () => {
    submitBtn!.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

async function clickAlternativeByLabel(labelPrefix: string) {
  const buttons = Array.from(host.querySelectorAll('button[data-label]')) as HTMLButtonElement[];
  const btn = buttons.find((b) => (b.getAttribute('data-label') || '').startsWith(labelPrefix));
  expect(btn, `Expected alternative button starting with "${labelPrefix}"`).toBeTruthy();
  await act(async () => {
    btn!.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe('FederalMarketAssassinPage — handleAlternativeSearch removes null filters', () => {
  const realAlternatives = generateAlternativeSearchOptions({
    businessType: INITIAL_INPUTS.businessType,
    veteranStatus: INITIAL_INPUTS.veteranStatus,
    naicsCode: INITIAL_INPUTS.naicsCode,
    zipCode: INITIAL_INPUTS.zipCode,
  });

  beforeEach(() => {
    localStorage.clear();
    mockInitialSetAsideApplied = undefined;
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    host?.remove();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('clicking "Remove Business Type Filter" clears businessType and veteranStatus while keeping NAICS and ZIP', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Remove Business Type Filter');

    expect(findAgencyPayloads).toHaveLength(2);
    const retry = findAgencyPayloads[1];
    expect(retry.businessType).toBeUndefined();
    expect(retry.veteranStatus).toBeUndefined();
    expect(retry.naicsCode).toBe('541512');
    expect(retry.zipCode).toBe('22030');
    expect(retry.pscCode).toBe('D302');
    expect(retry.goodsOrServices).toBe('Services');
    expect(retry.excludeDOD).toBe(true);
    expect(host.querySelector('[data-testid="agency-table"]')?.getAttribute('data-has-set-aside-filter')).toBe('false');
  });

  it('clicking "Expand to All Locations" clears zipCode while keeping NAICS and businessType', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Expand to All Locations');

    expect(findAgencyPayloads).toHaveLength(2);
    const retry = findAgencyPayloads[1];
    expect(retry.zipCode).toBeUndefined();
    expect(retry.naicsCode).toBe('541512');
    expect(retry.businessType).toBe('Women Owned');
    expect(retry.veteranStatus).toBe('Veteran Owned');
    expect(host.querySelector('[data-testid="agency-table"]')?.getAttribute('data-has-set-aside-filter')).toBe('true');
  });

  it('clicking "Keep NAICS Only" clears businessType, veteranStatus, and zipCode while keeping NAICS', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Keep NAICS Only');

    expect(findAgencyPayloads).toHaveLength(2);
    const retry = findAgencyPayloads[1];
    expect(retry.naicsCode).toBe('541512');
    expect(retry.businessType).toBeUndefined();
    expect(retry.veteranStatus).toBeUndefined();
    expect(retry.zipCode).toBeUndefined();
  });

  it('clicking "Keep Business Type Only" clears naicsCode and zipCode while keeping businessType and veteranStatus', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Keep Business Type Only');

    expect(findAgencyPayloads).toHaveLength(2);
    const retry = findAgencyPayloads[1];
    expect(retry.naicsCode).toBe('');
    expect(retry.zipCode).toBeUndefined();
    expect(retry.businessType).toBe('Women Owned');
    expect(retry.veteranStatus).toBe('Veteran Owned');
  });

  it('clicking "Expand to 541xx Industry" replaces naicsCode and preserves all other filters', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Expand to 541xx Industry (');

    expect(findAgencyPayloads).toHaveLength(2);
    const retry = findAgencyPayloads[1];
    expect(retry.naicsCode).toBe('541');
    expect(retry.zipCode).toBe('22030');
    expect(retry.businessType).toBe('Women Owned');
    expect(retry.veteranStatus).toBe('Veteran Owned');
  });

  it('clicking "Remove All Filters" clears naicsCode, zipCode, businessType, and veteranStatus', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Remove All Filters');

    expect(findAgencyPayloads).toHaveLength(2);
    const retry = findAgencyPayloads[1];
    expect(retry.naicsCode).toBe('');
    expect(retry.zipCode).toBeUndefined();
    expect(retry.businessType).toBeUndefined();
    expect(retry.veteranStatus).toBeUndefined();
    expect(retry.pscCode).toBeUndefined();
  });

  it('selecting an agency and generating reports after "Remove Business Type Filter" passes report validation', async () => {
    await mountAndTriggerNoResults(realAlternatives);
    await clickAlternativeByLabel('Remove Business Type Filter');

    const selectBtn = host.querySelector('[data-testid="select-agency-a1"]') as HTMLButtonElement | null;
    expect(selectBtn).not.toBeNull();
    await act(async () => {
      selectBtn!.click();
    });

    const generateBtn = host.querySelector('[data-testid="generate-reports"]') as HTMLButtonElement | null;
    expect(generateBtn).not.toBeNull();
    await act(async () => {
      generateBtn!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(generateReportPayloads).toHaveLength(1);
    const reportBody = generateReportPayloads[0];
    expect(validateReportInputs(reportBody)).toEqual({ valid: true, errors: [] });
    expect((reportBody.inputs as Record<string, unknown>).businessType).toBeUndefined();
    expect(host.querySelector('[data-testid="reports-display"]')).not.toBeNull();
  });

  it('uses the API-applied setAsideFilterApplied flag even when the user requested a businessType (sparse search broadened to unrestricted)', async () => {
    mockInitialSetAsideApplied = false;
    await mountAndTriggerNoResults([], [{ id: 'a1', name: 'GSA' }]);
    // User requested Women Owned, but the API broadened to unrestricted awards → table must NOT say "Set-Aside Spending".
    expect(host.querySelector('[data-testid="agency-table"]')?.getAttribute('data-has-set-aside-filter')).toBe('false');
  });
});

describe('applyAlternativeSearchFilters, validateReportInputs & Similar Awards claims', () => {
  it('omitted (undefined) keys keep original values while explicit null clears only that filter', () => {
    const original: CoreInputs = { ...INITIAL_INPUTS };
    const result = applyAlternativeSearchFilters(original, {
      label: 'Clear businessType only',
      description: 'Clears only businessType',
      filters: { businessType: null },
    });

    expect(result.businessType).toBeUndefined();
    expect('businessType' in result).toBe(false);
    expect(result.veteranStatus).toBe('Veteran Owned');
    expect(result.naicsCode).toBe('541512');
    expect(result.zipCode).toBe('22030');
    expect(result.pscCode).toBe('D302');
    // Original object is never mutated
    expect(original.businessType).toBe('Women Owned');
  });

  it('validateReportInputs accepts retries that cleared businessType and/or naicsCode, and rejects invalid shapes', () => {
    const noPscInitial: CoreInputs = {
      businessType: 'Women Owned',
      naicsCode: '541512',
      zipCode: '22030',
    };
    const keepBusinessOnly = applyAlternativeSearchFilters(noPscInitial, {
      label: 'Keep Business Type Only',
      description: 'Clear NAICS + ZIP',
      filters: { naicsCode: null, businessType: 'Women Owned', zipCode: null },
    });
    const removeAll = applyAlternativeSearchFilters(noPscInitial, {
      label: 'Remove All Filters',
      description: 'Clear all',
      filters: { naicsCode: null, businessType: null, veteranStatus: null, zipCode: null },
    });

    expect(validateReportInputs({ inputs: keepBusinessOnly, selectedAgencies: ['a1'] }).valid).toBe(true);
    expect(validateReportInputs({ inputs: removeAll, selectedAgencies: ['a1'] }).valid).toBe(true);
    expect(validateReportInputs({ inputs: null, selectedAgencies: ['a1'] }).valid).toBe(false);
    expect(validateReportInputs({ inputs: removeAll, selectedAgencies: [] }).valid).toBe(false);
  });

  it('drops the Similar Awards business-type set-aside match claim when businessType is removed', () => {
    const cleared = applyAlternativeSearchFilters(INITIAL_INPUTS, {
      label: 'Remove Business Type Filter',
      description: 'Clear businessType',
      filters: { businessType: null, veteranStatus: null },
    });
    expect(shouldShowBusinessTypeSetAsideClaim(cleared, 5)).toBe(false);
    expect(shouldShowBusinessTypeSetAsideClaim({ businessType: undefined }, 12)).toBe(false);
    expect(shouldShowBusinessTypeSetAsideClaim({ businessType: 'Women Owned' }, 5)).toBe(true);
    expect(shouldShowBusinessTypeSetAsideClaim({ businessType: 'Women Owned' }, 0)).toBe(false);

    // Ensure ReportsDisplay actually gates the business-type match bullet, drops the
    // "match your business type" wording, scopes the Similar Awards NAICS heading, and never defaults naicsRelevance to "medium".
    const src = readFileSync(`${process.cwd()}/src/components/federal-market-assassin/reports/ReportsDisplay.tsx`, 'utf8');
    expect(src).toContain('shouldShowBusinessTypeSetAsideClaim(inputs, liveStats.setAsides)');
    expect(src).not.toContain('opportunities match your business type');
    expect(src).toContain("sp.naicsRelevance || 'not assessed (no NAICS)'");
    expect(src).not.toContain("sp.naicsRelevance || 'medium'");
  });
});
