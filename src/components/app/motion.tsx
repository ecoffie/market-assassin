'use client';

/**
 * Micro-interactions for /app (UI batch 1, 2026-12). Presentation only: nothing here fetches,
 * delays or hides data. The CSS lives in src/app/globals.css and is off for reduced motion.
 *
 *  - useChangedRecently(value): true for a moment after `value` changes. Never true on the first
 *    render, so a list that loads with items already saved does not pulse every row.
 *  - <FeedbackLabel state=... pulseOn=...>: put it INSIDE a button as the button's label. When
 *    `state` changes, the new label crossfades in (blur → sharp). When it changes TO `pulseOn`
 *    (e.g. 'saved'), the surrounding button gives one soft pulse to confirm the action worked.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

export function useChangedRecently<T>(value: T, ms = 600): boolean {
  const mounted = useRef(false);
  const prev = useRef(value);
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      prev.current = value;
      return;
    }
    if (Object.is(prev.current, value)) return;
    prev.current = value;
    setChanged(true);
    const t = setTimeout(() => setChanged(false), ms);
    return () => clearTimeout(t);
  }, [value, ms]);

  return changed;
}

export const PULSE_CLASS = 'mindy-pulse';
export const SWAP_CLASS = 'mindy-swap';

export function FeedbackLabel({
  state,
  pulseOn,
  className,
  children,
}: {
  state: string;
  pulseOn?: string;
  className?: string;
  children: ReactNode;
}) {
  const changed = useChangedRecently(state);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!changed || pulseOn === undefined || state !== pulseOn) return;
    const host = ref.current?.parentElement;
    if (!host) return;
    host.classList.remove(PULSE_CLASS);
    void host.offsetWidth; // restart the animation if it was already running
    host.classList.add(PULSE_CLASS);
    const done = () => host.classList.remove(PULSE_CLASS);
    // animationend bubbles, so ignore the label's own crossfade ending.
    const onEnd = (e: AnimationEvent) => { if (e.target === host) done(); };
    host.addEventListener('animationend', onEnd);
    // The pulse lasts 0.45s and `changed` resets after 0.6s, so the cleanup always runs after it
    // finished; it also covers reduced motion, where no animation (and no animationend) happens.
    return () => {
      host.removeEventListener('animationend', onEnd);
      done();
    };
  }, [changed, state, pulseOn]);

  return (
    <span key={state} ref={ref} className={[className, changed ? SWAP_CLASS : ''].filter(Boolean).join(' ') || undefined}>
      {children}
    </span>
  );
}

/**
 * Expand the same element (UI batch 3). When a card opens a detail view, the card itself grows
 * into that view instead of the view popping up from nowhere. Built on the browser's View
 * Transitions API, so it is pure presentation:
 *  - the state update always runs, synchronously, whether or not the animation can;
 *  - no View Transitions support, reduced motion, or a server render → the update just happens;
 *  - the detail view carries `EXPAND_STYLE` (view-transition-name) so the browser knows the
 *    card and the view are "the same element". Only one element may hold the name at a time,
 *    which is why the card gets it only for the instant the browser snapshots it.
 */
export const EXPAND_NAME = 'mindy-expand';
export const EXPAND_STYLE = { viewTransitionName: EXPAND_NAME } as const;

type ViewTransitionDoc = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<void> };
};

function canMorph(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  if (typeof (document as ViewTransitionDoc).startViewTransition !== 'function') return false;
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function setName(el: HTMLElement | null | undefined, on: boolean) {
  if (el) el.style.viewTransitionName = on ? EXPAND_NAME : '';
}

/** Card → detail. `update` must render the detail view (which carries EXPAND_STYLE). */
export function expandFrom(card: HTMLElement | null | undefined, update: () => void): void {
  if (!card || !canMorph()) { update(); return; }
  setName(card, true);
  try {
    const t = (document as ViewTransitionDoc).startViewTransition!(() => {
      setName(card, false);
      flushSync(update);
    });
    t.finished.catch(() => {}).finally(() => setName(card, false));
  } catch {
    setName(card, false);
    update();
  }
}

/** Detail → card. `update` must remove the detail view; the card shrinks back if still on screen. */
export function collapseTo(card: HTMLElement | null | undefined, update: () => void): void {
  if (!card || !card.isConnected || !canMorph()) { update(); return; }
  try {
    const t = (document as ViewTransitionDoc).startViewTransition!(() => {
      flushSync(update);
      if (card.isConnected) setName(card, true);
    });
    t.finished.catch(() => {}).finally(() => setName(card, false));
  } catch {
    setName(card, false);
    update();
  }
}

