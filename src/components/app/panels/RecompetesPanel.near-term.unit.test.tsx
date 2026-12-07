// @vitest-environment jsdom
/**
 * RecompetesPanel 3-month near-term default + "N ending within 3 months · Show all" toggle (#2305 / #3045).
 *
 * Renders the REAL RecompetesPanel in jsdom (fetch mocked):
 *   - Default load omits monthsMin (server applies 3-month default), shows "14 ending within 3 months · Show all"
 *     even when the 3+ month list is empty.
 *   - Clicking "Show all" sends monthsMin=0 and restores near-term contracts into the list.
 *   - Clicking "Hide <3 months" returns to the 3-month default without monthsMin=0.
 *   - When near_term.excluded_count is null (unknown), renders "count unavailable" and "—" — never 0.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/app/useDodaacNames', () => ({ useDodaacNames: () => new Map<string, string>() }));

const EMAIL = 'recompete-nearterm@example.com';
function inDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

const makeRow = (id: string, description: string, daysOut: number) => ({
  contract_id: `CONT_${id}`,
  piid: id,
  incumbent_name: `${id} INCUMBENT LLC`,
  awarding_agency: 'Department of Veterans Affairs',
  naics_code: '541512',
  description,
  total_obligation: 1_200_000,
  period_of_performance_start: '2022-01-01',
  period_of_performance_current_end: inDays(daysOut),
  place_of_performance_state: 'VA',
});

const LATER_ROW = makeRow('L1', 'Cyber operations modernization', 210);
const NEAR_ROW = makeRow('N1', 'Immediate help desk renewal', 30);

const requests: string[] = [];
let mockNearTermExcluded: number | null = 14;
let mockLaterRows = [LATER_ROW];
let mockTargetAgencies: string[] = [];
let mockCapped = false;
let mockBusinessType: string | null = null;
let mockDefaultFromSnapshot = false;
let mockShowAllNearTermCount: number | null | undefined = undefined;

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  requests.push(`${url.pathname}${url.search}`);
  if (url.pathname === '/api/recompete') {
    const showAll = url.searchParams.get('monthsMin') === '0';
    const countNearTerm = url.searchParams.get('countNearTerm');
    const nearOnly = showAll && url.searchParams.get('months') === '3';
    const rows = nearOnly ? [NEAR_ROW] : showAll ? [NEAR_ROW, ...mockLaterRows] : mockLaterRows;
    return Response.json({
      success: true,
      contracts: rows,
      pagination: { total: rows.length, capped: mockCapped },
      ...(mockDefaultFromSnapshot && !showAll ? { _degraded: true, _servedAt: '2015-06-01T00:00:00Z' } : {}),
      near_term: showAll
        ? null
        : { months: 3, excluded_count: mockNearTermExcluded, excluded_count_basis: 'records', include_with: 'monthsMin=0' },
      ...(showAll && countNearTerm && mockShowAllNearTermCount !== undefined
        ? { near_term_count: { months: Number(countNearTerm), count: mockShowAllNearTermCount, count_basis: 'records' } }
        : {}),
    });
  }
  if (url.pathname === '/api/alerts/preferences') {
    return Response.json({ success: true, data: { naicsCodes: ['541512'], targetAgencies: mockTargetAgencies, locationStates: [], businessType: mockBusinessType } });
  }
  if (url.pathname === '/api/app/workspace') {
    return Response.json({ success: true, settings: {}, profile: {} });
  }
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  requests.length = 0;
  mockNearTermExcluded = 14;
  mockLaterRows = [LATER_ROW];
  mockTargetAgencies = [];
  mockCapped = false;
  mockBusinessType = null;
  mockDefaultFromSnapshot = false;
  mockShowAllNearTermCount = undefined;
  vi.stubGlobal('fetch', vi.fn(routedFetch));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

async function renderPanel() {
  const { default: RecompetesPanel } = await import('./RecompetesPanel');
  act(() => root.render(<RecompetesPanel email={EMAIL} tier={'pro' as never} />));
  await flush();
}

describe('RecompetesPanel — 3-month near-term default & Show all toggle', () => {
  it('shows "N ending within 3 months · Show all", clicking Show all sends monthsMin=0 and restores full list', async () => {
    await renderPanel();

    // Default request uses server's 3-month default (no monthsMin=0)
    const initialReqs = requests.filter((r) => r.startsWith('/api/recompete'));
    expect(initialReqs).toEqual(['/api/recompete?naics=541512&months=24&monthsMin=3&limit=200&sort=value&order=desc']);
    expect(host.textContent).toContain('Cyber operations modernization');
    expect(host.textContent).not.toContain('Immediate help desk renewal');
    expect($('near-term-banner')?.textContent).toMatch(/14 award records ending within 3 months \(cards group awards by vehicle\) · Show all/);
    expect($('ending-soon-count')?.textContent).toBe('14');

    // Click "Show all" → sends monthsMin=0 and restores near-term rows
    requests.length = 0;
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();

    const showAllReqs = requests.filter((r) => r.startsWith('/api/recompete'));
    expect(showAllReqs).toEqual(['/api/recompete?naics=541512&months=24&monthsMin=0&countNearTerm=3&limit=200&sort=value&order=desc']);
    expect(host.textContent).toContain('Immediate help desk renewal');
    expect(host.textContent).toContain('Cyber operations modernization');
    expect($('near-term-banner')?.textContent).toContain('Hide <3 months');

    // Click "Hide <3 months" → returns to default 3-month window
    requests.length = 0;
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();

    const hideReqs = requests.filter((r) => r.startsWith('/api/recompete'));
    expect(hideReqs).toEqual(['/api/recompete?naics=541512&months=24&monthsMin=3&limit=200&sort=value&order=desc']);
    expect(host.textContent).not.toContain('Immediate help desk renewal');
    expect($('near-term-banner')?.textContent).toMatch(/14 award records ending within 3 months \(cards group awards by vehicle\) · Show all/);
  });

  it('still shows the toggle banner when all matches end within 3 months (0 later rows)', async () => {
    mockLaterRows = [];
    await renderPanel();
    expect($('near-term-banner')?.textContent).toMatch(/14 award records ending within 3 months \(cards group awards by vehicle\) · Show all/);
  });

  it('unknown is never 0: null excluded_count renders "count unavailable" and "—", never 0', async () => {
    mockNearTermExcluded = null;
    await renderPanel();
    expect($('near-term-banner')?.textContent).toContain('count unavailable');
    expect($('near-term-banner')?.textContent).toContain('Show all');
    expect($('near-term-banner')?.textContent).not.toContain('0 ending within');
    expect($('ending-soon-count')?.textContent).toBe('—');
  });

  it('a list narrowed in the browser (profile agencies) never shows the server count, which is for a different filter', async () => {
    mockTargetAgencies = ['Department of the Navy'];
    await renderPanel();
    const banner = $('near-term-banner')?.textContent ?? '';
    expect(banner).toContain('are hidden (no count for this filter)');
    expect(banner).toContain('Show all');
    expect(banner).not.toMatch(/14/);
    expect($('ending-soon-count')?.textContent).toBe('—');
  });

  it('after Show all, Ending Soon keeps the SERVER near-term count (never a page-derived 0)', async () => {
    await renderPanel();
    mockCapped = true; // the Show-all page is full of later, higher-value rows
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();
    expect($('ending-soon-count')?.textContent).toBe('14');
    expect(host.textContent).toContain('Within 3 months (all results; award records)');
  });

  it('View All Expiring Contracts sends monthsMin=0 and, with no server count and a capped page, shows "—" not a page count', async () => {
    await renderPanel();
    mockCapped = true;
    requests.length = 0;
    const btn = [...host.querySelectorAll('button')].find((b) => /View All Expiring Contracts/.test(b.textContent ?? '')) as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    const reqs = requests.filter((r) => r.startsWith('/api/recompete'));
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toContain('monthsMin=0');
    expect($('ending-soon-count')?.textContent).toBe('—');
    expect(host.textContent).toContain('not all results are on this page');
  });
});

describe('RecompetesPanel — the carried near-term count belongs to ONE search', () => {
  it('ticking "Set-asides I qualify for" then Show all (no resubmit) drops the old broader count', async () => {
    mockBusinessType = '8(a)';
    await renderPanel();
    expect($('ending-soon-count')?.textContent).toBe('14');
    const label = [...host.querySelectorAll('label')].find((l) => /Set-asides I qualify for/.test(l.textContent ?? ''));
    expect(label).toBeTruthy();
    const box = label!.querySelector('input') as HTMLInputElement;
    await act(async () => { box.click(); });
    requests.length = 0;
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();
    const req = requests.find((r) => r.startsWith('/api/recompete')) ?? '';
    expect(req).toContain('eligibleFor=');
    expect(req).toContain('monthsMin=0');
    expect($('ending-soon-count')?.textContent).not.toBe('14');
    expect(host.textContent).not.toContain('all results; award records');
  });
});

describe('RecompetesPanel — a snapshot count never carries into live results', () => {
  it('first search served from the last-good SNAPSHOT, Show all succeeds LIVE: the snapshot count is dropped', async () => {
    mockDefaultFromSnapshot = true;
    await renderPanel();
    expect($('ending-soon-count')?.textContent).toBe('14'); // shown alongside the snapshot warning
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();
    expect($('ending-soon-count')?.textContent).not.toBe('14');
    expect(host.textContent).not.toContain('all results; award records');
  });
  it('clearing an Ask Mindy search restores the count together with ITS search signature (source check)', () => {
    const src = readFileSync(`${process.cwd()}/src/components/app/panels/RecompetesPanel.tsx`, 'utf8');
    expect(src).toMatch(/nearTermSig: nearTermSigRef\.current, lastSubmitted,/);
    expect(src).toMatch(/setNearTermExcluded\(askSnapshot\.nearTermExcluded\);\s*\n\s*nearTermSigRef\.current = askSnapshot\.nearTermSig;/);
  });
});

describe('RecompetesPanel — #3095 follow-ups', () => {
  it('"Show only these" lists exactly the near-term window (monthsMin=0 & months=3)', async () => {
    await renderPanel();
    requests.length = 0;
    await act(async () => { ($('near-term-only') as HTMLButtonElement).click(); });
    await flush();
    const req = requests.find((r) => r.startsWith('/api/recompete')) ?? '';
    expect(req).toContain('months=3');
    expect(req).toContain('monthsMin=0');
    expect(host.textContent).toContain('Immediate help desk renewal');
    expect(host.textContent).not.toContain('Cyber operations modernization');
  });
  it('choosing "3 Months" in the date filter and searching never sends monthsMin=3 with months=3 (no 400)', async () => {
    await renderPanel();
    const select = [...host.querySelectorAll('select')].find((el) => [...el.options].some((o) => o.value === '3')) as HTMLSelectElement;
    expect(select).toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(select, '3'); select.dispatchEvent(new Event('change', { bubbles: true })); });
    requests.length = 0;
    const search = [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Search') as HTMLButtonElement;
    await act(async () => { search.click(); });
    await flush();
    const req = requests.find((r) => r.startsWith('/api/recompete')) ?? '';
    expect(req).toContain('months=3');
    expect(req).toContain('monthsMin=0');
    expect(req).not.toContain('monthsMin=3');
  });
  it('"Hide <3 months" after "Show only these" (months=3) never sends monthsMin=3 (no 400, list kept)', async () => {
    await renderPanel();
    await act(async () => { ($('near-term-only') as HTMLButtonElement).click(); });
    await flush();
    requests.length = 0;
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); }); // "Hide <3 months"
    await flush();
    const req = requests.find((r) => r.startsWith('/api/recompete')) ?? '';
    expect(req).toContain('months=3');
    expect(req).not.toContain('monthsMin=3');
    expect(host.textContent).toContain('Immediate help desk renewal');
  });
  it('the client window filter uses the API\'s calendar-month math, not 30.44-day months', () => {
    const src = readFileSync(`${process.cwd()}/src/components/app/panels/RecompetesPanel.tsx`, 'utf8');
    expect(src).not.toMatch(/30\.44/);
    expect(src).toMatch(/if \(end <= todayIso \|\| end > addMonthsIso\(todayIso, monthsNumber\)\) return false;/);
  });
  it('days-until counts from the Eastern federal day, not the browser\'s local date', async () => {
    const { getDaysUntil } = await import('./RecompetesPanel');
    // 23:30 Eastern on 2015-01-14 is already 2015-01-15 in UTC: an award ending 2015-01-15 is 1 day away (Eastern).
    const lateEvening = new Date('2015-01-15T04:30:00Z');
    expect(getDaysUntil('2015-01-15', lateEvening)).toBe(1);
    expect(getDaysUntil('2015-01-14', lateEvening)).toBe(0);
    expect(getDaysUntil('not-a-date', lateEvening)).toBe(0);
  });
  it('the carried-count signature includes the federal day (no count carried past midnight)', () => {
    const src = readFileSync(`${process.cwd()}/src/components/app/panels/RecompetesPanel.tsx`, 'utf8');
    const line = src.split('\n').find((l) => l.includes('const sourcedSig = ')) ?? '';
    expect(line).toContain('${requestSig}|');
    expect(line).toContain('|${federalToday(new Date())}`;');
  });
});

describe('RecompetesPanel — #3100 same-day data change on Show all', () => {
  it('same-day sync between default load and Show all fetches and displays the fresh near-term count (never stale)', async () => {
    await renderPanel();
    expect($('ending-soon-count')?.textContent).toBe('14');

    // A same-day sync lands before the user clicks "Show all", raising near-term records from 14 → 17.
    mockCapped = true;
    mockShowAllNearTermCount = 17;
    requests.length = 0;
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();

    const showAllReq = requests.find((r) => r.startsWith('/api/recompete')) ?? '';
    expect(showAllReq).toContain('monthsMin=0');
    expect(showAllReq).toContain('countNearTerm=3');
    expect($('ending-soon-count')?.textContent).toBe('17');
    expect(host.textContent).toContain('Within 3 months (all results; award records)');
  });

  it('when the fresh Show-all near_term_count query fails (count=null), shows "—" and "count unavailable" instead of the stale pre-sync count', async () => {
    await renderPanel();
    expect($('ending-soon-count')?.textContent).toBe('14');

    mockCapped = true;
    mockShowAllNearTermCount = null;
    await act(async () => { ($('near-term-toggle') as HTMLButtonElement).click(); });
    await flush();

    expect($('ending-soon-count')?.textContent).toBe('—');
    expect(host.textContent).toContain('Within 3 months (count unavailable)');
  });
});

describe('other /api/recompete callers keep every date (the 3-month default is the panel\'s only)', () => {
  it('the free catalog teaser and the auth smoke check pass monthsMin=0 explicitly', () => {
    expect(readFileSync(`${process.cwd()}/src/components/app/panels/CatalogTeaserFree.tsx`, 'utf8')).toMatch(/\/api\/recompete\?naics=\$\{encodeURIComponent\(naics\)\}&months=18&monthsMin=0&/);
    expect(readFileSync(`${process.cwd()}/scripts/verify-auth-gates.mjs`, 'utf8')).toContain("/api/recompete?naics=541512&months=12&monthsMin=0'");
  });
});

