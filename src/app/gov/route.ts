/**
 * GET /gov — Mindy for Government landing page (the APEX QR-code sales tool).
 *
 * POSITIONING PAGE ONLY (see src/lib/gov/shell.ts). No app/auth/DB. Public + indexable.
 * Every statistic is real and sourced in the footer. The thesis is the "discovery problem,
 * not a posting problem" reframe, grounded in the government's own numbers.
 */
import { NextResponse } from 'next/server';
import { govPage } from '@/lib/gov/shell';

export const dynamic = 'force-static';

const PAGE_CSS = `
  .hero{padding:88px 0 24px;position:relative;overflow:hidden}
  .hero .wrap{position:relative;z-index:1}
  .hero h1{font-size:clamp(38px,6.4vw,68px);margin:22px 0 0;max-width:15ch}
  .hero h1 .hl{color:var(--mp-navy);font-style:italic;font-weight:400}
  .hero .sub{font-size:clamp(18px,2.3vw,22px);color:var(--mp-body);max-width:60ch;margin:24px 0 0;line-height:1.5}
  .hero .cta-row{margin-top:34px}
  .heroline{display:flex;gap:28px;flex-wrap:wrap;margin-top:44px;padding-top:26px;border-top:1px solid var(--mp-hair);color:var(--mp-muted);font-size:13.5px}
  .heroline b{color:var(--mp-ink);font-weight:600}
  .hero-bg{position:absolute;inset:0;z-index:0;opacity:.5;pointer-events:none}

  .reframe{background:var(--mp-wash);color:var(--mp-ink);border-top:1px solid var(--mp-line);border-bottom:1px solid var(--mp-line);padding:76px 0}
  .reframe .eyebrow{color:var(--mp-accent)}
  .reframe .quote{font-family:var(--mp-font-serif);font-size:clamp(26px,4vw,40px);line-height:1.25;font-weight:700;max-width:20ch;margin:18px 0 0;letter-spacing:-.01em}
  .reframe .quote .strike{position:relative;color:var(--mp-muted)}
  .reframe .quote .strike::after{content:"";position:absolute;left:-2%;right:-2%;top:52%;height:2px;background:var(--mp-accent);transform:rotate(-1.5deg)}
  .reframe .quote em{color:var(--mp-navy);font-style:italic;font-weight:400}
  .reframe .exp{display:grid;grid-template-columns:1fr 1fr;gap:22px;margin-top:44px;max-width:820px}
  .reframe .exp .cell{border-left:2px solid var(--mp-line);padding-left:18px}
  .reframe .exp .cell.now{border-color:var(--mp-accent)}
  .reframe .exp .cell.next{border-color:var(--mp-navy)}
  .reframe .exp .l{font-family:var(--mp-font-mono);font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--mp-muted);font-weight:600}
  .reframe .exp .t{margin-top:8px;font-size:16px;color:var(--mp-body);line-height:1.5}

  .proof{padding:80px 0}
  .proof h2{font-size:clamp(28px,4vw,40px);max-width:16ch}
  .proof .lede{color:var(--mp-body);font-size:18px;max-width:56ch;margin:16px 0 0}
  .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--mp-line);border:1px solid var(--mp-line);border-radius:0;overflow:hidden;margin-top:40px}
  .stat{background:var(--mp-surface);padding:30px 26px}
  .stat .fig{font-family:var(--mp-font-serif);font-size:clamp(44px,6vw,60px);font-weight:700;line-height:1;color:var(--mp-accent);letter-spacing:-.02em;font-variant-numeric:tabular-nums}
  .stat .cap{margin-top:12px;font-size:15px;color:var(--mp-body);line-height:1.45}
  .stat .src{margin-top:14px;font-family:var(--mp-font-mono);font-size:10.5px;letter-spacing:.03em;color:var(--mp-muted);text-transform:uppercase}
  .paradox{margin-top:34px;background:var(--mp-wash);border:1px solid var(--mp-line);border-radius:0;padding:32px 30px;display:flex;gap:22px;align-items:flex-start}
  .paradox .mark{font-family:var(--mp-font-serif);font-size:56px;line-height:.7;color:var(--mp-navy);flex:none}
  .paradox .q{font-family:var(--mp-font-serif);font-size:clamp(19px,2.6vw,24px);line-height:1.4;color:var(--mp-ink);font-style:italic}
  .paradox .who{margin-top:12px;font-family:var(--mp-font-mono);font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--mp-muted);font-style:normal}

  .diagram{background:var(--mp-wash);border-top:1px solid var(--mp-hair);border-bottom:1px solid var(--mp-hair);padding:80px 0}
  .diagram h2{font-size:clamp(26px,3.6vw,36px);max-width:18ch}
  .flowgrid{display:grid;grid-template-columns:1fr auto 1fr;gap:8px;margin-top:44px;align-items:stretch}
  .flow{background:var(--mp-surface);border:1px solid var(--mp-line);border-radius:0;padding:26px 24px}
  .flow.today{border-color:color-mix(in srgb,var(--mp-accent) 30%,var(--mp-line))}
  .flow.tomorrow{border-color:var(--mp-navy)}
  .flow .badge{display:inline-block;font-family:var(--mp-font-mono);font-size:11px;letter-spacing:.1em;text-transform:uppercase;font-weight:600;padding:5px 11px;border-radius:6px}
  .flow.today .badge{background:var(--mp-wash);color:var(--mp-accent);border:1px solid var(--mp-line)}
  .flow.tomorrow .badge{background:var(--mp-navy-wash);color:var(--mp-navy)}
  .flow .step{display:flex;align-items:center;gap:12px;padding:12px 0;font-size:16px;color:var(--mp-ink)}
  .flow .step + .step{border-top:1px dashed var(--mp-hair)}
  .flow .step .dot{width:9px;height:9px;border-radius:50%;flex:none;background:var(--mp-muted)}
  .flow.today .step .dot{background:var(--mp-accent)}
  .flow.tomorrow .step .dot{background:var(--mp-navy)}
  .flow .out{margin-top:10px;padding-top:14px;border-top:1px solid var(--mp-line);font-family:var(--mp-font-serif);font-style:italic;font-size:16px}
  .flow.today .out{color:var(--mp-accent)}
  .flow.tomorrow .out{color:var(--mp-navy)}
  .vs{display:grid;place-items:center}
  .vs span{background:var(--mp-surface);border:1px solid var(--mp-line);border-radius:999px;width:44px;height:44px;display:grid;place-items:center;font-family:var(--mp-font-mono);font-size:12px;letter-spacing:.06em;color:var(--mp-muted);text-transform:uppercase;font-weight:600}

  .how{padding:80px 0}
  .how h2{font-size:clamp(26px,3.6vw,36px);max-width:16ch}
  .steps{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:40px}
  .card{border:1px solid var(--mp-line);border-radius:0;padding:28px 24px;background:var(--mp-surface)}
  .card .n{font-family:var(--mp-font-mono);font-size:12px;font-weight:600;color:var(--mp-navy);letter-spacing:.06em}
  .card h3{font-size:20px;margin:14px 0 0}
  .card p{margin-top:10px;color:var(--mp-body);font-size:15.5px;line-height:1.55}

  .why{background:var(--mp-wash);color:var(--mp-ink);border-top:1px solid var(--mp-line);border-bottom:1px solid var(--mp-line);padding:76px 0}
  .why .eyebrow{color:var(--mp-accent)}
  .why h2{color:var(--mp-ink);font-size:clamp(26px,3.6vw,36px);max-width:20ch;margin-top:16px}
  .whygrid{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:40px}
  .whygrid .w{border-top:2px solid var(--mp-ink);padding-top:18px}
  .whygrid .w h3{color:var(--mp-ink);font-size:18px}
  .whygrid .w p{margin-top:10px;color:var(--mp-body);font-size:15px;line-height:1.55}

  .pilot{padding:84px 0}
  .pilotcard{background:var(--mp-surface);border:1px solid var(--mp-line);border-top:2px solid var(--mp-ink);border-radius:0;padding:52px 44px;text-align:center}
  .pilotcard .eyebrow{color:var(--mp-accent)}
  .pilotcard h2{font-size:clamp(28px,4vw,42px);margin:16px auto 0;max-width:18ch}
  .pilotcard p{color:var(--mp-body);font-size:18px;max-width:52ch;margin:16px auto 0}
  .pilotcard .cta-row{justify-content:center;margin-top:30px}
  .pilotcard .fineprint{margin-top:20px;font-family:var(--mp-font-mono);font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--mp-muted)}

  @media (max-width:820px){
    .reframe .exp,.stats,.steps,.whygrid{grid-template-columns:1fr}
    .flowgrid{grid-template-columns:1fr}
    .vs{padding:4px 0}.vs span{transform:rotate(90deg)}
    .hero{padding:60px 0 16px}
    .paradox{flex-direction:column;gap:10px}
  }
`;

const BODY = `
<style>${PAGE_CSS}</style>

<header class="hero">
  <svg class="hero-bg" viewBox="0 0 1200 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs><pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="var(--mp-hair)" stroke-width="1"/></pattern></defs>
    <rect width="1200" height="400" fill="url(#grid)"/>
  </svg>
  <div class="wrap">
    <span class="kicker">The Mindy Institute for Public Procurement</span>
    <h1>Help more qualified small businesses <span class="hl">discover</span> your opportunities.</h1>
    <p class="sub">Mindy helps public agencies reach qualified small businesses beyond traditional procurement channels &mdash; using AI-powered supplier intelligence, not another posting board.</p>
    <div class="cta-row">
      <a class="btn primary" href="/contact-sales">Apply for Pilot &rarr;</a>
      <a class="btn ghost" href="#how">See how it works</a>
    </div>
    <div class="heroline">
      <span><b>The reframe:</b> agencies don't have a posting problem &mdash; they have a discovery problem.</span>
      <span><b>The proof:</b> a 38% smaller supplier base, and 79% fewer new entrants.</span>
    </div>
  </div>
</header>

<section class="reframe">
  <div class="wrap">
    <span class="eyebrow">The idea worth 30 seconds</span>
    <p class="quote">Every procurement office has a <span class="strike">posting problem</span>.<br>We think they have a <em>discovery problem</em>.</p>
    <div class="exp">
      <div class="cell now"><div class="l">Posting isn't the hard part</div><div class="t">Solicitations get published. The system assumes the right vendors will find them &mdash; and hopes they do.</div></div>
      <div class="cell next"><div class="l">Discovery is</div><div class="t">Reaching qualified small businesses &mdash; especially the ones that have never bid before &mdash; is where competition is actually won or lost.</div></div>
    </div>
  </div>
</section>

<section class="proof" id="challenge">
  <div class="wrap">
    <span class="eyebrow">The Competition Gap</span>
    <h2 style="margin-top:14px">The dollars are flowing. The supplier base is shrinking.</h2>
    <p class="lede">Federal agencies exceeded the 23% small-business goal &mdash; 28.78%, or $183.27 billion, in FY2024 (SBA). But that headline hides where the money actually goes: to a smaller and smaller pool of the same firms.</p>
    <div class="stats">
      <div class="stat"><div class="fig">&minus;38%</div><div class="cap">decline in small businesses providing common products and services to the federal government, 2010&ndash;2019.</div><div class="src">Bipartisan Policy Center, 2021</div></div>
      <div class="stat"><div class="fig">&minus;79%</div><div class="cap">decline in <b>new</b> small-business entrants into federal contracting, 2005&ndash;2019.</div><div class="src">CSIS + SBA, via BPC 2021</div></div>
      <div class="stat"><div class="fig">&minus;43%</div><div class="cap">fewer small-business vendors at DoD &mdash; from 42,723 in 2011 to 24,296 in 2020 &mdash; even as SB dollars rose.</div><div class="src">GAO&#8209;22&#8209;104621</div></div>
    </div>
    <div class="paradox">
      <div class="mark">&ldquo;</div>
      <div><div class="q">The increase in small-business dollars obscures that there is less small-business opportunity.</div>
      <div class="who">&mdash; SBA official, quoted in the Bipartisan Policy Center's procurement-reform report (2021)</div></div>
    </div>
  </div>
</section>

<section class="diagram">
  <div class="wrap">
    <span class="eyebrow">What changes</span>
    <h2 style="margin-top:14px">From <span style="color:var(--mp-accent)">hope they find it</span> to <span style="color:var(--mp-navy)">make sure they do</span>.</h2>
    <div class="flowgrid">
      <div class="flow today">
        <span class="badge">Today</span>
        <div class="step"><span class="dot"></span> Agency writes the requirement</div>
        <div class="step"><span class="dot"></span> Posts the solicitation</div>
        <div class="step"><span class="dot"></span> Hopes the right vendors find it</div>
        <div class="out">Result: the same incumbents bid. Competition stays flat.</div>
      </div>
      <div class="vs"><span>vs</span></div>
      <div class="flow tomorrow">
        <span class="badge">With Mindy</span>
        <div class="step"><span class="dot"></span> Agency defines the requirement</div>
        <div class="step"><span class="dot"></span> Mindy identifies qualified suppliers &mdash; including new entrants</div>
        <div class="step"><span class="dot"></span> Suppliers discover the opportunity</div>
        <div class="out">The aim: more competition. The pilot measures whether it happens.</div>
      </div>
    </div>
  </div>
</section>

<section class="how" id="how">
  <div class="wrap">
    <span class="eyebrow">How Mindy works</span>
    <h2 style="margin-top:14px">Supplier intelligence, not another portal.</h2>
    <div class="steps">
      <div class="card"><div class="n">01</div><h3>Map the real market</h3><p>Mindy reads federal award history, capability signals, and registration data to build a live picture of which firms can actually deliver a given requirement &mdash; not just who happens to be watching the board.</p></div>
      <div class="card"><div class="n">02</div><h3>Surface qualified suppliers</h3><p>For any requirement, Mindy identifies capable small businesses by what they've done and what they can do &mdash; including new entrants who've never been in your pipeline.</p></div>
      <div class="card"><div class="n">03</div><h3>Close the discovery gap</h3><p>The aim is that those suppliers see the opportunity and the right firms respond, on the requirements you choose. The pilot measures whether participation actually broadens.</p></div>
    </div>
  </div>
</section>

<section class="why">
  <div class="wrap">
    <span class="eyebrow">Why it matters</span>
    <h2>Competition is the outcome agencies are measured on &mdash; and the one hardest to move.</h2>
    <div class="whygrid">
      <div class="w"><h3>Better pricing &amp; outcomes</h3><p>More qualified bidders per requirement is the most direct lever on price, quality, and delivery risk that a contracting office controls.</p></div>
      <div class="w"><h3>Real small-business participation</h3><p>Not just hitting a dollar goal &mdash; expanding the actual number of firms competing, including the new entrants the government has been losing.</p></div>
      <div class="w"><h3>A resilient supplier base</h3><p>OMB has already named this a priority in "Creating a More Diverse and Resilient Federal Marketplace." Discovery is how you get there.</p></div>
    </div>
  </div>
</section>

<section class="pilot" id="pilot">
  <div class="wrap">
    <div class="pilotcard">
      <span class="eyebrow">Pilot program</span>
      <h2>Run a discovery pilot on one real requirement.</h2>
      <p>Pick a solicitation. We'll show you the qualified suppliers your current channels are missing &mdash; and measure the difference in competition. No procurement change required to start.</p>
      <div class="cta-row">
        <a class="btn primary" href="/contact-sales">Apply for Pilot &rarr;</a>
        <a class="btn ghost" href="/pilot">See the pilot details</a>
      </div>
      <div class="fineprint">A program of The Mindy Institute for Public Procurement</div>
    </div>
  </div>
</section>
`;

const HTML = govPage({
  canonical: 'https://getmindy.ai/gov',
  title: 'Mindy for Government — A Discovery Problem, Not a Posting Problem',
  description:
    "Public agencies don't have a posting problem — they have a discovery problem. Mindy helps agencies reach qualified small businesses beyond traditional procurement channels using AI-powered supplier intelligence.",
  active: 'gov',
  body: BODY,
});

export function GET() {
  return new NextResponse(HTML, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
  });
}
