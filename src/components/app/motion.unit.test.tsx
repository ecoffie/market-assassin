// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { FeedbackLabel, PULSE_CLASS, SWAP_CLASS } from './motion';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (state: string) =>
    act(() => root.render(<button><FeedbackLabel state={state} pulseOn="saved">{state}</FeedbackLabel></button>));
  const button = () => host.querySelector('button')!;
  const label = () => host.querySelector('button > span')!;
  return { render, button, label, cleanup: () => { act(() => root.unmount()); host.remove(); } };
}

afterEach(() => vi.useRealTimers());

describe('FeedbackLabel', () => {
  it('does not animate on first render (a list of already-saved rows must not all pulse)', () => {
    const m = mount();
    m.render('saved');
    expect(m.button().classList.contains(PULSE_CLASS)).toBe(false);
    expect(m.label().classList.contains(SWAP_CLASS)).toBe(false);
    expect(m.label().textContent).toBe('saved');
    m.cleanup();
  });

  it('crossfades the label and pulses the button when the state becomes saved, then cleans up', () => {
    vi.useFakeTimers();
    const m = mount();
    m.render('idle');
    m.render('saving');
    expect(m.label().classList.contains(SWAP_CLASS)).toBe(true);
    expect(m.button().classList.contains(PULSE_CLASS)).toBe(false);
    m.render('saved');
    expect(m.label().textContent).toBe('saved');
    expect(m.button().classList.contains(PULSE_CLASS)).toBe(true);
    act(() => { vi.advanceTimersByTime(700); });
    expect(m.button().classList.contains(PULSE_CLASS)).toBe(false);
    expect(m.label().classList.contains(SWAP_CLASS)).toBe(false);
    m.cleanup();
  });

  it('keeps the text visible at all times (animation never hides data)', () => {
    const m = mount();
    m.render('idle');
    m.render('saved');
    expect(m.label().textContent).toBe('saved');
    m.cleanup();
  });
});

describe('motion CSS', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
  it('only animates when the user has not asked for reduced motion', () => {
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: no-preference)'));
    expect(block).toMatch(/\.mindy-pulse\s*\{\s*animation/);
    expect(block).toMatch(/\.mindy-swap\s*\{\s*animation/);
    // No rule outside that block may attach an animation to these classes.
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\n\}/, '');
    expect(outside).not.toMatch(/\.mindy-(pulse|swap)\s*\{/);
  });
});
