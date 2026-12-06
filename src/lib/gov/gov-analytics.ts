/**
 * Analytics for the ROUTE-HANDLER gov pages (/gov, /gov/apex, /pilot, /institute*, /research*). They return raw HTML
 * from govPage(), so the root layout's gtag tag and <AttributionTracker /> never run there, and NAPEX QR traffic
 * (?source=napex2026) was invisible (/gov audit, 2026-11-30).
 *
 * - GA4 / Google Ads: the same env-gated single gtag.js load as src/app/layout.tsx (unset = nothing rendered, so
 *   previews and local builds never pollute production analytics). GA4 records the full page_location, query string
 *   included, so ?source=napex2026 is visible there.
 * - First-party attribution: the same `gca_attr` cookie + `gca_attribution` localStorage state as
 *   src/components/AttributionTracker.tsx (first_touch kept, last_touch updated, visit_count + 1), so the checkout
 *   hop and webhook attribution read gov visits exactly like any other page. A parity test pins the shape.
 */

export function govAnalyticsHead(env: NodeJS.ProcessEnv = process.env): string {
  const ga = (env.NEXT_PUBLIC_GA_ID || '').trim();
  const ads = (env.NEXT_PUBLIC_GOOGLE_ADS_ID || '').trim();
  const loader = ga || ads;
  if (!loader || ![loader, ga, ads].every((id) => id === '' || /^[A-Z0-9-]+$/i.test(id))) return '';
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${loader}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());${ga ? `gtag('config','${ga}',{page_path:window.location.pathname});` : ''}${ads ? `gtag('config','${ads}');` : ''}</script>`;
}

/** Framework-free twin of AttributionTracker (no React on these pages). Never throws. */
export const GOV_ATTRIBUTION_JS = `(function(){try{
var KEYS=['utm_source','utm_medium','utm_campaign','utm_term','utm_content','gclid','fbclid','msclkid'];
var p=new URLSearchParams(location.search),ref='';
try{if(document.referrer&&new URL(document.referrer).hostname!==location.hostname)ref=document.referrer;}catch(e){}
var t={url:location.href,path:location.pathname+location.search,referrer:ref,captured_at:new Date().toISOString()};
KEYS.forEach(function(k){var v=p.get(k);if(v)t[k]=v.slice(0,250);});
if(!t.utm_source&&t.referrer){try{t.utm_source=new URL(t.referrer).hostname.replace(/^www\\./,'');t.utm_medium='referral';}catch(e){}}
if(!t.utm_source){t.utm_source='direct';t.utm_medium='none';}
var s=null;try{var raw=localStorage.getItem('gca_attribution');s=raw?JSON.parse(raw):null;}catch(e){}
var n={first_touch:(s&&s.first_touch)||t,last_touch:t,visit_count:((s&&s.visit_count)||0)+1};
try{localStorage.setItem('gca_attribution',JSON.stringify(n));}catch(e){}
document.cookie='gca_attr='+encodeURIComponent(JSON.stringify(n))+'; Path=/; Max-Age=7776000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');
}catch(e){}})();`;
