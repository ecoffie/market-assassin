/**
 * The "Try it live" guided tour on the public Opportunity Map (2026-11-30).
 *
 * The visitor arrives from /live-demo with `?tour=1` plus the Map's EXISTING deep-link params
 * (`q`, `state`, `horizon`). The route injects this script only for that flag, never for
 * `?embed=`. It is PRESENTATION ONLY, the same rule as market-feedback.ts:
 *   · it never fetches, never toggles a horizon, never moves the map, never sets a reveal timer.
 *     The Map's own deep-link restorer owns the data; the tour only points at controls.
 *   · it highlights the real controls by id (#hznBtn: the Open now / Coming back / Coming soon
 *     picker, #saveSearchBtn: Save search) and falls back to a plain card when one is missing.
 *   · the last step's button clicks the real Save search button, so the existing sign-up / login
 *     gate is the email capture. No second capture form.
 * Keyboard: the card takes focus; Esc closes, Enter/Space on buttons, Tab stays native.
 * Reduced motion: no transitions. Phones: the card docks to the bottom edge.
 */
export const MAP_TOUR_STEPS = [
  {
    target: 'hznBtn',
    title: 'Open now',
    body: 'Every pin is an open federal contract that matches your search. You can bid on these today. Click a pin to read the notice.',
  },
  {
    target: 'hznBtn',
    title: 'Coming back',
    body: 'Switch this menu to Coming back to see contracts that are ending soon and will be re-bid, with who holds them now.',
  },
  {
    target: 'hznBtn',
    title: 'Coming soon',
    body: 'Coming soon shows agency forecasts: buys planned 6 to 18 months before the solicitation posts.',
  },
  {
    target: 'saveSearchBtn',
    title: 'Save it and get alerts',
    body: 'Save this search and Mindy emails you new matches every morning. It takes your email and nothing else.',
    action: 'Save my search',
  },
] as const;

const CSS = `
.mtour{position:fixed;z-index:2147483000;left:50%;bottom:24px;transform:translateX(-50%);width:min(420px,calc(100vw - 32px));background:#fff;color:#12100E;border:1px solid #DCD8CF;border-radius:16px;box-shadow:0 18px 44px rgba(18,16,14,.22);padding:18px 18px 14px;font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;transition:opacity .2s ease}
.mtour:focus{outline:3px solid #1B3A6B;outline-offset:2px}
.mtour-k{margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#1B3A6B}
.mtour-h{margin:0 0 6px;font-size:18px;font-weight:700}
.mtour-p{margin:0;color:#3A352E}
.mtour-f{display:flex;align-items:center;gap:8px;margin-top:14px}
.mtour-dots{display:flex;gap:6px;margin-right:auto}
.mtour-dots i{width:7px;height:7px;border-radius:50%;background:#DCD8CF}
.mtour-dots i.on{background:#1B3A6B}
.mtour button{font:600 14px inherit;font-family:inherit;border-radius:10px;padding:9px 14px;cursor:pointer;border:1px solid #DCD8CF;background:#fff;color:#12100E}
.mtour button.mtour-go{background:#1B3A6B;border-color:#1B3A6B;color:#fff}
.mtour button:focus-visible{outline:3px solid #1B3A6B;outline-offset:2px}
.mtour-x{position:absolute;top:8px;right:8px;width:32px;height:32px;padding:0!important;border:0!important;font-size:20px!important;line-height:1;color:#6B6459!important;background:none!important}
.mtour-ring{box-shadow:0 0 0 3px #fff,0 0 0 6px #1B3A6B!important;border-radius:10px;position:relative;z-index:2147482999}
@media (max-width:620px){.mtour{bottom:0;left:0;transform:none;width:100%;border-radius:16px 16px 0 0;padding-bottom:max(14px,env(safe-area-inset-bottom))}}
@media (prefers-reduced-motion: reduce){.mtour{transition:none}}
`;

/** The client script (plain ES5 so it runs as-is inside the Map's HTML). */
export const MAP_TOUR_CLIENT = `(function(){
  var STEPS=${JSON.stringify(MAP_TOUR_STEPS)};
  if(window.__mapTour)return; window.__mapTour=true;
  var i=0, ringed=null, card=document.createElement('div');
  card.className='mtour'; card.setAttribute('role','dialog'); card.setAttribute('aria-modal','false');
  card.setAttribute('aria-labelledby','mtourH'); card.tabIndex=-1;
  function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
  function q(){ var m=(location.search||'').match(/[?&]q=([^&]+)/); try{ return m?decodeURIComponent(m[1].split('+').join(' ')).trim():''; }catch(e){ return ''; } }
  function ring(id){
    if(ringed){ ringed.classList.remove('mtour-ring'); ringed=null; }
    var el=document.getElementById(id);
    // getClientRects, not offsetParent: the phone layout makes #saveSearchBtn position:fixed, and a
    // fixed element has no offsetParent even while it is on screen.
    if(el && el.getClientRects().length>0){ el.classList.add('mtour-ring'); ringed=el; }
  }
  function close(){
    if(ringed){ ringed.classList.remove('mtour-ring'); ringed=null; }
    if(card.parentNode)card.parentNode.removeChild(card);
    document.removeEventListener('keydown',onKey);
  }
  function render(){
    var s=STEPS[i], last=i===STEPS.length-1, dots='';
    for(var d=0;d<STEPS.length;d++)dots+='<i'+(d===i?' class="on"':'')+'></i>';
    var body=s.body; if(i===0 && q())body='Every pin is an open federal contract for “'+q()+'”. You can bid on these today. Click a pin to read the notice.';
    card.innerHTML='<button type="button" class="mtour-x" data-t="close" aria-label="Close the tour">×</button>'
      +'<p class="mtour-k">Live tour · step '+(i+1)+' of '+STEPS.length+'</p>'
      +'<h2 class="mtour-h" id="mtourH">'+esc(s.title)+'</h2><p class="mtour-p">'+esc(body)+'</p>'
      +'<div class="mtour-f"><span class="mtour-dots" aria-hidden="true">'+dots+'</span>'
      +(i>0?'<button type="button" data-t="back">Back</button>':'')
      +'<button type="button" class="mtour-go" data-t="'+(last?'save':'next')+'">'+esc(last?(s.action||'Done'):'Next')+'</button></div>';
    ring(s.target);
  }
  function onKey(e){ if(e.key==='Escape'){ close(); } }
  card.addEventListener('click',function(e){
    var t=e.target && e.target.getAttribute && e.target.getAttribute('data-t'); if(!t)return;
    if(t==='close'){ close(); return; }
    if(t==='back'){ i=Math.max(0,i-1); render(); card.focus(); return; }
    if(t==='next'){ i=Math.min(STEPS.length-1,i+1); render(); card.focus(); return; }
    if(t==='save'){ var b=document.getElementById('saveSearchBtn'); close(); if(b)b.click(); }
  });
  function start(){ render(); document.body.appendChild(card); document.addEventListener('keydown',onKey); try{ card.focus({preventScroll:true}); }catch(e){ card.focus(); } }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start); else start();
})();`;

/** Injected before </body> by the Map route when `?tour=1` (never on `?embed=`). */
export const MAP_TOUR_JS = `<style>${CSS}</style><script>${MAP_TOUR_CLIENT}</script>`;

/** The route's gate, kept here so the test can hold it to the contract. */
export function mapTourRequested(params: URLSearchParams): boolean {
  return params.get('tour') === '1' && !params.get('embed');
}
