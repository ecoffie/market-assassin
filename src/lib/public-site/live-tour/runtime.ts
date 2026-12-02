/**
 * The live tour's client runtime: ONE plain-ES5 script that runs on every tour page — the
 * Opportunity Map (a route-handler HTML page, injected by src/app/opportunity-map/route.ts) and the
 * React public pages (injected by LiveTourHost in PublicShell). It renders the checklist sidebar
 * and the step card, and only ever:
 *   · reads/writes sessionStorage (try/catch) — the tour state that survives page changes,
 *   · rings an existing element / places a hotspot over the step-player video,
 *   · navigates with location.assign when the VISITOR presses a button.
 * It never fetches, never sets a timer, and on the Map never scrolls, toggles a horizon or moves
 * the map (the Maps P0/P1 rules: market-feedback.ts and this are presentation only).
 */
import { BOOK_DEMO_URL, COMPETE_EXAMPLE, SIGNUP_URL, TOUR_CHAPTERS } from './config';
import { LIVE_TOUR_STORAGE_KEY } from './storage-key';

export { LIVE_TOUR_STORAGE_KEY };

const CSS = `
.mlt-side{position:fixed;z-index:2147483001;top:0;right:0;bottom:0;width:300px;background:#fff;border-left:1px solid #DCD8CF;box-shadow:-8px 0 28px rgba(18,16,14,.08);display:flex;flex-direction:column;font:14px/1.45 var(--mp-font-sans,Inter,system-ui,sans-serif);color:#12100E}
.mlt-side[hidden]{display:none}
.mlt-top{display:flex;align-items:center;gap:8px;padding:16px 16px 8px}
.mlt-top b{font-size:15px}
.mlt-min{margin-left:auto;border:1px solid #DCD8CF;background:#fff;border-radius:8px;padding:4px 10px;font:600 12px inherit;font-family:inherit;cursor:pointer;color:#3A352E}
.mlt-bar{display:flex;align-items:center;gap:10px;padding:0 16px 12px}
.mlt-track{flex:1;height:6px;border-radius:99px;background:#EDEAE3;overflow:hidden}
.mlt-fill{height:100%;background:#1B3A6B}
.mlt-pct{font-size:12px;color:#6B6459;min-width:34px;text-align:right}
.mlt-list{list-style:none;margin:0;padding:0 8px;overflow:auto;flex:1}
.mlt-ch{display:flex;gap:10px;width:100%;text-align:left;border:0;background:none;border-radius:10px;padding:10px 8px;cursor:pointer;font-family:inherit;color:inherit}
.mlt-ch:hover{background:#F3F0E9}
.mlt-ch[aria-current="step"]{background:#EFF5FF}
.mlt-ch:focus-visible,.mlt-card button:focus-visible,.mlt-card a:focus-visible,.mlt-side a:focus-visible,.mlt-min:focus-visible,.mlt-pill:focus-visible{outline:3px solid #1B3A6B;outline-offset:2px}
.mlt-ic{flex:none;width:20px;height:20px;border-radius:50%;border:2px dashed #9A9384;display:grid;place-items:center;font-size:11px;font-weight:700;margin-top:2px}
.mlt-ic.on{border:2px solid #1B3A6B}
.mlt-ic.ok{border:0;background:#1B3A6B;color:#fff}
.mlt-ch b{display:block;font-size:15px}
.mlt-ch small{display:block;color:#6B6459;font-size:12.5px}
.mlt-foot{padding:12px 16px 16px;border-top:1px solid #EDEAE3}
.mlt-demo{display:block;text-align:center;border:1.5px solid #12100E;border-radius:10px;padding:10px;font-weight:600;color:#12100E;text-decoration:none}
.mlt-demo:hover{background:#F3F0E9}
.mlt-pill{position:fixed;z-index:2147483001;right:16px;bottom:84px;border:0;border-radius:999px;background:#1B3A6B;color:#fff;padding:10px 16px;font:600 14px var(--mp-font-sans,Inter,system-ui,sans-serif);box-shadow:0 10px 24px rgba(18,16,14,.25);cursor:pointer}
.mlt-pill[hidden]{display:none}
.mlt-card{position:fixed;z-index:2147483002;bottom:24px;left:calc(50% - 150px);transform:translateX(-50%);width:min(420px,calc(100vw - 332px));background:#fff;color:#12100E;border:1px solid #DCD8CF;border-radius:16px;box-shadow:0 18px 44px rgba(18,16,14,.22);padding:18px 18px 14px;font:15px/1.5 var(--mp-font-sans,Inter,system-ui,sans-serif)}
.mlt-card[hidden]{display:none}
.mlt-card.mlt-solo{left:50%;width:min(420px,calc(100vw - 32px))}
.mlt-card:focus{outline:3px solid #1B3A6B;outline-offset:2px}
.mlt-k{margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#1B3A6B}
.mlt-h{margin:0 0 6px;font-size:18px;font-weight:700;line-height:1.3}
.mlt-p{margin:0;color:#3A352E}
.mlt-f{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:14px}
.mlt-f .mlt-sp{margin-right:auto}
.mlt-card button,.mlt-card a.mlt-b{font:600 14px inherit;font-family:inherit;border-radius:10px;padding:9px 14px;cursor:pointer;border:1px solid #DCD8CF;background:#fff;color:#12100E;text-decoration:none;display:inline-block}
.mlt-card .mlt-go{background:#1B3A6B;border-color:#1B3A6B;color:#fff}
.mlt-x{position:absolute;top:8px;right:8px;width:32px;height:32px;padding:0!important;border:0!important;font-size:20px!important;line-height:1;color:#6B6459!important;background:none!important}
.mlt-ring{box-shadow:0 0 0 3px #fff,0 0 0 6px #1B3A6B!important;border-radius:10px;position:relative;z-index:2147482999}
.mlt-hot{position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:#1B3A6B;border:3px solid #fff;box-shadow:0 0 0 4px rgba(27,58,107,.35);pointer-events:none;animation:mlt-pulse 1.6s ease-out infinite}
@keyframes mlt-pulse{0%{box-shadow:0 0 0 0 rgba(27,58,107,.55)}100%{box-shadow:0 0 0 18px rgba(27,58,107,0)}}
body.mlt-pad{padding-right:300px}
@media (max-width:820px){
  .mlt-side{top:auto;left:0;width:auto;max-height:60vh;border-left:0;border-top:1px solid #DCD8CF;border-radius:16px 16px 0 0;box-shadow:0 -8px 28px rgba(18,16,14,.12);padding-bottom:env(safe-area-inset-bottom)}
  .mlt-side.mlt-collapsed .mlt-list,.mlt-side.mlt-collapsed .mlt-foot{display:none}
  .mlt-card,.mlt-card.mlt-solo{left:8px;right:8px;transform:none;width:auto;bottom:calc(var(--mlt-sheet,96px) + 8px)}
  body.mlt-pad{padding-right:0;padding-bottom:110px}
}
@media (prefers-reduced-motion: reduce){.mlt-hot{animation:none}}
`;

/** The client script (plain ES5 so it runs as-is inside the Map's HTML). */
export const LIVE_TOUR_CLIENT = `(function(){
  if(window.__liveTour)return; window.__liveTour=true;
  var CH=${JSON.stringify(TOUR_CHAPTERS)}, KEY=${JSON.stringify(LIVE_TOUR_STORAGE_KEY)};
  var COMPETE=${JSON.stringify(COMPETE_EXAMPLE)}, DEMO=${JSON.stringify(BOOK_DEMO_URL)}, SIGNUP=${JSON.stringify(SIGNUP_URL)};
  function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
  function qp(k){ var m=(location.search||'').match(new RegExp('[?&]'+k+'=([^&]+)')); try{ return m?decodeURIComponent(m[1].split('+').join(' ')).trim():''; }catch(e){ return ''; } }
  function chap(id){ for(var i=0;i<CH.length;i++)if(CH[i].id===id)return CH[i]; return null; }
  function load(){ try{ var s=JSON.parse(sessionStorage.getItem(KEY)||'null'); return s&&s.v===1&&s.areas&&s.areas.length?s:null; }catch(e){ return null; } }
  function save(){ try{ sessionStorage.setItem(KEY,JSON.stringify(S)); }catch(e){} }
  function pageNow(){
    var p=location.pathname||'';
    if(p.indexOf('/opportunity-map')===0)return 'map';
    if(p.indexOf('/recompetes/')===0)return 'recompete';
    if(p.indexOf('/contractors/')===0)return 'contractor';
    if(p.indexOf('/live-demo/play')===0)return 'play';
    return '';
  }
  var PAGE=pageNow(); if(!PAGE)return;
  var S=load();
  // An old ?tour=1 Map link (before the picker) still gets the Find chapter.
  if(!S){ if(PAGE!=='map')return; S={v:1,areas:['find'],q:qp('q'),st:qp('state'),ci:0,si:0,done:[],closed:false}; save(); }
  function cur(){ return chap(S.areas[S.ci]); }
  function urlFor(page,c){
    if(page==='map'){ var u='/opportunity-map?q='+encodeURIComponent(S.q||'')+(S.st?'&state='+encodeURIComponent(S.st):'')+'&horizon=open,recompete,forecast&tour=1'; return u; }
    if(page==='recompete')return COMPETE.recompete+'?tour=1';
    if(page==='contractor')return COMPETE.contractor+'?tour=1';
    return '/live-demo/play?ch='+c.id+'&tour=1';
  }
  function onPage(step,c){ return step.page===PAGE && (PAGE!=='play' || qp('ch')===c.id); }
  function total(){ var n=1; for(var i=0;i<S.areas.length;i++)n+=chap(S.areas[i]).steps.length; return n; }
  function doneCount(){ var n=1; for(var i=0;i<S.areas.length;i++){ var c=chap(S.areas[i]); if(S.done.indexOf(c.id)>=0)n+=c.steps.length; else if(i===S.ci)n+=S.si; } return Math.min(n,total()); }
  function pct(){ return Math.round(100*doneCount()/total()); }

  var side=document.createElement('aside'), card=document.createElement('div'), pill=document.createElement('button');
  side.className='mlt-side'; side.setAttribute('aria-label','Mindy tour progress');
  card.className='mlt-card'; card.setAttribute('role','dialog'); card.setAttribute('aria-modal','false'); card.setAttribute('aria-labelledby','mltH'); card.tabIndex=-1;
  pill.className='mlt-pill'; pill.type='button'; pill.hidden=true;
  var narrow=function(){ return (window.innerWidth||1200)<=820; };
  var sheetOpen=false, ringed=null, hot=null;

  function clearMarks(){ if(ringed){ ringed.classList.remove('mlt-ring'); ringed=null; } if(hot&&hot.parentNode){ hot.parentNode.removeChild(hot); hot=null; } }
  function findTarget(step){
    if(step.targetId){ var el=document.getElementById(step.targetId); return el&&el.getClientRects().length>0?el:null; }
    if(step.targetText){
      var els=document.querySelectorAll('h1,h2,h3,dt,th,label');
      for(var i=0;i<els.length;i++){ var t=(els[i].textContent||'').replace(/\\s+/g,' ').trim(); if(t.indexOf(step.targetText)===0){ var e=els[i]; return e.tagName==='DT'&&e.parentElement?e.parentElement:e; } }
    }
    return null;
  }
  function mark(step){
    clearMarks();
    if(PAGE==='play'){
      var v=document.getElementById('tourVideo'), stage=document.getElementById('tourStage');
      if(v){ if(typeof step.clipAt==='number'){ try{ v.pause(); v.currentTime=step.clipAt; }catch(e){} } else if(!matchMedia('(prefers-reduced-motion: reduce)').matches){ try{ var pr=v.play(); if(pr&&pr.catch)pr.catch(function(){}); }catch(e){} } }
      if(stage&&step.hotspot){ hot=document.createElement('span'); hot.className='mlt-hot'; hot.setAttribute('aria-hidden','true'); hot.style.left=step.hotspot[0]+'%'; hot.style.top=step.hotspot[1]+'%'; stage.appendChild(hot); }
      return;
    }
    var el=findTarget(step); if(!el)return;
    el.classList.add('mlt-ring'); ringed=el;
    // Never let the rail hide the control a step points at (the Map's Save search sits at the right).
    if(!narrow()&&!side.hidden&&el.getBoundingClientRect){ var r=el.getBoundingClientRect(); if(r.right>(window.innerWidth||1200)-300)hideSide(); }
    // The Map is never scrolled or moved; the public pages scroll the target into view.
    if(PAGE!=='map'&&el.scrollIntoView){ try{ el.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}); }catch(e){ el.scrollIntoView(); } }
  }

  function renderSide(){
    var rows='<li><button type="button" class="mlt-ch" disabled><span class="mlt-ic ok">\\u2713</span><span><b>Welcome</b><small>1 step \\u00b7 &lt;1 min</small></span></button></li>';
    for(var i=0;i<S.areas.length;i++){
      var c=chap(S.areas[i]), d=S.done.indexOf(c.id)>=0, on=i===S.ci&&!S.finished;
      rows+='<li><button type="button" class="mlt-ch" data-ch="'+i+'"'+(on?' aria-current="step"':'')+'><span class="mlt-ic'+(d?' ok':on?' on':'')+'">'+(d?'\\u2713':'')+'</span><span><b>'+esc(c.title)+'</b><small>'+c.steps.length+' steps \\u00b7 &lt;1 min'+(d?' \\u00b7 done':'')+'</small></span></button></li>';
    }
    var p=pct();
    side.innerHTML='<div class="mlt-top"><b>Mindy tour</b><button type="button" class="mlt-min" data-t="min">'+(narrow()?(sheetOpen?'Hide':'Show'):'Hide')+'</button></div>'
      +'<div class="mlt-bar"><span class="mlt-track" role="progressbar" aria-label="Tour progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+p+'"><span class="mlt-fill" style="display:block;width:'+p+'%"></span></span><span class="mlt-pct">'+p+'%</span></div>'
      +'<ol class="mlt-list">'+rows+'</ol>'
      +'<div class="mlt-foot"><a class="mlt-demo" href="'+DEMO+'" target="_blank" rel="noopener">Book Full Demo</a></div>';
    side.classList.toggle('mlt-collapsed',narrow()&&!sheetOpen);
    pill.textContent='Tour \\u00b7 '+p+'%';
  }
  function renderCard(){
    var c=cur(), step=c.steps[S.si];
    card.classList.toggle('mlt-solo',side.hidden||narrow());
    if(S.finished){ clearMarks();
      card.innerHTML='<button type="button" class="mlt-x" data-t="close" aria-label="Close the tour">\\u00d7</button><p class="mlt-k">Tour complete</p><h2 class="mlt-h" id="mltH">That is Mindy</h2><p class="mlt-p">Find the work, know the competition and win it, on real federal data. Start free or talk to us.</p><div class="mlt-f"><span class="mlt-sp"></span><a class="mlt-b" href="'+DEMO+'" target="_blank" rel="noopener">Book Full Demo</a><a class="mlt-b mlt-go" href="'+SIGNUP+'">Create my free account</a></div>';
      return;
    }
    if(!onPage(step,c)){ clearMarks();
      card.innerHTML='<button type="button" class="mlt-x" data-t="close" aria-label="Close the tour">\\u00d7</button><p class="mlt-k">Mindy tour</p><h2 class="mlt-h" id="mltH">Continue: '+esc(c.title)+'</h2><p class="mlt-p">The next step is on another page.</p><div class="mlt-f"><span class="mlt-sp"></span><button type="button" class="mlt-go" data-t="goto">Go</button></div>';
      return;
    }
    var n=c.steps.length, lastCh=S.ci===S.areas.length-1, nextC=lastCh?null:chap(S.areas[S.ci+1]);
    var body=step.body; if(c.id==='find'&&step.kind==='intro'&&S.q)body='This is the live map for \\u201c'+S.q+'\\u201d'+(S.st?' in '+S.st:'')+'. Every pin is real federal data from SAM.gov, USASpending and agency forecasts.';
    var k=step.kind==='intro'?c.title:step.kind==='wrap'?'Chapter complete':(c.title+' \\u00b7 step '+S.si+' of '+(n-2));
    var btns='';
    if(S.si>0)btns+='<button type="button" data-t="back">Back</button>';
    if(step.kind==='wrap'){
      if(nextC)btns+='<button type="button" class="mlt-go" data-t="nextch">Next: '+esc(nextC.title)+'</button>';
      else btns+='<a class="mlt-b" href="'+DEMO+'" target="_blank" rel="noopener">Book Full Demo</a><a class="mlt-b mlt-go" href="'+SIGNUP+'" data-t="finish">Create my free account</a>';
    } else btns+='<button type="button" class="mlt-go" data-t="next">'+(step.kind==='intro'?'Start':'Next')+'</button>';
    card.innerHTML='<button type="button" class="mlt-x" data-t="close" aria-label="Close the tour">\\u00d7</button><p class="mlt-k">'+esc(k)+'</p><h2 class="mlt-h" id="mltH">'+esc(step.title)+'</h2><p class="mlt-p">'+esc(body)+'</p><div class="mlt-f"><span class="mlt-sp"></span>'+btns+'</div>';
    mark(step);
  }
  function render(){ renderSide(); renderCard(); var h=side.getBoundingClientRect?side.getBoundingClientRect().height:96; document.documentElement.style.setProperty('--mlt-sheet',(narrow()?Math.round(h||96):0)+'px'); }
  function go(){ var c=cur(); save(); var step=c.steps[S.si]; if(onPage(step,c)){ render(); focusCard(); } else location.assign(urlFor(step.page,c)); }
  function focusCard(){ try{ card.focus({preventScroll:true}); }catch(e){ card.focus(); } }
  function hideSide(){ side.hidden=true; pill.hidden=false; pill.textContent='Tour \\u00b7 '+pct()+'%'; card.classList.add('mlt-solo'); document.body.classList.remove('mlt-pad'); }
  function close(){ S.closed=true; save(); clearMarks(); side.hidden=true; card.hidden=true; pill.hidden=false; pill.textContent='Resume tour \\u00b7 '+pct()+'%'; document.body.classList.remove('mlt-pad'); }
  function open(){ S.closed=false; save(); side.hidden=false; card.hidden=false; pill.hidden=true; if(PAGE!=='map'&&!narrow())document.body.classList.add('mlt-pad'); render(); focusCard(); }
  function onClick(e){
    var t=e.target&&e.target.closest?e.target.closest('[data-t],[data-ch]'):null; if(!t)return;
    var a=t.getAttribute('data-t');
    if(t.hasAttribute('data-ch')){ S.ci=+t.getAttribute('data-ch'); S.si=0; S.finished=false; go(); return; }
    if(a==='close'){ close(); return; }
    if(a==='min'){ if(narrow()){ sheetOpen=!sheetOpen; render(); } else hideSide(); return; }
    if(a==='back'){ S.si=Math.max(0,S.si-1); go(); return; }
    if(a==='next'){ S.si=Math.min(cur().steps.length-1,S.si+1); go(); return; }
    if(a==='nextch'){ if(S.done.indexOf(cur().id)<0)S.done.push(cur().id); S.ci++; S.si=0; go(); return; }
    if(a==='finish'){ if(S.done.indexOf(cur().id)<0)S.done.push(cur().id); S.finished=true; save(); return; }
    if(a==='goto'){ go(); return; }
  }
  side.addEventListener('click',onClick); card.addEventListener('click',onClick);
  pill.addEventListener('click',function(){ if(S.closed)open(); else { side.hidden=false; pill.hidden=true; card.classList.remove('mlt-solo'); if(PAGE!=='map'&&!narrow())document.body.classList.add('mlt-pad'); render(); } });
  document.addEventListener('keydown',function(e){ if(e.key==='Escape'&&!card.hidden)close(); });
  function start(){
    document.body.appendChild(side); document.body.appendChild(card); document.body.appendChild(pill);
    if(S.closed){ side.hidden=true; card.hidden=true; pill.hidden=false; pill.textContent='Resume tour \\u00b7 '+pct()+'%'; return; }
    if(PAGE!=='map'&&!narrow())document.body.classList.add('mlt-pad');
    render(); focusCard();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start); else start();
})();`;

/** Style + script, ready to inject before </body>. */
export const LIVE_TOUR_JS = `<style>${CSS}</style><script>${LIVE_TOUR_CLIENT}</script>`;
export const LIVE_TOUR_CSS = CSS;
