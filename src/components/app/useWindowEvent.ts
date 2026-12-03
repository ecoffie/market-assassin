'use client';

/**
 * Run `handler` when a window CustomEvent fires (e.g. 'mindy:records-changed' after a confirmed Ask Mindy card), so an
 * open panel refreshes what is on screen. The latest handler is always used; the listener is removed on unmount.
 */
import { useEffect, useRef } from 'react';

export function useWindowEvent(name: string, handler: (e: CustomEvent) => void, enabled = true): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const on = (e: Event) => ref.current(e as CustomEvent);
    window.addEventListener(name, on);
    return () => window.removeEventListener(name, on);
  }, [name, enabled]);
}
