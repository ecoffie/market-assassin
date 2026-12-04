/**
 * "See it in action" on /pricing (2026-11-30): two short muted product loops (the same recordings
 * the homepage plays, public/demo/) and a "Book a demo" link (Calendly; replaced "Try it live" 2026-12-03), the pattern of
 * showing the product beside the price. Reduced motion: the videos are hidden and their poster
 * frames shown instead. Server component, no client JS.
 */
const CLIPS = [
  {
    src: '/demo/mindy-map-filters.mp4',
    poster: '/demo/mindy-map-filters.jpg',
    label: 'Mindy Opportunity Map: filtering live federal opportunities by agency, value and location',
    caption: 'Every open contract that fits you, on one map',
  },
  {
    src: '/demo/mindy-opportunity-detail.mp4',
    poster: '/demo/mindy-opportunity-detail.jpg',
    label: 'Opening a federal opportunity in Mindy: scope of work, attachments and the contracting officer',
    caption: 'The whole notice, the incumbent and who to call',
  },
] as const;

const CSS = `
.pia{max-width:1120px;margin:0 auto;padding:8px 16px 88px;font-family:var(--mp-font-sans);color:var(--mp-ink)}
.pia h2{font-family:var(--mp-font-serif);font-size:32px;font-weight:700;text-align:center;margin:0}
.pia .pia-sub{margin:10px auto 0;max-width:620px;text-align:center;color:var(--mp-muted);font-size:17px;line-height:1.5}
.pia .pia-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;margin-top:28px}
.pia figure{margin:0;border:1px solid var(--mp-line);border-radius:18px;overflow:hidden;background:var(--mp-surface)}
.pia video,.pia img{display:block;width:100%;height:auto;aspect-ratio:16/10;object-fit:cover}
.pia img{display:none}
.pia figcaption{padding:14px 18px;font-size:15px;font-weight:600;color:var(--mp-body)}
.pia .pia-cta{display:flex;justify-content:center;margin-top:28px}
.pia .pia-cta a{display:inline-block;border:1.5px solid var(--mp-navy);color:var(--mp-navy);background:var(--mp-surface);border-radius:12px;padding:14px 26px;font:700 16px var(--mp-font-sans);text-decoration:none}
.pia .pia-cta a:hover{background:var(--mp-navy-wash)}
.pia .pia-cta a:focus-visible{outline:3px solid var(--mp-navy);outline-offset:3px}
@media (max-width:760px){.pia .pia-grid{grid-template-columns:1fr}}
@media (prefers-reduced-motion: reduce){.pia video{display:none}.pia img{display:block}}
`;

export default function PricingInAction() {
  return (
    <section className="pia" aria-labelledby="pia-h">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <h2 id="pia-h">See it in action</h2>
      <p className="pia-sub">Real screens from Mindy with live federal data. Or skip the video and try it yourself on the live map.</p>
      <div className="pia-grid">
        {CLIPS.map((c) => (
          <figure key={c.src}>
            <video src={c.src} poster={c.poster} autoPlay muted loop playsInline preload="metadata" aria-label={c.label} />
            {/* eslint-disable-next-line @next/next/no-img-element -- reduced-motion still frame, same file as the poster */}
            <img src={c.poster} alt={c.label} loading="lazy" />
            <figcaption>{c.caption}</figcaption>
          </figure>
        ))}
      </div>
      <p className="pia-cta"><a href="https://calendly.com/admin-getmindy/30min" target="_blank" rel="noopener">Book a demo</a></p>
    </section>
  );
}
