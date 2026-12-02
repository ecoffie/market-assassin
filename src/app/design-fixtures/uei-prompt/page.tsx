'use client';

/**
 * Design fixture for the inline UEI prompt (noindex; 404 in production via ../layout.tsx).
 * Renders both placements so screenshots can be taken without a signed-in session; the screenshot script stubs
 * /api/app/uei-check and /api/app/vault/identity in the browser.
 */
import { UeiPrompt } from '@/components/app/identity/UeiPrompt';

export default function UeiPromptFixture() {
  return (
    <main className="min-h-screen bg-ground-deep p-4 text-ink sm:p-8">
      <div className="mx-auto max-w-3xl space-y-8">
        <section className="space-y-3">
          <h1 className="text-lg font-semibold">Market Map (after the first build)</h1>
          <UeiPrompt email="fixture@example.com" context="market-map" />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-hidden>
            {['Agencies to review', 'Relevant spending', 'Open opportunities', 'Coming back'].map((l) => (
              <div key={l} className="rounded-xl border border-hairline bg-ground p-3 text-xs text-ink-soft">{l}</div>
            ))}
          </div>
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Pursuit drawer (under the outcome)</h2>
          <div className="rounded-lg border border-surface bg-ground/60 px-3 py-2 text-sm">
            <div className="font-medium text-ink">Awarded to Other Firm LLC</div>
            <div className="mt-1 text-[11px] text-faint">Checked 2026-11-29</div>
          </div>
          <div className="mt-2"><UeiPrompt email="fixture2@example.com" context="pursuit-outcome" /></div>
        </section>
      </div>
    </main>
  );
}
