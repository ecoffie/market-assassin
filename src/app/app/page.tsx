'use client';

import { forecastsLabel } from '@/lib/marketing-stats';
import MindyLoader from '@/components/app/MindyLoader';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, Suspense } from 'react';
import { WELCOME_PATH } from '@/lib/mindy/post-signup-destination';
import { shouldRouteToWelcome, WELCOME_CHOSEN_KEY, welcomeChosenBy } from '@/lib/mindy/welcome-gate';
import { encodePendingNext, oauthOnboardingRedirect, onboardingRedirectPath, PENDING_NEXT_KEY, readPendingNext, signInReturnPath } from '@/lib/mindy/sign-in-return';
import { useSearchParams } from 'next/navigation';
import UnifiedSidebar, { type AppPanel, type AppTier } from '@/components/app/UnifiedSidebar';
import AppNavTabs from '@/components/app/AppNavTabs';
import AskMindyFab from '@/components/app/AskMindyFab';
import GlobalLookup from '@/components/app/GlobalLookup';
import ProductTour from '@/components/app/ProductTour';
import PanelContainer from '@/components/app/panels';
import ClientWorkspaceBanner from '@/components/app/ClientWorkspaceBanner';
import PublicAccountMenu from '@/components/public-site/PublicAccountMenu';
import { ACCOUNT_MENU_CSS, ACCOUNT_MENU_JS, accountMenuHtml } from '@/app/opportunity-map/account-menu';
import CapabilityNudge from '@/components/app/CapabilityNudge';
import { reconcileActiveWorkspace, getActiveWorkspace } from '@/components/app/activeWorkspace';
import VoiceCaptureModal from '@/components/app/voice/VoiceCaptureModal';
import { Mic, Menu } from 'lucide-react';
import { MindyLogo } from '@/components/mindy/MindyLogo';
import { ToastHost } from '@/components/app/Toast';
import { getSupabase } from '@/lib/supabase/client';
import { clearStoredSupabaseSession, storedSupabaseSessionEmails } from '@/lib/supabase/stored-session';
import { scopeMiCredentials, isGatedMindyApi, skipAuthRecovery, requestAccountEmail } from '@/lib/app/auth-recovery';
import { getMIApiHeaders, miTokensForAccount, tokenEmail } from '@/components/app/authHeaders';
import { isNativeApp } from '@/lib/native/platform';
import { notifyNativeAuthChanged, unregisterStoredNativePush } from '@/lib/native/push-lifecycle';
import {
  AUTH_UNAVAILABLE_EXHAUSTED_MESSAGE,
  AUTH_UNAVAILABLE_MESSAGE,
  AUTH_UNAVAILABLE_RELOAD_MESSAGE,
  BOOTSTRAP_RETRY_DELAYS_MS,
  classifySessionFailure,
  decideBootstrapFailure,
  type BootstrapAttempt,
  type BootstrapGuard,
  type ProfileLoadResult,
  type BootstrapOutcome,
  type SessionFailure,
} from '@/lib/app/session-outage';
import { classifySupabaseAuthFailure } from '@/lib/auth/supabase-auth-failure';
import { sendAppEngagement } from '@/components/app/track';
import { getStoredPartnerRef } from '@/lib/mindy/partner-referral-client';
import { signInWithGoogle, signInWithMicrosoft } from '@/lib/supabase/auth';
import { parseAppDeepLink } from '@/lib/app/deep-link-params';
import { magicLinkErrorMessage } from '@/lib/mindy/magic-link-error';
import { MAP_SHELL_HOME_EVENT, isMapShellPanel } from '@/lib/app/map-shell';
import { KNOWN_PANELS } from '@/lib/app/known-panels';
import { dedicatedRouteForPanelParam } from '@/components/app/nav-groups';
import { isTodayHomeEnabled, isTodayPanelParam } from '@/lib/app/today-home';
import { TAB_ASK_CHAT_EVENT } from '@/lib/app/tab-ask';
import TrialOfferBanner from '@/components/app/TrialOfferBanner';
import PastDueBanner from '@/components/app/PastDueBanner';
import { TRIAL_CTA_LABEL } from '@/lib/public-site/trial-cta';

// The "Today" page (src/lib/app/today-home.ts) — default OFF; while on it is a sidebar row and ?panel=today.
const TODAY_HOME = isTodayHomeEnabled();
// Where a signed-in user lands on /app: Opportunities → SAM Dashboard (Eric, 2026-12-03 — "not the Map /
// Today"). It was Today's Intel ('dashboard'), or Today while that switch was on. Every tier can open it.
// An explicit ?panel=<id> still wins (deep-link effect below).
const HOME_PANEL: AppPanel = 'market-intel';

/** The shared account-menu script (map + public pages) without its <script> wrapper. */
const ACCOUNT_MENU_SCRIPT = ACCOUNT_MENU_JS.replace(/^<script>/, '').replace(/<\/script>[\s\S]*$/, '');

const TWO_FACTOR_SESSION_MS = 12 * 60 * 60 * 1000;
const TWO_FACTOR_TOKEN_KEY = 'mi_beta_2fa_token';
const MI_AUTH_TOKEN_KEY = 'mi_beta_auth_token';

/** Everything resolveSession's decision depends on, as one comparable string. */
function storedCredentialSnapshot(): string {
  if (typeof window === 'undefined') return '';
  return [
    localStorage.getItem('mi_beta_email'),
    localStorage.getItem(MI_AUTH_TOKEN_KEY),
    localStorage.getItem(TWO_FACTOR_TOKEN_KEY),
  ].map((v) => v ?? '').join('\u0000');
}

function clearStoredAppAuth() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('mi_beta_email');
  localStorage.removeItem('mi_beta_authenticated_at');
  localStorage.removeItem('mi_beta_2fa_verified_at');
  localStorage.removeItem(MI_AUTH_TOKEN_KEY);
  localStorage.removeItem(TWO_FACTOR_TOKEN_KEY);
  notifyNativeAuthChanged();
}

// Loading fallback
function DashboardLoading() {
  return (
    <MindyLoader variant="screen" title="Loading Mindy" steps={['Your account', 'Your market', 'Today\u2019s intel']} />
  );
}



// Wrap in Suspense for useSearchParams
export default function AppPage() {
  return (
    <Suspense fallback={<DashboardLoading />}>
      {/* Wraps the whole /app tree so any panel can call useToast() to
          surface action confirmations (Track in Pipeline, Saved, etc).
          Same pattern Linear / Vercel / Notion use — fixed-position
          bottom-right stack with auto-dismiss + optional Undo. */}
      <ToastHost>
        <AppDashboard />
      </ToastHost>
    </Suspense>
  );
}

function AppDashboard() {
  const [email, setEmail] = useState<string | null>(null);
  // Read by the mount-once fetch wrapper, which cannot close over `email`.
  const emailRef = useRef<string | null>(null);
  // Sync after commit (layout effect runs before children's passive effects issue
  // requests), never during render: a render React discards must not re-scope a request.
  useLayoutEffect(() => {
    emailRef.current = email;
  }, [email]);
  const [tier, setTier] = useState<AppTier>('free');
  // True once /api/access/check has answered, so the free-only trial banner never flashes for Pro.
  const [tierResolved, setTierResolved] = useState(false);
  const [coachModeAllowed, setCoachModeAllowed] = useState(false);
  // Internal staff (govcongiants / getmindy team). Kept for staff-only treatment;
  // no longer gates the prototype demo tabs.
  const [isStaff, setIsStaff] = useState(false);
  // On the MINDY_PROTOTYPE_EMAILS allowlist → may see the demo/case-study prototype
  // tabs (Vehicle Expiry Watch, SMB Market Research, Market Research Report). Off by
  // default for everyone — incl. staff & demo accounts — so they get the clean view.
  const [canSeePrototypes, setCanSeePrototypes] = useState(false);
  const [activePanel, setActivePanel] = useState<AppPanel>(HOME_PANEL);
  // Optional context the previous panel can pass to the next (e.g.
  // PipelinePanel sets { pursuit_id } when user clicks 'Draft Proposal'
  // so ProposalsPanel knows which pursuit to auto-load docs for).
  // Clears the next time the user manually navigates so a context
  // doesn't persist across unrelated panel switches.
  const [panelContext, setPanelContext] = useState<Record<string, unknown> | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  // Interactive product tour (PRD-interactive-product-tour). Auto-starts once
  // for a new user; replayable from Settings via the 'mindy:start-tour' event.
  const [runTour, setRunTour] = useState(false);
  const [tourRunId, setTourRunId] = useState(0);
  // Voice capture FAB state — mobile-first surface, also reachable
  // via the in-panel button on Pipeline. Single mount so the modal
  // doesn't double up when Pipeline is also showing one.
  const [isVoiceCaptureOpen, setIsVoiceCaptureOpen] = useState(false);
  // Mobile sidebar drawer state. Desktop ignores this.
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string | null>(null);
  const [pendingEmail, setPendingEmail] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [showSignInPassword, setShowSignInPassword] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [authStep, setAuthStep] = useState<'credentials' | 'code'>('credentials');
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  // When sign-in fails because the email has NO account yet (email-only beta user),
  // show a one-click "Set up my account" instead of a dead-end "forgot password".
  const [needsSetup, setNeedsSetup] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  // Password is the DEFAULT sign-in (Eric 2026-07-27) — the mature-SaaS pattern (password primary,
  // magic-link/SSO as alternatives). Was magic-link-first (false); flipped to true so the password
  // form is the always-on primary. Magic-link is a co-equal inline "one-time sign-in link" button
  // ON the password form (not a toggle-view). Kept as state for the existing magic-link-sent view.
  const [usePasswordSignIn, setUsePasswordSignIn] = useState(true);
  const [oauthLoading, setOauthLoading] = useState<'google' | 'microsoft' | 'apple' | null>(null);
  // ?signup=1 opens the CREATE-ACCOUNT tab directly. The MCP OAuth consent screen
  // (/oauth/authorize) sends brand-new users here: it previously said only "Sign in
  // to Mindy" and dropped a stranger on a login box for an account they don't have
  // (Eric's friend, 2026-07-27). Deep-linking the right tab is the difference between
  // self-serving and emailing support.
  const [isSignUpMode, setIsSignUpMode] = useState(false);
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpSent, setSignUpSent] = useState(false);

  // Build the post-OAuth redirectTo, preserving a same-site ?next= so sign-in returns
  // the user to where they started (e.g. /opportunity-map) instead of always /app.
  // Onboarding reads this next and honors it for returning users. Open-redirect guarded.
  const oauthRedirectTo = useCallback((): string | undefined => {
    if (typeof window === 'undefined') return undefined;
    return oauthOnboardingRedirect(window.location.origin, new URLSearchParams(window.location.search).get('next'));
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    setOauthLoading('google');
    setAuthError(null);
    const result = await signInWithGoogle(oauthRedirectTo());
    if (!result.success) {
      setAuthError(result.error || 'Could not connect with Google');
      setOauthLoading(null);
    }
    // success path: Supabase → Google → /app/onboarding?next=… → next (or /app)
  }, [oauthRedirectTo]);

  const handleMicrosoftSignIn = useCallback(async () => {
    setOauthLoading('microsoft');
    setAuthError(null);
    const result = await signInWithMicrosoft(oauthRedirectTo());
    if (!result.success) {
      setAuthError(result.error || 'Could not connect with Microsoft');
      setOauthLoading(null);
    }
  }, [oauthRedirectTo]);
  // Apple sign-in disabled until Apple OAuth provider is connected — handler removed;
  // restore it + signInWithApple import + the button when configured.
  const activePanelRef = useRef<AppPanel>(HOME_PANEL);
  // Single-flight guards so a burst of concurrent 401s triggers ONE recovery,
  // and so the proactive refresh only runs once per app load.
  // Holds the in-flight token-refresh promise so concurrent 401s share ONE
  // recovery (and all learn its success/failure to retry). null when idle.
  const sessionRecoveryPromiseRef = useRef<Promise<boolean> | null>(null);
  const refreshAttemptedRef = useRef(false);
  // Sign-in GENERATION. Bumped whenever credentials are established or dropped by the user
  // (password sign-in, 2FA verify, a magic-link/OAuth sign-in event, sign-out). A bootstrap or an
  // outage retry captures it when it starts and refuses to write OR clear storage once it has
  // moved — a stale retry must never overwrite or wipe a newer sign-in (Codex P1, 2026-12-05).
  const authGenerationRef = useRef(0);
  // The pending outage-retry timer, so a new sign-in can cancel it outright.
  const bootstrapRetryTimerRef = useRef<number | null>(null);
  const bumpAuthGeneration = useCallback(() => {
    authGenerationRef.current += 1;
    if (bootstrapRetryTimerRef.current !== null) {
      window.clearTimeout(bootstrapRetryTimerRef.current);
      bootstrapRetryTimerRef.current = null;
    }
  }, []);
  /** Snapshot of "who is signed in here" — still current only if nothing signed in/out since. */
  // `alive`: the caller's own liveness (the bootstrap effect passes "not cleaned up"), so a
  // mint that resolves after its effect is gone writes nothing and applies no profile.
  const captureAuthGuard = useCallback((alive: () => boolean = () => true): BootstrapGuard => {
    const gen = authGenerationRef.current;
    let token = typeof window !== 'undefined' ? localStorage.getItem(MI_AUTH_TOKEN_KEY) : null;
    return {
      generation: gen,
      alive,
      expectedToken: () => token,
      // Accept a rotation THIS flow made itself (its own profile load's refresh), so the guard
      // still rejects an unrelated change (another tab) but not our own (Codex round 5, P2).
      adopt: (next: string | null) => { token = next; },
      ok: () => alive()
        && authGenerationRef.current === gen
        && (typeof window === 'undefined' || localStorage.getItem(MI_AUTH_TOKEN_KEY) === token),
      // WHY the guard failed, because the three causes need different handling (Codex round 7):
      // 'cancelled' (effect cleaned up) and 'generation' (a newer same-tab sign-in owns the UI)
      // → do nothing; 'credential' (another tab changed the stored token) → re-resolve.
      why: () => {
        if (!alive()) return 'cancelled';
        if (authGenerationRef.current !== gen) return 'generation';
        if (typeof window !== 'undefined' && localStorage.getItem(MI_AUTH_TOKEN_KEY) !== token) return 'credential';
        return 'ok';
      },
    };
  }, []);
  const panelStartedAtRef = useRef<number>(Date.now());
  const sessionIdRef = useRef<string>(
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );

  const searchParams = useSearchParams();
  const resetSuccess = searchParams.get('reset') === 'success';
  const setupSuccess = searchParams.get('setup') === 'success';
  // ?signup=1 → land on Create account (see isSignUpMode). Effect, not initial state,
  // because useSearchParams resolves after the first client render.
  const wantsSignup = searchParams.get('signup') === '1';
  useEffect(() => {
    if (wantsSignup) setIsSignUpMode(true);
  }, [wantsSignup]);

  // The access check carries only its account's tokens — never a stored token for another
  // account (e.g. mid account switch). The account is named by the URL-encoded ?email= the
  // caller already sends (the wrapper reads it); NOT an x-user-email header, because a raw
  // header throws in Headers() for an email outside Latin-1 and the dashboard would not open.
  const getTwoFactorHeaders = useCallback((forEmail: string): Record<string, string> => {
    if (typeof window === 'undefined') return {};

    const { authToken, twoFactorToken } = miTokensForAccount(forEmail);
    const headers: Record<string, string> = {};
    if (authToken) headers['x-mi-auth-token'] = authToken;
    if (twoFactorToken) headers['x-mi-2fa-token'] = twoFactorToken;
    return headers;
  }, []);

  // Every event goes through the shared AUTHENTICATED transport (keepalive fetch +
  // x-mi-auth-token). This used to sendBeacon the unload flush, which cannot carry the
  // header /api/app/engagement has required since #1232 — so every tab-hide/close
  // panel_time was silently 401'd from 2026-08-21. See sendAppEngagement in track.ts.
  const trackEngagement = useCallback((
    eventType: 'page_view' | 'tool_use' | 'login' | 'profile_update' | 'onboarding_step',
    metadata: Record<string, unknown>,
  ) => {
    if (!email || typeof window === 'undefined') return;

    sendAppEngagement(email, {
      eventType,
      eventSource: 'market_intelligence',
      metadata: {
        ...metadata,
        session_id: sessionIdRef.current,
        path: window.location.pathname,
      },
    });
  }, [email]);

  const flushPanelTime = useCallback((panel: AppPanel, reason: string) => {
    const now = Date.now();
    const durationMs = Math.max(now - panelStartedAtRef.current, 0);
    panelStartedAtRef.current = now;

    if (durationMs < 3000) return;

    trackEngagement('tool_use', {
      action: 'panel_time',
      panel,
      duration_ms: durationMs,
      flush_reason: reason,
    });
  }, [trackEngagement]);

  // Password / email-code sign-in returns to a safe ?next= (a Learn tutorial, a Map page) the way
  // Google/Microsoft already did via /app/onboarding — it used to stay on /app regardless. The
  // onboarding redirect inside loadUserProfile wins: a user with no profile goes there first.
  const leavingForOnboardingRef = useRef(false);
  // `fromMagicLink`: the emailed link lands on bare /app, so its destination was remembered in
  // this browser when the link was requested (see PENDING_NEXT_KEY). Only that path reads it, so a
  // stale request can never hijack a later password sign-in. Any sign-in clears it.
  const returnToNextAfterSignIn = useCallback((opts: { fromMagicLink?: boolean } = {}) => {
    if (typeof window === 'undefined') return;
    let pending: string | null = null;
    try {
      pending = opts.fromMagicLink ? readPendingNext(localStorage.getItem(PENDING_NEXT_KEY), Date.now()) : null;
      localStorage.removeItem(PENDING_NEXT_KEY);
    } catch { /* storage blocked → no pending destination */ }
    if (leavingForOnboardingRef.current) return;
    const dest = signInReturnPath(new URLSearchParams(window.location.search).get('next')) || pending;
    if (dest) window.location.href = dest;
  }, []);

  // `generation`: the sign-in generation this load belongs to (see authGenerationRef). If the
  // user signs in/out while it awaits the network, its result is DROPPED — no UI state, no
  // storage write or clear, no navigation (Codex round 2, P1). Omitted → never dropped.
  // `outageFallback`: the load is trying a CACHED MI token because sign-in is unreachable. A 401
  // there is against a possibly stale token, not a refusal of the live session — so it reports
  // 'rejected' to the caller (which keeps the outage retry going) instead of signing out.
  const loadUserProfile = useCallback(async (
    userEmail: string,
    // `ownership`: the load OWNS one stored credential (`ownership.token`). Another tab can sign
    // out or switch accounts without touching this tab's generation, so before applying ANY
    // result the stored MI token must still be the owned one; this load's own refresh moves the
    // owned token to its replacement and reports it back through the same object
    // (Codex round 5). Omitted → no credential-ownership check (unchanged behaviour).
    opts: {
      generation?: number;
      outageFallback?: boolean;
      alive?: () => boolean;
      ownership?: { token: string | null };
    } = {},
  ): Promise<ProfileLoadResult> => {
    const ownership = opts.ownership;
    // Superseded in THIS tab (a newer sign-in/out, or the caller is gone): someone else owns the
    // UI now, so this load touches nothing — not even the spinner.
    const supersededHere = () => (opts.generation !== undefined && authGenerationRef.current !== opts.generation)
      || (opts.alive !== undefined && !opts.alive());
    // The owned credential was replaced from OUTSIDE (another tab): drop the result, but this tab
    // still owns its spinner and must re-resolve the session (Codex round 6, P2).
    const credentialChanged = () => ownership !== undefined && typeof window !== 'undefined'
      && localStorage.getItem(MI_AUTH_TOKEN_KEY) !== ownership.token;
    const stale = () => supersededHere() || credentialChanged();
    const staleResult = (): ProfileLoadResult => (supersededHere() ? 'superseded' : 'credential-changed');
    setIsLoading(true);
    try {
      // Fetch access level. This is the FIRST gated call on load and runs before
      // the global fetch-recovery wrapper is installed, so it does its OWN silent
      // token-refresh-and-retry on a 401 — otherwise a recoverable (near-expiry)
      // token here bounces the user straight to sign-in, the #1 "Invalid 2FA
      // session" complaint. Only a refresh that genuinely fails signs them out.
      // Sign-in that could not be REACHED is not sign-in that FAILED: keep the stored session,
      // say so, and let a reload retry. Never "session expired" for an outage.
      const showAuthUnavailable = () => {
        setPendingEmail(userEmail);
        setAuthError(AUTH_UNAVAILABLE_RELOAD_MESSAGE);
      };
      // On the outage fallback the shell's global 401 recovery must stay out of it: that
      // recovery signs the user out on a refused refresh, but here a 401 is only against a
      // stale CACHED token while sign-in is down. This load does its own refresh and reports.
      const accessCheckInit = (): RequestInit => ({
        headers: getTwoFactorHeaders(userEmail),
        // An owned-credential load also refreshes on its own: the shell's recovery would rotate
        // the token behind its back and make its own result look stale.
        ...(opts.outageFallback || ownership ? { __miAuthRetry: true } : {}),
      } as RequestInit);
      let accessRes: Response;
      try {
        accessRes = await fetch(`/api/access/check?email=${encodeURIComponent(userEmail)}`, accessCheckInit());
      } catch {
        if (stale()) return staleResult();
        showAuthUnavailable();
        return 'unavailable';
      }
      if (stale()) return staleResult();
      // How the silent refresh failed, if it did: only 'rejected' (401/403) may sign the user out.
      let refreshFailure: SessionFailure | null = null;
      if (accessRes.status === 401) {
        const token = miTokensForAccount(userEmail).authToken;
        if (token) {
          try {
            const rf = await fetch('/api/auth/refresh-mi-session', {
              method: 'POST',
              headers: { 'x-mi-auth-token': token },
            });
            // An attempted refresh is 'unavailable' unless it explicitly rejects (401/403) or
            // hands back a usable token — a 200 with no token proves nothing about the session.
            refreshFailure = rf.ok ? 'unavailable' : classifySessionFailure(rf.status);
            const rfData = await rf.json().catch(() => null);
            if (stale()) return staleResult();
            if (rf.ok && rfData?.success && rfData.sessionToken) refreshFailure = null;
            // Write only if storage still holds the token we refreshed (another tab may have
            // signed in/out meanwhile); otherwise leave the newer session alone.
            if (rf.ok && rfData?.success && rfData.sessionToken && localStorage.getItem(MI_AUTH_TOKEN_KEY) === token) {
              localStorage.setItem(MI_AUTH_TOKEN_KEY, rfData.sessionToken);
              localStorage.setItem('mi_beta_authenticated_at', rfData.authenticatedAt || new Date().toISOString());
              if (ownership) ownership.token = rfData.sessionToken; // our own rotation stays ours
              accessRes = await fetch(`/api/access/check?email=${encodeURIComponent(userEmail)}`, accessCheckInit());
            }
          } catch {
            if (stale()) return staleResult();
            // The refresh never got an answer (network / outage): not a refusal.
            refreshFailure = 'unavailable';
          }
        }
      }
      const accessData = await accessRes.json().catch(() => null);
      // Everything below applies the result: drop it if a newer sign-in/out happened meanwhile.
      if (stale()) return staleResult();

      if (!accessRes.ok || !accessData?.success) {
        if (accessRes.status === 401 && refreshFailure === 'unavailable') {
          // We could not reach the refresh endpoint, so we do not know the session is dead.
          // Keep every stored credential; a later load retries.
          showAuthUnavailable();
          return 'unavailable';
        }
        if (accessRes.status >= 500) {
          showAuthUnavailable();
          return 'unavailable';
        }
        if (accessRes.status === 401 && opts.outageFallback) {
          // The CACHED token was refused while sign-in itself is unreachable: not proof the
          // user's live session is dead. Keep everything; the caller keeps retrying the mint.
          return 'rejected';
        }
        if (accessRes.status === 401) {
          // Clear shared credentials only if they are THIS account's (or unknown). If another
          // tab has since stored a different account's session, keep it; just show sign-in here.
          const storedOwner = tokenEmail(localStorage.getItem(MI_AUTH_TOKEN_KEY));
          if (!storedOwner || storedOwner === userEmail.toLowerCase().trim()) {
            clearStoredAppAuth();
            // Our own removal is not someone else's change: keep the owned snapshot in step so the
            // finally below still ends this load's spinner (Codex round 6, P2).
            if (ownership) ownership.token = localStorage.getItem(MI_AUTH_TOKEN_KEY);
          }
          setEmail(null);
          setTier('free');
          setPendingEmail(userEmail);
          setAuthError('Your Mindy session expired. Sign in again to restore Pro access.');
          return 'rejected';
        }

        throw new Error(accessData?.error || 'Could not verify Mindy access');
      }

      // Determine tier from the unified Mindy entitlement first.
      let userTier: AppTier = 'free';
      if (['free', 'pro', 'team', 'enterprise'].includes(accessData?.tier)) {
        userTier = accessData.tier as AppTier;
      } else if (accessData?.access) {
        const access = accessData.access;
        if (access.enterprise) {
          userTier = 'enterprise';
        } else if (access.team) {
          userTier = 'team';
        } else if (access.briefings || access.mi_pro) {
          userTier = 'pro';
        }
      }

      setEmail(userEmail);
      setTier(userTier);
      setTierResolved(true);
      setCoachModeAllowed(!!accessData?.coachMode?.allowed);
      setIsStaff(!!accessData?.isStaff);
      setCanSeePrototypes(!!accessData?.canSeePrototypes);

      // New-user gate: a signed-in user with NO saved profile belongs in the
      // onboarding slurpee, not the bare dashboard. `needsOnboarding` comes from the
      // already-authed access/check call above (no extra fetch, no fragile session
      // flag). OAuth already redirects to onboarding; this covers password/session
      // logins. Loop-safe: a profiled user is never needsOnboarding, and onboarding
      // only bounces PROFILED users back to /app (Eric Jun 25: "wire the routing").
      // ⚠️ Only an account that arrived WITHOUT an intent belongs in /welcome. A signed-in map
      // visit lands here as /app?panel=map (app-shell.ts SIGNED_IN_APP_REDIRECT_JS), and sending
      // that to bare /welcome made "Open the Map" a loop for every new account (2026-12-01).
      // An explicit ?panel= or an earlier /welcome choice skips the router (welcome-gate.ts).
      let welcomeChosen = false;
      try { welcomeChosen = welcomeChosenBy(localStorage.getItem(WELCOME_CHOSEN_KEY), userEmail); } catch { /* storage blocked → not chosen */ }
      if (
        typeof window !== 'undefined'
        && shouldRouteToWelcome({
          needsOnboarding: !!accessData?.needsOnboarding,
          pathname: window.location.pathname,
          search: window.location.search,
          chosen: welcomeChosen,
        })
      ) {
        // Stamp the email FIRST + only redirect when the MI token is present — the
        // onboarding page needs BOTH in localStorage to auth a password/session
        // login. The gate previously redirected before loadUserProfile wrote
        // mi_beta_email (~20 lines below), so onboarding couldn't find the session
        // and bounced to /signup → a login loop (Eric Jun 25). No token → stay on
        // the dashboard rather than loop.
        const miTok = localStorage.getItem('mi_beta_auth_token');
        if (miTok) {
          try { localStorage.setItem('mi_beta_email', userEmail); } catch { /* */ }
          // Legacy default removed 2026-08-25 — an account with no intent belongs in the
          // intent router, never the retired profile builder.
          // Carry the destination the user signed in for (?next=, or the magic link's remembered
          // one while its #access_token is still in the URL) through /welcome.
          let returnPath = signInReturnPath(new URLSearchParams(window.location.search).get('next'));
          try {
            if (!returnPath && window.location.hash.includes('access_token')) {
              returnPath = readPendingNext(localStorage.getItem(PENDING_NEXT_KEY), Date.now());
            }
            localStorage.removeItem(PENDING_NEXT_KEY);
          } catch { /* storage blocked → bare /welcome */ }
          leavingForOnboardingRef.current = true;
          window.location.href = onboardingRedirectPath(returnPath);
          return 'ok';
        }
      }

      // If the currently-active panel is gated for this tier, swap to the
      // first accessible one. A ?panel=dashboard deep link (Intel, AI briefings)
      // is Pro+, so free users would otherwise land on a locked screen.
      // For free users we surface 'alerts' (Source Feed = their Daily Alerts).
      if (userTier === 'free' && activePanelRef.current === 'dashboard') {
        activePanelRef.current = 'alerts';
        setActivePanel('alerts');
      }
      if (
        activePanelRef.current === 'coach'
        && !accessData?.coachMode?.allowed
        && userTier !== 'team'
        && userTier !== 'enterprise'
      ) {
        activePanelRef.current = HOME_PANEL;
        setActivePanel(HOME_PANEL);
      }

      // Store email in localStorage
      if (typeof window !== 'undefined') {
        localStorage.setItem('mi_beta_email', userEmail);
        localStorage.setItem('mi_beta_authenticated_at', new Date().toISOString());
        // SAFETY: drop any Coach Mode active-workspace that a DIFFERENT login set
        // (or a legacy key with no owner stamp), so this session can never start
        // silently operating as someone else's client.
        reconcileActiveWorkspace(userEmail);
        notifyNativeAuthChanged();
      }
      return 'ok';
    } catch (error) {
      console.error('Failed to load user profile:', error);
      return 'error';
    } finally {
      // A superseded load must not end the NEWER sign-in's loading state either.
      // A credential replaced by another tab still releases THIS load's spinner (the caller
      // re-resolves); only a same-tab supersession leaves the UI to the newer flow.
      if (!supersededHere()) setIsLoading(false);
    }
  }, [getTwoFactorHeaders]);

  // Peek the live Supabase (OAuth) session email WITHOUT doing the full bootstrap
  // (no network call, no localStorage writes). Used at mount to decide whether a
  // cached MI session is stale — the live OAuth session is the source of truth for
  // identity, so a stored localStorage email that disagrees with it must be dropped.
  const peekSupabaseSessionEmail = useCallback(async (): Promise<string | null> => {
    const supabase = getSupabase();
    if (!supabase) return null;
    try {
      // SDK refresh outages: supabase-js used to delete the stored session on a JSON 500/429 refresh
      // answer. getSupabase() now wraps its fetch (src/lib/supabase/refresh-outage-fetch.ts) so those
      // read as a retryable error: the session is kept and getSession() reports the error instead.
      // (Q6, Reviewer B on #3020.)
      const { data: { session } } = await supabase.auth.getSession();
      const sessionEmail = session?.user?.email?.toLowerCase().trim();
      return session?.access_token && sessionEmail ? sessionEmail : null;
    } catch {
      return null;
    }
  }, []);

  // Exchange the live Supabase session for an MI token. Returns WHY it failed, because the
  // callers must not sign the user out when sign-in was merely unreachable ('unavailable':
  // network error, 5xx, mindy-session's 503 auth_unavailable). Only 'no-session' / 'rejected'
  // (a definitive 401/403) clear stored auth.
  const bootstrapFromSupabaseSession = useCallback(async (guard?: BootstrapGuard): Promise<BootstrapAttempt> => {
    // Every result names the Supabase account THIS attempt saw (null before a session was read),
    // so a cached-token fallback is only ever matched against the account that just failed to
    // mint — never an earlier one (Codex round 4, P1).
    let seenEmail: string | null = null;
    const result = (outcome: BootstrapOutcome): BootstrapAttempt => ({ outcome, email: seenEmail });
    const supabase = getSupabase();
    if (!supabase) {
      console.warn('[Mindy bootstrap] Supabase client not configured');
      return result('no-session');
    }

    let session: Awaited<ReturnType<typeof supabase.auth.getSession>>['data']['session'] = null;
    try {
      // A 5xx/429 on the SDK's own token refresh now arrives here as a retryable error (see
      // peekSupabaseSessionEmail), never as a deleted session.
      const { data, error } = await supabase.auth.getSession();
      session = data.session;
      // An expired access token is refreshed inside getSession; if Supabase is down that
      // refresh fails with a retryable error and no session — that is an outage, not a sign-out.
      if (!session && error && classifySupabaseAuthFailure(error) === 'unavailable') {
        console.warn('[Mindy bootstrap] Supabase session refresh unreachable:', error);
        return result('unavailable');
      }
    } catch (err) {
      console.warn('[Mindy bootstrap] getSession threw:', err);
      return result('unavailable');
    }
    const sessionEmail = session?.user?.email?.toLowerCase().trim();
    seenEmail = sessionEmail || null;
    if (!session?.access_token || !sessionEmail) {
      console.info('[Mindy bootstrap] No Supabase session in storage');
      return result('no-session');
    }

    let res: Response;
    try {
      res = await fetch('/api/auth/mindy-session', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });
    } catch (err) {
      console.error('[Mindy bootstrap] /api/auth/mindy-session fetch failed:', err);
      return result('unavailable');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success || !data.sessionToken) {
      console.error('[Mindy bootstrap] mindy-session returned non-success:', res.status, data);
      return result(res.ok ? 'unavailable' : classifySessionFailure(res.status));
    }

    // Someone signed in/out while this mint was in flight: never overwrite their credentials.
    if (guard && !guard.ok()) return result(guard.why() === 'credential' ? 'credential-changed' : 'superseded');
    localStorage.setItem(MI_AUTH_TOKEN_KEY, data.sessionToken);
    localStorage.setItem('mi_beta_authenticated_at', data.authenticatedAt || new Date().toISOString());
    localStorage.setItem('mi_beta_email', sessionEmail);
    // Drop any earlier outage notice BEFORE loading the profile, so an error or notice that
    // loadUserProfile sets is the one the user sees (Codex P2).
    setAuthError(null);
    // The guard's generation rides into the profile load: a sign-in/out during /api/access/check
    // drops the result instead of restoring this account (Codex round 2, P1).
    // This load owns the token just minted: another tab replacing it mid-load drops the result.
    const loaded = await loadUserProfile(sessionEmail, {
      generation: guard?.generation,
      alive: guard?.alive,
      ownership: { token: data.sessionToken },
    });
    // The landing is only complete once ACCESS is established: a mint whose profile load came
    // back unavailable/rejected/error is 'profile-incomplete' — the load already showed its own
    // notice and kept credentials; nothing may consume the destination (Codex round 4, P2).
    if (loaded === 'superseded') return result('superseded');
    if (loaded === 'credential-changed') return result('credential-changed');
    return result(loaded === 'ok' ? 'ok' : 'profile-incomplete');
  }, [loadUserProfile]);

  // Proactively renew the MI token so an active user never hits the 30-day
  // expiry cliff. Runs once per app load: if the stored token is older than ~23
  // days (i.e. within a week of its 30-day TTL), exchange it for a fresh one.
  // Cheap no-op for fresh tokens; silent on failure (recovery handles real death).
  const maybeRefreshMIToken = useCallback(async () => {
    if (refreshAttemptedRef.current) return;
    refreshAttemptedRef.current = true;
    if (typeof window === 'undefined') return;

    const token = localStorage.getItem(MI_AUTH_TOKEN_KEY);
    const authedAt = localStorage.getItem('mi_beta_authenticated_at');
    if (!token || !authedAt) return;

    const ageMs = Date.now() - new Date(authedAt).getTime();
    const REFRESH_AFTER_MS = 23 * 24 * 60 * 60 * 1000; // 7 days before the 30-day TTL
    if (!Number.isFinite(ageMs) || ageMs < REFRESH_AFTER_MS) return;

    try {
      const res = await fetch('/api/auth/refresh-mi-session', {
        method: 'POST',
        headers: { 'x-mi-auth-token': token },
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && data.sessionToken) {
        localStorage.setItem(MI_AUTH_TOKEN_KEY, data.sessionToken);
        localStorage.setItem('mi_beta_authenticated_at', data.authenticatedAt || new Date().toISOString());
      }
    } catch {
      /* non-fatal: token still valid until TTL; recovery covers real expiry */
    }
  }, []);

  // Global recovery when an /api/app/* call returns 401 (token expired, missing,
  // or no longer verifies). Try ONE silent refresh from the stored token; if it
  // can't be renewed, clear auth and show a clear "sign in again" prompt instead
  // of leaving the user on a blank, broken-looking panel. Single-flight guarded.
  // Returns true if the token was silently refreshed (caller can retry the
  // original request), false if the user was genuinely signed out.
  const handleAppSessionExpired = useCallback(async (forAccount?: string): Promise<boolean> => {
    // Single-flight: concurrent 401s share ONE in-flight refresh instead of
    // firing a storm of refresh calls. Each caller awaits the same promise and
    // learns whether recovery succeeded, so every one of them can retry.
    if (sessionRecoveryPromiseRef.current) return sessionRecoveryPromiseRef.current;

    const run = (async (): Promise<boolean> => {
      const token = typeof window !== 'undefined' ? localStorage.getItem(MI_AUTH_TOKEN_KEY) : null;
      // Recovery must own the failed request's account: if storage now holds ANOTHER account's
      // session (another tab signed in), do not refresh it and never clear it (Codex P1).
      const want = (forAccount || '').toLowerCase().trim();
      const storedEmail = tokenEmail(token);
      if (want && storedEmail && storedEmail !== want) return false;
      if (token) {
        let refreshFailure: SessionFailure = 'unavailable';
        try {
          const res = await fetch('/api/auth/refresh-mi-session', {
            method: 'POST',
            headers: { 'x-mi-auth-token': token },
          });
          refreshFailure = classifySessionFailure(res.status);
          const data = await res.json().catch(() => null);
          if (res.ok && data?.success && data.sessionToken) {
            // Another tab may have signed in/out while the refresh was in flight: write (and
            // replay) only if storage still holds the exact credential we refreshed.
            if (localStorage.getItem(MI_AUTH_TOKEN_KEY) !== token) return false;
            localStorage.setItem(MI_AUTH_TOKEN_KEY, data.sessionToken);
            localStorage.setItem('mi_beta_authenticated_at', data.authenticatedAt || new Date().toISOString());
            return true;
          }
        } catch {
          refreshFailure = 'unavailable'; // no answer at all (network / outage)
        }
        // The refresh endpoint could not be reached or errored (5xx, network): we do NOT know
        // the session is dead, so keep it. The caller keeps its original 401; a later request
        // retries. Only a definitive 401/403 from the refresh falls through to sign-out.
        if (refreshFailure === 'unavailable') return false;
      }
      // Could not refresh → genuinely signed out. Clear ONLY if storage still holds the exact
      // credential we tried; a newer sign-in (another tab) must survive.
      const nowToken = typeof window !== 'undefined' ? localStorage.getItem(MI_AUTH_TOKEN_KEY) : null;
      if (nowToken !== token) return false;
      clearStoredAppAuth();
      setEmail(null);
      setAuthError('Your session expired. Sign in again to restore access.');
      setAuthStep('credentials');
      return false;
    })();

    sessionRecoveryPromiseRef.current = run;
    try {
      return await run;
    } finally {
      // Release the single-flight guard shortly after so a genuinely-new later
      // expiry can recover again, but a burst collapses into one refresh.
      window.setTimeout(() => { sessionRecoveryPromiseRef.current = null; }, 3000);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    bumpAuthGeneration(); // a pending outage retry must not sign the user back in
    setAuthLoading(true);
    setAuthError(null);
    setAuthMessage(null);

    try {
      if (typeof window !== 'undefined' && isNativeApp()) {
        await unregisterStoredNativePush({
          storage: window.localStorage,
          getHeaders: (e) => getMIApiHeaders(e, { 'Content-Type': 'application/json' }),
        });
      }
      const supabase = getSupabase();
      if (supabase) {
        await supabase.auth.signOut();
      }
    } catch (error) {
      console.warn('Failed to sign out of Supabase session:', error);
    } finally {
      // Always, whatever the network did: supabase-js returns before removing the session when its own refresh fails
      // (Codex on #3059), so a signed-out user would still be signed in on this device.
      clearStoredSupabaseSession();
      clearStoredAppAuth();
      setEmail(null);
      setTier('free');
      setCurrentWorkspaceId(null);
      setPendingEmail('');
      setSignInPassword('');
      setVerificationCode('');
      setAuthStep('credentials');
      setIsSignUpMode(false);
      setSignUpEmail('');
      setSignUpSent(false);
      setIsLoading(false);
      setAuthLoading(false);

      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', '/app');
      }
    }
  }, [bumpAuthGeneration]);


  useEffect(() => {
    activePanelRef.current = activePanel;
  }, [activePanel]);

  useEffect(() => {
    if (!email) return;

    panelStartedAtRef.current = Date.now();
    trackEngagement('page_view', { panel: activePanel, tier });

    // Page exit: `visibilitychange→hidden` is the last event mobile browsers reliably
    // deliver, and `pagehide` covers desktop close/navigate (and, unlike beforeunload,
    // does not disable the back/forward cache). The flush resets the clock, so when both
    // fire the second is under 3s and dropped — no double counting. A keepalive fetch
    // CAN still be lost on a hard kill; a slightly short duration is the accepted cost of
    // never sending an unauthenticated event.
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPanelTime(activePanelRef.current, 'hidden');
      } else {
        panelStartedAtRef.current = Date.now();
      }
    };
    const handlePageHide = () => flushPanelTime(activePanelRef.current, 'pagehide');

    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      flushPanelTime(activePanelRef.current, 'unmount');
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [email, activePanel, tier, trackEngagement, flushPanelTime]);

  // Tour: opt-in from Settings. It used to auto-start once for new users, but a
  // hidden driver.js overlay can swallow clicks if the tour layer initializes
  // poorly after a deploy/session restore. Keep the guided tour replayable while
  // never blocking the app on page load.
  useEffect(() => {
    const replay = () => {
      // Coach Mode: never run the client onboarding tour while operating inside
      // a client's workspace (Eric, Jun 23 2026 — "coach mode should not require
      // a tour on clients"). The tour highlights new-user onboarding panels that
      // are irrelevant (and broke) when a coach is working as a client.
      if (getActiveWorkspace()) return;
      localStorage.removeItem('mindy_tour_completed');
      setTourRunId((n) => n + 1);   // force a fresh remount
      setRunTour(true);
    };
    window.addEventListener('mindy:start-tour', replay);
    return () => window.removeEventListener('mindy:start-tour', replay);
  }, []);

  // Auto-start the tour ONCE for genuinely new users — gated to the ?onboarded=1
  // redirect from onboarding, NOT every load. The old always-on auto-start swallowed
  // clicks when the overlay initialized too early on a deploy/session-restore;
  // ?onboarded=1 only fires on the deliberate post-onboarding hop, and a short delay
  // lets the shell + first panel mount before the overlay opens. Coach mode + the
  // completion flag still apply.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('onboarded') !== '1') return;
    if (getActiveWorkspace()) return;
    if (localStorage.getItem('mindy_tour_completed') === '1') return;
    const t = setTimeout(() => { setTourRunId((n) => n + 1); setRunTour(true); }, 1200);
    return () => clearTimeout(t);
  }, []);

  const finishTour = useCallback(() => {
    setRunTour(false);
    if (typeof window !== 'undefined') localStorage.setItem('mindy_tour_completed', '1');
  }, []);

  /** Keep the address bar aligned with the active panel so refresh doesn't resurrect stale ?panel= params. */
  const syncAppUrl = useCallback((panel: AppPanel, context?: Record<string, unknown>) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams();
    if (panel !== HOME_PANEL) params.set('panel', panel);
    if (panel === 'research' && context?.keyword) {
      params.set('keyword', String(context.keyword));
    }
    if ((panel === 'vault' || panel === 'settings') && typeof context?.section === 'string') params.set('section', context.section);
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `/app?${qs}` : '/app');
  }, []);

  const handlePanelChange = useCallback((nextPanel: AppPanel, context?: Record<string, unknown>) => {
    if (nextPanel === activePanelRef.current && !context) {
      // Map re-clicked while it shows one of its sub-pages (Pursuits, Proposal …) → back to the map.
      if (nextPanel === 'map') window.dispatchEvent(new Event(MAP_SHELL_HOME_EVENT));
      return;
    }
    // Map → Ask Mindy: mark the chat so it can offer "Back to Map" without losing the session.
    if (activePanelRef.current === 'map' && nextPanel === 'chat') {
      try { sessionStorage.setItem('mindy_chat_from_map', '1'); } catch { /* unavailable */ }
    }
    flushPanelTime(activePanelRef.current, 'panel_change');
    activePanelRef.current = nextPanel;
    panelStartedAtRef.current = Date.now();
    setActivePanel(nextPanel);
    // Context is set by the previous panel via the optional 2nd arg.
    // Clearing to undefined when no context was passed prevents stale
    // context from a previous navigation from leaking into the next panel.
    setPanelContext(context);
    syncAppUrl(nextPanel, context);
    trackEngagement('page_view', { panel: nextPanel, tier });
  }, [flushPanelTime, tier, trackEngagement, syncAppUrl]);

  // Ask Mindy on a tab → "Ask Mindy in chat instead": the box already seeded the question in the chat
  // panel's existing seed key; open the chat. Only ever fired by TabAskBox (NEXT_PUBLIC_TAB_ASK).
  useEffect(() => {
    const openChat = () => handlePanelChange('chat');
    window.addEventListener(TAB_ASK_CHAT_EVENT, openChat);
    return () => window.removeEventListener(TAB_ASK_CHAT_EVENT, openChat);
  }, [handlePanelChange]);

  // The top-right account avatar (shared with the map and public pages) is the ONE way to reach
  // Settings and Sign out. Inside /app its Settings link switches panels in place and its Sign out
  // runs the app's own sign-out first (Supabase session + stored auth).
  useEffect(() => {
    const w = window as unknown as { __mindyOpenSettings?: () => void; __mindySignOut?: () => Promise<void> };
    w.__mindyOpenSettings = () => handlePanelChange('settings');
    w.__mindySignOut = () => handleSignOut();
    return () => { delete w.__mindyOpenSettings; delete w.__mindySignOut; };
  }, [handlePanelChange, handleSignOut]);

  const loginWithPassword = useCallback(async (userEmail: string, password: string) => {
    const normalizedEmail = userEmail.toLowerCase().trim();
    if (!normalizedEmail || !password) {
      setAuthError('Enter your email and password');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    setAuthMessage(null);

    try {
      const res = await fetch('/api/auth/mindy-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, password }),
      });
      const data = await res.json();

      if (!data.success) {
        setAuthError(data.error || 'Failed to sign in');
        // No account yet → surface the "Set up my account" path (not forgot-password).
        setNeedsSetup(Boolean(data.needsAccountSetup));
        return;
      }
      setNeedsSetup(false);

      // Paid-MFA gate: the server verified the password but requires a second
      // factor for this paid account. It ALREADY emailed the code, so we just
      // switch to the code step (no re-request → no double-send/throttle). The
      // "Resend code" button reuses signInPassword if they need another.
      if (data.mfaRequired) {
        setPendingEmail(normalizedEmail);
        setAuthStep('code');
        setVerificationCode('');
        setAuthMessage(`For your security, we sent a verification code to ${normalizedEmail}`);
        return;
      }

      // A new sign-in: any pending outage retry from an earlier bootstrap is now stale.
      bumpAuthGeneration();
      if (typeof window !== 'undefined') {
        localStorage.setItem(MI_AUTH_TOKEN_KEY, data.sessionToken);
        localStorage.setItem('mi_beta_authenticated_at', data.authenticatedAt);
      }

      if (await loadUserProfile(normalizedEmail, { generation: authGenerationRef.current }) === 'superseded') return;
      returnToNextAfterSignIn();
    } catch (error) {
      console.error('Failed to sign in:', error);
      setAuthError('Failed to sign in');
    } finally {
      setAuthLoading(false);
    }
  }, [loadUserProfile, returnToNextAfterSignIn, bumpAuthGeneration]);

  const requestMagicLinkSignIn = useCallback(async (userEmail: string) => {
    const normalizedEmail = userEmail.toLowerCase().trim();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      setAuthError('Enter your email address');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    setAuthMessage(null);
    setMagicLinkSent(false);
    setNeedsSetup(false);

    try {
      const res = await fetch('/api/auth/mindy-magic-link/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail }),
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        setAuthError(data.error || 'Unable to send sign-in link');
        return;
      }

      if (data.entitled === false) {
        setAuthError(null);
        setAuthMessage(data.message || "We couldn't find Mindy access for that email.");
        setIsSignUpMode(true);
        setPendingEmail(normalizedEmail);
        return;
      }

      try {
        const pendingNext = encodePendingNext(new URLSearchParams(window.location.search).get('next'), Date.now());
        if (pendingNext) localStorage.setItem(PENDING_NEXT_KEY, pendingNext);
      } catch { /* storage blocked → the link still signs in, landing on /app */ }
      setPendingEmail(normalizedEmail);
      setMagicLinkSent(true);
      setAuthMessage(data.message || 'Check your inbox — click the link to open Mindy.');
    } catch (error) {
      console.error('Failed to send magic link:', error);
      setAuthError('Unable to send sign-in link');
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const requestTwoFactorCode = useCallback(async (userEmail: string, password: string) => {
    const normalizedEmail = userEmail.toLowerCase().trim();
    if (!normalizedEmail || !password) {
      setAuthError('Enter your email and password');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    setAuthMessage(null);

    try {
      const res = await fetch('/api/auth/two-factor/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, password }),
      });
      const data = await res.json();

      if (!data.success) {
        setAuthError(data.error || 'Failed to send verification code');
        return;
      }

      setPendingEmail(normalizedEmail);
      setAuthStep('code');
      setVerificationCode('');
      setAuthMessage(`Verification code sent to ${normalizedEmail}`);
    } catch (error) {
      console.error('Failed to request 2FA code:', error);
      setAuthError('Failed to send verification code');
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const verifyTwoFactorCode = async () => {
    const normalizedEmail = pendingEmail.toLowerCase().trim();
    if (!normalizedEmail || verificationCode.length !== 6) {
      setAuthError('Enter the 6-digit verification code');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    setAuthMessage(null);

    try {
      const res = await fetch('/api/auth/two-factor/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, code: verificationCode }),
      });
      const data = await res.json();

      if (!data.success) {
        setAuthError(data.error || 'Invalid verification code');
        return;
      }

      bumpAuthGeneration(); // new sign-in → stale outage retries must not touch it
      if (typeof window !== 'undefined') {
        localStorage.setItem(TWO_FACTOR_TOKEN_KEY, data.sessionToken);
        localStorage.setItem(MI_AUTH_TOKEN_KEY, data.sessionToken);
        localStorage.setItem('mi_beta_2fa_verified_at', data.verifiedAt);
        localStorage.setItem('mi_beta_authenticated_at', data.verifiedAt);
      }

      if (await loadUserProfile(normalizedEmail, { generation: authGenerationRef.current }) === 'superseded') return;
      returnToNextAfterSignIn();
    } catch (error) {
      console.error('Failed to verify 2FA code:', error);
      setAuthError('Failed to verify code');
    } finally {
      setAuthLoading(false);
    }
  };

  useEffect(() => {
    const originalFetch = window.fetch.bind(window);

    window.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const isApiRequest = url.startsWith('/api/') || url.startsWith(window.location.origin + '/api/');
      if (!isApiRequest) return originalFetch(input, init);

      // Attach only tokens for the account this request acts as (x-user-email, else ?email=,
      // else the shell's). getMIApiHeaders no longer deletes a token for another account, so
      // re-attaching whatever is stored here would send it (R1). No token for this account →
      // the request goes out exactly as the caller built it, as before.
      const headers = new Headers(init.headers || (typeof input !== 'string' && !(input instanceof URL) ? input.headers : undefined));
      const actingEmail = requestAccountEmail(url, headers, emailRef.current);
      // ONE rule for supplied AND stored credentials (scopeMiCredentials): never another
      // account's token, and a 2FA token only paired with this account's primary (or alone
      // when no primary exists). Covers getMIApiHeaders() callers that name no account
      // (UpgradeModal, CreditsConsole…), which would otherwise forward another tab's sign-in.
      const rawStored = miTokensForAccount(); // no account named → the raw stored pair
      // /api/auth/* (refresh, mint, login) carry their own explicit credential and must not be
      // re-scoped to the shell's account (that stripped another tab's token from its own refresh).
      if (!isGatedMindyApi(url) && /\/api\/auth\//.test(url)) return originalFetch(input, init);
      if (!actingEmail) {
        // Signed out / no account to act as: unchanged from before (attach what's stored).
        if (rawStored.authToken && !headers.has('x-mi-auth-token')) headers.set('x-mi-auth-token', rawStored.authToken);
        if (rawStored.twoFactorToken && !headers.has('x-mi-2fa-token')) headers.set('x-mi-2fa-token', rawStored.twoFactorToken);
      } else {
        const hadSupplied = headers.has('x-mi-auth-token') || headers.has('x-mi-2fa-token');
        const strippedSupplied = scopeMiCredentials(headers, actingEmail, rawStored);
        if (!headers.has('x-mi-auth-token') && !headers.has('x-mi-2fa-token')) {
          // No credential for this account: send as built (minus anything we stripped).
          return strippedSupplied || hadSupplied ? originalFetch(input, { ...init, headers }) : originalFetch(input, init);
        }
      }

      const res = await originalFetch(input, { ...init, headers });

      // Global session-recovery: a 401 from ANY gated Mindy route means the MI
      // token expired / is missing / no longer verifies. Without this, the panel
      // renders blank ("the feature is broken") or the user is bounced to sign-in
      // for a token that could have been silently renewed. So: try ONE silent
      // refresh from the stored token and, on success, REPLAY the original
      // request with the fresh token so the caller gets its data — recovery is
      // transparent. If the refresh fails, auth is cleared and a clear "sign in
      // again" prompt is shown instead of a dead screen. Single-flight guarded so
      // a burst of concurrent 401s shares one refresh.
      //
      // Covers not just /api/app/* but the other MI-token-gated routes that fire
      // early or often — /api/access/check (the FIRST call on load), /api/pipeline,
      // /api/teaming, /api/pain-points, /api/mindy/*, /api/alerts/* — which were
      // previously excluded and forced a hard re-sign-in on a recoverable token.
      if (res.status === 401 && isGatedMindyApi(url) && !skipAuthRecovery(init)) {
        const recovered = await handleAppSessionExpired(actingEmail);
        if (recovered) {
          // Same rule on the replay: only this account's tokens.
          const fresh = miTokensForAccount(actingEmail);
          // If recovery no longer yields a token for THIS request's account (account switch
          // or sign-out while it waited), don't replay: return the original 401.
          if (!fresh.authToken && !fresh.twoFactorToken) return res;
          // Never carry forward the request's old MI credentials into the replay.
          const retryHeaders = new Headers(headers);
          retryHeaders.delete('x-mi-auth-token');
          retryHeaders.delete('x-mi-2fa-token');
          if (fresh.authToken) retryHeaders.set('x-mi-auth-token', fresh.authToken);
          if (fresh.twoFactorToken) retryHeaders.set('x-mi-2fa-token', fresh.twoFactorToken);
          // Mark the retry so a still-401 response doesn't loop back into recovery.
          const retryInit: RequestInit & { __miAuthRetry?: boolean } = {
            ...init,
            headers: retryHeaders,
            __miAuthRetry: true,
          };
          return originalFetch(input, retryInit);
        }
      }

      return res;
    };

    return () => {
      window.fetch = originalFetch;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep-link to a specific panel via ?panel=<id> (e.g. onboarding lands the user
  // on the Vault: /app?panel=vault). A reload keeps the panel the user was on: syncAppUrl keeps
  // ?panel= aligned with the open panel, so the URL is never stale. (Reloads used to reset to the
  // home panel, so refreshing Proposals or Settings dropped people back on Mindy chat.)
  useEffect(() => {
    const panelParam = searchParams.get('panel');
    // A panel that has its own page (micc-mrr → /app/market-research) is not rendered here, so ?panel=<id> opened
    // nothing (Claude Local, 2026-11-28). Send the visitor to that page, as the sidebar link does.
    const dedicatedRoute = dedicatedRouteForPanelParam(panelParam, KNOWN_PANELS as ReadonlySet<string>);
    if (dedicatedRoute) {
      if (typeof window !== 'undefined') window.location.replace(dedicatedRoute);
      return;
    }
    if (panelParam && (KNOWN_PANELS.has(panelParam as AppPanel) || isTodayPanelParam(panelParam, TODAY_HOME))) {
      setActivePanel(panelParam as AppPanel);
      activePanelRef.current = panelParam as AppPanel;
    }

    // ?notice=<SAM notice id> — the Opportunity Map's "Generate proposal" / "Draft" links have
    // carried this for a long time, but nothing here read it (only reset/setup/signup/panel/email
    // were parsed), so the id was silently dropped and the user landed on an empty Proposals panel
    // (Eric 2026-08-13: "it takes me back to the /app page"). Hand it to the panel through the
    // SAME panelContext channel PipelinePanel already uses for pursuit_id; ProposalsPanel resolves
    // the notice to the user's pursuit for it. Carried for any panel — the key is namespaced, so a
    // panel that does not care simply ignores it.
    const noticeParam = searchParams.get('notice')?.trim();
    if (noticeParam) {
      setPanelContext((prev) => ({ ...(prev || {}), notice_id: noticeParam }));
    }

    // Panel-specific deep-link context the map carries (pursuit_id + action for Proposals, agency
    // for Contacts, section for Vault/Settings). Parsed + validated in ONE place; an unknown or
    // malformed value is dropped so the panel opens on its normal default.
    const validPanel = panelParam && KNOWN_PANELS.has(panelParam as AppPanel) ? panelParam : null;
    const deepLink = parseAppDeepLink(validPanel, searchParams);
    if (Object.keys(deepLink).length > 0) {
      setPanelContext((prev) => ({ ...(prev || {}), ...deepLink }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A one-time sign-in link that was already used / superseded / expired lands here with an error
  // hash and no session. Say so (and point to a new link or the password) instead of silently
  // showing the form; strip the hash so a refresh does not repeat it. Display only — no auth change.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const linkError = magicLinkErrorMessage(window.location.hash);
    if (!linkError) return;
    setAuthError(linkError);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, []);

  // Load user profile on mount. Keyed on the ?email= VALUE, not the searchParams object: panels
  // rewrite the URL in place (Settings tabs, panel switches via replaceState), which hands
  // useSearchParams a new object. Depending on that object re-ran this sign-in check on every
  // tab click, flashed the loading screen and remounted Settings on its default tab — clicking
  // "Billing & credits" bounced back to "Alerts & matching".
  // Removing ?email= (every panel/tab rewrite drops it) is not a new input either, so only a new
  // non-empty value counts: the last one seen is kept.
  const rawEmailParam = searchParams.get('email');
  const lastEmailParamRef = useRef<string | null>(null);
  if (rawEmailParam) lastEmailParamRef.current = rawEmailParam;
  const emailParamValue = lastEmailParamRef.current;
  useEffect(() => {
    const emailParam = emailParamValue?.toLowerCase().trim() || null;

    // Pre-fill the sign-in form regardless — if we end up needing to show it,
    // the email field will already be populated.
    if (emailParam) {
      setPendingEmail(emailParam);
    }

    // Existing cached MI session (localStorage fast-path). Read when a resolution STARTS (not
    // once per effect), because a cross-tab change re-runs resolution against the new state.
    const readCachedSession = () => {
      const storedEmail = typeof window !== 'undefined'
        ? localStorage.getItem('mi_beta_email')?.toLowerCase().trim() || null
        : null;
      const verifiedAt = typeof window !== 'undefined'
        ? localStorage.getItem('mi_beta_authenticated_at') || localStorage.getItem('mi_beta_2fa_verified_at')
        : null;
      const verifiedRecently = verifiedAt
        ? Date.now() - new Date(verifiedAt).getTime() < TWO_FACTOR_SESSION_MS
        : false;
      const hasStoredToken = typeof window !== 'undefined'
        ? Boolean(localStorage.getItem(MI_AUTH_TOKEN_KEY) || localStorage.getItem(TWO_FACTOR_TOKEN_KEY))
        : false;
      return { storedEmail, hasCachedSession: Boolean(storedEmail && verifiedRecently && hasStoredToken) };
    };

    // Outage handling for every bootstrap below. A bootstrap that could not REACH sign-in
    // ('unavailable') never clears stored auth or says "expired": it keeps working on this
    // browser's MI token for the SAME account if there is one, else shows a non-destructive
    // notice and retries with backoff. Only 'no-session' / 'rejected' clear (as before).
    let cancelled = false;
    // Is this load a magic-link / OAuth landing? Decided ONCE, before any bootstrap runs, and
    // handed to EVERY bootstrap: the mount path and the SIGNED_IN callback both mint, and
    // whichever wins must finish the landing (Codex round 2, P2).
    const magicLinkLanding = typeof window !== 'undefined' && window.location.hash.includes('access_token');
    // What a successful (possibly retried) sign-in does next. The magic-link path also strips
    // the #access_token hash and returns to its remembered destination — on a retry too (Codex P2).
    type SignInContext = { fromMagicLink?: boolean };
    const completeSignIn = (ctx: SignInContext) => {
      if (!ctx.fromMagicLink || typeof window === 'undefined') return;
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      returnToNextAfterSignIn({ fromMagicLink: true });
    };
    // `guard` was captured when this bootstrap STARTED: if anyone signed in or out since, the
    // outcome is stale and must neither clear storage nor load a profile.
    // `attempt.email` is the Supabase account THIS mint attempt saw; the cached-token fallback
    // is matched against it, never against the account the chain started with.
    const settleBootstrap = async (
      result: BootstrapAttempt,
      guard: BootstrapGuard,
      ctx: SignInContext = {},
      attempt = 0,
    ): Promise<boolean> => {
      const { outcome } = result;
      const liveEmail = result.email;
      if (cancelled || outcome === 'superseded') return false;
      // Another tab replaced the credential mid-load: nothing was applied; resolve again against
      // the NEW stored state (once) so this tab lands signed in as it, or at sign-in.
      if (outcome === 'credential-changed') { restartResolution(); return false; }
      // 'ok' already passed the guard inside bootstrapFromSupabaseSession, right before it
      // wrote — and that write changed the stored token, so the guard cannot be re-checked here.
      if (outcome === 'ok') { completeSignIn(ctx); return true; }
      // Minted, but the profile load did not establish access: it already showed its notice and
      // kept credentials. Do not finish a landing, clear anything, or start a mint retry.
      if (outcome === 'profile-incomplete') return false;
      if (!guard.ok()) {
        if (guard.why() === 'credential') restartResolution();
        return false;
      }
      const storedTokenEmail = tokenEmail(localStorage.getItem(MI_AUTH_TOKEN_KEY));
      const action = decideBootstrapFailure({ outcome, liveEmail, storedTokenEmail });
      if (action === 'clear') {
        clearStoredAppAuth();
        // A retry that ends definitively must not leave "Retrying…" up (Codex round 6, P3):
        // a refused session says so; no session at all is just the sign-in form.
        if (attempt > 0) {
          setAuthError(outcome === 'rejected' ? 'Your session expired. Sign in again to restore access.' : null);
        }
        setIsLoading(false);
        return false;
      }
      if (action === 'use-cached') {
        setAuthError(null); // as with a fresh mint: a profile-load notice must be the one shown
        // Only a cached token that PASSES the access check finishes the fallback. If it is
        // refused (stale/expired) or unreachable, nothing is cleared — the live Supabase session
        // was never rejected — and the mint retry chain below keeps going (Codex round 2, P2).
        const ownership = { token: guard.expectedToken() };
        const loaded = await loadUserProfile(liveEmail!, {
          generation: guard.generation,
          outageFallback: true,
          alive: guard.alive,
          ownership,
        });
        // 'superseded' covers another tab replacing the credential: nothing was applied, and
        // nothing more is done here — no landing, no notice, no retry.
        if (loaded === 'superseded') return false;
        if (loaded === 'credential-changed') { restartResolution(); return false; }
        // Same completion as a successful mint (a magic-link landing strips the hash and goes
        // to its destination) — Codex round 3, P2.
        if (loaded === 'ok') { completeSignIn(ctx); return true; }
        // The load may have rotated the token itself; that is still ours.
        guard.adopt(ownership.token);
        if (cancelled) return false;
        if (!guard.ok()) {
          if (guard.why() === 'credential') restartResolution();
          return false;
        }
      }
      if (liveEmail) setPendingEmail(liveEmail);
      const delay = BOOTSTRAP_RETRY_DELAYS_MS[attempt];
      // Retries exhausted → stop promising one; credentials are still kept (Codex round 3, P3).
      setAuthError(delay === undefined ? AUTH_UNAVAILABLE_EXHAUSTED_MESSAGE : AUTH_UNAVAILABLE_MESSAGE);
      setIsLoading(false);
      // One retry chain at a time (the hash sign-in path and the mount path can both land
      // here); a new sign-in cancels it via bumpAuthGeneration.
      if (delay !== undefined && bootstrapRetryTimerRef.current === null) {
        bootstrapRetryTimerRef.current = window.setTimeout(async () => {
          bootstrapRetryTimerRef.current = null;
          if (cancelled) return;
          if (!guard.ok()) {
            // Another tab changed the token during backoff: re-resolve instead of leaving an
            // orphaned "Retrying…" with no retry behind it.
            if (guard.why() === 'credential') restartResolution();
            return;
          }
          // A fresh guard for the retry itself: it must not write or clear if a sign-in
          // lands while its mint is in flight.
          const retryGuard = captureAuthGuard(() => !cancelled);
          // Either path (mount or SIGNED_IN) may own the chain; an #access_token still in the
          // URL means the magic-link landing has not completed, so finish it the same way.
          const retryCtx: SignInContext = {
            fromMagicLink: ctx.fromMagicLink || window.location.hash.includes('access_token'),
          };
          const next = await bootstrapFromSupabaseSession(retryGuard);
          await settleBootstrap(next, retryGuard, retryCtx, attempt + 1);
        }, delay);
      }
      return false;
    };
    const stopRetries = () => {
      cancelled = true;
      if (bootstrapRetryTimerRef.current !== null) {
        window.clearTimeout(bootstrapRetryTimerRef.current);
        bootstrapRetryTimerRef.current = null;
      }
    };
    const guardedBootstrap = async (ctx: SignInContext = {}) => {
      const guard = captureAuthGuard(() => !cancelled);
      return settleBootstrap(await bootstrapFromSupabaseSession(guard), guard, ctx);
    };

    // IDENTITY SOURCE OF TRUTH: the live Supabase (OAuth) session — NEVER the
    // cached localStorage email and NEVER the ?email= URL param. A stale cached
    // session (a different account signed in earlier on this browser) or a stale
    // ?email= link must not silently render you as someone else. So: peek the live
    // OAuth session first; the cached fast-path is only trusted when it MATCHES the
    // live session, or when there is no live session at all (pure password users).
    const resolveSession = async (): Promise<void> => {
      // Q6 (Reviewer B on #3020): the peek below awaits supabase-js (which can run a token refresh).
      // Another tab may sign in or out meanwhile and write the SHARED localStorage. Everything this
      // function decides — above all the "stale cache" clear — is only valid for the credential it
      // read, so snapshot it and re-resolve if it changed instead of wiping the other tab's sign-in.
      const credentialBefore = storedCredentialSnapshot();
      const liveEmail = await peekSupabaseSessionEmail();
      if (cancelled) return;
      if (storedCredentialSnapshot() !== credentialBefore) {
        restartResolution();
        return;
      }
      // Re-read AFTER the await: another tab may have renewed mi_beta_authenticated_at for the SAME token (the snapshot
      // above does not change), and deciding on the stale read sent a renewed session down the no-cache path
      // (Codex on #3059).
      const { storedEmail, hasCachedSession } = readCachedSession();

      // A live OAuth session that DISAGREES with the cached email → the cache is
      // stale. Drop it and re-establish identity from the live session.
      if (liveEmail && hasCachedSession && liveEmail !== storedEmail) {
        console.warn(`[Mindy auth] cached session (${storedEmail}) != live OAuth session (${liveEmail}); using live session`);
        clearStoredAppAuth();
        // Also strip a stale ?email= that disagrees with who's really signed in,
        // so a refresh/bookmark stops showing the misleading param.
        if (typeof window !== 'undefined' && emailParam && emailParam !== liveEmail) {
          const url = new URL(window.location.href);
          url.searchParams.delete('email');
          window.history.replaceState(null, '', url.pathname + url.search);
        }
        await guardedBootstrap({ fromMagicLink: magicLinkLanding });
        return;
      }

      // No live answer (a refresh outage keeps the stored Supabase session but returns none): if that STORED session
      // belongs to a DIFFERENT account than the cached Mindy credential, the cache cannot be confirmed for whoever is
      // signed in. Never fast-path into it: bootstrap instead, which keeps and retries on an outage and never falls back
      // to a token for another account (decideBootstrapFailure). Same account, or no stored session: unchanged.
      // (Codex on #3059.)
      if (!liveEmail && hasCachedSession && storedEmail) {
        const storedAccounts = storedSupabaseSessionEmails();
        if (storedAccounts.some((e) => e !== storedEmail.toLowerCase().trim())) {
          await guardedBootstrap({ fromMagicLink: magicLinkLanding });
          return;
        }
      }

      // Cached session present and consistent (or no live session to contradict it)
      // → fast-path in, no network round-trip.
      if (hasCachedSession) {
        loadUserProfile(storedEmail!, { generation: authGenerationRef.current });
        // Renew the MI token in the background if it's nearing its 30-day TTL so
        // active users never get silently logged out mid-session.
        maybeRefreshMIToken();
        return;
      }

      // No usable cache → bootstrap from the Supabase session. Covers the OAuth
      // sign-up → onboarding → /app flow (valid Supabase session, no MI token yet).
      await guardedBootstrap({ fromMagicLink: magicLinkLanding });
    };
    // Re-run session resolution after another tab replaced the credential. Bounded to ONE
    // restart per effect run so two tabs can never ping-pong; past that, show the sign-in form.
    let restarts = 0;
    const restartResolution = () => {
      if (cancelled) return;
      if (bootstrapRetryTimerRef.current !== null) {
        window.clearTimeout(bootstrapRetryTimerRef.current);
        bootstrapRetryTimerRef.current = null;
      }
      // Past the bound: settle at the sign-in form, never an orphaned "Retrying…" or spinner.
      if (restarts++ >= 1) { setAuthError(null); setIsLoading(false); return; }
      void resolveSession();
    };
    void resolveSession();

    const supabase = getSupabase();
    if (!supabase || !magicLinkLanding) {
      return stopRetries;
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user?.email) {
        // A magic-link / OAuth sign-in event is a new sign-in: retire any pending retry, then
        // take the same completion path whether it succeeds now or on a later retry.
        bumpAuthGeneration();
        await guardedBootstrap({ fromMagicLink: true });
        subscription.unsubscribe();
      }
    });

    return () => { stopRetries(); subscription.unsubscribe(); };
  }, [emailParamValue, loadUserProfile, bootstrapFromSupabaseSession, peekSupabaseSessionEmail, maybeRefreshMIToken, returnToNextAfterSignIn, bumpAuthGeneration, captureAuthGuard]);

  // Loading state
  if (isLoading) {
    return <DashboardLoading />;
  }

  // Not logged in state
  if (!email) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900">
        {/* py-8 (was py-16) + tighter header margin so the Beta-setup + sign-in
            card sit ABOVE the fold on a laptop — the buttons used to require a
            scroll. */}
        <div className="max-w-4xl mx-auto px-6 py-8">
          {/* Header */}
          <div className="text-center mb-6">
            <MindyLogo size={56} className="mx-auto mb-4" />
            <h1 className="text-3xl md:text-4xl font-bold text-white mb-2">
              Meet Mindy
            </h1>
            <p className="text-base md:text-lg text-gray-400 max-w-2xl mx-auto">
              Your AI-powered federal market intelligence partner. Daily briefings, market research,
              forecasts, pipeline tracking, and more.
            </p>
          </div>

          {/* Email Entry — magic-link-first sign-in / create-account */}
          <div className="bg-gray-900/50 rounded-2xl border border-gray-800 p-8 max-w-md mx-auto">
            {/* Sign-in / Sign-up toggle */}
            {!signUpSent && authStep === 'credentials' && (
              <div className="flex rounded-lg bg-gray-800 p-1 mb-6">
                <button
                  onClick={() => { setIsSignUpMode(false); setAuthError(null); setAuthMessage(null); setMagicLinkSent(false); setUsePasswordSignIn(true); }}
                  className={`flex-1 py-2 px-4 rounded-md text-sm font-medium transition-colors ${
                    !isSignUpMode ? 'bg-emerald-600 text-white' : 'text-gray-400 hover:text-white'
                  }`}
                >
                  Sign in
                </button>
                {/* No free plan for new users (Nov 2026): new visitors start the 14-day trial on
                    /pricing (card required). ?signup=1 still opens the create-account form below. */}
                {isSignUpMode ? (
                  <button
                    type="button"
                    className="flex-1 py-2 px-4 rounded-md text-sm font-medium transition-colors bg-purple-600 text-white"
                  >
                    Create account
                  </button>
                ) : (
                  <a
                    href="/pricing"
                    className="flex-1 py-2 px-4 rounded-md text-sm font-medium text-center transition-colors text-gray-400 hover:text-white"
                  >
                    {TRIAL_CTA_LABEL}
                  </a>
                )}
              </div>
            )}

            <h2 className="text-lg font-semibold text-white mb-4 text-center">
              {signUpSent
                ? 'Check your email'
                : magicLinkSent && !isSignUpMode
                  ? 'Check your email'
                  : isSignUpMode
                    ? 'Create your account'
                    : authStep === 'credentials'
                      ? 'Sign in to Mindy'
                      : 'Enter verification code'}
            </h2>

            {resetSuccess && authStep === 'credentials' && !isSignUpMode && (
              <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200">
                Password updated. Sign in with your new password, then complete 2FA.
              </div>
            )}
            {setupSuccess && authStep === 'credentials' && !isSignUpMode && (
              <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200">
                Account password created. Sign in, then complete 2FA.
              </div>
            )}

            {/* OAuth — shown for both Sign in and Create account modes,
                hidden during 2FA step + after sign-up confirmation. */}
            {!signUpSent && authStep === 'credentials' && (
              <>
                <div className="space-y-3 mb-4">
                  <button
                    type="button"
                    onClick={handleGoogleSignIn}
                    disabled={oauthLoading !== null || authLoading}
                    className="w-full inline-flex items-center justify-center gap-3 px-4 py-3 bg-white hover:bg-slate-50 text-slate-800 rounded-lg font-medium text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {oauthLoading === 'google' ? (
                      <span className="w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <svg className="w-5 h-5" viewBox="0 0 24 24">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                      </svg>
                    )}
                    Continue with Google
                  </button>
                  <button
                    type="button"
                    onClick={handleMicrosoftSignIn}
                    disabled={oauthLoading !== null || authLoading}
                    className="w-full inline-flex items-center justify-center gap-3 px-4 py-3 bg-ground hover:bg-surface text-white rounded-lg font-medium text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed border border-hairline"
                  >
                    {oauthLoading === 'microsoft' ? (
                      <span className="w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <svg className="w-5 h-5" viewBox="0 0 21 21">
                        <rect x="1" y="1" width="9" height="9" fill="#f25022" />
                        <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
                        <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
                        <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
                      </svg>
                    )}
                    Continue with Microsoft
                  </button>
                  {/* Apple sign-in hidden until Apple OAuth provider is connected. Re-enable
                      the button here + the handler/import once configured. */}
                </div>

                <div className="relative my-4">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-gray-700"></div>
                  </div>
                  <div className="relative flex justify-center">
                    <span className="px-3 bg-gray-900 text-gray-500 text-xs">or with email</span>
                  </div>
                </div>
              </>
            )}

            {/* Sign-up success state */}
            {signUpSent ? (
              <div className="text-center space-y-4">
                <div className="w-16 h-16 rounded-full bg-purple-500/20 flex items-center justify-center mx-auto mb-4">
                  <svg className="w-8 h-8 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </div>
                <p className="text-gray-300">
                  We sent a setup link to <span className="text-white font-medium">{signUpEmail}</span>
                </p>
                <p className="text-gray-500 text-sm">
                  Click the link in the email to set your password and start using Mindy.
                </p>
                <button
                  onClick={() => {
                    setSignUpSent(false);
                    setSignUpEmail('');
                    setIsSignUpMode(false);
                  }}
                  className="text-emerald-400 hover:text-emerald-300 text-sm font-medium"
                >
                  Back to sign in
                </button>
              </div>
            ) : isSignUpMode && authStep === 'credentials' ? (
              /* Sign-up form */
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const formData = new FormData(e.currentTarget);
                  const emailValue = (formData.get('signup_email') as string).toLowerCase().trim();

                  if (!emailValue) {
                    setAuthError('Enter your email address');
                    return;
                  }

                  setAuthLoading(true);
                  setAuthError(null);

                  try {
                    const res = await fetch('/api/auth/mindy-signup', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        email: emailValue,
                        referralCode: getStoredPartnerRef() || undefined,
                      }),
                    });
                    const data = await res.json();

                    if (!res.ok || !data.success) {
                      setAuthError(data.error || 'Unable to create account');
                      return;
                    }

                    setSignUpEmail(emailValue);
                    setSignUpSent(true);
                  } catch {
                    setAuthError('Unable to create account');
                  } finally {
                    setAuthLoading(false);
                  }
                }}
                className="space-y-4"
              >
                <div className="text-center text-gray-400 text-sm mb-4">
                  Create your Mindy account.
                </div>
                <input
                  type="email"
                  name="signup_email"
                  placeholder="your@email.com"
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:border-purple-500 focus:ring-1 focus:ring-purple-500 outline-none"
                />
                <button
                  type="submit"
                  disabled={authLoading}
                  className="w-full px-4 py-3 bg-purple-600 hover:bg-purple-500 disabled:bg-gray-700 disabled:text-gray-400 text-white font-medium rounded-lg transition-colors"
                >
                  {authLoading ? 'Creating account...' : 'Create account'}
                </button>
              </form>
            ) : authStep === 'credentials' && magicLinkSent && !isSignUpMode ? (
              <div className="text-center space-y-4">
                <div className="w-16 h-16 rounded-full bg-emerald-500/20 flex items-center justify-center mx-auto">
                  <svg className="w-8 h-8 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </div>
                <p className="text-gray-300">
                  We sent a sign-in link to <span className="text-white font-medium">{pendingEmail}</span>
                </p>
                <p className="text-gray-500 text-sm">
                  Click the link in your email to open Mindy. No password needed. If it expired, request a fresh one below.
                </p>
                <button
                  type="button"
                  onClick={() => requestMagicLinkSignIn(pendingEmail)}
                  disabled={authLoading}
                  className="text-emerald-400 hover:text-emerald-300 text-sm font-medium disabled:text-gray-600"
                >
                  {authLoading ? 'Sending…' : 'Send a fresh link'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMagicLinkSent(false);
                    setAuthMessage(null);
                    setUsePasswordSignIn(true);
                  }}
                  className="block w-full text-sm text-gray-500 hover:text-gray-300"
                >
                  Sign in with password instead
                </button>
              </div>
            ) : authStep === 'credentials' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const formData = new FormData(e.currentTarget);
                  const emailValue = formData.get('email') as string;
                  const passwordValue = formData.get('password') as string;
                  loginWithPassword(emailValue, passwordValue);
                }}
                className="space-y-4"
              >
                <input
                  type="email"
                  name="email"
                  value={pendingEmail}
                  onChange={(e) => setPendingEmail(e.target.value)}
                  placeholder="your@email.com"
                  required
                  autoComplete="email"
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                />
                <div className="relative">
                  <input
                    type={showSignInPassword ? 'text' : 'password'}
                    name="password"
                    value={signInPassword}
                    onChange={(e) => setSignInPassword(e.target.value)}
                    placeholder="Password"
                    required
                    autoComplete="current-password"
                    className="w-full px-4 py-3 pr-16 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignInPassword(v => !v)}
                    className="absolute inset-y-0 right-0 px-3 text-xs font-medium text-gray-400 hover:text-gray-200"
                    aria-label={showSignInPassword ? 'Hide password' : 'Show password'}
                  >
                    {showSignInPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
                <div className="flex justify-end text-sm">
                  {/* Forgot / set a password — always visible on the password form. Works for
                      accounts with no password too (OAuth/magic-link). */}
                  <a
                    href="/app/forgot-password"
                    className="font-medium text-muted hover:text-slate-200"
                  >
                    Forgot password?
                  </a>
                </div>
                <button
                  type="submit"
                  disabled={authLoading || !pendingEmail.trim() || !signInPassword}
                  className="w-full px-4 py-3 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 disabled:text-gray-400 text-white font-medium rounded-lg transition-colors"
                >
                  {authLoading ? 'Signing in...' : 'Sign in'}
                </button>
                {/* Magic-link is a CO-EQUAL alternative, not a toggle (Eric 2026-07-27): the
                    password fields stay always-visible above; this fires the one-time link with the
                    email already typed — no view swap, no "instead" framing. */}
                <div className="flex items-center gap-3 py-1" aria-hidden="true">
                  <div className="h-px flex-1 bg-gray-700" />
                  <span className="text-xs text-gray-500">or</span>
                  <div className="h-px flex-1 bg-gray-700" />
                </div>
                <button
                  type="button"
                  disabled={authLoading || !pendingEmail.trim().includes('@')}
                  onClick={() => {
                    setAuthError(null);
                    setAuthMessage(null);
                    requestMagicLinkSignIn(pendingEmail);
                  }}
                  className="w-full px-4 py-3 border border-gray-600 hover:border-emerald-500 bg-gray-800/40 hover:bg-gray-800 disabled:opacity-50 text-gray-100 text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  ✉️ Email me a one-time sign-in link
                </button>
              </form>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  verifyTwoFactorCode();
                }}
                className="space-y-4"
              >
                <div className="text-sm text-gray-400 text-center">
                  We sent a 6-digit code to <span className="text-white">{pendingEmail}</span>.
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  required
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white text-center text-2xl tracking-[0.35em] placeholder-gray-600 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                />
                <button
                  type="submit"
                  disabled={authLoading || verificationCode.length !== 6}
                  className="w-full px-4 py-3 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 disabled:text-gray-400 text-white font-medium rounded-lg transition-colors"
                >
                  {authLoading ? 'Verifying...' : 'Verify & Access Dashboard'}
                </button>
                <div className="flex items-center justify-between text-sm">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthStep('credentials');
                      setVerificationCode('');
                      setAuthError(null);
                      setAuthMessage(null);
                    }}
                    className="text-gray-500 hover:text-gray-300 transition-colors"
                  >
                    Change email
                  </button>
                  <button
                    type="button"
                    onClick={() => requestTwoFactorCode(pendingEmail, signInPassword)}
                    disabled={authLoading || !signInPassword}
                    className="text-emerald-400 hover:text-emerald-300 disabled:text-gray-600 transition-colors"
                  >
                    Resend code
                  </button>
                </div>
              </form>
            )}

            {authMessage && (
              <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
                {authMessage}
              </div>
            )}
            {authError && (
              <div className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
                {authError}
              </div>
            )}
            {needsSetup && (
              <button
                type="button"
                onClick={() => requestMagicLinkSignIn(pendingEmail)}
                disabled={authLoading || !pendingEmail.includes('@')}
                className="mt-3 w-full rounded-lg bg-gradient-to-r from-blue-600 to-purple-600 px-4 py-3 text-sm font-semibold text-white hover:from-blue-500 hover:to-purple-500 disabled:opacity-60"
              >
                Email me a sign-in link →
              </button>
            )}
          </div>

          {/* Feature Preview */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-16">
            {[
              { icon: '📊', title: 'Daily Briefings', desc: 'Daily + Weekly' },
              { icon: '🎯', title: 'Market Research', desc: 'Market reports' },
              { icon: '🔮', title: 'Forecasts', desc: `${forecastsLabel} opps` },
              { icon: '📈', title: 'Pipeline', desc: 'Track pursuits' },
            ].map((feature) => (
              <div
                key={feature.title}
                className="bg-gray-900/30 rounded-xl border border-gray-800 p-4 text-center"
              >
                <span className="text-2xl mb-2 block">{feature.icon}</span>
                <h3 className="text-white font-medium text-sm mb-0.5">{feature.title}</h3>
                <p className="text-gray-500 text-xs">{feature.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Logged in - show dashboard
  const isMapShell = isMapShellPanel(activePanel);
  return (
    <div className="min-h-screen bg-ground-deep flex">
      {/* Interactive product tour — drives the app for new users. */}
      <ProductTour key={tourRunId} run={runTour} onPanelChange={handlePanelChange} onFinish={finishTour} />
      {/* Sidebar */}
      <UnifiedSidebar
        activePanel={activePanel}
        onPanelChange={handlePanelChange}
        userTier={tier}
        coachModeAllowed={coachModeAllowed}
        isStaff={isStaff}
        canSeePrototypes={canSeePrototypes}
        userEmail={email}
        currentWorkspaceId={currentWorkspaceId}
        onWorkspaceChange={setCurrentWorkspaceId}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        isMobileOpen={isMobileSidebarOpen}
        onMobileClose={() => setIsMobileSidebarOpen(false)}
      />


      {/* Main Content */}
      {/* The in-app map fills the viewport under the top bar: a fixed-height column, no page scroll
          (the map scrolls its own list), so there are never two scrollbars. */}
      <main className={isMapShell
        ? 'flex-1 h-screen h-dvh flex flex-col overflow-hidden w-full min-w-0'
        : 'flex-1 min-h-screen overflow-y-auto overflow-x-hidden pb-24 md:pb-0 w-full min-w-0'}>
        {/* Free members only: start the 14-day Pro trial — the first thing on the page, above the
            top bar, whole strip clickable, no close button (owner, 2026-11-17). */}
        {tierResolved && tier === 'free' && !isStaff && <TrialOfferBanner />}
        {/* Paid members whose card failed: 1-click fix via the Stripe Billing Portal (growth Phase 1). */}
        {tierResolved && tier !== 'free' && <PastDueBanner email={email} />}

        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-ground-deep/90 backdrop-blur border-b border-surface px-4 md:px-6 py-3 md:py-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {/* Mobile hamburger — opens the sidebar drawer */}
              <button
                onClick={() => setIsMobileSidebarOpen(true)}
                className="md:hidden p-2 -ml-2 text-muted hover:text-white hover:bg-surface rounded-lg transition-colors"
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" strokeWidth={1.75} />
              </button>
              <span className="hidden lg:inline text-sm text-muted truncate">
                Logged in as <span className="text-white">{email}</span>
              </span>
            </div>
            {/* Global lookup — type a contract number → award detail (enterprise
                "search-an-identifier" convention). Members-only header tool. */}
            <div className="flex-1 flex justify-center min-w-0 px-2">
              <GlobalLookup email={email} />
            </div>
            <div className="flex items-center gap-2 md:gap-3 shrink-0">
              {/* ONE way to Settings + Sign out: the shared top-right account avatar (same menu as the
                  map and every public page). It also shows credits + Upgrade for the plan. */}
              <style>{ACCOUNT_MENU_CSS}</style>
              <PublicAccountMenu html={accountMenuHtml({ email })} script={ACCOUNT_MENU_SCRIPT} />
            </div>
          </div>
        </header>

        <ClientWorkspaceBanner
          email={email}
          coachModeAllowed={coachModeAllowed}
          onPanelChange={handlePanelChange}
          activePanel={activePanel}
        />

        {/* Thin-profile nudge: users on generic-only codes get a one-line describe
            prompt → real keywords + sharper matches (reuses onboarding's describe path). */}
        {!isMapShell && <CapabilityNudge email={email} />}

        {/* Tabs for the active sidebar group (nav-groups.ts) — only when it has 2+ pages.
            Tab clicks use the same handlePanelChange as the sidebar. */}
        <AppNavTabs
          activePanel={activePanel}
          onPanelChange={handlePanelChange}
          userTier={tier}
          coachModeAllowed={coachModeAllowed}
          canSeePrototypes={canSeePrototypes}
          userEmail={email}
        />

        {/* Panel Content */}
        <PanelContainer
          activePanel={activePanel}
          email={email}
          tier={tier}
          onPanelChange={handlePanelChange}
          panelContext={panelContext}
        />
      </main>

      {/* Floating Ask Mindy (owner, 2026-11-27): replaces the public Get help button inside /app. */}
      {email && (
        <AskMindyFab activePanel={activePanel} isMapShell={isMapShell} onOpen={() => handlePanelChange('chat')} />
      )}

      {/* Mobile-first voice capture FAB. Visible on small screens
          only — desktop users use the in-panel "Add by voice" button
          on PipelinePanel (#119). Always-accessible because field
          captures shouldn't require panel-hunting. */}
      {email && (
        <>
          {/* Hidden over the in-app map: it would sit on the map's own bottom List/Map toggle. */}
          {!isMapShell && <button
            onClick={() => setIsVoiceCaptureOpen(true)}
            className="md:hidden fixed bottom-5 right-5 z-40 w-14 h-14 rounded-full bg-purple-600 hover:bg-purple-500 text-white shadow-2xl shadow-black/60 ring-4 ring-slate-950/70 flex items-center justify-center transition-transform active:scale-95"
            aria-label="Voice capture"
            title="Voice capture"
          >
            <Mic className="w-6 h-6" strokeWidth={1.75} />
          </button>}
          <VoiceCaptureModal
            email={email}
            isOpen={isVoiceCaptureOpen}
            onClose={() => setIsVoiceCaptureOpen(false)}
            onSaved={() => {
              // Reload current panel data by switching to pipeline so
              // the new row is visible immediately.
              handlePanelChange('pipeline');
            }}
            onPivotToChat={(seedMessage) => {
              // Stash the transcript so MindyChatPanel can pick it up
              // on mount and auto-send. Survives the panel swap without
              // needing a top-level shared state.
              try {
                sessionStorage.setItem('mindy_chat_seed', seedMessage);
              } catch {
                // sessionStorage can throw in private mode — fall
                // through; the chat panel will just open empty.
              }
              handlePanelChange('chat');
            }}
          />
        </>
      )}
    </div>
  );
}
