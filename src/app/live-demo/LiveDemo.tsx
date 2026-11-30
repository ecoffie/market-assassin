'use client';

/**
 * /live-demo — the "Try it live" entry (2026-11-30). One question, then the REAL public map with a
 * short guided tour (?tour=1, see src/app/opportunity-map/map-tour.ts). No recorded walkthrough:
 * the visitor sees live federal data for their own search. Sign-up happens where it already does,
 * when they save the search.
 */
import { useState } from 'react';
import { US_STATE_NAMES } from '@/lib/utils/us-states';
import { LIVE_DEMO_EXAMPLES, liveDemoMapUrl } from '@/lib/public-site/live-demo';

const STATES = Object.entries(US_STATE_NAMES as Record<string, string>).sort((a, b) => a[1].localeCompare(b[1]));

const STEPS = [
  { n: '1', t: 'Open now', d: 'Contracts you can bid on today.' },
  { n: '2', t: 'Coming back', d: 'Contracts ending soon, and who holds them now.' },
  { n: '3', t: 'Coming soon', d: 'Agency buying plans, months before the RFP.' },
  { n: '4', t: 'Save it', d: 'Get new matches by email every morning.' },
];

export default function LiveDemo() {
  const [q, setQ] = useState('');
  const [state, setState] = useState('');

  function go(query: string, st: string) {
    const url = liveDemoMapUrl(query, st);
    if (url) window.location.assign(url);
  }

  return (
    <main className="bg-(--mp-paper) px-4 py-12 text-(--mp-ink) sm:py-16">
      <div className="mx-auto w-full max-w-2xl">
        <p className="text-sm font-semibold uppercase tracking-wide text-(--mp-navy)">Live demo · real federal data</p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-(--mp-ink) sm:text-4xl font-(family-name:--mp-font-serif)">
          See the federal contracts for what you sell
        </h1>
        <p className="mt-3 text-lg text-(--mp-body)">
          Type it in plain words. You&rsquo;ll land on the live map with a 4-step tour. No sign-up to look.
        </p>

        <form
          className="mt-8 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            go(q, state);
          }}
        >
          <div>
            <label htmlFor="demo-q" className="block text-sm font-medium text-(--mp-body)">
              What do you sell?
            </label>
            <input
              id="demo-q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="janitorial, IT services, roofing…"
              maxLength={120}
              required
              autoComplete="off"
              className="mt-2 w-full rounded-lg border border-(--mp-line) bg-(--mp-surface) px-4 py-3 text-(--mp-ink) placeholder:text-(--mp-subtle) focus:outline-none focus:ring-2 focus:ring-(--mp-navy)"
            />
          </div>
          <div>
            <label htmlFor="demo-state" className="block text-sm font-medium text-(--mp-body)">
              Where? <span className="font-normal text-(--mp-muted)">(optional)</span>
            </label>
            <select
              id="demo-state"
              value={state}
              onChange={(e) => setState(e.target.value)}
              className="mt-2 w-full rounded-lg border border-(--mp-line) bg-(--mp-surface) px-4 py-3 text-(--mp-ink) focus:outline-none focus:ring-2 focus:ring-(--mp-navy)"
            >
              <option value="">Anywhere in the US</option>
              {STATES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={!q.trim()}
            className="w-full rounded-lg bg-(--mp-navy) px-6 py-3 font-semibold text-white hover:bg-(--mp-navy-hover) disabled:cursor-not-allowed disabled:opacity-50"
          >
            Show me the live map
          </button>
        </form>

        <div className="mt-6">
          <p className="text-sm text-(--mp-muted)">Or try one:</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {LIVE_DEMO_EXAMPLES.map((ex) => (
              <a
                key={ex.label}
                href={liveDemoMapUrl(ex.q, ex.state) || '/opportunity-map'}
                className="rounded-full border border-(--mp-line) bg-(--mp-surface) px-4 py-2 text-sm font-medium text-(--mp-body) hover:border-(--mp-navy) hover:text-(--mp-navy) focus:outline-none focus:ring-2 focus:ring-(--mp-navy)"
              >
                {ex.label}
              </a>
            ))}
          </div>
        </div>

        <section aria-labelledby="demo-steps" className="mt-12 rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
          <h2 id="demo-steps" className="text-base font-semibold text-(--mp-ink)">
            What the tour shows you
          </h2>
          <ol className="mt-4 grid gap-4 sm:grid-cols-2">
            {STEPS.map((s) => (
              <li key={s.n} className="flex gap-3">
                <span aria-hidden="true" className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-(--mp-navy) text-sm font-bold text-white">
                  {s.n}
                </span>
                <span>
                  <b className="block text-(--mp-ink)">{s.t}</b>
                  <span className="text-sm text-(--mp-body)">{s.d}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </main>
  );
}
