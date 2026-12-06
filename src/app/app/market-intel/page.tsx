'use client';

import { Suspense } from 'react';
import { ToastHost } from '@/components/app/Toast';
import { MarketIntelDashboard } from '@/components/app/panels/MarketIntelPanel';

/**
 * /app/market-intel — the standalone SAM Dashboard route, kept so old links and bookmarks still
 * work. The same body renders inside the /app shell as the Opportunities → SAM Dashboard tab
 * (src/components/app/panels/MarketIntelPanel.tsx).
 */
export default function MarketIntelPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <div className="text-center">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-purple-800 flex items-center justify-center mx-auto mb-4 animate-pulse">
            <span className="text-white font-bold text-xl">M</span>
          </div>
          <p className="text-gray-400">Loading Mindy AI…</p>
        </div>
      </div>
    }>
      {/* /app/market-intel is a standalone route (not under /app's
          ToastHost). Mount our own so the new Track / Dismiss action
          buttons inside row cards can showToast() like every other
          panel. Same pattern as src/app/app/page.tsx wrap. */}
      <ToastHost>
        <MarketIntelDashboard variant="page" />
      </ToastHost>
    </Suspense>
  );
}
