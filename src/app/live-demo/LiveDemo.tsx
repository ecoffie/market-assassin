'use client';

/**
 * /live-demo — the welcome step of the Mindy live tour (2026-11-30), modeled on GovDash's Navattic
 * tour: a modal over a dimmed product screen asks for the areas to see and a work email, with a
 * checklist rail on the right ("Tasks will appear here" → Welcome + one chapter per area). Unlike a
 * recording, the Find and Competition chapters then run on the real public Map and record pages.
 *
 * "Start Tour" saves the email as a GHL lead (POST /api/live-demo/lead; tags only, nothing is
 * emailed), writes the tour state to sessionStorage, and opens the first chapter. A failed lead
 * write never blocks the tour.
 */
import { useMemo, useState } from 'react';
import { US_STATE_NAMES } from '@/lib/utils/us-states';
import {
  BOOK_DEMO_URL,
  TOUR_CHAPTERS,
  initialTourState,
  tourStartUrl,
  type TourArea,
} from '@/lib/public-site/live-tour/config';
import { LIVE_TOUR_STORAGE_KEY } from '@/lib/public-site/live-tour/storage-key';

const STATES = Object.entries(US_STATE_NAMES as Record<string, string>).sort((a, b) => a[1].localeCompare(b[1]));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EXAMPLES = ['janitorial', 'IT services', 'construction', 'security guard'];

export default function LiveDemo() {
  const [areas, setAreas] = useState<TourArea[]>([]);
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosen = useMemo(() => TOUR_CHAPTERS.filter((c) => areas.includes(c.id)), [areas]);
  const needsSearch = areas.includes('find');

  function toggle(id: TourArea) {
    setAreas((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));
  }

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (areas.length === 0) return setError('Pick at least one area, or Select all for the full tour.');
    if (needsSearch && !q.trim()) return setError('Tell us what you sell, so the live map shows your market.');
    if (!EMAIL_RE.test(email.trim())) return setError('Enter your work email to begin.');
    setBusy(true);
    const s = initialTourState(areas, q, state);
    try {
      await fetch('/api/live-demo/lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), areas: s.areas, q: s.q, state: s.st, website }),
      });
    } catch {
      /* a lead write never blocks the tour */
    }
    try {
      sessionStorage.setItem(LIVE_TOUR_STORAGE_KEY, JSON.stringify(s));
    } catch {
      /* private mode: the Map still runs its Find chapter from the URL */
    }
    window.location.assign(tourStartUrl(s));
  }

  return (
    <main className="ld-root relative min-h-[calc(100vh-72px)] bg-(--mp-ink) text-(--mp-ink)">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {/* The dimmed product screen behind the welcome modal, as on GovDash. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- decorative backdrop, an existing product still */}
      <img src="/demo/mindy-map-filters.jpg" alt="" aria-hidden="true" className="ld-backdrop" />
      <div className="ld-layout">
        <section className="ld-modal" aria-labelledby="ld-h">
          <div className="ld-band" aria-hidden="true" />
          <form onSubmit={start} noValidate>
            <h1 id="ld-h" className="ld-h">Welcome to Mindy!</h1>
            <p className="ld-sub">Mindy finds federal contracts that fit you, shows who you are up against, and helps you win. Pick what you want to see.</p>

            <label htmlFor="ld-q" className="ld-label">What do you sell?{needsSearch ? '' : ' (for the live map)'}</label>
            <div className="ld-row">
              <input
                id="ld-q"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="janitorial, IT services, roofing…"
                maxLength={120}
                autoComplete="off"
                className="ld-input"
              />
              <select aria-label="Where (optional)" value={state} onChange={(e) => setState(e.target.value)} className="ld-input ld-state">
                <option value="">Anywhere in the US</option>
                {STATES.map(([code, name]) => (
                  <option key={code} value={code}>{name}</option>
                ))}
              </select>
            </div>
            <p className="ld-chips">
              Try:{' '}
              {EXAMPLES.map((x) => (
                <button key={x} type="button" className="ld-chip" onClick={() => setQ(x)}>{x}</button>
              ))}
            </p>

            <fieldset className="ld-areas">
              <legend className="ld-label">Choose area(s) of interest or select all for a full tour:</legend>
              {TOUR_CHAPTERS.map((c) => (
                <label key={c.id} className="ld-area">
                  <input type="checkbox" checked={areas.includes(c.id)} onChange={() => toggle(c.id)} />
                  <span>{c.label}</span>
                </label>
              ))}
              <button
                type="button"
                className="ld-all"
                onClick={() => setAreas(areas.length === TOUR_CHAPTERS.length ? [] : TOUR_CHAPTERS.map((c) => c.id))}
              >
                {areas.length === TOUR_CHAPTERS.length ? 'Clear all' : 'Select all'}
              </button>
            </fieldset>

            <label htmlFor="ld-email" className="ld-label">Enter your work email to begin:</label>
            <input
              id="ld-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourcompany.com"
              autoComplete="email"
              required
              className="ld-input"
            />
            {/* Honeypot: hidden from people, filled by bots. */}
            <input type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} className="ld-hp" aria-hidden="true" />

            {error && <p className="ld-err" role="alert">{error}</p>}
            <div className="ld-foot">
              <span className="ld-fine">Real federal data. No password or card needed.</span>
              <button type="submit" className="ld-start" disabled={busy}>{busy ? 'Starting…' : 'Start Tour'}</button>
            </div>
          </form>
        </section>

        <aside className="ld-rail" aria-label="Your tour">
          <div className="ld-progress"><span className="ld-track"><span className="ld-fill" style={{ width: '0%' }} /></span><span>0%</span></div>
          {chosen.length === 0 ? (
            <div className="ld-empty">
              <span aria-hidden="true" className="ld-empty-ic">✓</span>
              <b>Tasks will appear here</b>
              <span>Select the areas you want to see.</span>
            </div>
          ) : null}
          <ol className="ld-list">
            <li><span className="ld-ic" aria-hidden="true" /><span><b>Welcome</b><small>1 step · &lt;1 min</small></span></li>
            {chosen.map((c) => (
              <li key={c.id}><span className="ld-ic" aria-hidden="true" /><span><b>{c.title}</b><small>{c.steps.length} steps · &lt;1 min</small></span></li>
            ))}
          </ol>
          <a className="ld-demo" href={BOOK_DEMO_URL} target="_blank" rel="noopener">Book Full Demo</a>
        </aside>
      </div>
    </main>
  );
}

const CSS = `
.ld-root{overflow:hidden}
.ld-backdrop{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.35;filter:blur(1px)}
.ld-layout{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 300px;min-height:inherit}
.ld-modal{align-self:center;justify-self:center;width:min(600px,calc(100% - 32px));margin:32px 16px;background:var(--mp-surface);border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(18,16,14,.35)}
.ld-band{height:6px;background:var(--mp-navy)}
.ld-modal form{padding:28px 32px 24px}
.ld-h{margin:0;font-family:var(--mp-font-serif);font-size:32px;line-height:1.15;color:var(--mp-ink)}
.ld-sub{margin:8px 0 20px;font-size:16px;line-height:1.5;color:var(--mp-muted)}
.ld-label{display:block;margin:14px 0 6px;font-size:14px;font-weight:600;color:var(--mp-body)}
.ld-row{display:grid;grid-template-columns:minmax(0,1fr) 200px;gap:8px}
.ld-input{width:100%;border:1px solid var(--mp-line);border-radius:8px;background:var(--mp-surface);padding:10px 12px;font:15px var(--mp-font-sans);color:var(--mp-ink)}
.ld-input:focus,.ld-area input:focus-visible,.ld-chip:focus-visible,.ld-all:focus-visible,.ld-start:focus-visible,.ld-demo:focus-visible{outline:3px solid var(--mp-navy);outline-offset:2px}
.ld-chips{margin:8px 0 0;font-size:13px;color:var(--mp-muted)}
.ld-chip{margin:0 6px 4px 0;border:1px solid var(--mp-line);border-radius:999px;background:var(--mp-surface);padding:3px 10px;font:500 13px var(--mp-font-sans);color:var(--mp-body);cursor:pointer}
.ld-areas{border:0;margin:6px 0 0;padding:0}
.ld-area{display:flex;align-items:center;gap:12px;margin:6px 0 0;border:1px solid var(--mp-line);border-radius:8px;padding:10px 12px;font-size:15px;color:var(--mp-ink);cursor:pointer;background:var(--mp-surface)}
.ld-area input{width:18px;height:18px;accent-color:var(--mp-navy)}
.ld-all{margin-top:8px;border:0;background:none;padding:2px 0;font:500 13px var(--mp-font-sans);color:var(--mp-muted);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.ld-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
.ld-err{margin:12px 0 0;color:var(--mp-bad,var(--mp-ink));font-size:14px;font-weight:600}
.ld-foot{display:flex;align-items:center;gap:12px;margin-top:20px}
.ld-fine{margin-right:auto;font-size:13px;color:var(--mp-muted)}
.ld-start{border:0;border-radius:8px;background:var(--mp-navy);color:var(--mp-surface);padding:12px 20px;font:600 16px var(--mp-font-sans);cursor:pointer}
.ld-start:hover{background:var(--mp-navy-hover)}
.ld-start:disabled{opacity:.6;cursor:wait}
.ld-rail{position:relative;display:flex;flex-direction:column;gap:12px;background:var(--mp-surface);padding:20px 16px;border-left:1px solid var(--mp-line)}
.ld-progress{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--mp-muted)}
.ld-track{flex:1;height:6px;border-radius:99px;background:var(--mp-hair);overflow:hidden}
.ld-fill{display:block;height:100%;background:var(--mp-navy)}
.ld-empty{display:grid;justify-items:center;gap:6px;text-align:center;border-radius:12px;background:var(--mp-paper);padding:28px 16px;font-size:13px;color:var(--mp-muted)}
.ld-empty b{font-size:16px;color:var(--mp-ink)}
.ld-empty-ic{display:grid;place-items:center;width:48px;height:48px;border-radius:12px;background:var(--mp-surface);border:1px solid var(--mp-line);font-size:20px;color:var(--mp-navy)}
.ld-list{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.ld-list li{display:flex;gap:10px;border-radius:10px;padding:8px}
.ld-list li:first-child{background:var(--mp-paper)}
.ld-ic{flex:none;width:18px;height:18px;margin-top:3px;border-radius:50%;border:2px dashed var(--mp-line)}
.ld-list b{display:block;font-size:15px;color:var(--mp-ink)}
.ld-list small{display:block;font-size:12.5px;color:var(--mp-muted)}
.ld-demo{margin-top:auto;display:block;text-align:center;border:1.5px solid var(--mp-ink);border-radius:10px;padding:10px;font-weight:600;color:var(--mp-ink);text-decoration:none}
@media (max-width:820px){
  .ld-layout{grid-template-columns:1fr}
  .ld-modal{margin:16px auto;width:calc(100% - 24px)}
  .ld-modal form{padding:22px 18px 18px}
  .ld-h{font-size:26px}
  .ld-row{grid-template-columns:1fr}
  .ld-rail{border-left:0;border-top:1px solid var(--mp-line)}
  .ld-foot{flex-direction:column;align-items:stretch}
  .ld-fine{margin:0;text-align:center}
}
`;
