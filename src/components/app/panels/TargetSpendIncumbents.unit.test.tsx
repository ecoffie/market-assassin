// @vitest-environment jsdom
/** My Target List card: saved Total spend + Incumbents render when present, nothing when NULL (2026-12-05). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import TargetSpendIncumbents from './TargetSpendIncumbents';

function render(el: React.ReactElement) {
  return new DOMParser().parseFromString(renderToStaticMarkup(el), 'text/html');
}
const WINDOW = 'FY2023–2025 (3 fiscal years)';

describe('TargetSpendIncumbents', () => {
  it('shows Total spend with its window and Incumbents named by what actually matched and (+N)', () => {
    const doc = render(<TargetSpendIncumbents totalSpending={41_800_000} totalSpendingWindow={WINDOW} totalSpendingScope="NAICS 484230" incumbents={[
      ...['Fluor Corp', 'Bechtel', 'Jacobs', 'AECOM', 'Tetra Tech'].map((name) => ({ name, matched_level: 'department' as const, matched_name: 'Department of Energy' })),
    ]} />);
    expect(doc.querySelector('[data-testid="target-total-spend"]')!.textContent).toBe(`Total spend: $41.8M · ${WINDOW} · NAICS 484230`);
    expect(doc.querySelector('[data-testid="target-incumbents"]')!.textContent)
      .toBe('Incumbents (Department of Energy primes): Fluor Corp · Bechtel · Jacobs (+2)');
  });

  it('mixed match labels name no single agency (never claims office-level)', () => {
    const doc = render(<TargetSpendIncumbents totalSpending={null} totalSpendingWindow={null} totalSpendingScope={null} incumbents={[
      { name: 'A', matched_level: 'sub_agency', matched_name: 'Federal Energy Regulatory Commission' },
      { name: 'B', matched_level: 'department', matched_name: 'Department of Energy' },
    ]} />);
    expect(doc.querySelector('[data-testid="target-incumbents"]')!.textContent).toBe('Incumbents: A · B');
  });

  it('accepts legacy string incumbents', () => {
    const doc = render(<TargetSpendIncumbents totalSpending={null} totalSpendingWindow={null} totalSpendingScope={null} incumbents={['Booz Allen']} />);
    expect(doc.querySelector('[data-testid="target-total-spend"]')).toBeNull();
    expect(doc.querySelector('[data-testid="target-incumbents"]')!.textContent).toBe('Incumbents: Booz Allen');
  });

  it('renders nothing when both are NULL — never "$0"', () => {
    expect(renderToStaticMarkup(<TargetSpendIncumbents totalSpending={null} totalSpendingWindow={null} totalSpendingScope={null} incumbents={null} />)).toBe('');
    expect(renderToStaticMarkup(<TargetSpendIncumbents totalSpending={0} totalSpendingWindow={WINDOW} totalSpendingScope="NAICS 1" incumbents={[]} />)).toBe('');
    expect(renderToStaticMarkup(<TargetSpendIncumbents totalSpending={undefined} totalSpendingWindow={undefined} totalSpendingScope={undefined} incumbents={undefined} />)).toBe('');
  });

  it('a total without its window or its scope is not shown', () => {
    expect(renderToStaticMarkup(<TargetSpendIncumbents totalSpending={5_000_000} totalSpendingWindow={null} totalSpendingScope="NAICS 1" incumbents={null} />)).toBe('');
    expect(renderToStaticMarkup(<TargetSpendIncumbents totalSpending={5_000_000} totalSpendingWindow={WINDOW} totalSpendingScope={null} incumbents={null} />)).toBe('');
  });

  it('is wired into the My Target List card with the saved columns', () => {
    const panel = readFileSync(join(__dirname, 'MyTargetListPanel.tsx'), 'utf8');
    expect(panel).toMatch(/<TargetSpendIncumbents[\s\S]*?totalSpending=\{t\.total_spending == null \? null : Number\(t\.total_spending\)\}[\s\S]*?totalSpendingScope=\{t\.total_spending_scope\}[\s\S]*?incumbents=\{t\.incumbents\}/);
  });
});
