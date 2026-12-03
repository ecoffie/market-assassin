'use client';

/**
 * Starts the live tour runtime on a public React page when the URL carries `?tour=1` (the
 * /recompetes and /contractors chapter pages and the /live-demo/play step player). Code-split:
 * pages without the flag never load the runtime. The Map injects the same runtime server-side.
 */
import { useEffect } from 'react';

export default function LiveTourHost() {
  useEffect(() => {
    let tour = false;
    try {
      tour = new URLSearchParams(window.location.search).get('tour') === '1';
    } catch {
      tour = false;
    }
    if (!tour || (window as unknown as { __liveTour?: boolean }).__liveTour) return;
    import('@/lib/public-site/live-tour/runtime').then(({ LIVE_TOUR_CSS, LIVE_TOUR_CLIENT }) => {
      const style = document.createElement('style');
      style.textContent = LIVE_TOUR_CSS;
      document.head.appendChild(style);
      const script = document.createElement('script');
      script.textContent = LIVE_TOUR_CLIENT;
      document.body.appendChild(script);
    });
  }, []);
  return null;
}
