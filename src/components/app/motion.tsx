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
