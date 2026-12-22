// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { FilterMore } from './FilterCard';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (activeCount: number) =>
    act(() => root.render(<FilterMore activeCount={activeCount}><input data-testid="agency" defaultValue="Navy" /></FilterMore>));
  const region = () => host.querySelector('[data-testid="filter-more"] > div') as HTMLElement;
  const toggle = () => host.querySelector('[data-testid="filter-more-toggle"]') as HTMLButtonElement;
  return { host, render, region, toggle, cleanup: () => { act(() => root.unmount()); host.remove(); } };
}

describe('FilterMore (Hick\'s law)', () => {
  it('starts closed when nothing inside is set, but keeps the fields mounted', () => {
    const m = mount();
    m.render(0);
    expect(m.region().hidden).toBe(true);
    expect(m.toggle().getAttribute('aria-expanded')).toBe('false');
    expect(m.host.querySelector('[data-testid="agency"]')).not.toBeNull();
    m.cleanup();
  });

  it('starts open, and says how many are on, when a hidden filter is set (never applied out of sight)', () => {
    const m = mount();
    m.render(2);
    expect(m.region().hidden).toBe(false);
    expect(m.toggle().textContent).toContain('2 on');
    m.cleanup();
  });

  it('opens by itself when a filter inside gets set from elsewhere', () => {
    const m = mount();
    m.render(0);
    expect(m.region().hidden).toBe(true);
    m.render(1);
    expect(m.region().hidden).toBe(false);
    m.cleanup();
  });

  it('toggles open and closed on click', () => {
    const m = mount();
    m.render(0);
    act(() => m.toggle().click());
    expect(m.region().hidden).toBe(false);
    act(() => m.toggle().click());
    expect(m.region().hidden).toBe(true);
    m.cleanup();
  });
});
