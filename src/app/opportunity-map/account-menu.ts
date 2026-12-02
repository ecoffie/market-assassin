import { BOOK_CALL_URL, BOOK_CALL_LABEL } from '@/lib/mindy/book-call';
import { MAPS_HOME_PATH } from '@/lib/mindy/maps-home';
import {
  accountAvatarInnerHtml,
  accountMenuAriaLabel,
} from '@/lib/mindy/account-avatar';

/**
 * Shared logged-in account chrome for the Opportunity Map surface (the map +
 * /opportunity-map/favorites + /opportunity-map/saved).
 *
 * Zillow-style: a profile avatar top-right (the user's Google photo when we have
 * it, initials otherwise) that opens an account dropdown — Opportunity Map ·
 * Settings · My Pursuits · Favorites · Updates · Sign out. Reused verbatim by all
 * three pages so the chrome is identical everywhere (GOS #9 — one build, dropped
 * in every surface) and the map's own route.ts edit stays a few lines.
 *
 * These are exported as plain HTML/CSS/JS STRINGS because the three consuming
 * pages emit their markup as strings:
 *  - the map (route.ts) builds inline string-concatenated HTML injected via repl()
 *  - favorites/saved are template-literal HTML in a route handler
 * so a React component can't be shared across them — a string module can.
 *
 * ⚠️ route.ts injects via repl() (literal replacer, never raw `$`). These strings
 * contain NO `$` and NO template-literal `${}` — they are static — so they are
 * safe to concatenate into either a repl() target or a template literal.
 *
 * Auth: the avatar's photo/name/email come from GET /api/app/me, which authenticates
 * via the existing MI 2FA token (x-mi-auth-token) — the SAME localStorage token
 * (mi_beta_auth_token) the map/favorites/saved already read. HMAC tokens are
 * payload.sig (email in split(".")[0]); treating them as JWTs painted "?".
 * A logged-OUT user (no token) shows "Log In", never a broken image.
 */

// ── CSS ─────────────────────────────────────────────────────────────────────
// Scoped under .mindy-acct so it can't collide with a host page's classes. The
// avatar itself reuses the existing .zh-acct sizing on the map/favorites; this
// block adds the photo, the dropdown, and the "signed in as" header.
const ACCOUNT_MENU_BASE_CSS =
  '.mindy-acct{position:relative;display:inline-flex}'
  + '.mindy-acct-btn{display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:50%;border:1px solid var(--line,#e6eaef);color:var(--sub,#6b7787);background:#fff;cursor:pointer;overflow:hidden;padding:0}'
  + '.mindy-acct-btn:hover{border-color:#c7d2e0}'
  // Logged-out: a labelled pill, not a 34px circle. Overrides the circle's fixed width/radius so
  // the word "Log In" is the affordance — an anonymous visitor should never have to hover an
  // unlabelled glyph to find sign-in.
  + '.mindy-acct-btn.mindy-acct-signin{width:auto;height:34px;border-radius:8px;padding:0 14px;font:700 13.5px Inter,system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#1e3a8a,#7c3aed);border-color:transparent;white-space:nowrap}'
  + '.mindy-acct-btn.mindy-acct-signin:hover{filter:brightness(1.07);border-color:transparent}'
  + '.mindy-acct-btn img{width:100%;height:100%;object-fit:cover;display:block}'
  + '.mindy-acct-btn .mindy-acct-ini{font:700 13px Inter,system-ui,sans-serif;color:#fff;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#1e3a8a,#7c3aed)}'
  + '.mindy-acct-menu{position:absolute;top:calc(100% + 8px);right:0;width:238px;background:#fff;border:1px solid var(--line,#e6eaef);border-radius:12px;box-shadow:0 18px 44px rgba(16,24,40,.18);z-index:1300;overflow:hidden;display:none}'
  + '.mindy-acct-menu.open{display:block}'
  + '.mindy-acct-hd{padding:13px 15px;border-bottom:1px solid var(--hair,#f0f3f7)}'
  + '.mindy-acct-hd .nm{font:700 14px Inter,system-ui,sans-serif;color:var(--ink,#111c26);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.mindy-acct-hd .em{font:500 12.5px Inter,system-ui,sans-serif;color:var(--sub,#6b7787);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}'
  + '.mindy-acct-menu a{display:flex;align-items:center;gap:10px;padding:10px 15px;font:600 13.5px Inter,system-ui,sans-serif;color:var(--ink,#111c26);text-decoration:none;cursor:pointer;background:none;border:0;width:100%;text-align:left}'
  + '.mindy-acct-menu a:hover{background:var(--wash,#f7f9fb)}'
  + '.mindy-acct-menu a svg{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}'
  + '.mindy-acct-menu .sep{height:1px;background:var(--hair,#f0f3f7);margin:4px 0}'
  + '.mindy-acct-menu a.out{color:#e5484d}'
  + '.mindy-acct-menu a.out:hover{background:#fff5f5}'
  // Logged-out chrome (html.mindy-anon, set by paintSignedOut). The left workspace rail is for
  // signed-in work (Watchlist / Saved / Pursuits), so a visitor never sees it — the content takes
  // the rail's column instead. Desktop only: phones already hide the rail behind the hamburger.
  + '.mindy-cred{font:600 14px Inter,system-ui,sans-serif;color:var(--ink,#111c26);text-decoration:none;white-space:nowrap;padding:7px 12px;border:1px solid var(--line,#e6eaef);border-radius:999px;background:#fff}'
  + '.mindy-cred:hover{border-color:#1b3a6b;color:#1b3a6b}'
  + '.mindy-upg{font:700 14px Inter,system-ui,sans-serif;color:#fff!important;text-decoration:none;white-space:nowrap;padding:8px 16px;border-radius:999px;background:#1b3a6b}'
  + '.mindy-upg:hover{background:#14294a}'
  + '.mindy-plan{font:700 13px Inter,system-ui,sans-serif;color:#1b3a6b;text-decoration:none;white-space:nowrap;padding:6px 12px;border:1px solid #c9d6ea;border-radius:999px;background:#eef3fb}'
  + '.mindy-plan:hover{border-color:#1b3a6b}'
  // Streak + ranking chips beside the credits pill (owner, 2026-11-19: "the ranking and the login
  // streak to be at the top where your credits are").
  + '.mindy-game{display:inline-flex;align-items:center;gap:6px;font:600 14px Inter,system-ui,sans-serif;color:var(--ink,#111c26);text-decoration:none;white-space:nowrap;padding:7px 12px;border:1px solid var(--line,#e6eaef);border-radius:999px;background:#fff}'
  + '.mindy-game:hover{border-color:#1b3a6b;color:#1b3a6b}'
  + '.mindy-game svg{width:15px;height:15px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}'
  + '.mindy-game.streak{color:#92400e;border-color:#f5d9a8;background:#fff8ec}'
  + '.mindy-game.streak svg{stroke:#b45309}'
  + '.mindy-acct-menu a .two{display:flex;flex-direction:column;gap:2px;min-width:0;white-space:normal;line-height:1.3}'
  + '.mindy-acct-menu a .two .sub{font:500 12px Inter,system-ui,sans-serif;color:var(--sub,#6b7787)}'
  + '.mindy-acct-menu a.cred-row{justify-content:space-between;font-weight:700}'
  + '.mindy-acct-menu a.cred-row span.n{font:700 13px ui-monospace,Menlo,monospace;color:#005ee0;background:#eff5ff;padding:3px 8px;border-radius:6px}'
  + '@media(max-width:640px){.mindy-cred,.mindy-game{display:none}}'
  + '.mindy-anon-link{font:600 14px Inter,system-ui,sans-serif;color:var(--ink,#111c26);text-decoration:none;white-space:nowrap;cursor:pointer}'
  + '.mindy-anon-link:hover{text-decoration:underline;text-underline-offset:3px}'
  + '@media(max-width:640px){.mindy-anon-link{display:none!important}}'
  + '@media(min-width:641px){'
  +   'html.mindy-anon .zrail{display:none!important}'
  +   'html.mindy-anon .main{margin-left:0!important}'
  +   'html.mindy-anon .actionbar{left:0!important}'
  +   'html.mindy-anon .app{grid-template-columns:0 minmax(0,1fr) 400px!important}'
  +   'html.mindy-anon .app.collapsed{grid-template-columns:0 minmax(0,1fr) 0px!important}'
  + '}';

// ── Map blue (signed-in app + Opportunity Map pages only) ───────────────────
// The signed-in app (/app, `.mi-app` from src/app/app/layout.tsx) and the Opportunity Map pages
// (`<html class="mindy-map">`, ACCOUNT_MENU_MAP_HTML_CLASS) wear the map's primary blue, so the
// Upgrade button, the credits pill, the initials avatar and the logged-out "Start for free" pill
// turn #006aff there. Public pages carry neither class and keep their navy (MP_ACCOUNT_OVERRIDES_CSS
// in src/lib/public-site/css.ts). `:not(.mp-site *)` keeps a PublicShell page rendered inside the
// /app tree (e.g. /app/signup) on the public look. Three-class specificity beats the public
// overrides, which the map route also loads. Contrast: white on #006aff 4.66:1; text #005ee0 on
// the #eff5ff tint 5.21:1.
export const ACCOUNT_MENU_MAP_HTML_CLASS = 'mindy-map';
const BLUE_SCOPE = ':is(.mi-app,.mindy-map)';
export const ACCOUNT_MENU_BLUE_CSS =
  BLUE_SCOPE + ' .mindy-upg:not(.mp-site *){background:#006aff}'
  + BLUE_SCOPE + ' .mindy-upg:not(.mp-site *):hover{background:#0057d1}'
  + BLUE_SCOPE + ' .mindy-cred:not(.mp-site *){color:#005ee0;border-color:#cfe1ff;background:#eff5ff}'
  + BLUE_SCOPE + ' .mindy-cred:not(.mp-site *):hover{color:#0057d1;border-color:#006aff}'
  + BLUE_SCOPE + ' .mindy-acct-btn:not(.mp-site *) .mindy-acct-ini{background:#006aff}'
  + BLUE_SCOPE + ' .mindy-acct-btn.mindy-acct-signin:not(.mp-site *){background:#006aff;filter:none;border-color:transparent}'
  + BLUE_SCOPE + ' .mindy-acct-btn.mindy-acct-signin:not(.mp-site *):hover{background:#0057d1;filter:none}'
  // The Proposals draft-count badge is an inline style (green), so it needs !important.
  + BLUE_SCOPE + ' #mindyAcctPropCt:not(.mp-site *){color:#005ee0!important;background:#eff5ff!important}';

export const ACCOUNT_MENU_CSS = ACCOUNT_MENU_BASE_CSS + ACCOUNT_MENU_BLUE_CSS;

// ── HTML ────────────────────────────────────────────────────────────────────
// The avatar button + the dropdown. Rendered in the top-right of every page.
// The button starts as a generic person icon (or a known identity when the
// caller already has one); account-menu.js swaps in the photo or initials once
// /api/app/me resolves (and shows "Log In" if logged out).
function escText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function accountMenuHtml(identity?: { email?: string | null; name?: string | null; picture?: string | null }): string {
  const email = (identity?.email || '').trim();
  const name = (identity?.name || '').trim();
  const label = accountMenuAriaLabel(name, email);
  const title = name || email || 'Account';
  const inner = accountAvatarInnerHtml(identity);
  const hdDisplay = email ? 'block' : 'none';
  const hdName = name || email;
  const hdEmail = name ? email : '';
  return (
  '<div class="mindy-acct" id="mindyAcct">'
  + '<button class="mindy-acct-btn" id="mindyAcctBtn" title="' + escText(title) + '" aria-label="' + escText(label) + '" aria-haspopup="true" aria-expanded="false">'
  + inner
  + '</button>'
  + '<div class="mindy-acct-menu" id="mindyAcctMenu" role="menu">'
  + '<div class="mindy-acct-hd" id="mindyAcctHd" style="display:' + hdDisplay + '"><div class="nm" id="mindyAcctNm">' + escText(hdName) + '</div><div class="em" id="mindyAcctEm">' + escText(hdEmail) + '</div></div>'
  // Credits first in the menu (owner, 2026-11-19). Filled by paintPlan; hidden until the balance is
  // known, never a fake 0.
  + '<a href="/app?panel=settings&section=credits&tab=billing" id="mindyAcctCredRow" class="cred-row" role="menuitem" style="display:none"><span style="display:flex;align-items:center;gap:10px"><svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>Your credits</span><span class="n" id="mindyAcctCredN"></span></a>'
  + '<div class="sep" id="mindyAcctCredSep" style="display:none"></div>'
  + '<a href="/opportunity-map" role="menuitem"><svg viewBox="0 0 24 24"><path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3z"/><path d="M9 3v15M15 6v15"/></svg>Opportunity Map</a>'
  + '<a href="/opportunity-map/favorites" role="menuitem"><svg viewBox="0 0 24 24"><path d="M12 21C5.6 16.5 3 12.9 3 9.1A5 5 0 0112 6a5 5 0 019 3.1c0 3.8-2.6 7.4-9 11.9z"/></svg>Favorites</a>'
  + '<a href="/opportunity-map/saved" role="menuitem"><svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9z"/><path d="M13.7 21a2 2 0 01-3.4 0"/></svg>Updates</a>'
  + '<a href="/opportunity-map/pursuits" role="menuitem"><svg viewBox="0 0 24 24"><path d="M9 11l3 3 8-8"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>My Pursuits</a>'
  // Markets (market research, /opportunity-map/reports). Its old home, the map's link row, was removed
  // 2026-11-12, so the account menu is now its way in on desktop (the phone drawer has it too).
  + '<a href="/opportunity-map/reports" role="menuitem"><svg viewBox="0 0 24 24"><path d="M3 3v18h18"/><rect x="7" y="12" width="3" height="6"/><rect x="12" y="8" width="3" height="10"/><rect x="17" y="5" width="3" height="13"/></svg>Markets</a>'
  // Proposals is USAGE-GATED (hidden by default). account-menu.js reveals it when the
  // signed-in user isPro OR has drafts (via /api/app/proposal/drafts?probe=1) and fills
  // the draft-count badge. Free users who never drafted never see a dead Pro link — they
  // discover Proposals on an opportunity's "Draft proposal" button instead.
  + '<a href="/opportunity-map/pursuits" role="menuitem" id="mindyAcctProp" style="display:none;justify-content:space-between"><span style="display:flex;align-items:center;gap:10px"><svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h4"/></svg>Proposals</span><span id="mindyAcctPropCt" style="display:none;font:700 10px/1 ui-monospace,Menlo,monospace;color:#0a8f57;background:#e8f6ee;padding:3px 7px;border-radius:6px"></span></a>'
  // Company Vault → the MAP-NATIVE page (Eric 2026-08-13). This menu is injected on every map
  // surface, so pointing it at /app?panel=vault threw the user out of the map to reach a page the
  // map now owns. Icon matches the shield every rail uses, so one destination has ONE identity
  // (it was a padlock here and a shield in the rails — same page, two symbols).
  + '<a href="/opportunity-map/vault" role="menuitem"><svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.4-3 8.5-7 10-4-1.5-7-5.6-7-10V6z"/><path d="M9.2 12.2l1.9 1.9 3.7-3.9"/></svg>Company Vault</a>'
  // Mindy Learn (2026-10-10): the GovCon Action Plan tutorials. Public page; signed-in progress comes later.
  + '<a href="/learn" role="menuitem"><svg viewBox="0 0 24 24"><path d="M2 7l10-4 10 4-10 4z"/><path d="M6 9v5c0 1.7 2.7 3 6 3s6-1.3 6-3V9"/><path d="M22 7v6"/></svg>Your Action Plan</a>'
  // Example prompts + 2027 Roadmap (2026-11-26): both were reachable only from the public site's top
  // bar (src/lib/public-site/chrome.ts), so signed-in users left the app by editing the URL to find them.
  // Connect Mindy to your AI (2026-12-02): a new user had no in-app way to the step-by-step guide and
  // could not tell whether the connector worked. Links to the guide (not a copy of it) and names a
  // free check: get_balance costs 0 credits.
  + '<a href="/mcp/setup" role="menuitem" style="box-sizing:border-box"><svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7"/></svg><span class="two"><span>Connect Mindy to Claude or ChatGPT</span><span class="sub">To check, ask your AI: “What is my Mindy balance?”</span></span></a>'
  + '<a href="/mcp/gallery" role="menuitem"><svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>Example prompts for your AI</a>'
  + '<a href="/roadmap" role="menuitem"><svg viewBox="0 0 24 24"><path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/></svg>2027 Roadmap</a>'
  + '<div class="sep"></div>'
  // ONE Settings everywhere (Eric, 2026-11-09): this link always goes to the app's Settings panel.
  // Inside /app it switches panels in place via window.__mindyOpenSettings; elsewhere it navigates.
  // Paid members only (Pro, Team, trial, staff): revealed by paintPlan once the plan is known (owner 2026-11-19).
  + '<a href="' + BOOK_CALL_URL + '" id="mindyAcctCall" role="menuitem" target="_blank" rel="noopener noreferrer" style="display:none"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>' + BOOK_CALL_LABEL + '</a>'
  // Support lives here (owner, 2026-11-27): inside /app the floating button is Ask Mindy; Get help lives in this menu.
  + '<a href="/support" id="mindyAcctSupport" role="menuitem"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>Get help</a>'
  + '<a href="/app?panel=settings" id="mindyAcctSettings" role="menuitem"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>Settings</a>'
  + '<a href="/app?panel=settings&section=credits" role="menuitem"><svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>Credits &amp; Usage</a>'
  // Cancelling must be easy to find (Eric, 2026-11-27): one plain row, straight to Settings, Billing, where
  // "Manage / cancel" opens the billing portal. Same row on /app and every Map page (this menu is shared).
  + '<a href="/app?panel=settings&section=billing" id="mindyAcctCancel" role="menuitem" style="box-sizing:border-box"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg><span style="min-width:0;white-space:normal;line-height:1.3">Manage or cancel subscription</span></a>'
  + '<a class="out" id="mindyAcctOut" role="menuitem"><svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/></svg>Sign out</a>'
  + '</div></div>'
  );
}

export const ACCOUNT_MENU_HTML = accountMenuHtml();

// ── JS ──────────────────────────────────────────────────────────────────────
// Reads the MI token (same as the host pages), resolves the avatar via
// /api/app/me, toggles the dropdown, and wires sign-out. Guards every access so
// a logged-out visitor or a failed fetch degrades gracefully (never a broken avatar).
export const ACCOUNT_MENU_JS = '<script>'
  + '(function(){'
  + 'function tok(){try{return localStorage.getItem("mi_beta_auth_token");}catch(e){return null;}}'
  // HMAC tokens are payload.sig (2 parts) — email is in [0]. The old decoder treated them as
  // JWTs and read [1] (the signature), so every signed-in Maps user got email="" → purple "?".
  // Gold master: verifyTwoFactorSessionToken in two-factor-session.ts.
  + 'function b64json(s){s=(s||"").replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";return JSON.parse(atob(s));}'
  + 'function tokEmail(){try{var raw=tok()||"";var parts=raw.split(".");var j=null;if(parts.length>=2){try{j=b64json(parts[0]);}catch(e0){j=null;}if(!(j&&j.email)&&parts.length>=3){try{j=b64json(parts[1]);}catch(e1){j=null;}}if(j&&j.email)return String(j.email).toLowerCase();}}catch(e){}try{var b=localStorage.getItem("mi_beta_email")||localStorage.getItem("briefings_access_email");return b?b.toLowerCase().trim():"";}catch(e2){return "";}}'
  // Expired session = signed out FOR DISPLAY. Tokens carry exp (30d, two-factor-session.ts) and
  // every destination rejects a dead one, so painting initials from a merely-PRESENT token told
  // the user "you're signed in" while the click behind it said "sign in" (Joseph Boyd, 2026-10-25).
  // Decode only — the signature is the server's business. Undecodable → let /me decide.
  + 'function tokExpired(s){try{var p=b64json(String(s||"").split(".")[0]);return !!(p&&p.exp&&Number(p.exp)<Date.now());}catch(e){return false;}}'
  + 'var wrap=document.getElementById("mindyAcct");if(!wrap)return;'
  + 'var btn=document.getElementById("mindyAcctBtn"),menu=document.getElementById("mindyAcctMenu");'
  + 'var t=tok(),em=tokEmail();'
  + 'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c];});}'
  + 'function initials(name,email){var n=(name||"").trim();if(n){var w=n.split(/\\s+/).filter(Boolean);if(w.length>=2)return (w[0][0]+w[1][0]).toUpperCase();return w[0][0].toUpperCase();}var local=((email||"").trim().split("@")[0]||"");var p=local.split(/[._-]+/).filter(Boolean);var a=p[0]?p[0][0]:local[0];if(!a)return "";var b=p[1]?p[1][0]:"";return (a+b).toUpperCase();}'
  + 'function ariaWho(name,email){var who=(name||"").trim()||((email||"").trim().split("@")[0]||"");return who?("Account menu, "+who):"Account menu";}'
  // Publish the session verdict for page scripts (Learn's "Free · sign in" label): "valid" only once
  // /api/app/me has ACCEPTED the token, "signed-out" for none/expired/401. A late listener reads
  // window.__mindySession. Display only — the server still verifies every call.
  + 'function announce(s){window.__mindySession=s;try{document.dispatchEvent(new CustomEvent("mindy:session",{detail:s}));}catch(e){}}'
  // Logged OUT (Zoom-style, 2026-11-05): the page gets html.mindy-anon (shared CSS hides the left
  // workspace rail), the avatar button becomes "Start for free", and a "Sign in" link is
  // inserted just before it (Contact sales was removed from the bar, 2026-11-12). "Sign in" opens the SAME sign-in pop-up as before
  // (or /app?next=<this page> without one). "Start for free" goes to /pricing, where a new visitor
  // picks Pro or Team for the 14-day trial — there is no free plan for new users (2026-11).
  + 'function openAuth(signup){if(signup){location.href="/pricing";return;}if(typeof window.openSignInModal==="function"){window.openSignInModal("Log in to Mindy",function(){location.reload();});return;}location.href="/app?next="+encodeURIComponent(location.pathname+location.search);}'
  + 'function addAnonLinks(){if(document.getElementById("mindyAnonSignIn"))return;var p=wrap.parentNode;if(!p)return;var si=document.createElement("a");si.id="mindyAnonSignIn";si.className="mindy-anon-link mindy-anon-signin";si.href="#";si.setAttribute("role","button");si.textContent="Sign in";si.onclick=function(e){e.preventDefault();openAuth(false);};p.insertBefore(si,wrap);}'
  + 'function paintSignedOut(){announce("signed-out");try{document.documentElement.classList.add("mindy-anon");}catch(e){}menu.classList.remove("open");btn.setAttribute("aria-expanded","false");var hd0=document.getElementById("mindyAcctHd");if(hd0)hd0.style.display="none";var out=document.getElementById("mindyAcctOut");if(out)out.style.display="none";btn.classList.add("mindy-acct-signin");btn.innerHTML="Start 14-day free trial";btn.setAttribute("title","Start a 14-day free trial");btn.setAttribute("aria-label","Start a 14-day free trial");btn.onclick=function(e){e.stopPropagation();openAuth(true);};addAnonLinks();}'
  + 'function paintInitial(name,email){var ini=initials(name,email);if(!ini)return;btn.classList.remove("mindy-acct-signin");btn.innerHTML="<span class=\\"mindy-acct-ini\\">"+esc(ini)+"</span>";btn.setAttribute("title",name||email||"Account");btn.setAttribute("aria-label",ariaWho(name,email));}'
  + 'function renderAvatar(name,picture){paintInitial(name,em);if(!picture)return;var img=new Image();img.referrerPolicy="no-referrer";img.alt="";img.onload=function(){btn.innerHTML="";btn.appendChild(img);};img.onerror=function(){paintInitial(name,em);};img.src=picture;}'
  + 'function renderHeader(name){var hd=document.getElementById("mindyAcctHd");if(!hd)return;var nmEl=document.getElementById("mindyAcctNm"),emEl=document.getElementById("mindyAcctEm");if(name){nmEl.textContent=name;emEl.textContent=em;}else{nmEl.textContent=em;emEl.textContent="";}hd.style.display="block";}'
  // Logged OUT: labelled "Log In", no dropdown, no /me fetch. Gate on the TOKEN, not the
  // decoded email (Eric 2026-08-04: treating missing email as signed-out logged real users out).
  // Credits moved OFF the top bar into the first row of the dropdown (owner, 2026-11-19: "the credits
  // still show at the top right" — they belong in the menu only).
  // Signed in (Eric 2026-11-06): "we don't need to see Pricing — show the credits available and an
  // Upgrade next to it". Hides this header's /pricing links and puts "<n> credits" (→ billing) and
  // Upgrade (→ /pricing, which shows the current plan) before the avatar. Team/Enterprise get "Add
  // credits" instead of Upgrade. credits:null (unreadable) shows no number — never a fake 0.
  // Pro (2026-11-15): a Pro account was shown "Upgrade" because only team/enterprise were exempt. Pro is
  // plan "pro" (resolvePlan, promoted by resolveAccess — the hasProAccess verdict) OR proFeatures true
  // (isProEmail, the requirePro gate's verdict: Pro, Team, trial, staff). Pro gets a quiet "Pro" badge
  // (→ billing) and no Upgrade button. Display only; no entitlement logic changes.
  + 'function paintPlan(d){if(typeof d.credits==="number"){var cr=document.getElementById("mindyAcctCredRow"),cn=document.getElementById("mindyAcctCredN"),cs=document.getElementById("mindyAcctCredSep");if(cr&&cn){cn.textContent=Number(d.credits).toLocaleString();cr.style.display="flex";if(cs)cs.style.display="block";}}if(document.getElementById("mindyPlan")||document.getElementById("mindyUpg"))return;var p=wrap.parentNode;if(!p)return;var scope=wrap.closest("header")||p;scope.querySelectorAll(\'a[href="/pricing"]\').forEach(function(a){if(!a.closest("#mindyAcctMenu"))a.style.display="none";});var top=d.plan==="team"||d.plan==="enterprise";var paid=top||d.plan==="pro"||d.proFeatures===true;var call=document.getElementById("mindyAcctCall");if(call&&paid)call.style.display="flex";var pro=!top&&(d.plan==="pro"||d.proFeatures===true);if(pro){var b=document.createElement("a");b.id="mindyPlan";b.className="mindy-plan";b.href="/app?panel=settings&section=credits&tab=billing";b.title="Your plan";b.textContent="Pro";p.insertBefore(b,wrap);return;}var u=document.createElement("a");u.id="mindyUpg";u.className="mindy-upg";u.href=top?"/app?panel=settings&section=credits&tab=billing":"/pricing";u.textContent=top?"Add credits":"Upgrade";p.insertBefore(u,wrap);}'
  // Login streak + UEI ranking chips (owner, 2026-11-19), just before the credits pill. The streak
  // POST also records today's visit (server picks the day; idempotent). Each chip shows only on a real
  // answer: an unreadable streak or ranking shows nothing, never a fake "0" or "#1". No UEI → "Get
  // ranked" (opens My Vault). Rank rounding matches src/lib/ranking/top-percent.ts.
  + 'function topPct(r,n){if(!(r>0)||!(n>0))return"";var p=r/n*100;if(p<0.1)return"top 0.1%";if(p<1)return"top "+(Math.ceil(p*10)/10).toFixed(1)+"%";return"top "+Math.ceil(p)+"%";}'
  + 'function gameChip(id,cls,href,html,title){if(document.getElementById(id))return;var p=wrap.parentNode;if(!p)return;var a=document.createElement("a");a.id=id;a.className="mindy-game "+cls;a.href=href;a.title=title;a.innerHTML=html;var before=document.getElementById("mindyPlan")||document.getElementById("mindyUpg")||wrap;if(id==="mindyStreak"){var rk=document.getElementById("mindyRank");if(rk)before=rk;}p.insertBefore(a,before);}'
  + 'function paintGame(t,em){var h={"x-mi-auth-token":t,"x-user-email":em};'
  +   'fetch("/api/app/streak",{method:"POST",credentials:"same-origin",headers:h}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(!d||d.status!=="ok"||!(d.streak>0))return;var n=d.streak;var tip=d.creditsEligible===false?"Pro members earn +25 credits every 7 days in a row":(d.next&&d.next.credits?(d.next.inDays===1?"Come back tomorrow":d.next.inDays+" more days")+" for +"+d.next.credits+" credits":"");gameChip("mindyStreak","streak","/app",\'<svg viewBox="0 0 24 24"><path d="M12 22c4 0 7-3 7-7 0-4-3-6-4-10-2 2-3 4-3 6-1-1-2-2-2-4-3 3-5 5-5 8 0 4 3 7 7 7z"/></svg>\'+n+"-day streak",n+" days in a row"+(tip?" · "+tip:""));}).catch(function(){});'
  +   'fetch("/api/app/my-ranking?email="+encodeURIComponent(em),{credentials:"same-origin",headers:h}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(!d)return;var icon=\'<svg viewBox="0 0 24 24"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 01-10 0z"/><path d="M17 5h3v2a3 3 0 01-3 3M7 5H4v2a3 3 0 003 3"/></svg>\';if(d.status==="no_uei"){gameChip("mindyRank","rank","/app?panel=vault",icon+"Get ranked","Add your UEI in My Vault to see where you rank among federal contractors");return;}if((d.status==="not_found"||d.status==="not_ranked")&&d.uei){gameChip("mindyRank","rank","/app?panel=vault",icon+"Not ranked yet","We don\\u2019t see federal contract dollars for UEI "+d.uei+" in our awards data yet. Check the UEI in My Vault, or it updates as new awards come in.");return;}if(d.status!=="ok"||!d.ranking)return;var k=d.ranking;var st=k.state&&k.rankState?" · #"+Number(k.rankState).toLocaleString()+" in "+k.state:"";gameChip("mindyRank","rank","/app",icon+"#"+Number(k.rankAll).toLocaleString(),"Rank #"+Number(k.rankAll).toLocaleString()+" of "+Number(k.countAll).toLocaleString()+" federal contractors ("+topPct(k.rankAll,k.countAll)+")"+st+", by lifetime federal dollars to UEI "+k.uei);}).catch(function(){});'
  + '}'
  + 'if(!t||tokExpired(t)){paintSignedOut();return;}'
  + 'if(em){paintInitial("",em);renderHeader("");}'
  + 'var meHdrs={"x-mi-auth-token":t};if(em)meHdrs["x-user-email"]=em;'
  + 'fetch("/api/app/me"+(em?("?email="+encodeURIComponent(em)):""),{credentials:"same-origin",headers:meHdrs}).then(function(r){if(r.status===401){paintSignedOut();return null;}return r.ok?r.json():null;}).then(function(d){if(!d||!d.email)return;announce("valid");em=d.email;renderAvatar(d.name||"",d.picture||"");renderHeader(d.name||"");paintPlan(d);paintGame(t,em);}).catch(function(){});'
  // Usage-gated Proposals entry: reveal it only when the signed-in user isPro OR has
  // drafted before (approved display rule). One cheap probe (exact count + Pro resolve).
  // Fails silent — the entry just stays hidden, never a broken/dead link.
  + 'fetch("/api/app/proposal/drafts?probe=1&email="+encodeURIComponent(em),{headers:{"x-mi-auth-token":t,"x-user-email":em}}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(!d)return;var show=d.isPro||d.hasDrafts===true;if(!show)return;var a=document.getElementById("mindyAcctProp");if(!a)return;a.style.display="flex";var n=Number(d.draftCount||0);if(n>0){var ct=document.getElementById("mindyAcctPropCt");if(ct){ct.textContent=n+(n===1?" draft":" drafts");ct.style.display="inline-block";}}}).catch(function(){});'
  // Settings → inside /app, switch to the Settings panel in place (window.__mindyOpenSettings, set by
  // /app). Everywhere else the href takes you to /app?panel=settings. There is no second Settings.
  + 'var setLink=document.getElementById("mindyAcctSettings");if(setLink)setLink.addEventListener("click",function(e){if(typeof window.__mindyOpenSettings==="function"){e.preventDefault();setOpen(false);window.__mindyOpenSettings();}});'
  // Dropdown open/close + click-away + Esc.
  + 'function setOpen(o){menu.classList.toggle("open",o);btn.setAttribute("aria-expanded",o?"true":"false");}'
  + 'btn.onclick=function(e){e.stopPropagation();setOpen(!menu.classList.contains("open"));};'
  + 'document.addEventListener("click",function(e){if(!wrap.contains(e.target))setOpen(false);});'
  + 'document.addEventListener("keydown",function(e){if(e.key==="Escape")setOpen(false);});'
  // Sign out: clear the same MI localStorage keys /app clears, then hand off to
  // /app which finishes the Supabase session sign-out and shows the sign-in form.
  + 'var MAPS_HOME="' + MAPS_HOME_PATH + '";var out=document.getElementById("mindyAcctOut");if(out)out.onclick=function(){var host=window.__mindySignOut;if(typeof host==="function"&&!out.__hostDone){out.__hostDone=1;Promise.resolve().then(host).catch(function(){}).then(function(){out.onclick();});return;}try{["mi_beta_auth_token","mi_beta_2fa_token","mi_beta_email","mi_beta_authenticated_at","mi_beta_2fa_verified_at","briefings_access_email"].forEach(function(k){localStorage.removeItem(k);});}catch(e){}fetch("/api/auth/maps-signout",{method:"POST",credentials:"same-origin"}).catch(function(){}).then(function(){location.href=MAPS_HOME;});};'
  + '})();'
  // SEC-5d partner-referral handoff for the server-rendered Map/Today pages (React pages use
  // <PartnerReferralClaimer/>): a pending code + a verified session token → POST the claim; the
  // server decides identity and eligibility. Cleared only on a terminal server answer. No `$`
  // anywhere in this string (the map injects it via String.replace).
  + '(function(){try{var K="mindy_partner_ref",T="mindy_partner_ref_claim_at";var code=null;try{code=localStorage.getItem(K);}catch(e){}if(!code){var m=document.cookie.match(/(?:^|; )mindy_partner_ref=([^;]*)/);code=m?decodeURIComponent(m[1]):null;}if(!code)return;var t=null;try{t=localStorage.getItem("mi_beta_auth_token");}catch(e){}if(!t)return;try{var last=Number(sessionStorage.getItem(T)||0);if(last&&Date.now()-last<20000)return;sessionStorage.setItem(T,String(Date.now()));}catch(e){}fetch("/api/app/partner-referral/claim",{method:"POST",headers:{"content-type":"application/json","x-mi-auth-token":t},body:JSON.stringify({code:String(code).trim().toUpperCase()})}).then(function(r){return r.json().catch(function(){return null;});}).then(function(j){if(j&&j.clearPending===true){try{localStorage.removeItem(K);}catch(e){}document.cookie="mindy_partner_ref=; path=/; max-age=0; SameSite=Lax";}}).catch(function(){});}catch(e){}})();'
  // One-time Nov 28 event pop-up on the server-rendered pages (React pages load it from the root
  // layout). The script guards itself (window.__lcbPop + localStorage), so loading it twice is harmless.
  + '(function(){try{if(window.__lcbPopLoad)return;window.__lcbPopLoad=1;var s=document.createElement("script");s.src="/event-popup.js";s.defer=true;document.head.appendChild(s);}catch(e){}})();'
  // "Get help" button on the server-rendered pages (React pages load it from the root layout).
  // The script guards itself (window.__mindyHelp), so loading it twice is harmless.
  + '(function(){try{if(window.__mindyHelpLoad)return;window.__mindyHelpLoad=1;var s=document.createElement("script");s.src="/help-widget.js";s.defer=true;document.head.appendChild(s);}catch(e){}})();'
  + '</script>'
  // Deploy identity so `verify:maps-account --live --expect-sha` can tell THIS
  // release from whichever production build is currently serving. Hex-only; the
  // served comment must not contain `$` (map injects via String.replace).
  + '<!-- maps-account-build:'
  + String(process.env.VERCEL_GIT_COMMIT_SHA || '').replace(/[^a-fA-F0-9]/g, '')
  + ' -->';
