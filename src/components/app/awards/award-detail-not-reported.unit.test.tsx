// @vitest-environment jsdom
/**
 * Award detail: an obligation USASpending omits is "not reported", never "$0" (CLAUDE.md rule 5).
 * After #2784 the award-detail API returns obligated: null in that case. Renders the real drawer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { formatAwardCeiling, formatReportedAmount } from '@/lib/mindy/formatters';

const fetchMock = vi.fn();
vi.mock('@/components/app/authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const detail = (obligated: number | null, ceiling = 2_500_000, ceilingSource: string = 'base_and_all_options') => ({
  obligated, ceiling, ceilingSource, parentIdvId: null, parentIdvPiid: null, popStart: null, popEnd: null,
  popPotentialEnd: null, recipientName: 'X', recipientCity: 'Y', recipientState: 'VA',
  recipientCongressionalDistrict: '08', naicsDescription: '', pscDescription: '', fundingAccount: null, usaSpendingUrl: '',
});

async function render(obligated: number | null, ceiling?: number, ceilingSource?: string) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, detail: detail(obligated, ceiling, ceilingSource) }) });
  const { default: AwardDetailDrawer } = await import('./AwardDetailDrawer');
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<AwardDetailDrawer awardId="A1" email="pro@example.com" />); });
  await act(async () => {});
  return el.textContent || '';
}

beforeEach(() => { fetchMock.mockReset(); document.body.innerHTML = ''; });

describe('AwardDetailDrawer obligated', () => {
  it('null obligation renders "not reported", never "$0"', async () => {
    const text = await render(null);
    expect(text).toContain('not reported → $2.5M');
    expect(text).not.toMatch(/\$0\b/);
  });
  it('a genuine $0 obligation still renders $0', async () => {
    expect(await render(0)).toContain('$0 → $2.5M');
  });
  it('a real obligation renders as currency', async () => {
    expect(await render(1_200_000)).toContain('$1.2M → $2.5M');
  });
});

describe('AwardDetailDrawer ceiling', () => {
  it('a ceiling the API marks not_reported (ceiling 0) renders "not reported", never "$0"', async () => {
    const text = await render(1_200_000, 0, 'not_reported');
    expect(text).toContain('$1.2M → not reported');
    expect(text).not.toMatch(/\$0\b/);
  });
  it('a real ceiling from a reported source renders as currency', async () => {
    expect(await render(1_200_000, 3_000_000, 'base_exercised_options')).toContain('$1.2M → $3M');
  });
});

describe('formatAwardCeiling', () => {
  it.each([
    [0, 'not_reported', 'not reported'],
    [0, 'base_and_all_options', '$0'],
    [2_500_000, 'obligated_fallback', '$2.5M'],
    [null, undefined, 'not reported'],
  ])('%s / %s -> %s', (v, src, out) => expect(formatAwardCeiling(v as number | null, src as string | undefined)).toBe(out));
});

describe('formatReportedAmount', () => {
  it.each([
    [null, 'not reported'], [undefined, 'not reported'], [Number.NaN, 'not reported'],
    [0, '$0'], [1_500, '$1.5K'], [-2_000_000, '-$2M'],
  ])('%s -> %s', (v, out) => expect(formatReportedAmount(v as number | null | undefined)).toBe(out));
});

describe('RecompetesPanel award detail uses the same rule', () => {
  it('types obligated as number | null and renders it with formatReportedAmount', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/app/panels/RecompetesPanel.tsx'), 'utf8');
    expect(src).toMatch(/interface AwardDetail \{\s*obligated: number \| null;/);
    expect(src).toContain('{formatReportedAmount(d.obligated)} → {formatAwardCeiling(d.ceiling, d.ceilingSource)}');
    expect(src).toMatch(/ceilingSource\?: string \| null;/);
    expect(src).not.toContain('{formatCurrency(d.obligated)}');
  });
});
