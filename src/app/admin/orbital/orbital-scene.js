/* eslint-disable */
/**
 * Mindy Orbital scene (v10: four sectors, small labels with details on hover/tap, outcome HUD, collapsible ops panel),
 * ported from the claude.ai artifact to /admin/orbital. Kept as plain JS so the scene stays byte-close to the artifact.
 * Changes from the artifact:
 *   - data: polls GET /api/admin/orbital/state every 30 s (admin auth) instead of the artifact runtime db;
 *   - Needs-you items have Approve and Decline. Those call the owner-approval route. They do not use the admin password.
 *   - the chat link comes from the API (ORBITAL_RELEASE_CHAT_URL), never hard-coded in this public repo;
 *   - three.js r128 loads lazily from pinned CDN URLs with SRI, only on this page (no bundle impact elsewhere);
 *   - rockets fire only on a real in_prod transition seen by THIS page (the first poll only records state);
 *   - the ops panel's shipped tab reads the state route's server-computed counts (unknown = "—").
 * Loaded by page.tsx with a dynamic import, after the admin check.
 *   - approval alerts (gold Needs you, tab title, toast, Release Bay glow) come only from a fresh Release Bay batch (needs-alert.js).
 */
import * as NA from './needs-alert.js';
import * as LB from './live-banner.js';
import * as LL from './label-layout.js';
import { versionCheck } from './new-version.js';
import * as AM from './ambient.js';
import { STATION_CHIPS, stationDisplayName } from '../../../lib/orbital/stations';
const THREE_SCRIPTS = [
  ['https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js', 'sha384-CI3ELBVUz9XQO+97x6nwMDPosPR5XvsxW2ua7N1Xeygeh1IxtgqtCkGfQY9WWdHu'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/CopyShader.js', 'sha384-nhO9toQuMo5osCuA0l+YFpSqscZWxDu251Bnho2gD3kSPv1neEwHg0LyEmrA+mPj'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/LuminosityHighPassShader.js', 'sha384-mY+ii969jnDCI2HjRHftH2NZVkIO5ZGUkcnGCg3oVJ3kVstWQXwerYWBg+nbUG4R'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/EffectComposer.js', 'sha384-GkidzTYmQg24v13sa3xhBBbvOLbVLO1QxfyKLdOWweQqNqS/iWwUst2T1fER2Xrg'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/RenderPass.js', 'sha384-2EpLreWSFuZsk4hcSplXLhlHd/wzvDNF907bTGIXSXM0SlhJNzy4YK0DhBFvkFEs'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/ShaderPass.js', 'sha384-I3lsvPeDJYFrEAzn/TA0yhc/SCYKwpyfyq8lKzHYKohu43H9f7xc/Q9ZWgSVUDl3'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/UnrealBloomPass.js', 'sha384-aVQ2QnWkoxhOefDB0YZB64OPVzujvccydpcC7UqMDJUK0ChwA382zOHmrWHGDRRa'],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/environments/RoomEnvironment.js', 'sha384-UpJYDNQ/8wDmBlzh4lZ9VMbunag9yRAOGFiBWYVaf6/FCnrwc9qlto25EZVLhpph'],
];
function loadScript([src, integrity]) {
  return new Promise((resolve) => {
    if (document.querySelector('script[data-orbital="' + src + '"]')) return resolve(true);
    const s = document.createElement('script'); s.src = src; s.integrity = integrity; s.crossOrigin = 'anonymous'; s.async = false; s.dataset.orbital = src;
    s.onload = () => resolve(true); s.onerror = () => resolve(false); document.head.appendChild(s);
  });
}
const FONTS = 'https://fonts.googleapis.com/css2?family=Exo+2:wght@500;600;700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap';
export const ORBITAL_CSS = "/* Layout: orbital command center. Mission view = 3D deck (WebGL) with anchored holo labels, right rail (Your Desk,\n   live log, PR queue), bottom strip (mission + command console). Workspace view = distraction-free list + reading pane.\n   Single dark theme by design: a night-side station. */\n:root{\n  color-scheme:dark;\n  --void:#03050c; --deck:#080d1e; --hull:#111933; --hull2:#18234a; --glass:rgba(18,30,66,.72);\n  --line:rgba(140,170,255,.22); --ink:#e9eeff; --muted:#97a3cc;\n  --blue:#4fb4ff; --violet:#9d6bff; --amber:#ffb547; --green:#4be3a0; --red:#ff5d6c; --grey:#7c86a6;\n  --f-display:\"Exo 2\",system-ui,sans-serif; --f-body:\"Inter\",system-ui,-apple-system,\"Segoe UI\",sans-serif; --f-mono:\"JetBrains Mono\",ui-monospace,Menlo,monospace;\n}\n#orbital-root{background:var(--void);color:var(--ink);font-family:var(--f-body);font-size:14px;line-height:1.45;min-height:100vh}\nbutton{font:inherit;color:inherit}\n.app{grid-template-columns:minmax(0,1fr) auto !important;max-width:2400px;height:100vh;box-sizing:border-box;overflow:hidden;grid-template-rows:auto minmax(0,1fr) auto;margin:0 auto;padding-block:10px 10px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));display:grid;gap:12px;grid-template-columns:minmax(0,1fr) 400px;grid-template-areas:\"top top\" \"stage rail\" \"bottom rail\"}\n.app.ws{grid-template-columns:minmax(0,1fr);grid-template-areas:\"top\" \"ws\"}\n.app.ws .stagewrap,.app.ws .rail,.app.ws .bottom{display:none}\n.app:not(.ws) .workspace{display:none}\n@media (max-width:1150px){.app{height:auto;overflow:visible;grid-template-rows:auto;grid-template-columns:minmax(0,1fr);grid-template-areas:\"top\" \"stage\" \"bottom\" \"rail\"}.stage{height:62vh}}\n.app:fullscreen{max-width:none;background:var(--void)}\n.top{grid-area:top;display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px}\n.brand{display:flex;align-items:center;gap:10px}\n.brand h1{font-family:var(--f-display);font-weight:700;font-size:24px;margin:0;letter-spacing:.02em;background:linear-gradient(90deg,#fff,#b9a6ff);-webkit-background-clip:text;background-clip:text;color:transparent}\n.brand small{display:block;font-size:11.5px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase}\n.orb{width:32px;height:32px;border-radius:50%;border:2px solid var(--violet);box-shadow:0 0 14px var(--violet),inset 0 0 10px var(--blue);position:relative;flex:none}\n.orb::after{content:\"\";position:absolute;inset:-6px -11px;border-radius:50%;border:2px solid rgba(79,180,255,.6);transform:rotate(-24deg)}\n.pills{margin-left:auto;display:flex;flex-wrap:wrap;gap:6px;align-items:center}\n.pill{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--line);background:var(--glass);border-radius:999px;padding:4px 11px;font-size:12.5px;white-space:nowrap}\n.pill b{font-family:var(--f-mono);font-weight:500}\n.pill.hint b.bump{display:inline-block;transform:scale(1.25);transition:transform .35s}\n.dot{width:8px;height:8px;border-radius:50%;background:var(--grey)}\n.dot.live{background:var(--green);box-shadow:0 0 8px var(--green)}\n.dot.warn{background:var(--amber)}\n.btn{font-size:13px;background:var(--hull);border:1px solid var(--line);border-radius:8px;padding:5px 11px;cursor:pointer;color:var(--ink)}\n.btn:hover{border-color:var(--blue)}\n.btn.pri{background:linear-gradient(180deg,#2a4fb8,#1d3a8c);border-color:#4f7cff}\n.btn.am{background:linear-gradient(180deg,#8a5a10,#5c3a06);border-color:var(--amber);color:#fff2d9}\n.btn.ghost{background:transparent}\n.btn[disabled]{opacity:.45;cursor:not-allowed}\n.btn:focus-visible,.hit:focus-visible,.lab3d:focus-visible,.navi:focus-visible{outline:2px solid var(--blue);outline-offset:2px}\n/* stage */\n.stagewrap{grid-area:stage;position:relative;border-radius:16px;overflow:hidden;border:1px solid var(--line);background:var(--deck);box-shadow:0 0 0 1px rgba(157,107,255,.15),0 30px 80px rgba(0,0,0,.6);min-height:0}\n.stage{position:relative;width:100%;height:100%;min-height:360px}\n#gl{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab}\n.labels{position:absolute;inset:0;pointer-events:none}\n.lab3d{position:absolute;transform:translate(-50%,-50%);pointer-events:auto;cursor:pointer;background:linear-gradient(180deg,rgba(14,22,50,.5),rgba(6,10,26,.6));border:1px solid rgba(140,190,255,.22);border-radius:9px;padding:4px 9px 5px;min-width:130px;max-width:200px;text-align:left;backdrop-filter:blur(6px);box-shadow:none;display:grid;gap:1px}\n.lab3d.side-l{transform:translate(-100%,-50%)}\n.lab3d.side-r{transform:translate(0,-50%)}\n.lab3d::after{content:\"\";position:absolute;top:50%;width:26px;height:1px;background:linear-gradient(90deg,rgba(120,180,255,.0),rgba(120,180,255,.8))}\n.lab3d.side-l::after{right:-26px}\n.lab3d.side-r::after{left:-26px;transform:scaleX(-1)}\n.lab3d.dock::after{display:none}\n.lab3d .who{font-size:10px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase}\n.lab3d .nm{font-family:var(--f-display);font-weight:600;font-size:13px;line-height:1.15}\n.lab3d .job{font-size:11px;color:#c5cdf0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\n.lab3d .st{justify-self:start;margin-top:3px}\n.lab3d.dock{min-width:0;padding:4px 10px;text-align:center;transform:translate(-50%,40%)}\n.lab3d.gate{border-color:rgba(255,181,71,.7);background:linear-gradient(180deg,rgba(80,48,6,.9),rgba(30,18,2,.9))}\n.lab3d.gate .nm{color:var(--amber)}\n.status{font-size:10.5px;font-weight:600;border-radius:999px;padding:1px 8px;border:1px solid currentColor;background:rgba(6,9,22,.8);display:inline-flex;align-items:center;gap:5px;white-space:nowrap}\n.status::before{content:\"\";width:6px;height:6px;border-radius:50%;background:currentColor}\n.st-working{color:var(--green)}.st-waiting{color:var(--amber)}.st-blocked{color:var(--red)}.st-idle{color:var(--grey)}.st-unknown{color:#a3abc6}\n.warnline{font-size:11px;color:#ffd3d7;background:rgba(120,20,30,.85);border:1px solid var(--red);border-radius:6px;padding:2px 6px;margin-top:3px}\n.toast{position:absolute;left:50%;top:5%;transform:translateX(-50%);background:rgba(10,40,30,.94);border:1px solid var(--green);color:#d6ffec;border-radius:12px;padding:10px 18px;font-size:14px;font-weight:600;box-shadow:0 0 30px rgba(75,227,160,.45);opacity:0;transition:opacity .4s;pointer-events:none;text-align:center;max-width:70%}\n.toast.on{opacity:1}\n.offline{position:absolute;left:2%;right:2%;bottom:3%;background:rgba(40,10,15,.92);border:1px solid var(--red);border-radius:10px;padding:8px 12px;font-size:13px;color:#ffd3d7}\n.stagebar{position:absolute;left:12px;top:12px;display:flex;gap:6px;flex-wrap:wrap;z-index:3}\n.legend{position:absolute;left:12px;top:12px;display:flex;gap:12px;font-size:11px;color:var(--muted);flex-wrap:wrap;z-index:3}\n.legend i{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:5px}\n.fallback{position:absolute;inset:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;padding:56px 16px 16px;align-content:start;overflow:auto;background:radial-gradient(ellipse at 50% 120%,#173b8a 0,#081030 45%,#03050c 80%)}\n.fbcard{background:var(--glass);border:1px solid var(--line);border-radius:12px;padding:12px;text-align:left;cursor:pointer;display:grid;gap:4px}\n/* drawer */\n.drawer{position:absolute;top:10px;right:10px;bottom:10px;width:min(40%,480px);background:linear-gradient(180deg,rgba(20,30,64,.97),rgba(9,14,32,.98));border:1px solid rgba(157,107,255,.45);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.6),0 0 30px rgba(157,107,255,.25);padding:16px;overflow:auto;z-index:5}\n.drawer .close{position:sticky;top:0;float:right;z-index:2}\n/* panel content (drawer + workspace pane) */\n.pnl{display:grid;align-content:start;gap:10px;font-size:13.5px;min-width:0}\n.pnl h3{font-family:var(--f-display);font-size:20px;margin:0}\n.pnl .k{font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}\n.pnl .sec{display:grid;gap:5px;border-top:1px solid var(--line);padding-top:9px;min-width:0}\n.pnl ul{margin:0;padding-left:18px;display:grid;gap:4px}\n.pnl a{color:var(--blue)}\n.note{font-size:12.5px;color:var(--muted)}\n.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}\n.copy code,code.pre{font-family:var(--f-mono);font-size:12px;background:var(--hull);border:1px solid var(--line);border-radius:6px;padding:3px 7px;user-select:all;white-space:pre-wrap;word-break:break-word}\npre.pre{font-family:var(--f-mono);font-size:12px;background:#0b1128;border:1px solid var(--line);border-radius:8px;padding:10px;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto;margin:0;user-select:all}\ntextarea,select,input[type=text]{font:inherit;font-size:13px;color:var(--ink);background:#0b1128;border:1px solid var(--line);border-radius:8px;padding:8px;width:100%;box-sizing:border-box}\ntextarea{min-height:84px;resize:vertical}\n.convo{display:grid;gap:8px;max-height:340px;overflow:auto;padding-right:4px}\n.msg{border:1px solid var(--line);border-radius:10px;padding:7px 10px;background:rgba(6,9,22,.5);font-size:13px;white-space:pre-wrap;word-break:break-word}\n.msg.me{border-color:rgba(79,140,255,.5);background:rgba(25,45,100,.45)}\n.msg .meta{font-size:10.5px;color:var(--muted);font-family:var(--f-mono);margin-bottom:3px}\n.result{font-size:12.5px;border-radius:8px;padding:6px 9px;border:1px solid var(--line)}\n.result.ok{border-color:rgba(75,227,160,.6);color:#c9ffe6}.result.bad{border-color:rgba(255,93,108,.6);color:#ffd3d7}.result.info{color:var(--muted)}\n.tag{font-size:11px;font-weight:600;border-radius:999px;padding:2px 8px;white-space:nowrap;border:1px solid currentColor}\n.ph-eric{color:var(--amber)}.ph-review{color:var(--violet)}.ph-checks,.ph-building{color:var(--blue)}.ph-release,.ph-live{color:var(--green)}.ph-queue{color:var(--grey)}.ph-changes{color:var(--red)}\n/* rail */\n.rail{grid-area:rail;display:flex;flex-direction:column;gap:10px;min-width:0;min-height:0;overflow:hidden}\n.rail .desk{flex:1 1 50%;min-height:0;overflow:auto}\n.rail .logp{flex:0 1 24%;min-height:0;display:flex;flex-direction:column}\n.rail .qp{flex:0 1 26%;min-height:0;display:flex;flex-direction:column}\n.rail .logp .log,.rail .qp .queue{max-height:none;flex:1;min-height:0}\n.panel{background:linear-gradient(180deg,rgba(20,30,64,.78),rgba(10,15,34,.88));backdrop-filter:blur(8px);border:1px solid var(--line);border-radius:14px;padding:10px 13px;min-width:0}\n.panel h2{font-family:var(--f-display);font-size:15.5px;font-weight:600;margin:0 0 8px;display:flex;align-items:center;justify-content:space-between;gap:8px}\n.panel h2 .n{font-family:var(--f-mono);font-size:12px;border:1px solid var(--line);border-radius:999px;padding:1px 8px;color:var(--muted)}\n.desk{border-color:rgba(255,181,71,.55);box-shadow:0 0 24px rgba(255,181,71,.12)}\n.card{border:1px solid var(--line);border-radius:10px;padding:9px 10px;background:rgba(6,9,22,.45);display:grid;gap:6px;margin-bottom:8px;min-width:0}\n.card.amber{border-color:rgba(255,181,71,.55)}\n.card strong{font-size:13px}\n.log{list-style:none;margin:0;padding:0;display:grid;align-content:start;gap:6px;max-height:300px;overflow:auto}\n.log li{display:grid;grid-template-columns:10px minmax(0,1fr) auto;gap:8px;align-items:start;font-size:12.5px}\n.log .ty{width:9px;height:9px;border-radius:50%;margin-top:4px;background:var(--blue)}\n.log .ty.deploy{background:var(--green)}.log .ty.approval{background:var(--amber)}.log .ty.blocked{background:var(--red)}.log .ty.review{background:var(--violet)}\n.log time,.mono{font-family:var(--f-mono);font-size:11px;color:var(--muted)}\n.queue{display:grid;align-content:start;gap:4px;max-height:340px;overflow:auto}\n.q{display:grid;grid-template-columns:58px minmax(0,1fr) auto;gap:8px;align-items:center;font-size:12.5px;padding:6px 8px;border-radius:8px;background:rgba(6,9,22,.45);border:1px solid transparent;cursor:pointer;text-align:left}\n.q:hover{border-color:var(--line)}\na.q{color:inherit;text-decoration:none}\n.q .pr{font-family:var(--f-mono);color:#c9d3ff}\n.q .t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.q .t small{display:block;color:var(--muted);font-size:11px}\n/* bottom */\n.bottom{grid-area:bottom;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:10px;height:150px}\n.bottom .panel{overflow:auto;padding:9px 12px}\n.bottom .panel h2{margin-bottom:4px;font-size:14px}\n.bottom .row{flex-wrap:nowrap}\n@media (max-width:900px){.bottom{grid-template-columns:minmax(0,1fr)}}\n.steps{display:flex;margin-top:8px;overflow-x:auto;padding-bottom:4px}\n.step{flex:1;min-width:70px;display:grid;justify-items:center;gap:5px;font-size:11.5px;color:var(--muted);position:relative;text-align:center}\n.step::before{content:\"\";position:absolute;top:9px;left:-50%;right:50%;height:2px;background:var(--line)}\n.step:first-child::before{display:none}\n.step i{width:18px;height:18px;border-radius:50%;border:2px solid var(--grey);background:var(--deck);position:relative;z-index:1}\n.step.done{color:var(--ink)}.step.done i{border-color:var(--green);background:var(--green)}.step.done::before{background:var(--green)}\n.step.now{color:var(--amber);font-weight:600}.step.now i{border-color:var(--amber);box-shadow:0 0 10px var(--amber)}\n/* workspace */\n.workspace{grid-area:ws;display:grid;grid-template-columns:280px minmax(0,1fr);gap:12px;min-height:calc(100vh - 90px)}\n@media (max-width:800px){.workspace{grid-template-columns:minmax(0,1fr)}}\n.wsnav{background:var(--glass);border:1px solid var(--line);border-radius:14px;padding:10px;display:grid;align-content:start;gap:3px;overflow:auto;max-height:calc(100vh - 90px)}\n.wsnav h4{margin:10px 6px 4px;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}\n.navi{display:flex;justify-content:space-between;gap:8px;align-items:center;text-align:left;background:transparent;border:1px solid transparent;border-radius:8px;padding:6px 8px;cursor:pointer;font-size:13px}\n.navi:hover{border-color:var(--line)}\n.navi.on{background:rgba(79,140,255,.16);border-color:rgba(79,140,255,.45)}\n.wspane{background:linear-gradient(180deg,rgba(16,24,52,.92),rgba(8,12,28,.95));border:1px solid var(--line);border-radius:14px;padding:20px 24px;overflow:auto;max-height:calc(100vh - 90px);min-width:0}\n.wspane .pnl{max-width:900px;font-size:14.5px}\n.reduced *,.reduced *::before,.reduced *::after{animation:none!important;transition:none!important}\n@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}\n\n/* slim rail (default) */\n.rail.slim{width:84px}\n.rail:not(.slim){width:380px}\n.rail.slim>.panel{display:none}\n.rail:not(.slim) .railicons{flex-direction:row;flex-wrap:wrap}\n.railicons{display:flex;flex-direction:column;gap:8px}\n.ricon{display:grid;justify-items:center;gap:2px;background:var(--glass);border:1px solid var(--line);border-radius:12px;padding:9px 4px;cursor:pointer;min-width:76px}\n.ricon b{font-family:var(--f-mono);font-size:18px;font-weight:500}\n.ricon span{font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}\n.ricon.am{border-color:rgba(255,181,71,.6)}.ricon.am b{color:var(--amber)}\n.ricon.ghost{background:transparent}\n.ricon:hover{border-color:var(--blue)}\n/* HUD strip */\n.bottom.hud{height:64px;grid-template-columns:minmax(0,1fr) auto;align-items:center;background:linear-gradient(180deg,rgba(18,28,62,.7),rgba(8,12,30,.85));border:1px solid var(--line);border-radius:14px;padding:6px 14px;backdrop-filter:blur(8px)}\n.hudm{display:flex;align-items:center;gap:14px;min-width:0}\n.hudm .ttl{font-family:var(--f-display);font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:34ch;cursor:pointer;background:none;border:0;text-align:left;padding:0}\n.hudm .steps{margin:0;padding:0;flex:1;min-width:280px}\n.hudm .step{font-size:10px;min-width:54px}\n.hudf{display:flex;gap:8px;align-items:center}\n.hchip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:4px 10px;background:rgba(6,9,22,.5);cursor:pointer;font-size:12px}\n.hchip i{width:8px;height:8px;border-radius:50%}\n/* station tags: name + status dot by default; details on hover, focus, tap (drawer) or cinematic focus */\n.lab3d{transform:translate(-50%,0) !important;min-width:0 !important;max-width:230px;display:flex;align-items:center;gap:6px;padding:3px 9px 3px 7px;border-radius:999px;background:rgba(5,9,24,.62);border:1px solid rgba(140,190,255,.2);text-align:left}\n.lab3d::after{display:none !important}\n.lab3d .who{order:1;font:600 11.5px/1.2 var(--f-display);letter-spacing:.02em;text-transform:none;color:var(--ink);white-space:nowrap}\n.lab3d .status{order:0;font-size:0;padding:0;border:0;background:none;gap:0;margin:0}\n.lab3d .status::before{width:7px;height:7px;box-shadow:0 0 6px currentColor}\n.lab3d.ship .nm,.lab3d .job,.lab3d .warnline{display:none}\n.lab3d.dock:not(.ship) .nm{font-size:11.5px;font-weight:600;white-space:nowrap;order:1}\n.lab3d.gate .job{display:block;font-size:10.5px;order:2;color:#ffd9a0}\n.lab3d.ship.open,.lab3d.ship:hover,.lab3d.ship:focus-visible{display:grid;justify-items:start;gap:2px;border-radius:10px;padding:6px 10px;z-index:6;background:rgba(8,14,36,.94);border-color:rgba(140,190,255,.5)}\n.lab3d.ship.open .who,.lab3d.ship:hover .who,.lab3d.ship:focus-visible .who{order:0}\n.lab3d.ship.open .nm,.lab3d.ship:hover .nm,.lab3d.ship:focus-visible .nm{display:block;font-size:11px;color:var(--muted);order:1}\n.lab3d.ship.open .job,.lab3d.ship:hover .job,.lab3d.ship:focus-visible .job{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;font-size:11px;color:#c5cdf0;max-width:210px;order:2}\n.lab3d.ship.open .warnline,.lab3d.ship:hover .warnline{display:block;order:3}\n.lab3d.ship.open .status,.lab3d.ship:hover .status,.lab3d.ship:focus-visible .status{order:4;font-size:10px;padding:1px 7px;border:1px solid currentColor;background:rgba(6,9,22,.8);gap:5px;margin-top:2px}\n.lab3d.blocked{border-color:rgba(255,93,108,.7)}\n.pbtn{cursor:pointer;color:inherit;font:inherit;font-size:12.5px}\n.pbtn:hover{border-color:var(--blue)}\n.pill .sub{color:var(--amber);font-size:11.5px}\n.pill.hint{background:transparent;border-color:rgba(75,227,160,.35);color:var(--muted);font-size:11.5px}\n.pill.hint b{color:var(--green)}\n.opsgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-bottom:6px}\n.opsgrid div{display:grid;gap:1px;background:rgba(6,9,22,.45);border:1px solid var(--line);border-radius:8px;padding:6px 7px}\n.opsgrid b{font-family:var(--f-mono);font-size:17px;font-weight:500;color:var(--green);font-variant-numeric:tabular-nums}\n.opsgrid span{font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}\n.rail .opsp{flex:0 0 auto}\n.cine-cap{position:absolute;right:12px;top:12px;z-index:3;display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--ink);background:rgba(8,14,36,.78);border:1px solid rgba(157,107,255,.5);border-radius:999px;padding:4px 11px;backdrop-filter:blur(6px);max-width:min(60%,420px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.cine-cap[hidden]{display:none}\n.lab3d.mini .nm{font-size:11.5px}.lab3d.mini .job{-webkit-line-clamp:1 !important;max-width:150px}.lab3d.mini{min-width:0 !important}\n.labels.compact .lab3d.ship .who,.labels.compact .lab3d .job{display:none !important}.labels.compact .lab3d.ship{padding:4px}.labels.compact .lab3d.dock:not(.ship) .nm{font-size:10px}.labels.compact .lab3d{padding:2px 7px}\n.cine-cap i{width:7px;height:7px;border-radius:50%;background:var(--violet);box-shadow:0 0 8px var(--violet);flex:none}\n.lab3d.ship{flex-wrap:wrap;row-gap:1px;max-width:300px}\n.lab3d.ship .job{display:block;flex-basis:100%;order:2;font-size:10.5px;line-height:1.25;color:#b9c3e6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:280px}\n/* Eric: the approval plaque blocked the gate; sit it lower, on the floor below the gate */\n.lab3d.gate{transform:translate(-50%,190%) !important}\n/* approvals waiting (a fresh Release Bay batch only): gold Needs you pill + gold Release Bay tag. The pulse is off under Reduce motion (the .reduced and prefers-reduced-motion rules), leaving steady gold. */\n.pill.alert{border-color:var(--amber) !important;background:rgba(255,181,71,.18);color:#ffe2a8;animation:orbNeedsPulse 2.4s ease-in-out infinite;box-shadow:0 0 12px rgba(255,181,71,.55)}\n.pill.alert b{color:var(--amber)}\n@keyframes orbNeedsPulse{0%,100%{box-shadow:0 0 5px rgba(255,181,71,.3)}50%{box-shadow:0 0 18px rgba(255,181,71,.85)}}\n.lab3d.dock.waiting{border-color:var(--amber);background:rgba(60,38,4,.88);box-shadow:0 0 12px rgba(255,181,71,.55);animation:orbNeedsPulse 4.8s ease-in-out infinite}\n.lab3d.dock.waiting .nm{color:#ffd58a}\n/* live banner: green = live, amber = merged and going live; one at a time, ~8 s, click opens the PR */\n.livebn{position:absolute;left:50%;top:5%;transform:translateX(-50%);display:grid;gap:2px;max-width:min(72%,560px);padding:9px 16px;border-radius:12px;background:rgba(10,40,30,.95);border:1px solid var(--green);color:#d6ffec;text-decoration:none;box-shadow:0 0 26px rgba(75,227,160,.4);opacity:0;pointer-events:none;transition:opacity .35s;z-index:4}\n.livebn.on{opacity:1;pointer-events:auto;cursor:pointer}\n.livebn b{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.livebn small{font-size:11.5px;color:#9fe9c6}\n.livebn.merged{background:rgba(60,38,4,.95);border-color:var(--amber);color:#ffe9c2;box-shadow:0 0 22px rgba(255,181,71,.35)}\n.livebn.merged small{color:#ffd58a}\n/* legibility: no work line without real work; cards capped at 280px with an ellipsis; the plaque's offset is applied by the layout, not a transform */\n.lab3d.ship{max-width:280px}\n.lab3d.ship .job{max-width:260px}\n.lab3d.ship.nowork .job{display:none !important}\n.lab3d.gate{transform:translate(-50%,0) !important}\n/* new version of Orbital since this tab opened: a reload offer, never an automatic reload */\n#newVer{border-color:var(--blue);background:rgba(79,180,255,.16);color:#d8ecff}\n#newVer[hidden]{display:none}\n/* labels in the outer margins with leader lines to their vehicles (nothing covers a vehicle) */\n.labels svg.leaders{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}\n.labels svg.leaders line{stroke:rgba(140,190,255,.42);stroke-width:1}\n.labels svg.leaders circle{fill:rgba(140,190,255,.75)}\n.lab3d.ship .job{max-width:none}\n/* in the bands (narrow stage) there is room for the station name */\n.labels.compact .lab3d.ship .who{display:inline !important;font-size:10.5px}\n/* Claude Local is stopped at a permission prompt on Eric's Mac */\n.lab3d.needs-eric{border-color:var(--amber) !important;background:rgba(60,38,4,.9) !important;box-shadow:0 0 12px rgba(255,181,71,.55)}\n.lab3d.needs-eric .job{color:#ffd58a !important}\n/* a panel a cinematic close-up has swung a ship under: faded so the ship stays visible */\n.lab3d.over-vehicle{opacity:.35}\n/* size every panel by its content (an absolute box near the stage edge otherwise shrinks to the room left of it and wraps taller than its slot); the slot caps it with max-width */\n.labels .lab3d{width:max-content}\n/* Eric: text as a light HUD, the spacecraft are the hero: smaller, lower-contrast panels and fainter leader lines */\n.labels .lab3d{background:rgba(5,9,24,.38) !important;border-color:rgba(140,190,255,.13) !important;box-shadow:none !important;padding:3px 9px 4px !important;border-radius:9px !important;justify-content:flex-start}\n.labels .lab3d .who{font-size:11px !important;color:#d5dcf5}\n.labels .lab3d.ship .job{font-size:10px !important;color:#8f9bc2 !important}\n.labels svg.leaders line{stroke:rgba(140,190,255,.26)}\n.labels svg.leaders circle{fill:rgba(140,190,255,.6)}\n/* the bottom checkpoints: Review Dock blue, Approval gold, Release Bay teal, each tied to a colored circle on the ring */\n.labels .lab3d.dock[data-key=review]{border-color:rgba(79,180,255,.55) !important;justify-content:center}\n.labels .lab3d.dock[data-key=gate]{border-color:rgba(255,181,71,.6) !important;justify-content:center}\n.labels .lab3d.dock[data-key=bay]{border-color:rgba(63,208,192,.6) !important;justify-content:center}\n.labels svg.leaders .k-review{stroke:rgba(79,180,255,.5);fill:#4fb4ff}\n.labels svg.leaders .k-gate{stroke:rgba(255,181,71,.55);fill:#ffb547}\n.labels svg.leaders .k-bay{stroke:rgba(63,208,192,.55);fill:#3fd0c0}";
export const ORBITAL_MARKUP = "<div class=\"app\" id=\"app\">\n  <div class=\"top\">\n    <div class=\"brand\"><div class=\"orb\" aria-hidden=\"true\"></div><div><h1>Mindy Orbital</h1><small>Mission Control \u00b7 Build \u00b7 Review \u00b7 Approve \u00b7 Deploy</small></div></div>\n    <div class=\"pills\">\n      <span class=\"pill\"><span class=\"dot\" id=\"feedDot\"></span><span id=\"feedTxt\">Connecting</span></span>\n      <button class=\"pill pbtn\" id=\"needsPill\" type=\"button\" data-open=\"gate\" style=\"border-color:rgba(255,181,71,.6)\" title=\"Decisions waiting on you\">Needs you <b id=\"cEric\">\u2013</b><span id=\"cBatch\" class=\"sub\"></span></button>\n      <a class=\"btn\" id=\"rbLink\" target=\"_blank\" rel=\"noopener\" hidden></a>\n      <button class=\"btn ghost\" id=\"alertsBtn\" type=\"button\" hidden aria-pressed=\"false\" title=\"A browser notification when the waiting count rises. Asks once, only when you click.\">Enable alerts</button>\n      <button class=\"pill pbtn\" id=\"newVer\" type=\"button\" hidden title=\"Orbital was updated since this tab opened. Reload to get it.\">New version of Orbital \u00b7 Reload</button>\n      <button class=\"pill pbtn\" id=\"blockPill\" type=\"button\" data-open=\"blockers\" title=\"Blocked agents and work\"><span class=\"dot\" id=\"blockDot\"></span>Blockers <b id=\"cBlock\">\u2013</b></button>\n      <span class=\"pill hint\" id=\"shipHint\" title=\"PRs merged into main today (ET)\"><b id=\"shToday\">\u2014</b> shipped today</span>\n      <span class=\"pill\" id=\"ghPill\" title=\"GitHub state, written to the feed by Max (Grok Bot)\"><span class=\"dot\" id=\"ghDot\"></span><span id=\"ghTxt\">GitHub: waiting for feed</span></span>\n      <span class=\"pill pbtn\" id=\"prodPill\" role=\"button\" tabindex=\"0\" data-ops=\"1\" title=\"Production build Max (Grok Bot) last read. Opens Operations.\"><span class=\"dot\" id=\"prodDot\"></span><span id=\"prodTxt\">Production: unknown</span></span>\n      <button class=\"btn\" id=\"viewBtn\" type=\"button\" aria-pressed=\"false\">Workspace mode</button>\n      <button class=\"btn\" id=\"fsBtn\" type=\"button\">Full screen</button>\n      <button class=\"btn ghost\" id=\"motionBtn\" type=\"button\" aria-pressed=\"false\">Reduce motion</button>\n      <button class=\"btn ghost\" id=\"fxBtn\" type=\"button\" aria-pressed=\"false\">Effects: full</button>\n      <button class=\"btn ghost\" id=\"cineBtn\" type=\"button\" aria-pressed=\"false\" title=\"Slowly circles the station and frames an agent when something happens\">Cinematic: off</button>\n    </div>\n  </div>\n\n  <div class=\"stagewrap\" id=\"stagewrap\">\n    <div class=\"stage\" id=\"stage\">\n      <canvas id=\"gl\" aria-label=\"Mindy Orbital 3D station. Every station is also a button in the labels.\" role=\"img\"></canvas>\n      <div class=\"labels\" id=\"labels\"></div>\n      <div class=\"stagebar\">\n      </div>\n      <div class=\"legend\"><span><i style=\"background:var(--green)\"></i>Working</span><span><i style=\"background:var(--amber)\"></i>Waiting</span><span><i style=\"background:var(--grey)\"></i>Standby</span><span><i style=\"background:var(--red)\"></i>Blocked</span><span><i style=\"background:#55607f\"></i>Unknown</span></div>\n      <div class=\"cine-cap\" id=\"cineCap\" hidden><i></i><span id=\"cineTxt\">Cinematic camera</span></div>\n      <div class=\"toast\" id=\"toast\" role=\"status\" aria-live=\"polite\"></div>\n      <a class=\"livebn\" id=\"liveBanner\" target=\"_blank\" rel=\"noopener\" role=\"status\" aria-live=\"polite\"><b></b><small></small></a>\n      <div class=\"offline\" id=\"offline\" hidden></div>\n      <aside class=\"drawer\" id=\"drawer\" hidden aria-live=\"polite\"></aside>\n    </div>\n  </div>\n\n  <section class=\"bottom hud\" id=\"hud\">\n    <div class=\"hudm\" id=\"missionPanel\"></div>\n    <div class=\"hudf\" id=\"consolePanel\"></div>\n  </section>\n\n  <aside class=\"rail slim\" id=\"rail\">\n    <div class=\"railicons\">\n      <button class=\"ricon am\" type=\"button\" data-open=\"gate\" title=\"Your desk\"><b id=\"riDesk\">0</b><span>Desk</span></button>\n      <button class=\"ricon\" type=\"button\" data-open=\"queue\" title=\"PRs and work\"><b id=\"riQ\">0</b><span>Work</span></button>\n      <button class=\"ricon\" type=\"button\" data-open=\"log\" title=\"Live event log\"><b id=\"riLog\">0</b><span>Log</span></button>\n      <button class=\"ricon\" type=\"button\" data-open=\"local\" title=\"Claude Local hand-offs\"><b id=\"riLocal\">0</b><span>Local</span></button>\n      <button class=\"ricon\" type=\"button\" data-open=\"history\" title=\"History\"><b>\u2261</b><span>History</span></button>\n      <button class=\"ricon\" type=\"button\" id=\"opsBtn\" data-ops=\"1\" title=\"Operations: shipping stats, GitHub and production\"><b id=\"riOps\">\u2014</b><span>Ops</span></button>\n      <button class=\"ricon ghost\" type=\"button\" id=\"railToggle\" title=\"Expand the rail\" aria-expanded=\"false\"><b>\u27e8</b><span>Expand</span></button>\n    </div>\n    <div class=\"panel opsp\" id=\"opsPanel\"><h2>Operations <span class=\"n\" id=\"opsFresh\">\u2014</span></h2>\n      <div class=\"opsgrid\" id=\"ops-shipped\"><div><b id=\"ops-today\">\u2014</b><span>shipped today</span></div><div><b id=\"ops-7d\">\u2014</b><span>this week</span></div><div><b id=\"ops-30d\">\u2014</b><span>30 days</span></div><div><b id=\"ops-reverts\">\u2014</b><span>reverts (30d)</span></div></div>\n      <div class=\"note\" id=\"opsHealth\">GitHub and production: waiting for the feed.</div></div>\n    <div class=\"panel desk\" id=\"deskPanel\"><h2>Your desk <span class=\"n\" id=\"deskN\">0</span></h2><div id=\"desk\"></div></div>\n    <div class=\"panel logp\"><h2>Live event log <span class=\"n\" id=\"logN\">0</span></h2><ol class=\"log\" id=\"log\"></ol></div>\n    <div class=\"panel qp\"><h2>PRs and work <span class=\"n\" id=\"qN\">0</span></h2><div class=\"queue\" id=\"queue\"></div></div>\n  </aside>\n\n  <section class=\"workspace\" id=\"workspace\">\n    <nav class=\"wsnav\" id=\"wsnav\" aria-label=\"Workspace\"></nav>\n    <div class=\"wspane\" id=\"wspane\"></div>\n  </section>\n</div>";

/** Mount into `root` (an empty element). `fetchState()` resolves the API state, or throws {status}. Returns stop(). */
export async function mountOrbital(root, fetchState, actions) {
  const ownerApprove = actions && typeof actions.approve === 'function' ? actions.approve : null;
  const style = document.createElement('style'); style.textContent = ORBITAL_CSS; document.head.appendChild(style);
  if (!document.querySelector('link[data-orbital-fonts]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = FONTS; l.dataset.orbitalFonts = '1'; document.head.appendChild(l); }
  root.innerHTML = ORBITAL_MARKUP;
  if (!window.THREE) { for (const s of THREE_SCRIPTS) await loadScript(s); }
  let stopped = false; const timers = [];
  const _setInterval = (f, ms) => { const id = setInterval(() => { if (!stopped) f(); }, ms); timers.push(id); return id; };
  /* ============================== constants ============================== */
  const CORE = ['agent1', 'agent2', 'agent3', 'design', 'local'];
  const STATIONS = CORE.concat(['watcher', 'reviewerA', 'reviewerB']);
  const ALL_AGENTS = ['agent1', 'agent2', 'agent3', 'design', 'local', 'watcher', 'reviewerA', 'reviewerB', 'agent4'];
  const PHASES = [{id: 'queue', name: 'Queue'}, {id: 'building', name: 'Build'}, {id: 'checks', name: 'Checks'}, {id: 'review', name: 'Review'}, {id: 'eric', name: 'Eric approval'}, {id: 'release', name: 'Release'}, {id: 'live', name: 'Live'}];
  const PHASE_LABEL = Object.fromEntries(PHASES.map(p => [p.id, p.name])); PHASE_LABEL.changes = 'Changes requested';
  const STALE_MS = 6 * 3600e3;
  const STAT_TXT = {working: 'Working', waiting: 'Waiting', blocked: 'Blocked', idle: 'Standby', offline: 'Offline', unknown: 'Status unknown'};
  const STATE_COLOR = {working: 0x4be3a0, waiting: 0xffb547, blocked: 0xff5d6c, idle: 0x7c86a6, offline: 0x55607f, unknown: 0x55607f};
  const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const fmtTime = (iso) => { const t = Date.parse(iso || ''); if (!isFinite(t)) return '—'; return new Date(t).toISOString().slice(11, 16) + 'Z'; };
  const fmtDay = (iso) => { const t = Date.parse(iso || ''); return isFinite(t) ? new Date(t).toISOString().slice(0, 10) : ''; };
  const nowIso = () => new Date().toISOString();
  const relAgo = (iso) => { const t = Date.parse(iso || ''); if (!isFinite(t)) return 'time unknown'; const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
  let reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  try { if (localStorage.getItem('orbital-reduced') === '1') reduced = true; } catch (e) {}

  /* ============================== state ============================== */
  let agents = {}, items = [], events = [], localTasks = [], localResults = {}, historyToday = [], historyDocDay = '';
  let firstItems = true, prevPhase = new Map(), feedOk = false, selected = null;
  let dbRef = null, userCap = null, comments = null;
  let gh = null, batch = null, ghFirst = true, ghLiveSeen = new Set();
  let codex = null; // three Codex lanes, fed to the existing review dock (motion stays on agent state)
  let loadedBuild = null; // the build this tab started with (new-version.js)
  const PAGE_START = Date.now(), liveSeen = LB.newSeen(); // live-banner.js: once per PR, merged after this page opened
  const GH_FRESH_MS = 15 * 60e3;
  let RELEASE_CHAT = null; // from /api/admin/orbital/state (ORBITAL_RELEASE_CHAT_URL)
  let NEEDS_REPORTED = false; // from the state route: true only once Release Bay's writer reports to Orbital
  const NOT_REPORTED = 'Not reported to Orbital yet';
  let MAC = 'none'; // needs-alert.js macApproval ('pending' | 'stale' | 'none')
  let WAITING = null, waitPrev = null, waitPrimed = false; const BASE_TITLE = document.title; // approvals waiting: a fresh Release Bay batch with items, else null (never 0)
  const STAGE_LABEL = {draft: 'Draft', review: 'In review', awaiting: 'Awaiting your OK', changes: 'Changes requested', approved: 'Approved', merging: 'Merging', live: 'Live'};
  const STAGE_CLS = {draft: 'ph-queue', review: 'ph-review', awaiting: 'ph-eric', changes: 'ph-changes', approved: 'ph-eric', merging: 'ph-release', live: 'ph-live'};
  const prNum = (v) => { const m = String(v ?? '').match(/(\d{3,6})/); return m ? Number(m[1]) : null; };
  const ghFresh = () => !!(gh && gh.ok !== false && isFinite(Date.parse(gh.checked_at || '')) && Date.now() - Date.parse(gh.checked_at) < GH_FRESH_MS);
  const inBatch = (n) => !!(batch && Array.isArray(batch.items) && batch.items.some(b => prNum(b.pr) === n));
  // stage: GitHub facts (merged, in production, draft) come from feed/github; approvals and change requests come from items/batch
  function prStage(n) {
    const it = items.find(i => prNum(i.pr) === n); const ph = it ? phaseOf(it) : null;
    const m = gh && Array.isArray(gh.merged) ? gh.merged.find(x => x.number === n) : null;
    if (m) return m.in_prod === true ? 'live' : 'merging';
    if (ph === 'live') return 'live'; if (ph === 'release') return 'merging';
    if ((it && it.approved === true) || (batch && batch.approved === true && inBatch(n))) return 'approved';
    if (ph === 'changes') return 'changes'; if (ph === 'eric') return 'awaiting';
    const o = gh && Array.isArray(gh.open) ? gh.open.find(x => x.number === n) : null;
    return o && o.draft ? 'draft' : 'review';
  }
  let currentPanel = null;   // {kind, id} shown in drawer or workspace pane

  /* ============================== data helpers ============================== */
  const stationOf = (it) => {
    if (ALL_AGENTS.includes(it.station)) return it.station;
    const a = String(it.agent || '').toLowerCase();
    if (a.startsWith('agent 1')) return 'agent1'; if (a.startsWith('agent 2')) return 'agent2'; if (a.startsWith('agent 3')) return 'agent3';
    if (a.startsWith('agent 4')) return 'agent4'; if (a.includes('watcher')) return 'watcher'; if (a.includes('reviewer a')) return 'reviewerA'; if (a.includes('reviewer b')) return 'reviewerB'; if (a.startsWith('design')) return 'design'; if (a.includes('local')) return 'local';
    return null;
  };
  const phaseOf = (it) => (PHASE_LABEL[it.phase] ? it.phase : 'queue');
  function agentState(a) {
    if (!a) return {st: 'unknown', why: 'No report from this agent on the feed.'};
    const t = Date.parse(a.updated || '');
    if (!isFinite(t)) return {st: 'unknown', why: 'The feed has no time for this agent’s last report.'};
    if (Date.now() - t > STALE_MS) return {st: 'unknown', why: 'Last report ' + fmtTime(a.updated) + ' (' + fmtDay(a.updated) + '). Too old to state a current status.'};
    if (a.state === 'waiting' && /^ERIC:/.test(String(a.job || '').trim()) && Date.now() - t > NA.MAC_STALE_MS) return {st: 'unknown', why: 'The approval request from ' + fmtTime(a.updated) + ' is over an hour old, so it is not shown as current.'};
    if (a.state === 'offline') return {st: 'offline', why: ''}; // only when the status row says so; ambient.js rests this state
    return {st: ['working', 'waiting', 'blocked', 'idle'].includes(a.state) ? a.state : 'unknown', why: ''};
  }
  const agentName = (id) => stationDisplayName(id);
  const prLink = (pr) => { const m = String(pr || '').match(/^#(\d{3,6})$/); if (!m) return null; const a = el('a', null, pr + ' on GitHub'); a.href = 'https://github.com/ecoffie/market-assassin/pull/' + m[1]; a.target = '_blank'; a.rel = 'noopener'; return a; };
  const stageText = (it) => {
    if (phaseOf(it) === 'live') return it.verified === 'customer' ? 'Merged · deployed · production check passed · customer outcome verified' : 'Merged · deployed · production check passed · customer outcome not yet verified';
    if (phaseOf(it) === 'release') return 'Approved · merging and deploying';
    return 'Not merged';
  };
  const inferType = (t) => /live|deploy|merged/i.test(t || '') ? 'deploy' : /eric|approv/i.test(t || '') ? 'approval' : /block|fail/i.test(t || '') ? 'blocked' : /review/i.test(t || '') ? 'review' : 'info';

  /* ============================== 3D scene ============================== */
  const G = {ok: false};
  // v6: ships 35% larger, so stations sit further out; camera pulled back (see resizeGL)
  // v10: four sectors on a ring (angles: 0° = +x, 90° = toward the viewer). Development at the back, Quality Control
  // front-left, Operations front-right, Release front-centre. Spare berths sit outboard of each sector for future docks.
  const POS = {hub: [0, 0, 0], agent1: [-20.35, 0, -12.72], agent2: [-8.21, 0, -22.55], agent3: [8.21, 0, -22.55], design: [20.35, 0, -12.72], reviewerA: [-18.39, 0, 15.43], reviewerB: [-23.77, 0, 3.34], review: [-11.88, 0, 5.29], watcher: [23.77, 0, 3.34], local: [18.39, 0, 15.43], gate: [-3.5, 0, 15], bay: [6.5, 0, 19]};
  const SECTORS = [
    {id: 'dev', name: 'DEVELOPMENT', color: 0x45c4ff, a0: 198, a1: 342, r0: 15, r1: 36.5, spares: [[231, 32], [309, 32]]},
    {id: 'qc', name: 'QUALITY CONTROL', color: 0xb08cff, a0: 124, a1: 190, r0: 8.5, r1: 34, spares: [[156, 29.5]]},
    {id: 'ops', name: 'OPERATIONS', color: 0xb6f04a, a0: -8, a1: 56, r0: 15, r1: 34, spares: [[24, 29.5]]},
    {id: 'rel', name: 'RELEASE', color: 0x4be3a0, a0: 60, a1: 120, r0: 8.5, r1: 29, spares: []},
  ];
  const SHIP_SCALE = 2.68, SHIP_Y = 3.1;
  const SIDE = {agent1: 'l', agent2: 'l', agent3: 'l', design: 'r', local: 'r', watcher: 'r', reviewerA: 'l', reviewerB: 'r'};
  // label placement: outer craft get their plate below the dock so it never covers a wing
  const LSIDE = {agent1: 'c', agent2: 'c', agent3: 'c', design: 'c', local: 'c', watcher: 'c', reviewerA: 'c', reviewerB: 'c'};
  // support craft (watcher, reviewers) are smaller so the five builders stay the heroes
  const SMALL = {watcher: .72, reviewerA: .72, reviewerB: .72};
  const ACCENT = {agent1: 0x45c4ff, agent2: 0x8f7dff, agent3: 0x2fe6b2, design: 0xff6fd2, local: 0xffb347, watcher: 0xb6f04a, reviewerA: 0x8fe9ff, reviewerB: 0xff8a5c};
  let lowFx = false;
  try { lowFx = localStorage.getItem('orbital-lowfx') === '1'; } catch (e) {}
  let MAX_ANISO = 8;
  function canvasTex(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.anisotropy = MAX_ANISO; return t; }
  function glowSprite(color, size, opacity = 1) {
    const tex = canvasTex(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.22, 'rgba(255,255,255,.55)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); });
    const m = new THREE.SpriteMaterial({map: tex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity});
    const s = new THREE.Sprite(m); s.scale.set(size, size, 1); return s;
  }
  // deterministic noise for procedural textures
  let _sd = 7; const rnd = () => (_sd = (_sd * 16807) % 2147483647) / 2147483647;
  function hullMaps() {
    // panel lines + rivets (bump), soft grime (roughness variation), subtle tone (color)
    const S = 1024; // was 512 and magnified on the larger craft: read as grain
    const color = canvasTex(S, S, (g) => {
      g.fillStyle = '#c9d0de'; g.fillRect(0, 0, S, S);
      for (let i = 0; i < 70; i++) { g.fillStyle = `rgba(${150 + rnd() * 60 | 0},${158 + rnd() * 60 | 0},${175 + rnd() * 50 | 0},.22)`; const x = rnd() * S, y = rnd() * S; g.fillRect(x, y, 80 + rnd() * 220, 60 + rnd() * 160); }
      g.strokeStyle = 'rgba(40,48,70,.45)'; g.lineWidth = 2.5;
      for (let y = 0; y < S; y += 128) { g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); }
      for (let i = 0; i < 26; i++) { const x = rnd() * S, y = (rnd() * 8 | 0) * 128; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 128); g.stroke(); }
    });
    const bump = canvasTex(S, S, (g) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
      g.filter = 'blur(1.2px)'; g.strokeStyle = '#4a4a4a'; g.lineWidth = 4;
      for (let y = 0; y < S; y += 128) { g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); }
      _sd = 7; for (let i = 0; i < 26; i++) { const x = rnd() * S, y = (rnd() * 8 | 0) * 128; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 128); g.stroke(); }
    });
    const rough = canvasTex(S, S, (g) => {
      g.fillStyle = '#5a5a5a'; g.fillRect(0, 0, S, S);
      g.filter = 'blur(6px)'; for (let i = 0; i < 160; i++) { const v = 75 + rnd() * 50 | 0; g.fillStyle = `rgba(${v},${v},${v},.18)`; g.beginPath(); g.arc(rnd() * S, rnd() * S, 20 + rnd() * 60, 0, 7); g.fill(); }
    });
    for (const t of [color, bump, rough]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2); }
    return {color, bump, rough};
  }
  function initGL() {
    if (!window.THREE) return false;
    const canvas = document.getElementById('gl');
    let renderer;
    try { renderer = new THREE.WebGLRenderer({canvas, antialias: true, powerPreference: 'high-performance'}); } catch (e) { return false; }
    if (!renderer.getContext()) return false;
    MAX_ANISO = Math.min(16, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 8);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowFx ? 1 : 2));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .74;
    renderer.physicallyCorrectLights = false;
    const scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(0x060a18, 0.0105);
    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 2400);
    camera.position.set(0, 24, 46); camera.lookAt(0, 0, -1.5);
    Object.assign(G, {renderer, scene, camera, ok: true, clickables: [], ships: {}, docks: {}, lanes: [], pkgs: new THREE.Group(), flights: [], fx: [], t0: performance.now(), dirty: true});
    scene.add(G.pkgs);
    // environment: dark, low-contrast equirect so metal reflects the window band and the deck lights, not white
    try {
      const envTex = canvasTex(1024, 512, (g, w, hh) => {
        const gr = g.createLinearGradient(0, 0, 0, hh); gr.addColorStop(0, '#03050f'); gr.addColorStop(.36, '#0d1b40'); gr.addColorStop(.5, '#22417f'); gr.addColorStop(.58, '#101a38'); gr.addColorStop(1, '#04060e'); g.fillStyle = gr; g.fillRect(0, 0, w, hh);
        for (let i = 0; i < 16; i++) { g.fillStyle = 'rgba(6,8,20,.9)'; g.fillRect(i * w / 16, hh * .3, 12, hh * .32); }
        const v = g.createRadialGradient(w * .5, hh * .78, 10, w * .5, hh * .78, w * .25); v.addColorStop(0, 'rgba(120,90,220,.45)'); v.addColorStop(1, 'rgba(120,90,220,0)'); g.fillStyle = v; g.fillRect(0, 0, w, hh);
        g.fillStyle = 'rgba(150,170,230,.25)'; for (const x of [.15, .4, .65, .9]) g.fillRect(w * x, hh * .1, w * .06, 3);
      });
      envTex.mapping = THREE.EquirectangularReflectionMapping;
      const pm = new THREE.PMREMGenerator(renderer);
      // studio-style room light (three's RoomEnvironment) gives metal real highlights; the night-side equirect is the fallback
      scene.environment = THREE.RoomEnvironment ? pm.fromScene(new THREE.RoomEnvironment(), 0.04).texture : pm.fromEquirectangular(envTex).texture;
      pm.dispose();
    } catch (e) {}
    if (THREE.EffectComposer && THREE.UnrealBloomPass && THREE.RenderPass) {
      try {
        // a multisampled target keeps antialiasing with bloom on (a plain composer target drops MSAA: jagged, grainy edges)
        const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
        const rt = (renderer.capabilities.isWebGL2 && THREE.WebGLMultisampleRenderTarget) ? new THREE.WebGLMultisampleRenderTarget(sz.x, sz.y, {format: THREE.RGBAFormat, encoding: THREE.sRGBEncoding}) : undefined;
        if (rt) rt.samples = 4;
        const composer = new THREE.EffectComposer(renderer, rt); composer.addPass(new THREE.RenderPass(scene, camera));
        // tuned: only genuinely bright emitters bloom (threshold high, strength low) → no white wash
        const bloom = new THREE.UnrealBloomPass(new THREE.Vector2(1024, 576), .38, .5, .9); composer.addPass(bloom);
        G.composer = composer; G.bloom = bloom;
      } catch (e) { G.composer = null; }
    }

    // --- lights: controlled key / fill / rim (no hot point lights near the deck)
    scene.add(new THREE.AmbientLight(0x1c2647, 0.34));
    const fill = new THREE.HemisphereLight(0x6f8cd0, 0x05070f, 0.26); scene.add(fill);
    const earthLight = new THREE.DirectionalLight(0x9cc2ff, 0.55); earthLight.position.set(-30, 26, -60); scene.add(earthLight); // rim from the window
    const key = new THREE.DirectionalLight(0xf2f4ff, 0.5); key.position.set(22, 34, 30); scene.add(key);
    const kick = new THREE.DirectionalLight(0xb49bff, 0.32); kick.position.set(-18, 10, 40); scene.add(kick);
    const hubLight = new THREE.PointLight(0x8b6bff, .55, 18, 2); hubLight.position.set(0, 2.6, 0); scene.add(hubLight);

    // --- stars (dimmer, varied)
    const sg = new THREE.BufferGeometry(); const sp = []; _sd = 11;
    for (let i = 0; i < 2200; i++) { const th = rnd() * Math.PI * 2, ph = rnd() * Math.PI * 0.45, r = 1000; sp.push(r * Math.sin(ph) * Math.cos(th), 60 + r * Math.cos(ph) * 0.55, -Math.abs(r * Math.sin(ph) * Math.sin(th)) - 220); }
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    scene.add(new THREE.Points(sg, new THREE.PointsMaterial({color: 0xcfdcff, size: 1.3, sizeAttenuation: false, transparent: true, opacity: .7})));

    // --- Earth (procedural) + atmosphere rim
    const earthMat = new THREE.ShaderMaterial({
      uniforms: {uTime: {value: 0}, uSun: {value: new THREE.Vector3(-0.5, 0.55, 0.65).normalize()}},
      vertexShader: 'varying vec3 vN; varying vec3 vP; void main(){ vN=normalize(normalMatrix*normal); vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
      fragmentShader: [
        'uniform float uTime; uniform vec3 uSun; varying vec3 vN; varying vec3 vP;',
        'float h(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}',
        'float n(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z);}',
        'float fbm(vec3 p){float v=0.,a=.5;for(int i=0;i<6;i++){v+=a*n(p);p*=2.03;a*=.5;}return v;}',
        'void main(){ vec3 p=normalize(vP); float land=smoothstep(.52,.56,fbm(p*3.2)); float cl=smoothstep(.56,.82,fbm(p*6.0+vec3(uTime*.004,0.,0.)));',
        ' vec3 ocean=mix(vec3(.01,.04,.13),vec3(.02,.12,.33),fbm(p*9.)); vec3 ground=mix(vec3(.07,.13,.06),vec3(.26,.23,.15),fbm(p*11.));',
        ' vec3 col=mix(ocean,ground,land); col=mix(col,vec3(.82,.86,.92),cl*.8);',
        ' float d=dot(normalize(vN),uSun); float day=smoothstep(-.15,.35,d); vec3 night=vec3(1.,.72,.38)*land*(1.-cl)*step(.62,n(p*80.))*.55;',
        ' vec3 c=col*(.04+.9*day)+night*(1.-day); float rim=pow(1.-max(dot(normalize(vN),vec3(0,0,1)),0.),3.); c+=vec3(.2,.45,1.)*rim*.55*day;',
        ' gl_FragColor=vec4(c,1.); }'].join('\n')
    });
    const earth = new THREE.Mesh(new THREE.SphereGeometry(260, 96, 96), earthMat);
    earth.position.set(40, -272, -440); scene.add(earth); G.earth = earth; G.earthMat = earthMat;
    const atm = new THREE.Mesh(new THREE.SphereGeometry(273, 96, 96), new THREE.ShaderMaterial({
      transparent: true, blending: THREE.AdditiveBlending, side: THREE.BackSide, depthWrite: false,
      vertexShader: 'varying vec3 vN; void main(){vN=normalize(normalMatrix*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: 'varying vec3 vN; void main(){ float i=pow(.72-dot(vN,vec3(0,0,1.)),3.); gl_FragColor=vec4(.32,.62,1.,1.)*i*1.15; }'
    }));
    atm.position.copy(earth.position); scene.add(atm);

    // --- floor: brushed metal plates, seams, wear; faint grid; reflective but rough enough to avoid glare
    const FS = 2048;
    const floorColor = canvasTex(FS, FS, (g) => {
      g.fillStyle = '#121828'; g.fillRect(0, 0, FS, FS);
      const P = 128; _sd = 23;
      for (let y = 0; y < FS; y += P) for (let x = 0; x < FS; x += P) { const v = 16 + rnd() * 9 | 0; g.fillStyle = `rgb(${v},${v + 4},${v + 14})`; g.fillRect(x + 2, y + 2, P - 4, P - 4);
        g.globalAlpha = .06; g.fillStyle = '#9fb0d8'; for (let k = 0; k < 18; k++) g.fillRect(x + 3, y + 3 + rnd() * (P - 6), P - 6, 1); g.globalAlpha = 1; }
      g.fillStyle = 'rgba(0,0,0,.35)'; for (let i = 0; i < 900; i++) { g.beginPath(); g.arc(rnd() * FS, rnd() * FS, rnd() * 6, 0, 7); g.fill(); }
    });
    const floorRough = canvasTex(FS / 2, FS / 2, (g, w, hh) => { g.fillStyle = '#6a6a6a'; g.fillRect(0, 0, w, hh); _sd = 31; for (let i = 0; i < 700; i++) { const v = 50 + rnd() * 120 | 0; g.fillStyle = `rgba(${v},${v},${v},.3)`; g.beginPath(); g.arc(rnd() * w, rnd() * hh, 3 + rnd() * 30, 0, 7); g.fill(); } });
    const floorBump = canvasTex(FS / 2, FS / 2, (g, w, hh) => { g.fillStyle = '#909090'; g.fillRect(0, 0, w, hh); g.strokeStyle = '#303030'; g.lineWidth = 3; for (let i = 0; i <= w; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, hh); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(w, i); g.stroke(); } });
    const floorGlow = canvasTex(FS / 2, FS / 2, (g, w, hh) => { g.fillStyle = '#000'; g.fillRect(0, 0, w, hh); g.strokeStyle = 'rgba(110,140,255,.22)'; g.lineWidth = 1; for (let i = 0; i <= w; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, hh); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(w, i); g.stroke(); } g.strokeStyle = 'rgba(150,110,255,.28)'; g.lineWidth = 2; for (const r of [90, 190, 300, 420]) { g.beginPath(); g.arc(w / 2, hh / 2, r, 0, 7); g.stroke(); } });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(38, 128), new THREE.MeshStandardMaterial({map: floorColor, roughnessMap: floorRough, bumpMap: floorBump, bumpScale: .015, color: 0x8c95ad, metalness: .45, roughness: .86, envMapIntensity: .04, emissive: 0xffffff, emissiveMap: floorGlow, emissiveIntensity: .16}));
    floor.rotation.x = -Math.PI / 2; scene.add(floor);
    const edge = new THREE.Mesh(new THREE.TorusGeometry(38, .22, 10, 200), new THREE.MeshStandardMaterial({color: 0x2a3566, metalness: .9, roughness: .3, emissive: 0x4a3fb0, emissiveIntensity: .45})); edge.rotation.x = Math.PI / 2; edge.position.y = .06; scene.add(edge);
    // window frame: struts (metal, no glaring strips; thin dim accent)
    const strutMat = new THREE.MeshStandardMaterial({color: 0x1a2142, metalness: .9, roughness: .32});
    const stripMat = new THREE.MeshStandardMaterial({color: 0x120b2a, emissive: 0x7a5ad8, emissiveIntensity: .55});
    for (let i = -7; i <= 7; i++) {
      const a = i * 0.2 - Math.PI / 2, R = 40;
      const s = new THREE.Mesh(new THREE.BoxGeometry(1.1, 34, 1.4), strutMat); s.position.set(Math.cos(a) * R, 15, Math.sin(a) * R); s.lookAt(0, 15, 0); scene.add(s);
      const l = new THREE.Mesh(new THREE.BoxGeometry(.1, 28, .1), stripMat); l.position.copy(s.position).multiplyScalar(.982); l.position.y = 15; scene.add(l);
    }
    const arcMat = new THREE.MeshStandardMaterial({color: 0x161d3c, metalness: .85, roughness: .38});
    for (const [y, r, t] of [[31, 40, .9], [2.6, 39.4, .7], [14, 40.2, .25]]) { const arc = new THREE.Mesh(new THREE.TorusGeometry(r, t, 12, 140, Math.PI * 1.4), arcMat); arc.rotation.x = Math.PI / 2; arc.rotation.z = -Math.PI * .2 - Math.PI; arc.position.y = y; scene.add(arc); }
    // sectors: tinted floor arcs with a painted name, and open berths outboard for future docks
    for (const sc of SECTORS) {
      const a0 = sc.a0 * Math.PI / 180, a1 = sc.a1 * Math.PI / 180;
      const band = new THREE.Mesh(new THREE.RingGeometry(sc.r0, sc.r1, 96, 1, -a1, a1 - a0), new THREE.MeshBasicMaterial({color: sc.color, transparent: true, opacity: .045, depthWrite: false, side: THREE.DoubleSide}));
      band.rotation.x = -Math.PI / 2; band.position.y = .025; scene.add(band);
      for (const [ang, w] of [[a0, 1], [a1, 1]]) { const edgeL = new THREE.Mesh(new THREE.PlaneGeometry(sc.r1 - sc.r0, .07), new THREE.MeshBasicMaterial({color: sc.color, transparent: true, opacity: .35, depthWrite: false})); edgeL.rotation.x = -Math.PI / 2; edgeL.rotation.z = -ang; const rm = (sc.r0 + sc.r1) / 2; edgeL.position.set(Math.cos(ang) * rm, .03, Math.sin(ang) * rm); scene.add(edgeL); }
      const arcL = new THREE.Mesh(new THREE.RingGeometry(sc.r1 - .12, sc.r1, 96, 1, -a1, a1 - a0), new THREE.MeshBasicMaterial({color: sc.color, transparent: true, opacity: .4, depthWrite: false, side: THREE.DoubleSide})); arcL.rotation.x = -Math.PI / 2; arcL.position.y = .03; scene.add(arcL);
      const hex = '#' + new THREE.Color(sc.color).getHexString();
      const txt = canvasTex(1024, 128, (g, w, hh) => { g.clearRect(0, 0, w, hh); g.font = '600 64px "Exo 2", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = hex; g.globalAlpha = .55; g.fillText(sc.name.split('').join(String.fromCharCode(8202)), w / 2, hh / 2); });
      const am = (a0 + a1) / 2, tr = Math.min(36.6, sc.r1 + 1.1);
      const lab = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.5), new THREE.MeshBasicMaterial({map: txt, transparent: true, depthWrite: false})); lab.rotation.x = -Math.PI / 2; lab.position.set(Math.cos(am) * tr, .04, Math.sin(am) * tr); scene.add(lab);
      for (const [deg, R] of sc.spares) {
        const an = deg * Math.PI / 180; const sp = new THREE.Group(); sp.position.set(Math.cos(an) * R, 0, Math.sin(an) * R);
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.9, .25, 8), new THREE.MeshStandardMaterial({color: 0x161d38, metalness: .8, roughness: .45, envMapIntensity: .2})); pad.rotation.y = Math.PI / 8; pad.position.y = .13; sp.add(pad);
        const rimS = new THREE.Mesh(new THREE.TorusGeometry(2.3, .04, 6, 64), new THREE.MeshBasicMaterial({color: sc.color, transparent: true, opacity: .3})); rimS.rotation.x = Math.PI / 2; rimS.position.y = .27; sp.add(rimS);
        const ot = canvasTex(256, 64, (g, w, hh) => { g.clearRect(0, 0, w, hh); g.font = '600 26px "JetBrains Mono", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = hex; g.globalAlpha = .5; g.fillText('OPEN BERTH', w / 2, hh / 2); });
        const otm = new THREE.Mesh(new THREE.PlaneGeometry(3.6, .9), new THREE.MeshBasicMaterial({map: ot, transparent: true, depthWrite: false})); otm.rotation.x = -Math.PI / 2; otm.position.y = .28; sp.add(otm);
        scene.add(sp);
      }
    }

    // --- atmosphere: light shafts from the window + drifting dust motes
    const shaftMat = new THREE.MeshBasicMaterial({color: 0x6f9cff, transparent: true, opacity: .022, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide});
    const shafts = new THREE.Group();
    for (const [x, rz] of [[-9, .25], [3, .1], [14, -.1]]) { const sh = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 4.2, 34, 24, 1, true), shaftMat); sh.position.set(x, 17, -26); sh.rotation.set(-.55, 0, rz); shafts.add(sh); }
    scene.add(shafts); G.fx.push(shafts);
    const dg = new THREE.BufferGeometry(); const dp = []; _sd = 41; for (let i = 0; i < 420; i++) dp.push((rnd() - .5) * 70, rnd() * 18, (rnd() - .5) * 60);
    dg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3));
    const dustTex = canvasTex(32, 32, (g) => { const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 32, 32); });
    const dust = new THREE.Points(dg, new THREE.PointsMaterial({map: dustTex, color: 0x9fb6ff, size: .14, transparent: true, opacity: .45, depthWrite: false, blending: THREE.AdditiveBlending}));
    scene.add(dust); G.dust = dust; G.fx.push(dust);

    // --- central hub: physical command station with concentric rings
    const hub = new THREE.Group(); hub.position.set(...POS.hub);
    const HM = hullMaps();
    const hubMetal = new THREE.MeshStandardMaterial({color: 0x2a3466, metalness: .9, roughness: .32, bumpMap: HM.bump, bumpScale: .006});
    hub.add(new THREE.Mesh(new THREE.CylinderGeometry(3.4, 4.2, .8, 72), hubMetal));
    const tier = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.1, .5, 72), hubMetal); tier.position.y = .6; hub.add(tier);
    const mTex = canvasTex(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 10, 128, 128, 128); r.addColorStop(0, '#2d1870'); r.addColorStop(1, '#090618'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); g.font = '700 150px "Exo 2", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.shadowColor = '#9b7bff'; g.shadowBlur = 24; g.fillStyle = '#d9ccff'; g.fillText('M', 128, 138); });
    const top = new THREE.Mesh(new THREE.CircleGeometry(2.45, 72), new THREE.MeshBasicMaterial({map: mTex})); top.rotation.x = -Math.PI / 2; top.position.y = .86; hub.add(top);
    const ringA = new THREE.MeshStandardMaterial({color: 0x150c33, emissive: 0x8b6bff, emissiveIntensity: 1.1});
    const ringB = new THREE.MeshStandardMaterial({color: 0x08142c, emissive: 0x4fb4ff, emissiveIntensity: 1.0});
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(3.7, .08, 8, 120), ringA); r1.rotation.x = Math.PI / 2; r1.position.y = .45; hub.add(r1);
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(2.8, .05, 8, 120), ringB); r2.rotation.x = Math.PI / 2; r2.position.y = 1.7; hub.add(r2);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(.4, 1.4, 5, 32, 1, true), new THREE.MeshBasicMaterial({color: 0x8b6bff, transparent: true, opacity: .07, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false})); beam.position.y = 3.4; hub.add(beam); G.fx.push(beam);
    for (const [rr, m] of [[5.0, ringB], [6.2, ringA], [7.5, ringB]]) { const cr = new THREE.Mesh(new THREE.TorusGeometry(rr, .06, 8, 180), m); cr.rotation.x = Math.PI / 2; cr.position.y = .04; hub.add(cr); }
    hub.userData.target = {kind: 'fleet'}; scene.add(hub); G.hub = {group: hub, r1, r2};
    G.clickables.push(hub);

    // --- transport lanes: recessed metal beds with an inset light channel and moving pulses
    const laneTex = canvasTex(256, 16, (g) => { g.clearRect(0, 0, 256, 16); for (let i = 0; i < 4; i++) { const x = i * 64; const gr = g.createLinearGradient(x, 0, x + 40, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,255,1)'); g.fillStyle = gr; g.fillRect(x, 4, 40, 8); } });
    laneTex.wrapS = THREE.RepeatWrapping;
    const v3 = (p, y = .2) => new THREE.Vector3(p[0], y, p[2]);
    const bedMat = new THREE.MeshStandardMaterial({color: 0x0d1430, metalness: .9, roughness: .35});
    function lane(a, b, color, bend = 0) {
      const mid = new THREE.Vector3((a[0] + b[0]) / 2 + bend * (b[2] - a[2]), .2, (a[2] + b[2]) / 2 - bend * (b[0] - a[0]));
      const curve = new THREE.CatmullRomCurve3([v3(a), mid, v3(b)]);
      const bed = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(curve.getPoints(48).map(q => new THREE.Vector3(q.x, .05, q.z))), 64, .62, 8, false), bedMat); bed.scale.y = .22;
      const channel = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, .1, 8, false), new THREE.MeshStandardMaterial({color: 0x050812, emissive: color, emissiveIntensity: .55}));
      const t = laneTex.clone(); t.needsUpdate = true; t.repeat.set(Math.max(2, curve.getLength() / 3.2), 1);
      const flow = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, .2, 8, false), new THREE.MeshBasicMaterial({map: t, color, transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false}));
      scene.add(bed, channel, flow); G.lanes.push({tex: t}); return curve;
    }
    G.curves = {};
    for (const s of CORE) G.curves[s] = lane(POS[s], POS.hub, 0x4fb4ff, s === 'agent3' ? 0 : (POS[s][0] < 0 ? -.12 : .12));
    G.curves.hubReview = lane(POS.hub, POS.review, 0x9d6bff, .1);
    G.curves.reviewGate = lane(POS.review, POS.gate, 0xffb547, 0);
    G.curves.gateBay = lane(POS.gate, POS.bay, 0x4be3a0, 0);

    // --- spacecraft: shared PBR metal with panel lines; a distinct silhouette per agent
    const hullMat = () => new THREE.MeshStandardMaterial({color: 0xdfe5f1, map: HM.color, bumpMap: HM.bump, bumpScale: .004, metalness: .62, roughness: .3, envMapIntensity: .38});
    const darkMat = new THREE.MeshStandardMaterial({color: 0x2c3454, metalness: .78, roughness: .4, envMapIntensity: .32});
    const glassMat = new THREE.MeshStandardMaterial({color: 0x0d2a66, metalness: .3, roughness: .06, emissive: 0x1d4fbf, emissiveIntensity: .35, envMapIntensity: 1.2});
    const plumeTex = canvasTex(64, 128, (g) => { const gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.3, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 128); });
    function engine(g, ship, x, y, z, r, accent) {
      const nz = new THREE.Mesh(new THREE.CylinderGeometry(r * .85, r, r * 2.2, 24, 1, true), darkMat); nz.rotation.x = Math.PI / 2; nz.position.set(x, y, z); g.add(nz);
      const ringM = new THREE.Mesh(new THREE.TorusGeometry(r, r * .12, 8, 24), darkMat); ringM.position.set(x, y, z + r * 1.1); g.add(ringM);
      const coreM = new THREE.MeshBasicMaterial({color: accent}); ship.engMats.push(coreM);
      const core = new THREE.Mesh(new THREE.CircleGeometry(r * .78, 24), coreM); core.position.set(x, y, z + r * 1.05); g.add(core);
      const pm = new THREE.MeshBasicMaterial({map: plumeTex, color: accent, transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide});
      const plume = new THREE.Mesh(new THREE.ConeGeometry(r * .8, r * 5, 20, 1, true), pm); plume.rotation.x = -Math.PI / 2; plume.position.set(x, y, z + r * 3.6); plume.visible = false; g.add(plume); ship.plumes.push(plume);
      const gl = glowSprite(accent, r * 6, .9); gl.position.set(x, y, z + r * 1.6); g.add(gl); ship.engines.push(gl);
    }
    function navLights(g, ship, pts) { for (const [x, y, z, c] of pts) { const s = glowSprite(c, .55, .95); s.position.set(x, y, z); g.add(s); ship.navs.push(s); } }
    function trim(g, ship, geo, pos) { const m = new THREE.MeshBasicMaterial({color: 0x55607f}); ship.trims.push(m); const t = new THREE.Mesh(geo, m); t.position.set(...pos); g.add(t); return t; }
    function glowStrip(g, ship, geo, pos, A, rot) { const m = new THREE.MeshBasicMaterial({color: A, transparent: true, opacity: .95}); const t = new THREE.Mesh(geo, m); t.position.set(...pos); if (rot) t.rotation.set(...rot); g.add(t); (ship.accents = ship.accents || []).push(m); return t; }
    function wing(shape, depth = .08) { return new THREE.ExtrudeGeometry(shape, {depth, bevelEnabled: true, bevelSize: .03, bevelThickness: .03, bevelSegments: 2}); }
    function reviewerCraft(ship, g, hull, A, hand) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.15, .14, 12, 64), hull); g.add(ring);
      const core = new THREE.Mesh(new THREE.SphereGeometry(.5, 28, 16), darkMat); core.scale.set(1, .85, 1.3); g.add(core);
      glowStrip(g, ship, new THREE.TorusGeometry(1.15, .035, 6, 64), [0, 0, .16], A);
      const eye = glowSprite(A, .9, .95); eye.position.set(0, 0, -.72); g.add(eye);
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(.2, .26, .3, 20), glassMat); lens.rotation.x = Math.PI / 2; lens.position.z = -.62; g.add(lens);
      for (const k of [1, -1]) { const pod = new THREE.Mesh(new THREE.CylinderGeometry(.18, .18, 1.0, 16), hull); pod.rotation.x = Math.PI / 2; pod.position.set(k * 1.35, 0, .1); g.add(pod); }
      const fin = new THREE.Mesh(new THREE.BoxGeometry(.05, .8, .6), hull); fin.position.set(hand * .2, .85, .5); fin.rotation.z = hand * .3; g.add(fin);
      engine(g, ship, -.3, 0, .75, .14, A); engine(g, ship, .3, 0, .75, .14, A);
      navLights(g, ship, [[1.55, 0, .1, 0xff4455], [-1.55, 0, .1, 0x44ff88]]);
    }
    const DESIGNS = {
      // Agent 1 · Ask Mindy — sleek scout, long needle nose, swept wings
      agent1(ship, g, hull, A) {
        const prof = [[0, -3.7], [.1, -3.3], [.3, -1.9], [.48, -.3], [.5, .9], [.4, 1.7], [.26, 2.1], [0, 2.2]].map(([x, y]) => new THREE.Vector2(x, y));
        const b = new THREE.Mesh(new THREE.LatheGeometry(prof, 48), hull); b.rotation.x = Math.PI / 2; b.scale.set(1, 1, .7); g.add(b);
        const s = new THREE.Shape(); s.moveTo(0, .9); s.lineTo(2.7, -1.6); s.lineTo(2.85, -2.1); s.lineTo(.3, -1.0); s.lineTo(0, -1.0);
        const wg = wing(s); for (const k of [1, -1]) { const w = new THREE.Mesh(wg, hull); w.rotation.x = -Math.PI / 2; w.scale.x = k; w.position.set(k * .35, -.05, .5); g.add(w); }
        for (const k of [1, -1]) { const f = new THREE.Mesh(new THREE.BoxGeometry(.05, .75, .9), hull); f.position.set(k * .45, .42, 1.55); f.rotation.set(-.4, 0, k * .35); g.add(f); }
        const c = new THREE.Mesh(new THREE.SphereGeometry(.3, 24, 16), glassMat); c.scale.set(.85, .55, 2.1); c.position.set(0, .28, -1.1); g.add(c);
        trim(g, ship, new THREE.BoxGeometry(.05, .02, 3.6), [0, .36, .0]);
        for (const k of [1, -1]) glowStrip(g, ship, new THREE.BoxGeometry(.05, .05, 3.4), [k * 1.55, .06, -.05], A, [0, k * -0.79, 0]);
        engine(g, ship, 0, 0, 2.1, .26, A); engine(g, ship, -.5, -.05, 1.9, .14, A); engine(g, ship, .5, -.05, 1.9, .14, A);
        navLights(g, ship, [[2.9, 0, 2.0, 0xff4455], [-2.9, 0, 2.0, 0x44ff88], [0, .55, 1.9, 0xffffff]]);
      },
      // Agent 2 · App — wide twin-hull builder joined by a bridge deck
      agent2(ship, g, hull, A) {
        for (const k of [1, -1]) {
          const prof = [[0, -2.2], [.3, -2.0], [.5, -1.0], [.55, .8], [.45, 1.8], [0, 2.0]].map(([x, y]) => new THREE.Vector2(x, y));
          const p = new THREE.Mesh(new THREE.LatheGeometry(prof, 36), hull); p.rotation.x = Math.PI / 2; p.scale.set(1.1, 1.1, .8); p.position.x = k * 1.6; g.add(p);
          engine(g, ship, k * 1.6 + .22, 0, 1.95, .18, A); engine(g, ship, k * 1.6 - .22, 0, 1.95, .18, A);
          glowStrip(g, ship, new THREE.BoxGeometry(.06, .06, 3.4), [k * 1.6, .55, 0], A);
        }
        const deck = new THREE.Mesh(new THREE.BoxGeometry(2.8, .32, 2.2), hull); deck.position.set(0, .15, -.1); g.add(deck);
        const bridge = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.1, 1.0), darkMat); bridge.position.set(0, .85, -.5); g.add(bridge);
        const win = new THREE.Mesh(new THREE.BoxGeometry(.9, .16, .05), glassMat); win.position.set(0, 1.2, -1.0); g.add(win);
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(.03, .05, 1.0, 8), darkMat); mast.position.set(0, 1.9, -.5); g.add(mast);
        const crane = new THREE.Mesh(new THREE.BoxGeometry(.08, .08, 1.6), darkMat); crane.position.set(0, .75, .3); crane.rotation.x = .2; g.add(crane);
        trim(g, ship, new THREE.BoxGeometry(2.2, .02, .05), [0, .33, -1.15]);
        navLights(g, ship, [[2.2, .1, -1.6, 0xff4455], [-2.2, .1, -1.6, 0x44ff88], [0, 2.45, -.5, 0xffffff]]);
      },
      // Agent 3 · Data Core — heavy hauler with cargo pods
      agent3(ship, g, hull, A) {
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.0, 4.0), hull); g.add(body);
        const nose = new THREE.Mesh(new THREE.CylinderGeometry(.5, .78, 1.0, 6), hull); nose.rotation.x = -Math.PI / 2; nose.position.z = -2.4; g.add(nose);
        const cab = new THREE.Mesh(new THREE.BoxGeometry(.9, .3, .6), glassMat); cab.position.set(0, .55, -1.7); g.add(cab);
        for (const k of [1, -1]) for (const z of [-1.0, .2, 1.4]) { const pod = new THREE.Mesh(new THREE.CylinderGeometry(.5, .5, 1.05, 20), darkMat); pod.rotation.x = Math.PI / 2; pod.position.set(k * 1.3, -.1, z); g.add(pod); const band = trim(g, ship, new THREE.TorusGeometry(.51, .035, 6, 20), [k * 1.3, -.1, z]); band.rotation.x = Math.PI / 2; }
        const spine = new THREE.Mesh(new THREE.BoxGeometry(.4, .5, 3.6), darkMat); spine.position.set(0, .75, .3); g.add(spine);
        glowStrip(g, ship, new THREE.BoxGeometry(.08, .06, 3.4), [0, 1.02, .3], A);
        for (const k of [1, -1]) glowStrip(g, ship, new THREE.BoxGeometry(.05, .05, 3.6), [k * .76, -.3, 0], A);
        engine(g, ship, -.45, 0, 2.05, .28, A); engine(g, ship, .45, 0, 2.05, .28, A); engine(g, ship, 0, .35, 2.05, .2, A);
        navLights(g, ship, [[1.6, .2, -1.2, 0xff4455], [-1.6, .2, -1.2, 0x44ff88], [0, .85, 1.8, 0xffffff]]);
      },
      // Design & Output — delta-wing interceptor with canards
      design(ship, g, hull, A) {
        const s = new THREE.Shape(); s.moveTo(0, 3.0); s.lineTo(2.75, -1.5); s.lineTo(.6, -1.1); s.lineTo(0, -1.5); s.lineTo(-.6, -1.1); s.lineTo(-2.75, -1.5); s.lineTo(0, 3.0);
        const d = new THREE.Mesh(wing(s, .14), hull); d.rotation.x = -Math.PI / 2; d.position.y = -.05; g.add(d);
        const prof = [[0, -2.3], [.2, -2.0], [.36, -.8], [.38, .8], [.3, 1.4], [0, 1.5]].map(([x, y]) => new THREE.Vector2(x, y));
        const f = new THREE.Mesh(new THREE.LatheGeometry(prof, 36), hull); f.rotation.x = Math.PI / 2; f.scale.set(1, 1, .75); f.position.y = .12; g.add(f);
        const c = new THREE.Mesh(new THREE.SphereGeometry(.26, 24, 16), glassMat); c.scale.set(.8, .55, 1.9); c.position.set(0, .34, -.9); g.add(c);
        for (const k of [1, -1]) { const cn = new THREE.Mesh(new THREE.BoxGeometry(.7, .04, .3), hull); cn.position.set(k * .55, .1, -1.6); cn.rotation.y = k * .3; g.add(cn); const tf = new THREE.Mesh(new THREE.BoxGeometry(.05, 1.1, .85), hull); tf.position.set(k * .95, .55, 1.0); tf.rotation.z = k * .45; g.add(tf); }
        for (const k of [1, -1]) glowStrip(g, ship, new THREE.BoxGeometry(.05, .05, 3.3), [k * 1.36, .05, -.15], A, [0, k * 0.55, 0]);
        trim(g, ship, new THREE.BoxGeometry(4.6, .02, .04), [0, .1, 1.08]);
        engine(g, ship, -.28, .1, 1.5, .2, A); engine(g, ship, .28, .1, 1.5, .2, A);
        navLights(g, ship, [[2.75, .05, 1.5, 0xff4455], [-2.75, .05, 1.5, 0x44ff88]]);
      },
      // Watcher — picket craft: saucer body, mast with a rotating sensor ring, long antenna boom
      watcher(ship, g, hull, A) {
        const b = new THREE.Mesh(new THREE.SphereGeometry(1.2, 40, 20), hull); b.scale.set(1, .32, 1); g.add(b);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(1.2, .07, 10, 60), darkMat); rim.rotation.x = Math.PI / 2; g.add(rim);
        glowStrip(g, ship, new THREE.TorusGeometry(1.28, .03, 6, 60), [0, 0, 0], A, [Math.PI / 2, 0, 0]);
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(.06, .1, 1.6, 10), darkMat); mast.position.y = 1.0; g.add(mast);
        const sens = new THREE.Mesh(new THREE.TorusGeometry(.55, .05, 8, 40), hull); sens.position.y = 1.75; sens.rotation.x = Math.PI / 2.4; g.add(sens); ship.spin = sens;
        glowStrip(g, ship, new THREE.SphereGeometry(.12, 12, 8), [0, 1.85, 0], A);
        const boom = new THREE.Mesh(new THREE.CylinderGeometry(.025, .025, 2.6, 6), darkMat); boom.rotation.x = Math.PI / 2; boom.position.set(0, .1, -2.2); g.add(boom);
        const c = new THREE.Mesh(new THREE.SphereGeometry(.35, 20, 12), glassMat); c.scale.set(1, .5, 1); c.position.set(0, .3, -.5); g.add(c);
        engine(g, ship, -.4, 0, 1.15, .14, A); engine(g, ship, .4, 0, 1.15, .14, A);
        navLights(g, ship, [[1.25, 0, 0, 0xff4455], [-1.25, 0, 0, 0x44ff88], [0, .1, -3.5, 0xffffff]]);
      },
      // Reviewer A / B — inspection craft: open ring frame, forward sensor eye, side scanner pods (fin mirrored)
      reviewerA(ship, g, hull, A) { reviewerCraft(ship, g, hull, A, 1); },
      reviewerB(ship, g, hull, A) { reviewerCraft(ship, g, hull, A, -1); },
      // Claude Local — compact shuttle with a tether glow (it works on Eric's Mac)
      local(ship, g, hull, A) {
        const b = new THREE.Mesh(new THREE.SphereGeometry(.85, 32, 20), hull); b.scale.set(1, .7, 1.6); g.add(b);
        const c = new THREE.Mesh(new THREE.SphereGeometry(.5, 24, 16), glassMat); c.scale.set(1.1, .6, 1.0); c.position.set(0, .3, -.8); g.add(c);
        for (const k of [1, -1]) { const s = new THREE.Shape(); s.moveTo(0, .4); s.lineTo(1.1, -.3); s.lineTo(1.1, -.7); s.lineTo(0, -.6); const w = new THREE.Mesh(wing(s, .06), hull); w.rotation.x = -Math.PI / 2; w.scale.x = k; w.position.set(k * .6, -.15, .4); g.add(w); }
        const pack = new THREE.Mesh(new THREE.BoxGeometry(.9, .5, .7), darkMat); pack.position.set(0, .05, 1.1); g.add(pack);
        trim(g, ship, new THREE.TorusGeometry(.86, .03, 6, 40), [0, 0, 0]).rotation.x = Math.PI / 2;
        glowStrip(g, ship, new THREE.TorusGeometry(1.0, .035, 6, 48), [0, .05, 0], A, [Math.PI / 2, 0, 0]);
        const dish = new THREE.Mesh(new THREE.SphereGeometry(.42, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2.6), darkMat); dish.position.set(0, .95, .5); dish.rotation.x = -.5; g.add(dish);
        const dstem = new THREE.Mesh(new THREE.CylinderGeometry(.04, .05, .45, 8), darkMat); dstem.position.set(0, .72, .55); g.add(dstem);
        engine(g, ship, -.25, 0, 1.5, .16, A); engine(g, ship, .25, 0, 1.5, .16, A);
        // tether: a soft vertical link (to Eric's Mac, off-station)
        const tm = new THREE.MeshBasicMaterial({color: A, transparent: true, opacity: .22, blending: THREE.AdditiveBlending, depthWrite: false});
        const teth = new THREE.Mesh(new THREE.CylinderGeometry(.03, .09, 9, 12, 1, true), tm); teth.position.set(0, 5.2, .6); g.add(teth); ship.tether = teth; G.fx.push(teth);
        navLights(g, ship, [[1.7, -.15, -.1, 0xff4455], [-1.7, -.15, -.1, 0x44ff88]]);
      },
    };
    function makeShip(id) {
      const g = new THREE.Group(); const A = ACCENT[id] || 0x6fc2ff;
      const ship = {group: g, engines: [], engMats: [], plumes: [], navs: [], trims: [], accent: A};
      DESIGNS[id](ship, g, hullMat(), A);
      g.scale.setScalar(SHIP_SCALE * (SMALL[id] || 1));
      return ship;
    }
    // landing marking for pads
    function padMarkTex(accent) { const hex = '#' + new THREE.Color(accent).getHexString(); return canvasTex(512, 512, (g) => { g.fillStyle = '#0a1024'; g.fillRect(0, 0, 512, 512); g.strokeStyle = 'rgba(120,140,190,.28)'; g.lineWidth = 3; for (const r of [110, 170, 232]) { g.beginPath(); g.arc(256, 256, r, 0, 7); g.stroke(); } g.strokeStyle = hex; g.globalAlpha = .55; g.lineWidth = 8; for (let k = 0; k < 4; k++) { g.save(); g.translate(256, 256); g.rotate(k * Math.PI / 2); g.beginPath(); g.moveTo(-26, -200); g.lineTo(0, -228); g.lineTo(26, -200); g.stroke(); g.restore(); } g.globalAlpha = .35; g.fillStyle = hex; g.font = '700 54px "JetBrains Mono", monospace'; g.textAlign = 'center'; g.fillText('PAD', 256, 274); }); }
    for (const id of STATIONS) {
      const p = POS[id];
      const base = new THREE.Group(); base.position.set(p[0], 0, p[2]); if (SMALL[id]) base.scale.setScalar(.8);
      const padMetal = new THREE.MeshStandardMaterial({color: 0x1f2748, metalness: .82, roughness: .38, bumpMap: HM.bump, bumpScale: .006, envMapIntensity: .3});
      const deckMetal = new THREE.MeshStandardMaterial({color: 0x252d4e, map: HM.color, metalness: .7, roughness: .44, bumpMap: HM.bump, bumpScale: .01, envMapIntensity: .5});
      // tier 1: octagonal foundation with recessed service bays
      const found = new THREE.Mesh(new THREE.CylinderGeometry(5.3, 5.9, .55, 8), padMetal); found.rotation.y = Math.PI / 8; found.position.y = .28; base.add(found);
      for (let k = 0; k < 8; k++) { const an = k * Math.PI / 4; const bay = new THREE.Mesh(new THREE.BoxGeometry(1.6, .3, .08), darkMat); bay.position.set(Math.cos(an) * 5.55, .28, Math.sin(an) * 5.55); bay.rotation.y = -an + Math.PI / 2; base.add(bay); const vent = new THREE.Mesh(new THREE.BoxGeometry(1.1, .06, .1), new THREE.MeshBasicMaterial({color: 0x24305a})); vent.position.copy(bay.position).multiplyScalar(1.004); vent.position.y = .3; vent.rotation.y = bay.rotation.y; base.add(vent); }
      // tier 2: raised landing deck with marking and a bevelled rim
      const deck = new THREE.Mesh(new THREE.CylinderGeometry(4.3, 4.6, .4, 64), deckMetal); deck.position.y = .75; base.add(deck);
      const bevel = new THREE.Mesh(new THREE.TorusGeometry(4.3, .14, 10, 120), padMetal); bevel.rotation.x = Math.PI / 2; bevel.position.y = .95; base.add(bevel);
      const padTop = new THREE.Mesh(new THREE.CircleGeometry(4.15, 72), new THREE.MeshStandardMaterial({map: padMarkTex(ACCENT[id]), metalness: .6, roughness: .5, envMapIntensity: .4})); padTop.rotation.x = -Math.PI / 2; padTop.position.y = .955; base.add(padTop);
      // state ring (colour = agent state) sits in a channel at the deck edge
      const ringMat = new THREE.MeshStandardMaterial({color: 0x0a0d18, emissive: 0x55607f, emissiveIntensity: .9});
      const ring = new THREE.Mesh(new THREE.TorusGeometry(4.55, .07, 8, 140), ringMat); ring.rotation.x = Math.PI / 2; ring.position.y = .96; base.add(ring);
      const guides = [];
      for (let k = 0; k < 16; k++) { const an = k * Math.PI / 8; const gm = new THREE.Mesh(new THREE.BoxGeometry(.26, .05, .1), ringMat); gm.position.set(Math.cos(an) * 3.85, .97, Math.sin(an) * 3.85); gm.rotation.y = -an; base.add(gm); guides.push(gm); }
      // four docking gantries: pylon, angled arm and clamp reaching toward the hovering craft
      const runLights = [];
      for (let k = 0; k < 4; k++) {
        const an = Math.PI / 4 + k * Math.PI / 2; const gx = Math.cos(an), gz = Math.sin(an);
        const arm = new THREE.Group(); arm.position.set(gx * 4.9, .55, gz * 4.9); arm.rotation.y = -an + Math.PI / 2;
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(.5, 3.2, .5), padMetal); pylon.position.y = 1.6; arm.add(pylon);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(.66, .22, .66), darkMat); cap.position.y = 3.25; arm.add(cap);
        const boom = new THREE.Mesh(new THREE.BoxGeometry(.24, .24, 2.1), padMetal); boom.position.set(0, 3.0, -1.0); boom.rotation.x = .32; arm.add(boom);
        const clamp = new THREE.Mesh(new THREE.BoxGeometry(.55, .14, .4), darkMat); clamp.position.set(0, 2.62, -2.05); arm.add(clamp);
        const brace = new THREE.Mesh(new THREE.BoxGeometry(.08, 1.6, .08), padMetal); brace.position.set(0, 2.1, -.55); brace.rotation.x = -.55; arm.add(brace);
        for (const y of [.6, 1.6, 2.6]) { const st = new THREE.Mesh(new THREE.BoxGeometry(.52, .05, .06), new THREE.MeshBasicMaterial({color: 0x3c4a80})); st.position.set(0, y, .26); arm.add(st); }
        const rl = glowSprite(ACCENT[id], .55, .9); rl.position.set(0, 3.45, 0); arm.add(rl); runLights.push(rl);
        const rl2 = glowSprite(0xffffff, .3, .7); rl2.position.set(0, 2.5, -2.1); arm.add(rl2); runLights.push(rl2);
        base.add(arm);
      }
      // perimeter running lights on the foundation
      for (let k = 0; k < 16; k++) { const an = k * Math.PI / 8 + Math.PI / 16; const rl = glowSprite(ACCENT[id], .32, .6); rl.position.set(Math.cos(an) * 5.75, .6, Math.sin(an) * 5.75); rl.userData.an = an; base.add(rl); runLights.push(rl); }
      // docking field: faint energy column that holds the craft
      const fieldMat = new THREE.MeshBasicMaterial({color: ACCENT[id], transparent: true, opacity: .05, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide});
      const field = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 4.1, 3.6, 48, 1, true), fieldMat); field.position.y = 2.75; base.add(field); G.fx.push(field);
      const fieldRing = new THREE.Mesh(new THREE.TorusGeometry(3.7, .03, 6, 90), new THREE.MeshBasicMaterial({color: ACCENT[id], transparent: true, opacity: .35, blending: THREE.AdditiveBlending, depthWrite: false})); fieldRing.rotation.x = Math.PI / 2; fieldRing.position.y = 1.2; base.add(fieldRing); G.fx.push(fieldRing);
      // soft accent glow on the floor under the pad (fake bounce light)
      const bounce = new THREE.Mesh(new THREE.CircleGeometry(8, 48), new THREE.MeshBasicMaterial({map: canvasTex(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 10, 64, 64, 64); r.addColorStop(0, 'rgba(255,255,255,.5)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); }), color: ACCENT[id], transparent: true, opacity: .14, blending: THREE.AdditiveBlending, depthWrite: false})); bounce.rotation.x = -Math.PI / 2; bounce.position.y = .02; base.add(bounce);
      // overhead spot: lights the craft from above so hull detail reads
      // shadowed docking zone: a dark radial pool on the deck under the craft
      const shade = new THREE.Mesh(new THREE.CircleGeometry(5.6, 64), new THREE.MeshBasicMaterial({map: canvasTex(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 20, 128, 128, 128); r.addColorStop(0, 'rgba(0,0,0,.72)'); r.addColorStop(.7, 'rgba(0,0,0,.5)'); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); }), transparent: true, depthWrite: false}));
      shade.rotation.x = -Math.PI / 2; shade.position.y = .965; base.add(shade);
      // focused key from above-front, tight cone: lights the craft, not the floor
      const spot = new THREE.SpotLight(0xf4f6ff, 2.4, 20, Math.PI / 11, .35, 1.2); spot.position.set(0, 12.5, 5); spot.target.position.set(0, SHIP_Y, 0); base.add(spot, spot.target);
      // accent rim light from behind (outboard side) so the silhouette edge glows in the agent colour
      const out = new THREE.Vector3(p[0], 0, p[2]).normalize();
      const rim = new THREE.PointLight(ACCENT[id], 2.2, 11, 2); rim.position.set(out.x * 4.2, SHIP_Y + 2.2, out.z * 4.2); base.add(rim);
      const ship = makeShip(id);
      ship.group.position.y = SHIP_Y / (SMALL[id] ? .8 : 1); if (SMALL[id]) ship.group.scale.multiplyScalar(1 / .8);
      const dir = new THREE.Vector3(-p[0], 0, -p[2]).normalize(); ship.group.rotation.y = Math.atan2(-dir.x, -dir.z);
      base.add(ship.group);
      const beacon = glowSprite(0xff5d6c, 2.8); beacon.position.set(0, 6.0, 0); beacon.visible = false; base.add(beacon);
      const light = {intensity: 0}; // under-glow replaced by the bounce disc + rim light (keeps the light count down)
      base.userData.target = {kind: 'agent', id};
      scene.add(base); G.clickables.push(base);
      const backdrop = new THREE.Sprite(new THREE.SpriteMaterial({map: canvasTex(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 4, 64, 64, 64); r.addColorStop(0, 'rgba(2,4,12,.78)'); r.addColorStop(.55, 'rgba(2,4,12,.45)'); r.addColorStop(1, 'rgba(2,4,12,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); }), transparent: true, depthWrite: false}));
      backdrop.scale.set(15, 11, 1); backdrop.renderOrder = -1; scene.add(backdrop);
      G.ships[id] = {base, ship, ringMat, beacon, light, bounce, runLights, fieldMat, backdrop, rim, phase: Math.random() * 6};
    }

    // --- Review Dock (Release Bay): framed glass dome, inspection arm, scanner rings, inspection craft
    const rv = new THREE.Group(); rv.position.set(...POS.review); rv.scale.setScalar(1.3);
    const rvMetal = new THREE.MeshStandardMaterial({color: 0x1d2550, metalness: .9, roughness: .32, bumpMap: HM.bump, bumpScale: .008});
    rv.add(new THREE.Mesh(new THREE.CylinderGeometry(3.1, 3.5, .45, 72), rvMetal));
    const frame = new THREE.Mesh(new THREE.TorusGeometry(3.0, .12, 10, 120), rvMetal); frame.rotation.x = Math.PI / 2; frame.position.y = .25; rv.add(frame);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(2.95, 56, 28, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({color: 0x86b8ff, metalness: .2, roughness: .04, transparent: true, opacity: .1, envMapIntensity: 1.4, side: THREE.DoubleSide, depthWrite: false}));
    dome.position.y = .25; rv.add(dome);
    for (let i = 0; i < 6; i++) { const rib = new THREE.Mesh(new THREE.TorusGeometry(2.96, .035, 6, 56, Math.PI), rvMetal); rib.rotation.y = i * Math.PI / 6; rib.position.y = .25; rv.add(rib); }
    const codeTex = canvasTex(256, 160, (g, w, hh) => { g.fillStyle = '#051028'; g.fillRect(0, 0, w, hh); const cols = ['#7fd1ff', '#c5a6f5', '#4be3a0', '#ffd27a']; for (let i = 0; i < 14; i++) { g.fillStyle = cols[i % 4]; g.globalAlpha = .8; g.fillRect(12 + (i % 3) * 14, 10 + i * 10.5, 40 + ((i * 53) % 160), 4); } });
    for (const [x, ry] of [[-1.25, .45], [0, 0], [1.25, -.45]]) { const st = new THREE.Mesh(new THREE.BoxGeometry(1.2, .82, .06), darkMat); st.position.set(x, 1.05, -.66); st.rotation.y = ry; rv.add(st); const s = new THREE.Mesh(new THREE.PlaneGeometry(1.1, .72), new THREE.MeshBasicMaterial({map: codeTex, transparent: true, opacity: .85})); s.position.set(x, 1.05, -.62); s.rotation.y = ry; rv.add(s); }
    // inspection arm (articulated)
    const arm = new THREE.Group(); arm.position.set(1.9, .25, .6);
    const a1 = new THREE.Mesh(new THREE.BoxGeometry(.18, 1.6, .18), rvMetal); a1.position.y = .8; arm.add(a1);
    const a2 = new THREE.Mesh(new THREE.BoxGeometry(1.3, .14, .14), rvMetal); a2.position.set(-.6, 1.6, 0); arm.add(a2);
    const head = new THREE.Mesh(new THREE.CylinderGeometry(.12, .2, .3, 16), darkMat); head.position.set(-1.25, 1.42, 0); arm.add(head);
    const lens = glowSprite(0x7fd1ff, .6, .9); lens.position.set(-1.25, 1.24, 0); arm.add(lens); rv.add(arm);
    // Release Bay inspection craft: ring-frame drone with a central sensor eye, hovering over the dock
    const drone = new THREE.Group(); drone.position.set(0, 2.15, .2);
    const dr = new THREE.Mesh(new THREE.TorusGeometry(.55, .07, 10, 40), hullMat()); dr.rotation.x = Math.PI / 2; drone.add(dr);
    const core = new THREE.Mesh(new THREE.SphereGeometry(.26, 24, 16), darkMat); drone.add(core);
    const eye = glowSprite(0x9fd8ff, .8, .95); eye.position.y = -.12; drone.add(eye);
    for (let k = 0; k < 3; k++) { const st = new THREE.Mesh(new THREE.BoxGeometry(.5, .04, .06), darkMat); st.rotation.y = k * Math.PI / 1.5; drone.add(st); }
    rv.add(drone); G.drone = drone;
    const scanM = new THREE.MeshStandardMaterial({color: 0x041020, emissive: 0x7fd1ff, emissiveIntensity: 1.2, transparent: true, opacity: .9});
    const scan = new THREE.Mesh(new THREE.TorusGeometry(2.6, .04, 6, 90), scanM); scan.rotation.x = Math.PI / 2; scan.position.y = .4; scan.visible = false; rv.add(scan);
    const scan2 = new THREE.Mesh(new THREE.TorusGeometry(2.1, .03, 6, 90), scanM); scan2.rotation.x = Math.PI / 2; scan2.position.y = .4; rv.add(scan2); G.scan2 = scan2;
    const sweep = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 2.6), new THREE.MeshBasicMaterial({color: 0x7fd1ff, transparent: true, opacity: .07, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false})); sweep.position.y = 1.4; sweep.visible = false; rv.add(sweep); G.sweep = sweep;
    rv.userData.target = {kind: 'review'}; scene.add(rv); G.clickables.push(rv); G.docks.review = {group: rv, scan, arm};

    // --- amber approval checkpoint: hexagonal metal frame on pylons
    const gt = new THREE.Group(); gt.position.set(...POS.gate); gt.scale.setScalar(1.3);
    const gtMetal = new THREE.MeshStandardMaterial({color: 0x2a2416, metalness: .9, roughness: .34, bumpMap: HM.bump, bumpScale: .008});
    gt.add(new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.45, .36, 6), gtMetal));
    const chev = canvasTex(256, 256, (g) => { g.fillStyle = '#16120a'; g.fillRect(0, 0, 256, 256); g.strokeStyle = 'rgba(255,181,71,.55)'; g.lineWidth = 10; for (let k = 0; k < 3; k++) { g.beginPath(); g.moveTo(70, 80 + k * 40); g.lineTo(128, 50 + k * 40); g.lineTo(186, 80 + k * 40); g.stroke(); } });
    const plate = new THREE.Mesh(new THREE.CircleGeometry(2.05, 6), new THREE.MeshStandardMaterial({map: chev, metalness: .6, roughness: .5})); plate.rotation.x = -Math.PI / 2; plate.position.y = .185; gt.add(plate);
    const frameHex = new THREE.Mesh(new THREE.TorusGeometry(1.55, .12, 10, 6), gtMetal); frameHex.position.y = 2.0; frameHex.rotation.y = Math.PI / 2 - .4; gt.add(frameHex);
    for (const k of [1, -1]) { const py = new THREE.Mesh(new THREE.BoxGeometry(.24, 1.8, .24), gtMetal); const v = new THREE.Vector3(0, 0, k * 1.42).applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2 - .4); py.position.set(v.x, .9, v.z); gt.add(py); }
    const gateMat = new THREE.MeshBasicMaterial({color: 0x6b4a14});
    const hex = new THREE.Mesh(new THREE.TorusGeometry(1.4, .09, 8, 6), gateMat); hex.position.copy(frameHex.position); hex.rotation.copy(frameHex.rotation); gt.add(hex);
    const hexInner = new THREE.Mesh(new THREE.CircleGeometry(1.3, 6), new THREE.MeshBasicMaterial({color: 0xffb547, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false})); hexInner.position.copy(hex.position); hexInner.rotation.copy(hex.rotation); gt.add(hexInner);
    const gateLight = new THREE.PointLight(0xffb547, 0, 9, 2); gateLight.position.y = 2; gt.add(gateLight);
    gt.userData.target = {kind: 'gate'}; scene.add(gt); G.clickables.push(gt); G.docks.gate = {group: gt, gateMat, hexInner, gateLight};

    // --- Release Bay: pad, gantry tower, tunnel ribs with launch lights
    const by = new THREE.Group(); by.position.set(...POS.bay);
    const byMetal = new THREE.MeshStandardMaterial({color: 0x1a2632, metalness: .9, roughness: .34, bumpMap: HM.bump, bumpScale: .008});
    by.add(new THREE.Mesh(new THREE.CylinderGeometry(2.7, 3.05, .4, 56), byMetal));
    const padGlowM = new THREE.MeshStandardMaterial({color: 0x041a12, emissive: 0x4be3a0, emissiveIntensity: .9});
    const padGlow = new THREE.Mesh(new THREE.TorusGeometry(1.25, .06, 8, 64), padGlowM); padGlow.rotation.x = Math.PI / 2; padGlow.position.y = .42; by.add(padGlow);
    // gantry
    const gan = new THREE.Group(); gan.position.set(-2.0, 0, -.4);
    for (const [x, z] of [[-.3, -.3], [.3, -.3], [-.3, .3], [.3, .3]]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(.1, 6.5, .1), byMetal); leg.position.set(x, 3.25, z); gan.add(leg); }
    for (let y = .8; y < 6.5; y += .9) { const br = new THREE.Mesh(new THREE.BoxGeometry(.7, .06, .7), byMetal); br.position.y = y; gan.add(br); }
    const boom = new THREE.Mesh(new THREE.BoxGeometry(1.5, .1, .14), byMetal); boom.position.set(.9, 4.6, 0); gan.add(boom);
    const tip = glowSprite(0xff5d6c, .5, .9); tip.position.set(0, 6.7, 0); gan.add(tip); G.ganTip = tip;
    by.add(gan);
    const rocket = new THREE.Group();
    const rprof = [[0, 0], [.3, .1], [.36, .8], [.33, 1.8], [.2, 2.4], [0, 2.75]].map(([x, y]) => new THREE.Vector2(x, y));
    rocket.add(new THREE.Mesh(new THREE.LatheGeometry(rprof, 36), hullMat()));
    for (let i = 0; i < 4; i++) { const f = new THREE.Mesh(new THREE.BoxGeometry(.04, .5, .35), darkMat); f.position.set(Math.cos(i * Math.PI / 2) * .32, .3, Math.sin(i * Math.PI / 2) * .32); f.rotation.y = -i * Math.PI / 2; rocket.add(f); }
    const flame = glowSprite(0xffa060, 2.0); flame.position.y = -.3; flame.visible = false; rocket.add(flame);
    rocket.position.y = .42; by.add(rocket); by.scale.setScalar(1.2);
    const launchLights = [];
    for (let k = 0; k < 3; k++) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(1.32, .08, 10, 64), byMetal); rib.rotation.x = Math.PI / 2; rib.position.y = 2.4 + k * .85; by.add(rib);
      const lm = new THREE.MeshStandardMaterial({color: 0x041a12, emissive: 0x4be3a0, emissiveIntensity: .35 - k * .05});
      const lr = new THREE.Mesh(new THREE.TorusGeometry(1.24, .025, 6, 64), lm); lr.rotation.x = Math.PI / 2; lr.position.y = 2.4 + k * .85; by.add(lr); launchLights.push(lm);
    }
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 3.0, 32, 1, true), new THREE.MeshBasicMaterial({color: 0x4be3a0, transparent: true, opacity: .03, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false})); tube.position.y = 3.4; by.add(tube);
    by.userData.target = {kind: 'bay'}; scene.add(by); G.clickables.push(by); G.docks.bay = {group: by, rocket, flame, launchAt: 0, launchLights};

    // the room environment is bright: keep structural metal (struts, rails, docks) from mirroring it
    scene.traverse((o) => { const m = o.material; if (m && m.isMeshStandardMaterial && m.envMapIntensity === 1) m.envMapIntensity = .18; });
    applyFx();
    // --- interaction
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let down = null;
    canvas.addEventListener('pointerdown', (e) => { down = {x: e.clientX, y: e.clientY}; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return; down = null;
      const r = canvas.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hits = ray.intersectObjects([G.pkgs, ...G.clickables], true);
      for (const h of hits) { let o = h.object; while (o && !o.userData.target) o = o.parent; if (o) { openTarget(o.userData.target); return; } }
    });
    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera); const hits = ray.intersectObjects([G.pkgs, ...G.clickables], true);
      canvas.style.cursor = hits.some(h => { let o = h.object; while (o && !o.userData.target) o = o.parent; return !!o; }) ? 'pointer' : 'default';
    });
    resizeGL(); addEventListener('resize', resizeGL);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) G.dirty = true; });
    requestAnimationFrame(loop);
    return true;
  }
  function applyFx() {
    if (!G.ok) return;
    for (const o of G.fx) o.visible = !lowFx;
    G.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowFx ? 1 : 2));
    if (G.bloom) G.bloom.enabled = !lowFx;
    resizeGL();
  }
  function resizeGL() {
    if (!G.ok) return; const c = document.getElementById('stage').getBoundingClientRect();
    // compact plates only when the 3D stage itself is narrow (not the viewport: the page can sit in a narrow pane)
    document.getElementById('labels').classList.toggle('compact', c.width < 620);
    G.renderer.setSize(c.width, c.height, false); G.camera.aspect = c.width / Math.max(1, c.height);
    G.camZ = G.camera.aspect < 1.1 ? 84 : G.camera.aspect < 1.5 ? 68 : G.camera.aspect < 1.9 ? 60 : 56; G.camY = G.camera.aspect < 1.5 ? 42 : 35;
    if (!G.camLook) { G.camLook = new THREE.Vector3(0, 0, -1.5); }
    if (!cine || reduced) { G.camera.position.set(0, G.camY, G.camZ); G.camLook.set(0, 0, 1.5); G.camera.lookAt(G.camLook); }
    G.camera.updateProjectionMatrix(); if (G.composer) { if (G.composer.setPixelRatio) G.composer.setPixelRatio(G.renderer.getPixelRatio()); G.composer.setSize(c.width, c.height); } G.dirty = true;
  }
  function setShipState(id, st) {
    const S = G.ships && G.ships[id]; if (!S) return;
    const col = new THREE.Color(STATE_COLOR[st] || STATE_COLOR.unknown);
    const acc = new THREE.Color(S.ship.accent);
    S.ringMat.emissive.copy(col); S.ringMat.emissiveIntensity = st === 'working' ? 1.1 : st === 'unknown' ? .45 : .75;
    // engines carry the agent accent; brightness encodes state; the hull itself always stays fully lit
    const engCol = st === 'working' ? acc : st === 'blocked' ? new THREE.Color(0xff5d6c) : acc.clone().multiplyScalar(.35);
    for (const m of S.ship.engMats) m.color.copy(engCol);
    for (const m of S.ship.trims) m.color.copy(col);
    for (const e of S.ship.engines) { e.material.color.copy(engCol); e.material.opacity = st === 'working' ? .9 : st === 'waiting' ? .5 : .18; }
    for (const p of S.ship.plumes) p.visible = st === 'working';
    S.light.intensity = st === 'working' ? .6 : .25; if (S.rim) S.rim.intensity = st === 'working' ? 2.4 : st === 'unknown' ? 1.0 : 1.6;
    for (const m of S.ship.accents || []) m.opacity = st === 'working' ? .95 : st === 'unknown' ? .4 : .7;
    S.bounce.material.opacity = st === 'working' ? .18 : .08;
    for (const r of S.runLights || []) r.material.opacity = st === 'working' ? .9 : st === 'unknown' ? .25 : .55;
    if (S.fieldMat) S.fieldMat.opacity = st === 'working' ? .07 : .03;
    S.beacon.visible = st === 'blocked'; S.state = st; G.dirty = true;
    // resting levels the ambient layer pulses around (ambient.js)
    S.engRest = st === 'working' ? .9 : st === 'waiting' ? .5 : .18; S.runRest = st === 'working' ? .9 : st === 'unknown' ? .25 : .55; S.fieldRest = st === 'working' ? .07 : .03;
  }
  function anchor3(it) {
    const ph = phaseOf(it), st = stationOf(it);
    const P = (k) => new THREE.Vector3(POS[k][0], 0, POS[k][2]);
    if (ph === 'review') return P('review').add(new THREE.Vector3(4.2, .6, 3.4));
    if (ph === 'eric') return P('gate').add(new THREE.Vector3(-3.6, .6, 1.4));
    if (ph === 'release' || ph === 'live') return P('bay').add(new THREE.Vector3(4.4, .6, 1.4));
    if (!st || st === 'agent4' || !CORE.includes(st)) return P('hub').add(new THREE.Vector3(0, 1.1, 5.2));
    if (ph === 'checks') return P(st).lerp(P('hub'), .6).add(new THREE.Vector3(0, .6, 0));
    // on the lane, just inboard of the dock
    return P(st).lerp(P('hub'), .36).add(new THREE.Vector3(0, .6, 0));
  }
  const pkgColor = (ph) => ph === 'eric' ? 0xffb547 : ph === 'changes' ? 0xff5d6c : (ph === 'release' || ph === 'live') ? 0x4be3a0 : 0x6fc2ff;
  function tagSprite(label, color, scaleX = 1.25) {
    const tex = canvasTex(256, 96, (c2, w, hh) => { c2.fillStyle = 'rgba(5,9,22,.82)'; c2.fillRect(0, 0, w, hh); c2.strokeStyle = '#' + new THREE.Color(color).getHexString(); c2.lineWidth = 5; c2.strokeRect(3, 3, w - 6, hh - 6); c2.fillStyle = '#ffffff'; c2.font = '700 50px "JetBrains Mono", monospace'; c2.textAlign = 'center'; c2.textBaseline = 'middle'; c2.fillText(label, w / 2, hh / 2 + 2); });
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({map: tex, depthTest: false, transparent: true})); sp.scale.set(scaleX * 1.25, .58, 1); sp.renderOrder = 10; return sp;
  }
  const _crateGeo = {};
  function crateMesh(color, w = .78, h = .58, d = .78) {
    const g = new THREE.Group(); const k = w + 'x' + h; const box = _crateGeo[k] || (_crateGeo[k] = new THREE.BoxGeometry(w, h, d));
    g.add(new THREE.Mesh(box, new THREE.MeshStandardMaterial({color: 0x1a2246, metalness: .75, roughness: .35, emissive: color, emissiveIntensity: .18})));
    g.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({color})));
    const band = new THREE.Mesh(new THREE.BoxGeometry(w * 1.02, h * .12, d * 1.02), new THREE.MeshBasicMaterial({color})); g.add(band);
    return g;
  }
  function makePkg(color, label) {
    const g = crateMesh(color);
    if (label) { const sp = tagSprite(label, color); sp.position.y = .78; g.add(sp); }
    return g;
  }
  const CLUSTER_AT = 3;
  function renderPkgs3D() {
    if (!G.ok) return; G.pkgs.clear();
    const groups = new Map();
    for (const it of items) { if (phaseOf(it) === 'live') continue; const a = anchor3(it); const k = a.toArray().map(v => v.toFixed(2)).join(','); if (!groups.has(k)) groups.set(k, {a, list: []}); groups.get(k).list.push(it); }
    for (const {a, list} of groups.values()) {
      list.sort((x, y) => String(y.moved || '').localeCompare(String(x.moved || '')));
      if (list.length > CLUSTER_AT) {
        // congested: one stacked crate with a count badge; click → list of the PRs inside
        const colors = list.slice(0, 3).map(it => pkgColor(phaseOf(it)));
        const st = new THREE.Group();
        colors.forEach((c, i) => { const cm = crateMesh(c, .9, .5, .9); cm.position.y = i * .54; cm.rotation.y = i * .25; st.add(cm); });
        const badge = tagSprite(`${list.length} items`, colors[0], 1.6); badge.position.y = colors.length * .54 + .45; st.add(badge);
        st.position.copy(a); st.userData.target = {kind: 'cluster', id: list.map(i => i.id).join(',')}; G.pkgs.add(st);
      } else {
        list.forEach((it, i) => { const p = makePkg(pkgColor(phaseOf(it)), it.pr || '•'); p.position.copy(a).add(new THREE.Vector3((i - (list.length - 1) / 2) * 1.45, 0, 0)); p.rotation.y = i * .3; p.userData.target = {kind: 'item', id: it.id}; G.pkgs.add(p); });
      }
    }
    G.dirty = true;
  }
  function flyPkg(from, to, color, onDone) {
    if (!G.ok || reduced || from.distanceTo(to) < .05) { onDone && onDone(); return; }
    const via = from.distanceTo(to) > 8 ? [from, new THREE.Vector3(0, 3.5, 0), to] : [from, from.clone().lerp(to, .5).add(new THREE.Vector3(0, 1.5, 0)), to];
    const curve = new THREE.CatmullRomCurve3(via); const p = makePkg(color, ''); const gl = glowSprite(color, 1.6, .8); p.add(gl); G.scene.add(p);
    G.flights.push({curve, p, t0: performance.now(), dur: Math.min(3600, 1100 + curve.getLength() * 90), onDone});
  }
  // Release Bay launch-light rings: gold and slowly pulsing while approvals wait (steady under Reduce motion), green otherwise
  // subtle, status-linked ambient motion (ambient.js): hover sway, engine-glow pulse, a running-light sweep, a field pulse
  function applyAmbient(t, enabled) {
    for (const id in G.ships) {
      const S = G.ships[id]; if (S.engRest == null) continue;
      const f = AM.ambientFrame(S.state || 'unknown', t, S.phase, enabled);
      S.ship.group.rotation.z = f.sway;
      for (const e of S.ship.engines) e.material.opacity = Math.min(1, S.engRest * f.engK);
      for (const r of S.runLights) if (r.userData.an != null) r.material.opacity = Math.min(1, S.runRest + .6 * AM.sweepLevel(r.userData.an, f.sweepAt, f.sweepK));
      if (S.fieldMat) S.fieldMat.opacity = S.fieldRest * f.fieldK;
    }
  }
  function applyBayGlow(t) { const bay = G.docks.bay; if (!bay || bay.launchAt) return; const g = NA.bayGlow(WAITING, reduced, t); bay.launchLights.forEach((m, i) => { if (g == null) { m.emissive.setHex(NA.BAY_GREEN); m.emissiveIntensity = .35 - i * .05; } else { m.emissive.setHex(NA.BAY_GOLD); m.emissiveIntensity = g; } }); }
  function launchRocket() { if (!G.ok || reduced) return; G.docks.bay.launchAt = performance.now(); G.docks.bay.flame.visible = true; }
  let lastLabelRefresh = 0, lastCamT = 0;
  const _bd = window.THREE ? new THREE.Vector3() : null;
  function placeBackdrops() { for (const id in G.ships) { const S = G.ships[id], p = POS[id]; if (!S.backdrop) continue; _bd.set(p[0], SHIP_Y + .4, p[2]).sub(G.camera.position).normalize().multiplyScalar(7); S.backdrop.position.set(p[0] + _bd.x, SHIP_Y + .4 + _bd.y, p[2] + _bd.z); } }
  /* ============================== cinematic camera ============================== */
  let cine = false;
  try { cine = localStorage.getItem('orbital-cine') === '1'; } catch (e) {}
  let cineFocus = null; // {key, until, label}
  const _camWant = window.THREE ? new THREE.Vector3() : null, _lookWant = window.THREE ? new THREE.Vector3() : null;
  function focusPoint(key) {
    if (G.ships && G.ships[key]) { const p = POS[key]; return new THREE.Vector3(p[0], SHIP_Y + .6, p[2]); }
    if (key === 'agent4' || key === 'review') return new THREE.Vector3(POS.review[0], 2.2, POS.review[2]);
    if (key === 'gate' || key === 'bay') return new THREE.Vector3(POS[key][0], 1.8, POS[key][2]);
    return null;
  }
  function openTag(key) { for (const n of document.querySelectorAll('#labels .lab3d.open')) n.classList.remove('open'); if (key) { const n = document.querySelector('#labels .lab3d[data-key="' + key + '"]'); if (n) n.classList.add('open'); } }
  function cineEvent(key, label) {
    if (!cine || reduced || !G.ok || !key) return;
    const k = key === 'agent4' ? 'review' : key; if (!focusPoint(k)) return;
    cineFocus = {key: k, until: performance.now() + 9000, label}; openTag(k);
    const cap = document.getElementById('cineTxt'); if (cap) cap.textContent = label;
  }
  function updateCamera(t, now) {
    const dt = lastCamT ? Math.min(.1, (now - lastCamT) / 1000) : .016; lastCamT = now;
    if (!G.camLook) G.camLook = new THREE.Vector3(0, 0, -1.5);
    if (cineFocus && now > cineFocus.until) { cineFocus = null; openTag(null); const cap = document.getElementById('cineTxt'); if (cap) cap.textContent = 'Cinematic camera · circling the station'; }
    let ease = 1.6;
    if (cine && cineFocus) {
      const f = focusPoint(cineFocus.key);
      // frame from the station's front side, a little outward, so the craft and its dock fill the view
      _camWant.set(f.x * 1.12, f.y + 8, f.z + 17); _lookWant.copy(f); ease = 1.1;
    } else if (cine) {
      const R = Math.hypot(G.camZ, 0), th = Math.sin(t * .028) * 1.05; // a slow sweep across the front of the deck
      _camWant.set(Math.sin(th) * R, G.camY - 3 + Math.sin(t * .05) * 2.5, Math.cos(th) * R); _lookWant.set(0, 0, -2); ease = .7;
    } else {
      _camWant.set(Math.sin(t * .045) * 1.4, G.camY, G.camZ); _lookWant.set(0, 0, 1.5); ease = 2.2;
    }
    const k = 1 - Math.exp(-dt * ease);
    G.camera.position.lerp(_camWant, k); G.camLook.lerp(_lookWant, k); G.camera.lookAt(G.camLook);
  }
  function loop(now) {
    if (stopped) return;
    requestAnimationFrame(loop);
    if (!G.ok || document.hidden) return;
    const animate = !reduced;
    if (!animate && !G.dirty && !G.flights.length) return;
    const t = (now - G.t0) / 1000;
    if (animate) {
      G.earth.rotation.y = t * .004; G.earthMat.uniforms.uTime.value = t;
      G.hub.r1.rotation.z = t * .18; G.hub.r2.rotation.z = -t * .3;
      for (const L of G.lanes) L.tex.offset.x = -t * .4;
      for (const id in G.ships) {
        const S = G.ships[id]; const w = S.state === 'working';
        S.ship.group.position.y = SHIP_Y / (SMALL[id] ? .8 : 1) + (w ? Math.sin(t * 1.4 + S.phase) * .16 : Math.sin(t * .5 + S.phase) * .04);
        for (const p of S.ship.plumes) if (p.visible) { const k = 1 + Math.sin(t * 23 + S.phase) * .08 + Math.sin(t * 37) * .05; p.scale.set(1, k, 1); p.material.opacity = .42 + Math.sin(t * 31 + S.phase) * .1; } // heat shimmer
        for (let i = 0; i < S.ship.navs.length; i++) S.ship.navs[i].material.opacity = (Math.sin(t * 2.2 + i * 1.7) > .6) ? .95 : .15;
        if (S.ship.spin) S.ship.spin.rotation.z = t * .9;
        if (S.ship.tether) S.ship.tether.material.opacity = .14 + .1 * Math.sin(t * 1.3);
        if (S.beacon.visible) S.beacon.material.opacity = .5 + .5 * Math.sin(t * 6);
      }
      const rv = G.docks.review;
      if (rv.scan.visible) { rv.scan.position.y = .4 + (Math.sin(t * 1.3) * .5 + .5) * 2.2; G.sweep.rotation.y = t * .8; rv.arm.rotation.y = Math.sin(t * .7) * .5; }
      G.scan2.position.y = .4 + (Math.sin(t * .6) * .5 + .5) * .6; G.drone.position.y = 2.15 + Math.sin(t * 1.1) * .08; G.drone.rotation.y = t * .4;
      const gd = G.docks.gate; if (gd.lit) { const k = .5 + .5 * Math.sin(t * 2.4); gd.hexInner.material.opacity = .06 + .12 * k; gd.gateLight.intensity = .7 + 1.1 * k; }
      if (G.ganTip) G.ganTip.material.opacity = Math.sin(t * 3) > 0 ? .9 : .2;
      if (!lowFx && G.dust) { G.dust.rotation.y = t * .006; G.dust.position.y = Math.sin(t * .2) * .3; }
      updateCamera(t, now);
    }
    applyAmbient(t, animate && !lowFx); // off under Reduce motion and reduced Effects: everything returns to rest
    const bay = G.docks.bay;
    if (bay.launchAt) {
      const k = (now - bay.launchAt) / 2600;
      if (k >= 1) { bay.launchAt = 0; bay.rocket.position.y = .42; bay.flame.visible = false; bay.launchLights.forEach((m, i) => m.emissiveIntensity = .35 - i * .05); }
      else { bay.rocket.position.y = .42 + Math.pow(k, 2.2) * 30; bay.flame.scale.setScalar(2.0 + Math.sin(now / 40) * .4); bay.launchLights.forEach((m, i) => m.emissiveIntensity = (Math.floor(now / 90) % 3 === i) ? 1.4 : .5); }
    }
    applyBayGlow(t);
    for (let i = G.flights.length - 1; i >= 0; i--) { const f = G.flights[i]; const k = Math.max(0, Math.min(1, (now - f.t0) / f.dur)); f.p.position.copy(f.curve.getPoint(k)); f.p.rotation.y += .05; if (k >= 1) { G.scene.remove(f.p); G.flights.splice(i, 1); f.onDone && f.onDone(); } }
    placeBackdrops();
    if (G.composer && !lowFx) G.composer.render(); else G.renderer.render(G.scene, G.camera); G.dirty = false;
    if (now - lastLabelRefresh > (animate ? 33 : 0)) { placeLabels(); lastLabelRefresh = now; }
  }

  /* ============================== anchored labels ============================== */
  const LABEL_Y = {agent: 3.6, review: -0.2, gate: -0.2, bay: -0.2};
  function buildLabels() {
    const box = document.getElementById('labels'); box.replaceChildren();
    const mk = (key, cls, target) => { const b = el('button', 'lab3d ' + cls); b.type = 'button'; b.dataset.key = key; b.onclick = () => openTarget(target); box.append(b); return b; };
    for (const id of STATIONS) { const b = mk(id, 'dock ship', {kind: 'agent', id}); b.append(el('span', 'who'), el('span', 'nm'), el('span', 'job'), el('span', 'status st st-unknown', STAT_TXT.unknown)); }
    const r = mk('review', 'dock', {kind: 'review'}); r.append(el('span', 'nm', 'Codex'), el('span', 'status st st-unknown', STAT_TXT.unknown));
    const g = mk('gate', 'dock gate', {kind: 'gate'}); g.append(el('span', 'nm', 'Eric approval'), el('span', 'job', '0 waiting'));
    const b = mk('bay', 'dock', {kind: 'bay'}); b.append(el('span', 'nm', 'Max (Grok Bot)'), el('span', 'job', 'deploys + verification'));
  }
  // Labels live in fixed perimeter slots (label-layout.js perimeterSlots); fitMargins zooms the view so every vehicle
  // stays inside the slots' safe rect, and placeLabels draws the leader lines to the ships as they move.
  // screen boxes of every vehicle and dock (ships, docks, hub, the rocket tower), for the no-cover rule
  function vehicleBoxes(c, proj) { const out = []; for (const k in POS) { const p = POS[k], s = STATIONS.includes(k) ? 3.4 : k === 'hub' ? 4.5 : 3.2, top = k === 'bay' ? 7 : 5.4; const pts = [proj(p[0] - s, 0, p[2] - s), proj(p[0] + s, 0, p[2] + s), proj(p[0] - s, top, p[2] + s), proj(p[0] + s, top, p[2] - s), proj(p[0] - s, top, p[2] - s), proj(p[0] + s, 0, p[2] - s)]; out.push({key: k, x1: Math.min(...pts.map((q) => q.x)), x2: Math.max(...pts.map((q) => q.x)), y1: Math.min(...pts.map((q) => q.y)), y2: Math.max(...pts.map((q) => q.y))}); } return out; }
  // measure the vehicles at zoom 1, then zoom out just enough that they fit inside the margins' safe rect (4% slack for the camera's drift)
  // Eric's sample: fixed columns, never the camera. Left: Agent 1, Agent 2, Agent 3, Reviewer A. Right: Design & Output,
  // Watcher, Claude Local, Reviewer B. Bottom: Review Dock, Approval, Release Bay.
  const SLOT_LEFT = ['agent1', 'agent2', 'agent3', 'reviewerA'], SLOT_RIGHT = ['design', 'watcher', 'local', 'reviewerB'];
  const SLOT_ORDER = SLOT_LEFT.concat(SLOT_RIGHT, LL.DOCK_KEYS);
  const slotSide = (k) => (LL.DOCK_KEYS.includes(k) ? 'b' : SLOT_RIGHT.includes(k) ? 'r' : 'l');
  function fitMargins(c, items) {
    const per = LL.perimeterSlots(items.map((it) => ({key: it.key, side: slotSide(it.key), w: it.w, h: it.h})), c.width, c.height, SLOT_ORDER);
    const plan = {safe: per.safe}; G.slots = per.slots;
    G.camera.zoom = 1; G.camera.updateProjectionMatrix();
    const proj1 = (x, y, z) => { const v = new THREE.Vector3(x, y, z).project(G.camera); return {x: (v.x + 1) / 2 * c.width, y: (1 - v.y) / 2 * c.height}; };
    G.camera.zoom = LL.fitZoom(vehicleBoxes(c, proj1), plan.safe, c.width / 2, c.height / 2) * .96; G.camera.updateProjectionMatrix();
    G.marginPlan = plan; G.dirty = true;
  }
  function placeLabels() {
    if (!G.ok) return; const c = document.getElementById('stage').getBoundingClientRect();
    const proj = (x, y, z) => { const v = new THREE.Vector3(x, y, z).project(G.camera); return {x: (v.x + 1) / 2 * c.width, y: (1 - v.y) / 2 * c.height}; };
    // Eric: "move all the text to the outside of the spacecrafts … don't cover the rockets, vehicles." Every label sits in
    // a fixed perimeter slot (label-layout.js perimeterSlots); fitMargins() zooms the view so the vehicles stay inside the safe rect.
    const labsEl = document.getElementById('labels'), nodes = [...labsEl.querySelectorAll('.lab3d')].filter((n) => POS[n.dataset.key]);
    const items = nodes.map((n) => { const p = POS[n.dataset.key], a = proj(p[0], STATIONS.includes(n.dataset.key) ? SHIP_Y : 2, p[2]); return {key: n.dataset.key, n, ax: a.x, ay: a.y, w: n.offsetWidth || 150, h: n.offsetHeight || 30}; });
    const sig = c.width + 'x' + c.height + ':' + labsEl.classList.contains('compact') + ':' + nodes.map((n) => n.textContent).join('|'); // not the measured widths: placing caps them
    if (G.marginSig !== sig) { G.marginSig = sig; fitMargins(c, items); return; } // re-fit zoom; the next frame places with it
    const placedM = G.slots || []; // fixed slots (fitMargins); only the leader lines follow the moving ships
    let svg = labsEl.querySelector('svg.leaders'); if (!svg) { svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'leaders'); svg.setAttribute('aria-hidden', 'true'); labsEl.prepend(svg); }
    let lines = '';
    for (const b of placedM) {
      const it = items.find((x) => x.key === b.key); if (!it) continue; it.n.style.left = ((b.x1 + b.x2) / 2) + 'px'; it.n.style.top = b.y1 + 'px'; it.n.style.maxWidth = (b.x2 - b.x1 + 2) + 'px'; if (b.side !== 't') { it.n.style.width = (b.x2 - b.x1) + 'px'; it.n.style.minHeight = (b.y2 - b.y1) + 'px'; } // equal-size cards (Eric's sample); +2 because offsetWidth rounds down
      const ex = b.side === 'l' ? b.x2 : b.side === 'r' ? b.x1 : (b.x1 + b.x2) / 2, ey = b.side === 't' ? b.y2 : b.side === 'b' ? b.y1 : (b.y1 + b.y2) / 2;
      lines += `<line class="k-${b.key}" x1="${ex.toFixed(1)}" y1="${ey.toFixed(1)}" x2="${it.ax.toFixed(1)}" y2="${it.ay.toFixed(1)}"/><circle class="k-${b.key}" cx="${it.ax.toFixed(1)}" cy="${it.ay.toFixed(1)}" r="${b.side === 'b' ? 4 : 2.2}"/>`;
    }
    svg.innerHTML = lines;
    const vb = vehicleBoxes(c, proj);
    // a cinematic close-up can swing a ship under a fixed panel: fade that panel so the ship stays visible
    for (const b of placedM) { const it = items.find((x) => x.key === b.key); if (it) it.n.classList.toggle('over-vehicle', vb.some((v) => LL.intersects(b, v))); }
    window.__orbitalLayout = {labels: placedM.map((b) => ({key: b.key, side: b.side, x1: b.x1, x2: b.x2, y1: b.y1, y2: b.y2})), vehicles: vb}; // read by the layout check
  }

  /* ============================== 2D fallback ============================== */
  function buildFallback() {
    const st = document.getElementById('stage'); document.getElementById('gl').hidden = true; document.getElementById('labels').hidden = true;
    const fb = el('div', 'fallback'); fb.id = 'fallback'; st.insertBefore(fb, st.querySelector('.stagebar'));
    fb.append(el('div', 'note', '3D view unavailable in this browser (WebGL did not start). Every station still works below.'));
    renderFallback();
  }
  function renderFallback() {
    const fb = document.getElementById('fallback'); if (!fb) return;
    [...fb.querySelectorAll('.fbcard')].forEach(n => n.remove());
    for (const id of STATIONS.concat(['agent4'])) { const a = agents[id], s = agentState(a); const c = el('button', 'fbcard'); c.type = 'button'; c.onclick = () => openTarget(id === 'agent4' ? {kind: 'review'} : {kind: 'agent', id}); c.append(el('strong', null, agentName(id)), el('span', 'note', (a && a.role) || ''), el('span', 'status st-' + s.st, STAT_TXT[s.st])); fb.append(c); }
    for (const [k, n] of [['gate', 'Eric approval'], ['bay', 'Max (Grok Bot)']]) { const c = el('button', 'fbcard'); c.type = 'button'; c.onclick = () => openTarget({kind: k}); c.append(el('strong', null, n)); fb.append(c); }
  }

  /* ============================== render: stations, rail, mission ============================== */
  function renderStations() {
    let work = 0;
    for (const id of STATIONS.concat(['agent4'])) {
      const a = agents[id], {st, why} = agentState(a); if (st === 'working') work++;
      if (id !== 'agent4') {
        setShipState(id, st); // Design & Output owns how offline/working look; ambient.js already rests an unknown state
        const lab = document.querySelector('#labels .lab3d[data-key="' + id + '"]'); if (!lab) continue;
        lab.dataset.state = st;
        lab.querySelector('.who').textContent = agentName(id);
        lab.querySelector('.nm').textContent = a ? (a.role || '') : 'No report';
        const fullJob = st === 'unknown' ? ((a && a.job) || why || 'No report') : (a.job || 'No current assignment reported');
        const ago = a && a.source === 'github' && st !== 'unknown' ? ' \u00b7 pushed ' + relAgo(a.updated) : '';
        const shortJob = fullJob.length > 44 ? fullJob.slice(0, 43) + '\u2026' : fullJob;
        const via = a && a.source === 'channel'; lab.querySelector('.job').textContent = (via ? 'via Max (Grok Bot) \u00b7 ' : '') + (ago ? relAgo(a.updated) + ' \u00b7 ' : '') + shortJob; lab.title = agentName(id) + ': ' + fullJob + ago + (via ? ' (reported via Max (Grok Bot), not verified)' : ''); // age first: a clipped line loses title, never the age
        const work = LL.hasWorkLine(a, st); lab.classList.toggle('nowork', !work); if (!work) lab.querySelector('.job').textContent = ''; // full text stays in the title and drawer
        const s = lab.querySelector('.st'); s.className = 'status st st-' + st; s.textContent = STAT_TXT[st];
        let w = lab.querySelector('.warnline'); if (st === 'blocked') { if (!w) { w = el('span', 'warnline'); lab.append(w); } w.textContent = 'Blocked: ' + (a.blocker || 'reason not reported'); } else if (w) w.remove();
        lab.setAttribute('aria-label', `${agentName(id)}: ${STAT_TXT[st]}. ${fullJob}${ago}`); lab.classList.toggle('blocked', st === 'blocked');
      }
    }
    const inReview = items.filter(i => phaseOf(i) === 'review').length;
    const cr = codexRoll(codex);
    const rl = document.querySelector('#labels .lab3d[data-key="review"] .st'); if (rl) { rl.className = 'status st st-' + cr.st; rl.textContent = cr.txt; }
    if (G.ok) { G.docks.review.scan.visible = inReview > 0; G.sweep.visible = inReview > 0; }
    const n = items.filter(i => phaseOf(i) === 'eric').length;
    const gl = document.querySelector('#labels .lab3d[data-key="gate"] .job'); if (gl) gl.textContent = NA.plaqueText(WAITING, batch);
    if (G.ok) { const gd = G.docks.gate; gd.lit = n > 0; gd.gateMat.color.set(n > 0 ? 0xffb547 : 0x6b4a14); if (!n) { gd.hexInner.material.opacity = 0; gd.gateLight.intensity = 0; } }
    renderNeeds();
    renderFallback(); if (G.ok) G.dirty = true;
  }
  function ghRows(host, limit) {
    if (!gh) { host.append(el('div', 'note', 'GitHub state isn’t on the feed yet. Max (Grok Bot) writes it.')); return; }
    if (gh.ok === false) { host.append(el('div', 'result bad', 'GitHub unreachable at the last check' + (gh.error ? ': ' + String(gh.error).slice(0, 120) : '') + '. Showing nothing as current.')); return; }
    if (!ghFresh()) host.append(el('div', 'result bad', 'GitHub data not refreshed since ' + fmtTime(gh.checked_at) + ' ' + fmtDay(gh.checked_at) + '. Treat it as old.'));
    const open = Array.isArray(gh.open) ? [...gh.open].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))) : [];
    for (const o of open.slice(0, limit || 99)) {
      const st = prStage(o.number); const r = el('a', 'q'); r.href = 'https://github.com/ecoffie/market-assassin/pull/' + Number(o.number); r.target = '_blank'; r.rel = 'noopener';
      const t = el('span', 't', String(o.title || '')); const v = o.verify === 'success' ? 'verify green' : o.verify === 'failure' ? 'verify failed' : o.verify ? 'verify ' + String(o.verify) : 'verify not reported';
      t.append(el('small', null, (o.head ? String(o.head).slice(0, 8) + ' · ' : '') + v)); r.append(el('span', 'pr', '#' + Number(o.number)), t, el('span', 'tag ' + STAGE_CLS[st], STAGE_LABEL[st])); host.append(r);
    }
    const merged = Array.isArray(gh.merged) ? gh.merged : [];
    if (merged.length) { host.append(el('div', 'note', 'Merged in the last 24h')); for (const m of merged) { const st = prStage(m.number); const r = el('div', 'q'); const t = el('span', 't', String(m.title || '')); t.append(el('small', null, (m.merge_sha ? String(m.merge_sha).slice(0, 8) : '') + (m.in_prod === true ? ' · in production' : ' · not in production yet'))); r.append(el('span', 'pr', '#' + Number(m.number)), t, el('span', 'tag ' + STAGE_CLS[st], STAGE_LABEL[st])); host.append(r); } }
    if (!open.length && !merged.length) host.append(el('div', 'note', 'No open or recently merged PRs.'));
  }
  const APPROVAL_TEXT = {approved: 'Owner approval recorded on this commit', declined: 'Owner declined this commit', none: 'No owner approval on this commit', unknown: 'Owner approval was not read'};
  function headFor(pr) {
    const n = prNum(pr);
    const it = items.find(i => prNum(i.pr) === n && i.head_sha);
    if (it) return { pr: n, sha: it.head_sha, state: it.owner_approval || 'unknown' };
    const o = gh && Array.isArray(gh.open) ? gh.open.find(x => x.number === n) : null;
    return { pr: n, sha: o && o.head ? o.head : null, state: o && o.owner_approval ? o.owner_approval : 'unknown' };
  }
  function approvalControls(pr) {
    const info = headFor(pr);
    const wrap = el('div');
    wrap.append(el('div', 'note', APPROVAL_TEXT[info.state] || APPROVAL_TEXT.unknown));
    if (!info.sha || !info.pr) { wrap.append(el('div', 'note', 'No head SHA on this item yet.')); return wrap; }
    const row = el('div', 'row');
    const ok = el('button', 'btn pri', 'Approve'); ok.type = 'button';
    const no = el('button', 'btn', 'Decline'); no.type = 'button';
    const res = el('div', 'result info'); res.hidden = true;
    const go = async (decision) => {
      if (!ownerApprove) { res.hidden = false; res.className = 'result bad'; res.textContent = 'Approval is not wired on this page.'; return; }
      ok.disabled = no.disabled = true;
      try {
        const r = await ownerApprove({ pr: info.pr, head_sha: info.sha, decision });
        res.hidden = false; res.className = 'result ' + (r && r.ok ? 'ok' : 'bad'); res.textContent = (r && r.message) || 'No response';
      } catch (e) { res.hidden = false; res.className = 'result bad'; res.textContent = 'The approve route did not answer.'; }
      finally { ok.disabled = no.disabled = false; }
    };
    ok.onclick = () => go('approve'); no.onclick = () => go('decline');
    row.append(ok, no); wrap.append(row, res); return wrap;
  }
  function batchCard(host) {
    if (!batch || !Array.isArray(batch.items) || !batch.items.length || !(typeof WAITING === 'number' && WAITING > 0)) return; // a stale or unreported batch is not shown as waiting
    const c = el('div', 'card amber');
    c.append(el('strong', null, String(batch.title || 'Morning batch')));
    // never 'approved' from the board's own data: owner approval is the GitHub check on the commit (orbital_status is not evidence)
    c.append(el('div', 'note', 'Owner approval is the GitHub check on this commit.'));
    const ul = el('ul'); for (const b of batch.items) { const n = prNum(b.pr); const li = el('li'); li.append(document.createTextNode((n ? '#' + n + ' ' : '') + String(b.title || ''))); if (n) { const st = prStage(n); li.append(document.createTextNode(' '), el('span', 'tag ' + STAGE_CLS[st], STAGE_LABEL[st])); } li.append(approvalControls(b.pr)); ul.append(li); }
    c.append(ul);
    if (batch.note) c.append(el('div', 'note', String(batch.note)));
    host.append(c);
  }
  let shippedShown = null; // the server's count only: a local +1 per banner drifted upward (77 -> 135) when merges were re-announced
  const cnt = (v) => (typeof v === 'number' && isFinite(v) ? String(v) : '—'); // missing is "—", never 0
  function renderCounts(fromSnapshot) {
    const c = gh && gh.counts && typeof gh.counts === 'object' ? gh.counts : null;
    shippedShown = c && typeof c.shipped_today_et === 'number' ? c.shipped_today_et : null;
    document.getElementById('shToday').textContent = cnt(shippedShown); document.getElementById('shipHint').title = LB.SHIPPED_TODAY_DEF; renderOps();
  }
  function renderGh() {
    renderCounts(false);
    const dot = document.getElementById('ghDot'), txt = document.getElementById('ghTxt'), pd = document.getElementById('prodDot'), pt = document.getElementById('prodTxt');
    dot.className = 'dot'; pd.className = 'dot';
    if (!gh) { txt.textContent = 'GitHub: waiting for feed'; pt.textContent = 'Production: unknown'; return; }
    if (gh.ok === false) { dot.classList.add('warn'); dot.style.background = 'var(--red)'; txt.textContent = 'GitHub unreachable'; }
    else if (!ghFresh()) { dot.classList.add('warn'); dot.style.background = ''; txt.textContent = 'GitHub data old · ' + fmtTime(gh.checked_at); }
    else { dot.classList.add('live'); dot.style.background = ''; txt.textContent = 'GitHub · ' + fmtTime(gh.checked_at); }
    const pf = gh.prod_sha && isFinite(Date.parse(gh.prod_checked_at || '')) && Date.now() - Date.parse(gh.prod_checked_at) < GH_FRESH_MS;
    if (gh.prod_sha && pf) { pd.classList.add('live'); pt.textContent = 'Production ' + String(gh.prod_sha).slice(0, 8); }
    else if (gh.prod_sha) { pd.classList.add('warn'); pt.textContent = 'Production ' + String(gh.prod_sha).slice(0, 8) + ' · not rechecked'; }
    else { pt.textContent = gh.prod_error ? 'Production unverified' : 'Production: unknown'; }
  }
  function onGh(next) {
    gh = next;
    // rocket only on a real transition to "production contains the merge"; the first snapshot after load only records
    const nowLive = new Set((gh && Array.isArray(gh.merged) ? gh.merged : []).filter(m => m.in_prod === true).map(m => m.number));
    for (const ev of LB.diffMerged(liveSeen, gh && gh.merged, PAGE_START)) { if (ev.kind === 'live') { launchRocket(); cineEvent('bay', '#' + ev.number + ' is live'); } banners.push(LB.bannerFor(ev, new Date())); }
    ghLiveSeen = nowLive; ghFirst = false;
    renderCounts(true); renderGh(); renderQueue(); renderDesk(); renderPanelAgain();
  }
  function blockerList() {
    const out = [];
    for (const id of ALL_AGENTS) { const a = agents[id]; if (agentState(a).st === 'blocked') out.push({kind: 'agent', id, text: agentName(id) + ': ' + (a.blocker || 'reason not reported')}); }
    for (const it of items) if (it.blocker && phaseOf(it) !== 'live') out.push({kind: 'item', id: it.id, text: (it.pr ? it.pr + ' ' : '') + (it.title || it.id) + ': ' + it.blocker});
    return out;
  }
  const safeStore = () => { try { return localStorage; } catch (e) { return null; } };
  const notif = () => (typeof Notification !== 'undefined' ? Notification : null);
  function renderAlertsBtn() {
    const b = document.getElementById('alertsBtn'), o = NA.alertsOffer(notif()), on = NA.alertsEnabled(notif(), safeStore());
    b.hidden = o === 'unsupported' || o === 'blocked'; b.textContent = on ? 'Alerts on' : 'Enable alerts'; b.disabled = on; b.setAttribute('aria-pressed', String(on));
  }
  function renderWaiting() {
    const mac = MAC === 'pending', n = NA.combineNeeds(WAITING, MAC), on = typeof n === 'number' && n > 0; // batch + a pending Mac prompt; unknown stays null
    const pill = document.getElementById('needsPill'); pill.classList.toggle('alert', on);
    const ll = document.querySelector('#labels .lab3d[data-key="local"]'); if (ll) ll.classList.toggle('needs-eric', mac);
    document.getElementById('cEric').textContent = n == null ? '\u2014' : String(n);
    pill.title = n == null ? NOT_REPORTED : !on ? 'None reported waiting' : mac ? 'Allow the waiting step on your Mac: ' + (NA.macAlertText(agents) || '') + (WAITING ? ' \u00b7 ' + NA.alertText(WAITING, batch) : '') : NA.alertText(n, batch);
    const rb = document.getElementById('rbLink'); rb.hidden = true; rb.removeAttribute('href'); rb.classList.remove('am');
    document.title = NA.titleFor(BASE_TITLE, n);
    const bl = document.querySelector('#labels .lab3d[data-key="bay"]'); if (bl) { bl.querySelector('.nm').textContent = NA.bayLabel(n); bl.classList.toggle('waiting', on); bl.setAttribute('aria-label', NA.bayLabel(n) + '. Opens the Max (Grok Bot) drawer.'); }
    renderAlertsBtn(); if (G.ok) G.dirty = true;
  }
  // once per poll, after the batch is read: toast + optional notification only when the count rises while the page is open
  function onWaiting(n) {
    WAITING = n; const total = NA.combineNeeds(n, MAC);
    const r = NA.nextAlert(waitPrev, total, waitPrimed); waitPrev = r.prev; waitPrimed = true;
    renderWaiting();
    if (r.alert) { const mt = MAC === 'pending' ? NA.macAlertText(agents) : null; const m = mt ? 'Allow on your Mac: ' + mt : NA.alertText(n, batch); toast(m); NA.notify(notif(), safeStore(), m); }
  }
  function renderNeeds() {
    const n = items.filter(i => phaseOf(i) === 'eric').length; renderWaiting();
    const bp = batch && Array.isArray(batch.items) && batch.items.length && batch.approved !== true ? batch.items.length : 0;
    document.getElementById('cBatch').textContent = ''; // the Needs you count IS the fresh batch (renderWaiting)
    const b = blockerList().length; document.getElementById('cBlock').textContent = String(b);
    const d = document.getElementById('blockDot'); d.className = 'dot'; d.style.background = b ? 'var(--red)' : ''; if (!b) d.classList.add('live');
  }
  function panelBlockers(d) {
    const list = blockerList(); d.append(el('span', 'k', 'Blockers'), el('h3', null, list.length ? list.length + ' blocked' : 'Nothing blocked'));
    for (const b of list) { const r = el('div', 'card'); const a = el('a', null, b.text); a.href = '#'; a.onclick = (e) => { e.preventDefault(); openTarget(b.kind === 'agent' ? {kind: 'agent', id: b.id} : {kind: 'item', id: b.id}); }; r.append(a); d.append(r); }
  }
  function renderOps() {
    const c = gh && gh.counts && typeof gh.counts === 'object' ? gh.counts : null;
    const set = (idv, v) => { const n = document.getElementById(idv); if (n) n.textContent = v; };
    set('ops-today', cnt(shippedShown)); set('ops-7d', cnt(c && c.shipped_7d)); set('ops-30d', cnt(c && c.shipped_30d)); set('ops-reverts', cnt(c && c.reverts_30d)); set('riOps', cnt(shippedShown));
    set('opsFresh', gh && gh.checked_at ? fmtTime(gh.checked_at) : '—');
    const h = !gh ? 'GitHub and production: waiting for the feed.' : gh.ok === false ? 'GitHub unreachable at the last check.' : (ghFresh() ? 'GitHub checked ' + fmtTime(gh.checked_at) : 'GitHub data old (' + fmtTime(gh.checked_at) + ')') + ' · ' + (gh.prod_sha ? 'production ' + String(gh.prod_sha).slice(0, 8) : 'production unknown');
    set('opsHealth', h);
  }
  function renderQueue() {
    const q = document.getElementById('queue'); q.replaceChildren();
    q.append(el('div', 'note', 'GitHub (via Max (Grok Bot))')); ghRows(q, 12); q.append(el('div', 'note', 'Work items'));
    const order = {eric: 0, changes: 1, review: 2, checks: 3, release: 4, building: 5, queue: 6};
    const list = items.filter(i => phaseOf(i) !== 'live').sort((a, b) => (order[phaseOf(a)] ?? 9) - (order[phaseOf(b)] ?? 9));
    document.getElementById('qN').textContent = String(list.length);
    if (!list.length) q.append(el('div', 'note', 'No open work on the feed.'));
    for (const it of list) { const r = el('button', 'q'); r.type = 'button'; r.onclick = () => openTarget({kind: 'item', id: it.id}); const t = el('span', 't', it.title || it.id); t.append(el('small', null, it.agent || 'Unassigned')); r.append(el('span', 'pr', it.pr || '—'), t, el('span', 'tag ph-' + phaseOf(it), PHASE_LABEL[phaseOf(it)])); q.append(r); }
  }
  function renderLog() {
    const ol = document.getElementById('log'); ol.replaceChildren();
    const list = [...events].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 80);
    document.getElementById('logN').textContent = String(events.length); const rl = document.getElementById('riLog'); if (rl) rl.textContent = String(events.length);
    if (!list.length) { const li = el('li'); li.append(el('span'), el('span', 'note', 'No events on the feed yet.'), el('span')); ol.append(li); }
    for (const e of list) { const li = el('li'); li.append(el('span', 'ty ' + (e.type || inferType(e.text))), el('span', null, String(e.text || '')), el('time', null, fmtTime(e.at))); ol.append(li); }
  }
  function renderMission() {
    const box = document.getElementById('missionPanel'); box.replaceChildren();
    let it = selected && items.find(i => i.id === selected);
    if (!it) it = items.filter(i => phaseOf(i) === 'eric').sort((a, b) => String(b.moved || '').localeCompare(String(a.moved || '')))[0] || items.filter(i => phaseOf(i) !== 'live')[0];
    if (!it) { box.append(el('span', 'note', gh && gh.ok === false ? 'Work unknown: GitHub unreachable.' : 'No open PRs found.')); return; }
    const t = el('button', 'ttl', (it.pr ? it.pr + ' · ' : '') + (it.title || it.id)); t.type = 'button'; t.title = 'Open work item'; t.onclick = () => openTarget({kind: 'item', id: it.id});
    const steps = el('div', 'steps'); const idx = PHASES.findIndex(p => p.id === phaseOf(it));
    PHASES.forEach((p, i) => { const s2 = el('div', 'step' + (i < idx || phaseOf(it) === 'live' ? ' done' : i === idx ? ' now' : '')); s2.append(el('i'), el('span', null, p.name)); steps.append(s2); });
    box.append(t, steps);
  }
  /* ============================== Your desk (v3 workflow, unchanged behaviour) ============================== */
  function copyText(text, b) { try { navigator.clipboard.writeText(text).then(() => { b.textContent = 'Copied'; }, () => { b.textContent = 'Select the text to copy'; }); } catch (e) { b.textContent = 'Select the text to copy'; } }
  function wordsBox(text, label) { const cp = el('div', 'copy row'); cp.append(el('code', null, text)); const b = el('button', 'btn am', label || 'Copy'); b.type = 'button'; b.onclick = () => copyText(text, b); cp.append(b); return cp; }
  const sentDec = {};
  try { Object.assign(sentDec, JSON.parse(sessionStorage.getItem('orbital-sent') || '{}')); } catch (e) {}
  const keepSent = () => { try { sessionStorage.setItem('orbital-sent', JSON.stringify(sentDec)); } catch (e) {} };
  const errText = (e) => ({unavailable: 'Sending isn’t available in this view.', writers_only: 'Only editors of this page can send to Release Bay.', no_session: 'No Release Bay session is attached to this page right now.', off: 'Sending to Claude is turned off for this page.', not_granted: 'You declined this for the page.'})[e && e.code] || ((e && e.message) ? String(e.message).slice(0, 160) : 'Unknown error');
  async function sendToAgent4(anchorEl, text) {
    if (!comments) throw {code: 'unavailable'};
    const can = await comments.canSendToClaude(); if (can !== 'available') throw {code: can || 'unavailable'};
    const anchor = await comments.anchorFor(anchorEl);
    return comments.sendToClaude({anchor, text: text.slice(0, 3900)});
  }
  function decisionCard(it, host) {
    const c = el('div', 'card amber');
    c.append(el('strong', null, (it.pr ? it.pr + ' · ' : '') + (it.title || it.id)));
    if (it.why) c.append(el('div', 'note', 'Why you: ' + it.why));
    if (it.next) c.append(el('div', 'note', 'Then: ' + it.next));
    if (it.bucket === 'owner') {
      const line = (k, v) => c.append(el('div', 'note', k + ': ' + (v ? String(v) : '—')));
      line('Customer benefit', it.customer_benefit);
      line('Business risk', it.business_risk);
      line('Why your approval', it.approval_reason || it.tier_reason);
      line('Outstanding', it.outstanding && it.outstanding.length ? it.outstanding.join('; ') : 'None');
    }
    c.append(approvalControls(it.pr));
    host.append(c);
  }
  function taskCard(t, host) {
    const c = el('div', 'card');
    c.append(el('strong', null, t.title || t.id));
    if (t.note) c.append(el('div', 'note', t.note));
    c.append(el('span', 'tag ' + (t.status === 'waiting' || !t.status ? 'ph-eric' : 'ph-live'), t.status === 'sent' ? 'Reply sent to Release Bay' : t.status === 'done' ? 'Done' : 'Waiting for Claude Local'));
    if (t.paste) { const pre = el('pre', 'pre', t.paste); const b = el('button', 'btn', 'Copy for Claude Local'); b.type = 'button'; b.onclick = () => copyText(t.paste, b); const r = el('div', 'row'); r.append(b); c.append(pre, r); }
    if (t.status !== 'done') {
      const ta = el('textarea'); ta.id = 'r-' + t.id; ta.placeholder = 'Paste Claude Local’s reply here';
      const go = el('button', 'btn pri', 'Send to Release Bay'); go.type = 'button'; const res = el('div', 'result info'); res.hidden = true;
      go.onclick = async () => {
        const text = ta.value.trim(); if (!text) { ta.focus(); return; }
        try { await dbRef.doc('local_results/' + t.id).set({text: text.slice(0, 200000), at: nowIso()}); } catch (e) { res.hidden = false; res.className = 'result bad'; res.textContent = 'Could not save the reply on the page. Paste it into your chat with Release Bay instead.'; return; }
        const cut = text.length > 3500; const body = 'RESULT ' + t.id + ': ' + text.slice(0, 3500) + (cut ? ' … (full text saved on the page)' : '');
        try { await sendToAgent4(c, body); await dbRef.doc('local_tasks/' + t.id).update({status: 'sent'}); res.hidden = false; res.className = 'result ok'; res.textContent = 'Sent to Release Bay. Waiting for it to act.'; }
        catch (e) { res.hidden = false; res.className = 'result bad'; res.textContent = 'Saved on the page, but sending failed: ' + errText(e) + ' Tell Release Bay in chat: “result saved for ' + t.id + '”.'; }
      };
      const goRow = el('div', 'row'); goRow.append(go); c.append(ta, goRow, res);
    }
    host.append(c);
  }
  function renderDesk() {
    const box = document.getElementById('desk'); box.replaceChildren(); batchCard(box);
    const dec = items.filter(i => i.bucket === 'owner');
    const tasks = localTasks.filter(t => t.status !== 'done').sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
    document.getElementById('deskN').textContent = String(dec.length + tasks.filter(t => t.status !== 'sent').length);
    if (!NEEDS_REPORTED) box.append(el('div', 'note', NOT_REPORTED + '.'));
    else if (!dec.length && !tasks.length) box.append(el('div', 'note', 'Nothing needs you right now.'));
    dec.forEach(it => decisionCard(it, box));
    if (tasks.length) { const h = el('div', 'row'); h.append(el('span', 'note', 'Claude Local hand-offs: ' + tasks.length)); const b = el('button', 'btn', 'Open hand-offs'); b.type = 'button'; b.onclick = () => openTarget({kind: 'local'}); h.append(b); box.append(h); }
  }
  function renderFleetStrip() {
    const box = document.getElementById('consolePanel'); box.replaceChildren();
    for (const id of CORE.concat(['watcher', 'reviewerA', 'reviewerB', 'agent4'])) { const s2 = agentState(agents[id]); const c = el('button', 'hchip'); c.type = 'button'; const fromRow = id === 'reviewerA' || id === 'reviewerB'; const job = fromRow && agents[id] && agents[id].source !== 'github' && agents[id].job ? String(agents[id].job) : ''; c.title = agentName(id) + ': ' + (fromRow ? (job || STAT_TXT[s2.st]) : STAT_TXT[s2.st]); const dot = el('i'); dot.style.background = '#' + STATE_COLOR[s2.st].toString(16).padStart(6, '0'); c.append(dot, document.createTextNode(STATION_CHIPS[id] || id)); c.onclick = () => openTarget(id === 'agent4' ? {kind: 'review'} : {kind: 'agent', id}); box.append(c); }
    const set = (idv, v) => { const n = document.getElementById(idv); if (n) n.textContent = String(v); };
    set('riDesk', NEEDS_REPORTED ? items.filter(i => phaseOf(i) === 'eric').length + localTasks.filter(t => t.status !== 'done' && t.status !== 'sent').length : '\u2014');
    set('riQ', items.filter(i => phaseOf(i) !== 'live').length); set('riLog', events.length); set('riLocal', '\u2014'); // Claude Local hand-offs are not reported to Orbital
  }

  /* ============================== panels ============================== */
  const sec = (d, k, nodes) => { const s = el('div', 'sec'); s.append(el('span', 'k', k)); for (const n of [].concat(nodes)) s.append(typeof n === 'string' ? el('div', null, n) : n); d.append(s); return s; };
  const itemList = (list) => { if (!list.length) return el('div', 'note', 'None on the feed.'); const ul = el('ul'); for (const it of list) { const li = el('li'); const a = el('a', null, (it.pr ? it.pr + ' · ' : '') + (it.title || it.id)); a.href = '#'; a.onclick = (e) => { e.preventDefault(); openTarget({kind: 'item', id: it.id}); }; li.append(a, document.createTextNode(' · ' + PHASE_LABEL[phaseOf(it)])); ul.append(li); } return ul; };
  const evFor = (pred) => { const l = events.filter(pred).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8); if (!l.length) return el('div', 'note', 'No events.'); const ul = el('ul'); for (const e of l) ul.append(el('li', null, fmtTime(e.at) + ' · ' + e.text)); return ul; };
  function panelAgent(d, id) {
    const a = agents[id], {st, why} = agentState(a);
    d.append(el('span', 'k', agentName(id)), el('h3', null, a ? (a.role || '') : 'No report'), el('span', 'status st-' + st, STAT_TXT[st]));
    sec(d, 'Current assignment', (st === 'unknown' ? ((a && a.job) || why) : (a.job || 'Standby')) + (a && a.source === 'github' && st !== 'unknown' ? ' \u00b7 pushed ' + relAgo(a.updated) : ''));
    if (a && a.blocker) sec(d, 'Blocker', a.blocker);
    if (a && a.depends) sec(d, 'Waiting on', a.depends);
    sec(d, 'Open work', itemList(items.filter(i => stationOf(i) === id && phaseOf(i) !== 'live')));
    sec(d, 'Shipped (production check passed)', itemList(items.filter(i => stationOf(i) === id && phaseOf(i) === 'live')));
    const name = agentName(id); sec(d, 'Recent activity (feed)', evFor(e => e.from === id || e.to === id || String(e.text).includes(name)));
    sec(d, 'Last report', a ? fmtTime(a.updated) + ' ' + fmtDay(a.updated) : '—');
    sec(d, 'Talking to ' + name, el('div', 'note', id === 'local' ? 'Claude Local runs on your Mac; its jobs are hand-off cards (copy, run, paste the reply back).' : name + '’s reports appear here as they land on the feed.'));
  }
  function panelItem(d, idv) {
    const it = items.find(i => i.id === idv); if (!it) { d.append(el('div', 'note', 'This item is no longer on the feed.')); return; }
    selected = idv; renderMission();
    d.append(el('span', 'k', it.agent || 'Unassigned'), el('h3', null, it.title || it.id));
    const pl = prLink(it.pr); sec(d, 'Pull request', pl ? [pl, el('div', 'note', 'Owner approval shown here is the GitHub check on this commit.')] : 'No PR on this item.');
    sec(d, 'Phase', el('span', 'tag ph-' + phaseOf(it), PHASE_LABEL[phaseOf(it)]));
    sec(d, 'Production status', stageText(it));
    sec(d, 'Checks', it.checks || 'Not reported on the feed.');
    sec(d, 'Review findings', it.review || 'No review recorded on the feed.');
    if (it.blocker) sec(d, 'Blocker', it.blocker);
    if (it.why) sec(d, 'Why it needs you', it.why);
    if (it.next) sec(d, 'Next action', it.next);
    sec(d, 'Moved', fmtTime(it.moved) + ' ' + fmtDay(it.moved));
    if (phaseOf(it) === 'eric') { const host = el('div'); decisionCard(it, host); sec(d, 'Your decision', host); }
  }
  function codexRoll(c) {
    const roll = c && c.rollup;
    if (roll === 'assigned') return {st: 'waiting', txt: 'Assigned'};
    if (roll === 'working' || roll === 'blocked') return {st: roll, txt: STAT_TXT[roll]};
    if (roll === 'inactive') return {st: 'unknown', txt: 'No active assignment'};
    return {st: 'unknown', txt: STAT_TXT.unknown};
  }
  function codexField(v, empty) {
    if (v && v.unknown) return 'unknown. ' + v.reason;
    if (v && v.at) return v.at + ' · ' + v.source;
    if (Array.isArray(v)) return v.length ? v.join('; ') : empty;
    return empty;
  }
  function codexLaneNodes(lane) {
    const nodes = [el('div', null, 'State: ' + (lane.state === 'assigned' ? 'Assigned' : lane.state === 'inactive' ? 'No active assignment' : lane.state === 'working' ? 'Working' : lane.state === 'blocked' ? 'Blocked' : 'Status unknown'))];
    if (lane.reason) nodes.push(el('div', 'note', String(lane.reason)));
    const ul = el('ul');
    const list = Array.isArray(lane.assignments) ? lane.assignments : [];
    if (!list.length) nodes.push(el('div', 'note', 'No current assignment in the events that were read.'));
    else { for (const a of list) { const li = el('li'); const text = (a.kind === 'issue' ? 'Issue #' : 'PR #') + a.number + (a.title ? ' · ' + a.title : ''); if (a.url) { const link = el('a', null, text); link.href = a.url; link.target = '_blank'; link.rel = 'noopener'; li.append(link); } else li.textContent = text; ul.append(li); } nodes.push(ul); }
    nodes.push(el('div', null, 'Last confirmed activity: ' + codexField(lane.activity, 'none in the events that were read.')));
    nodes.push(el('div', null, 'Blockers: ' + codexField(lane.blockers, 'none in the events that were read.')));
    if (lane.evidence && lane.evidence.unknown) nodes.push(el('div', null, 'Completion evidence: unknown. ' + lane.evidence.reason));
    else if (Array.isArray(lane.evidence) && lane.evidence.length) { const ev = el('ul'); for (const e of lane.evidence) { const li = el('li'); const text = e.kind + ' ' + e.ref; if (e.url) { const link = el('a', null, text); link.href = e.url; link.target = '_blank'; link.rel = 'noopener'; li.append(link); } else li.textContent = text; ev.append(li); } nodes.push(ev); }
    else nodes.push(el('div', null, 'Completion evidence: none in the events that were read.'));
    if (Array.isArray(lane.unsupported)) for (const u of lane.unsupported) nodes.push(el('div', 'note', u.field + ': unknown. ' + u.reason));
    return nodes;
  }
  function panelReview(d) {
    const cr = codexRoll(codex);
    d.append(el('span', 'k', 'Codex'), el('h3', null, 'Three lanes'), el('span', 'status st-' + cr.st, cr.txt));
    if (!codex || !Array.isArray(codex.lanes)) sec(d, 'Lanes', 'Codex lanes were not on the feed.');
    else for (const lane of codex.lanes) sec(d, lane.name, codexLaneNodes(lane));
    const a4 = agents.agent4, s = agentState(a4);
    sec(d, 'Release Bay', s.st === 'unknown' ? s.why : ((a4 && a4.job) || 'Standby'));
    sec(d, 'In review', itemList(items.filter(i => phaseOf(i) === 'review')));
    const f = items.filter(i => i.review && phaseOf(i) !== 'live'); const ul = el('ul'); f.forEach(i => ul.append(el('li', null, (i.pr || i.title) + ': ' + i.review)));
    sec(d, 'Findings', f.length ? ul : el('div', 'note', 'No open findings on the feed.'));
    sec(d, 'Changes requested', itemList(items.filter(i => phaseOf(i) === 'changes')));
    sec(d, 'Approved, waiting for your word', itemList(items.filter(i => phaseOf(i) === 'eric')));
  }
  function panelGate(d) {
    const list = items.filter(i => phaseOf(i) === 'eric'); batchCard(d);
    d.append(el('span', 'k', 'Approval checkpoint'), el('h3', null, !NEEDS_REPORTED ? NOT_REPORTED : list.length ? `${list.length} reported for your decision` : 'None reported waiting on you'));
    for (const it of list) decisionCard(it, d);
    d.append(el('div', 'note', 'Approve or Decline records owner approval on this commit. This board is not the approval.'));
  }
  function panelBay(d) {
    if (typeof WAITING === 'number' && WAITING > 0) { d.append(el('span', 'k', 'Waiting for Eric'), el('h3', null, NA.bayLabel(WAITING))); batchCard(d); }
    const rel = items.filter(i => phaseOf(i) === 'release'), live = items.filter(i => phaseOf(i) === 'live').sort((a, b) => String(b.moved).localeCompare(String(a.moved)));
    d.append(el('span', 'k', 'Max (Grok Bot)'), el('h3', null, 'Deployments and verification'));
    sec(d, 'Releasing now (approved, merging)', itemList(rel));
    const ul = el('ul'); live.slice(0, 25).forEach(i => { const li = el('li'); li.append(document.createTextNode(`${i.pr || ''} ${i.title || ''} · ${fmtTime(i.moved)} `)); li.append(el('span', 'tag ' + (i.verified === 'customer' ? 'ph-live' : 'ph-eric'), i.verified === 'customer' ? 'customer outcome verified' : 'customer validation outstanding')); ul.append(li); });
    sec(d, 'Live: production check passed', live.length ? ul : el('div', 'note', 'None on the feed.'));
    const out = live.filter(i => i.verified !== 'customer').length; sec(d, 'Customer-facing validation', out ? `${out} shipped change${out === 1 ? '' : 's'} not yet confirmed with a real customer outcome. Merged and deployed is not the same as working for customers.` : 'All shipped items on the feed have a verified customer outcome.');
    d.append(el('div', 'note', '“Production check passed” means the release runner confirmed production serves the merge commit and its checks passed.'));
  }
  function panelFleet(d) { d.append(el('span', 'k', 'Station hub'), el('h3', null, 'Fleet overview')); for (const id of ALL_AGENTS) { const a = agents[id], s = agentState(a); const r = el('div', 'row'); const b = el('button', 'btn ghost', agentName(id)); b.type = 'button'; b.onclick = () => openTarget(id === 'agent4' ? {kind: 'review'} : {kind: 'agent', id}); r.append(b, el('span', 'status st-' + s.st, STAT_TXT[s.st]), el('span', 'note', s.st === 'unknown' ? s.why : ((a && a.job) || ''))); d.append(r); } d.append(el('div', 'note', 'Workstreams are independent. Lanes show where work moves; they are not dependencies.')); }
  function panelLocal(d) {
    d.append(el('span', 'k', 'Claude Local'), el('h3', null, 'Steps that run on your Mac'));
    d.append(el('div', 'note', 'Copy each step into Claude Local, run it, then paste its reply in the card and press Send to Release Bay.'));
    const list = [...localTasks].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
    if (!list.length) d.append(el('div', 'note', 'No steps waiting.'));
    list.forEach(t => taskCard(t, d));
  }
  function panelHistory(d) {
    d.append(el('span', 'k', 'Record'), el('h3', null, 'History'));
    d.append(el('div', 'note', 'Decisions, reviews, releases and blockers as Max (Grok Bot) recorded them on the feed, newest first.'));
    const byDay = new Map(); for (const e of [...events].sort((a, b) => String(b.at).localeCompare(String(a.at)))) { const k = fmtDay(e.at) || 'undated'; if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(e); }
    if (!byDay.size) d.append(el('div', 'note', 'No events on the feed yet.'));
    for (const [day, list] of byDay) { const ul = el('ul'); for (const e of list) ul.append(el('li', null, fmtTime(e.at) + ' · ' + (e.type || inferType(e.text)) + ' · ' + e.text)); sec(d, day, ul); }
  }
  function panelQueue(d) { d.append(el('span', 'k', 'PRs and work'), el('h3', null, 'Open work')); sec(d, 'GitHub (via Max (Grok Bot))', (() => { const h = el('div', 'queue'); h.style.maxHeight = 'none'; ghRows(h); return h; })()); const host = el('div', 'queue'); host.style.maxHeight = 'none'; d.append(host); const order = {eric: 0, changes: 1, review: 2, checks: 3, release: 4, building: 5, queue: 6}; for (const it of items.filter(i => phaseOf(i) !== 'live').sort((a, b) => (order[phaseOf(a)] ?? 9) - (order[phaseOf(b)] ?? 9))) { const r = el('button', 'q'); r.type = 'button'; r.onclick = () => openTarget({kind: 'item', id: it.id}); const t = el('span', 't', it.title || it.id); t.append(el('small', null, it.agent || 'Unassigned')); r.append(el('span', 'pr', it.pr || '—'), t, el('span', 'tag ph-' + phaseOf(it), PHASE_LABEL[phaseOf(it)])); host.append(r); } }
  function panelLog(d) { d.append(el('span', 'k', 'Live'), el('h3', null, 'Event log')); const ol = el('ol', 'log'); ol.style.maxHeight = 'none'; for (const e of [...events].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 120)) { const li = el('li'); li.append(el('span', 'ty ' + (e.type || inferType(e.text))), el('span', null, String(e.text || '')), el('time', null, fmtTime(e.at))); ol.append(li); } d.append(ol); }
  function panelCluster(d, ids) { const set = new Set(String(ids || '').split(',')); const list = items.filter(i => set.has(i.id)); d.append(el('span', 'k', 'Grouped cargo'), el('h3', null, `${list.length} work items here`)); sec(d, 'Items', itemList(list)); }
  const PANELS = {blockers: panelBlockers, cluster: panelCluster, queue: panelQueue, log: panelLog, agent: panelAgent, item: panelItem, review: panelReview, gate: panelGate, bay: panelBay, fleet: panelFleet, local: panelLocal, history: panelHistory};

  function openTarget(t) {
    currentPanel = t;
    if (document.getElementById('app').classList.contains('ws')) { renderWorkspace(); return; }
    const dr = document.getElementById('drawer'); dr.replaceChildren(); dr.hidden = false;
    const x = el('button', 'btn close', 'Close'); x.type = 'button'; x.onclick = () => { dr.hidden = true; currentPanel = null; }; dr.append(x);
    const p = el('div', 'pnl'); dr.append(p); (PANELS[t.kind] || panelFleet)(p, t.id);
  }
  function renderPanelAgain() { if (!currentPanel) return; const ws = document.getElementById('app').classList.contains('ws'); if (ws) renderWorkspace(); else { const dr = document.getElementById('drawer'); if (!dr.hidden) { const active = document.activeElement; if (active && active.tagName === 'TEXTAREA' && dr.contains(active) && active.value) return; openTarget(currentPanel); } } }

  /* ============================== workspace mode ============================== */
  function renderWorkspace() {
    const nav = document.getElementById('wsnav'); nav.replaceChildren();
    const add = (label, t, n) => { const b = el('button', 'navi' + (currentPanel && currentPanel.kind === t.kind && currentPanel.id === t.id ? ' on' : '')); b.type = 'button'; b.append(el('span', null, label)); if (n != null) b.append(el('span', 'mono', String(n))); b.onclick = () => { currentPanel = t; renderWorkspace(); }; nav.append(b); };
    nav.append(el('h4', null, 'Work'));
    add('Your desk: decisions', {kind: 'gate'}, items.filter(i => phaseOf(i) === 'eric').length);
    add('Claude Local hand-offs', {kind: 'local'}, localTasks.filter(t => t.status !== 'done').length);
    add('History', {kind: 'history'});
    nav.append(el('h4', null, 'Agents'));
    for (const id of STATIONS) add(agentName(id) + ' · ' + STAT_TXT[agentState(agents[id]).st], {kind: 'agent', id});
    add('Codex', {kind: 'review'}, items.filter(i => phaseOf(i) === 'review').length);
    add('Release Bay', {kind: 'bay'}, items.filter(i => phaseOf(i) === 'release').length);
    nav.append(el('h4', null, 'Open work'));
    for (const it of items.filter(i => phaseOf(i) !== 'live').slice(0, 40)) add((it.pr ? it.pr + ' ' : '') + (it.title || it.id), {kind: 'item', id: it.id});
    const pane = document.getElementById('wspane'); const active = document.activeElement; if (active && active.tagName === 'TEXTAREA' && pane.contains(active) && active.value) return;
    pane.replaceChildren(); const p = el('div', 'pnl'); pane.append(p);
    const t = currentPanel || {kind: 'gate'}; (PANELS[t.kind] || panelGate)(p, t.id);
  }

  /* ============================== live diffs ============================== */
  function onItems(next) {
    items = next;
    if (!firstItems) {
      for (const it of items) {
        const ph = phaseOf(it), prev = prevPhase.get(it.id);
        if (prev && prev !== ph && G.ok) {
          const from = anchor3(Object.assign({}, it, {phase: prev})), to = anchor3(it);
          cineEvent(ph === 'live' || ph === 'release' ? 'bay' : ph === 'eric' ? 'gate' : ph === 'review' ? 'agent4' : stationOf(it), `${it.pr ? it.pr + ' ' : ''}${PHASE_LABEL[ph] || ph}`);
          flyPkg(from, to, pkgColor(ph), () => { if (ph === 'live') { toast(`${it.pr ? it.pr + ' ' : ''}${it.title || ''} · ${stageText(it)}`); } });
        } else if (prev && prev !== ph && ph === 'live') toast(`${it.pr ? it.pr + ' ' : ''}${it.title || ''} · ${stageText(it)}`);
      }
    }
    prevPhase = new Map(items.map(i => [i.id, phaseOf(i)])); firstItems = false;
    renderPkgs3D(); renderQueue(); renderStations(); renderDesk(); renderMission(); renderFleetStrip(); renderPanelAgain();
  }
  const banners = LB.makeQueue((b) => { const e = document.getElementById('liveBanner'); e.className = 'livebn ' + b.tone + ' on'; e.href = b.href; e.querySelector('b').textContent = b.line1; e.querySelector('small').textContent = b.line2; e.title = b.line1 + ' \u00b7 opens the PR'; }, () => document.getElementById('liveBanner').classList.remove('on'), (f, ms) => setTimeout(() => { if (!stopped) f(); }, ms));
  function toast(text) { const t = document.getElementById('toast'); t.textContent = text; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 6500); }

  /* ============================== boot ============================== */
  document.getElementById('alertsBtn').onclick = async () => { await NA.enableAlerts(notif(), safeStore()); renderAlertsBtn(); }; // the ONLY place that may prompt
  document.getElementById('motionBtn').onclick = (e) => { reduced = !reduced; document.getElementById('app').classList.toggle('reduced', reduced); e.currentTarget.setAttribute('aria-pressed', String(reduced)); e.currentTarget.textContent = reduced ? 'Motion off' : 'Reduce motion'; try { localStorage.setItem('orbital-reduced', reduced ? '1' : '0'); } catch (x) {} if (G.ok) G.dirty = true; };
  if (reduced) { document.getElementById('app').classList.add('reduced'); const b = document.getElementById('motionBtn'); b.setAttribute('aria-pressed', 'true'); b.textContent = 'Motion off'; }
  document.getElementById('viewBtn').onclick = (e) => { const app = document.getElementById('app'); const ws = app.classList.toggle('ws'); e.currentTarget.setAttribute('aria-pressed', String(ws)); e.currentTarget.textContent = ws ? 'Mission view' : 'Workspace mode'; document.getElementById('drawer').hidden = true; if (ws) renderWorkspace(); else setTimeout(resizeGL, 0); try { localStorage.setItem('orbital-view', ws ? 'ws' : 'mission'); } catch (x) {} };
  { const fb = document.getElementById('fxBtn'); const sync = () => { fb.textContent = lowFx ? 'Effects: low' : 'Effects: full'; fb.setAttribute('aria-pressed', String(lowFx)); }; sync(); fb.onclick = () => { lowFx = !lowFx; try { localStorage.setItem('orbital-lowfx', lowFx ? '1' : '0'); } catch (x) {} sync(); applyFx(); }; }
  { const cb = document.getElementById('cineBtn'), cap = document.getElementById('cineCap');
    const sync = () => { const on = cine && !reduced; cb.textContent = cine ? (reduced ? 'Cinematic: paused (motion off)' : 'Cinematic: on') : 'Cinematic: off'; cb.setAttribute('aria-pressed', String(cine)); cap.hidden = !on; if (on && !cineFocus) document.getElementById('cineTxt').textContent = 'Cinematic camera · circling the station'; };
    sync(); cb.onclick = () => { cine = !cine; cineFocus = null; try { localStorage.setItem('orbital-cine', cine ? '1' : '0'); } catch (x) {} sync(); if (!cine) resizeGL(); };
    document.getElementById('motionBtn').addEventListener('click', () => { sync(); if (reduced) resizeGL(); }); }
  document.getElementById('fsBtn').onclick = async () => { const w = document.getElementById('app'); try { if (document.fullscreenElement) await document.exitFullscreen(); else await w.requestFullscreen(); setTimeout(resizeGL, 120); } catch (e) { toast('Full screen was blocked here. Open the page on its own (Share → open in a new tab) and try again.'); } };
  document.addEventListener('fullscreenchange', () => setTimeout(resizeGL, 120));
  for (const b of document.querySelectorAll('[data-open]')) b.onclick = () => openTarget({kind: b.dataset.open});
  const openOps = () => { const r = document.getElementById('rail'); if (r.classList.contains('slim')) document.getElementById('railToggle').click(); document.getElementById('opsPanel').scrollIntoView({block: 'nearest'}); };
  for (const b of document.querySelectorAll('[data-ops]')) { b.addEventListener('click', openOps); b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openOps(); } }); }
  document.getElementById('railToggle').onclick = (e) => { const r = document.getElementById('rail'); const slim = r.classList.toggle('slim'); e.currentTarget.setAttribute('aria-expanded', String(!slim)); e.currentTarget.querySelector('b').textContent = slim ? '⟨' : '⟩'; e.currentTarget.querySelector('span').textContent = slim ? 'Expand' : 'Collapse'; setTimeout(resizeGL, 50); try { localStorage.setItem('orbital-rail', slim ? 'slim' : 'wide'); } catch (x) {} };
  try { if (localStorage.getItem('orbital-rail') === 'wide') document.getElementById('railToggle').click(); } catch (e) {}
  addEventListener('keydown', e => { if (e.key === 'Escape') { document.getElementById('drawer').hidden = true; currentPanel = null; } });
  buildLabels();
  if (!initGL()) buildFallback();
  renderStations(); renderQueue(); renderLog(); renderDesk(); renderMission(); renderFleetStrip();
  try { if (localStorage.getItem('orbital-view') === 'ws') document.getElementById('viewBtn').click(); } catch (e) {}


  /* ============================== feed: poll the admin state route ============================== */
  const off = document.getElementById('offline'), dot = document.getElementById('feedDot'), txt = document.getElementById('feedTxt');
  let prevAgents = null, prevEvN = null;
  const adaptGh = (s) => s.gh && Object.assign({}, s.gh, {
    open: (s.gh.open || []).map(o => ({number: o.number, title: o.title, draft: o.draft, verify: o.verify, head: o.head_sha, owner_approval: o.owner_approval, updated: o.updated_at})),
    merged: s.gh.merged || [],
    // v10 reads the shipped tab from gh.counts; unknown stays undefined and renders "—", never 0
    counts: (() => { const sh = s.shipped && !s.shipped.unavailable ? s.shipped : null; const num = (v) => (typeof v === 'number' ? v : undefined);
      return sh ? {shipped_today_et: num(sh.today), shipped_7d: num(sh.d7), shipped_30d: num(sh.d30), reverts_30d: num(sh.reverts_30d)} : null; })(),
  });
  async function poll() {
    if (stopped) return;
    let s;
    try { s = await fetchState(); }
    catch (e) {
      feedOk = false; dot.classList.remove('live'); off.hidden = false; WAITING = null; MAC = 'none'; renderWaiting(); // no feed = not reported: gold, tab title and Release Bay glow go off
      if (e && e.status === 401) { txt.textContent = 'Signed out'; off.textContent = 'Your admin session ended. Reload and sign in again.'; return; }
      txt.textContent = 'Reconnecting'; off.textContent = 'The state route did not answer. Stations show “Status unknown” until it does.'; return;
    }
    if (!feedOk) { feedOk = true; off.hidden = true; dot.classList.add('live'); txt.textContent = 'Live'; }
    RELEASE_CHAT = s.release_chat_url || null;
    { const v = versionCheck(loadedBuild, s.build); loadedBuild = v.loaded; const nv = document.getElementById('newVer'); if (nv.hidden === v.stale) { nv.hidden = !v.stale; nv.onclick = () => location.reload(); } }
    NEEDS_REPORTED = s.needs_you_reported === true;
    codex = s.codex || null;
    agents = s.agents || {};
    if (prevAgents) for (const id of ALL_AGENTS) { const a = agents[id], b = prevAgents[id]; if (a && (!b || a.state !== b.state || a.job !== b.job)) { cineEvent(id, agentName(id) + ' · ' + (a.job || STAT_TXT[agentState(a).st])); break; } }
    prevAgents = JSON.parse(JSON.stringify(agents)); renderStations(); renderFleetStrip();
    batch = s.batch ? Object.assign({}, s.batch, {items: (s.batch.items || []).map(b => ({pr: b.pr, title: b.note || ''}))}) : null;
    MAC = NA.macApproval(s.agents, Date.now()); // a Mac permission prompt (Claude Local, "ERIC:" job); stale after 60 min
    onWaiting(NA.waitingFrom(s)); // fresh batch row with items only; unreported/stale = null (no alert)
    onItems(s.items || []);
    events = Array.isArray(s.events) ? s.events : [];
    if (prevEvN != null && events.length > prevEvN && events[0]) { const e = events[0]; const ty = e.type || inferType(e.text); cineEvent(ty === 'deploy' ? 'bay' : ty === 'approval' ? 'gate' : null, String(e.text || '').slice(0, 90)); }
    prevEvN = events.length; renderLog(); renderFleetStrip();
    onGh(adaptGh(s)); // rockets only on a real in_prod transition (onGh records the first snapshot without launching)
    renderDesk(); renderPanelAgain();
  }
  await poll();
  _setInterval(poll, 30_000);
  return () => { stopped = true; document.title = BASE_TITLE; for (const t of timers) clearInterval(t); G.ok = false; try { if (G.renderer) G.renderer.dispose(); } catch (e) {} style.remove(); root.innerHTML = ''; };
}
