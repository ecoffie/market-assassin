'use client';

/**
 * Credits & usage console — lives INSIDE the app's Settings page (/app?panel=settings&section=credits).
 * One Settings everywhere (Eric, 2026-11-10): /mcp/account now redirects here, carrying ?section= as ?tab=.
 * `embedded` drops the standalone MCP nav and the console's own "Settings" tab (the app's Settings
 * page already has account, sign-out and support).
 *
 * Familiar metered-API console layout (OpenAI Platform / Anthropic Console): a left
 * rail splits WHAT you spent (Usage · Activity) from HOW you pay (Billing) from
 * headless access (API keys) and your account (Settings). /mcp stays purely Connect;
 * the balance + billing that used to sit on the landing page live here.
 *
 * Identity is server-verified via /api/mcp/session (never a client-claimed email).
 * Account/autorecharge reads use the token-only session; key management also takes
 * its identity from the session (the email it sends is only a claim checked against it).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { getMIApiHeaders } from '@/components/app/authHeaders';
import SubscriptionsCard from '@/components/billing/SubscriptionsCard';
import ProCreditAddons from '@/components/billing/ProCreditAddons';
import NoRefundNote from '@/components/NoRefundNote';
import { McpNav, MCP_URL } from '@/app/mcp/catalog-ui';
import {
  UsageKpis, UsageOverTime, SpendByTool, ActivityLog,
  type UsageSummary, type McpCall,
} from '@/app/mcp/usage-charts';
import { TeamSection } from './team-section';
import { CREDIT_PACKAGES } from '@/lib/mcp/packages';
import { isPublicMcpTool } from '@/lib/mcp/public-catalog-config';
import { confirmDialog } from '@/components/app/ConfirmDialog';

type Section = 'usage' | 'activity' | 'billing' | 'team' | 'keys' | 'crm' | 'referrals' | 'settings';
const SECTIONS: { id: Section; label: string; icon: string }[] = ([
  { id: 'usage', label: 'Usage', icon: '◧' },
  { id: 'activity', label: 'Activity', icon: '≡' },
  { id: 'billing', label: 'Billing', icon: '◈' },
  { id: 'team', label: 'Team', icon: '⚇' },
  { id: 'keys', label: 'API keys', icon: '⚿' },
  { id: 'crm', label: 'CRM', icon: '⇄' },
  { id: 'referrals', label: 'Refer & earn', icon: '◇' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
] satisfies { id: Section; label: string; icon: string }[]).filter(
// The CRM section only exists to set up add_contacts_to_crm. While that tool is hidden
// from the public MCP catalog (public-catalog-config.ts), don't advertise a connection
// for a tool hosts cannot call. ?section=crm still resolves, so an existing connection
// can still be disconnected.
  (s) => s.id !== 'crm' || isPublicMcpTool('add_contacts_to_crm'),
);

/** A Team pool the person's calls bill (see src/lib/mcp/credit-account.ts). */
interface TeamPool { orgName: string; balance: number | null; monthlyCredits: number | null; seatLimit: number | null }
/** `balance` is the SPENDABLE balance (the team pool for a pooled member); null = unknown, never 0. */
interface AccountData { balance: number | null; personalBalance: number | null; teamPool: TeamPool | null; recentCalls: McpCall[]; usage: UsageSummary | null }
interface AutoRecharge {
  enabled: boolean; thresholdCredits: number; refillPackage: string;
  hasCard: boolean; cardBrand: string | null; cardLast4: string | null;
  paused: boolean; lastRechargeAt: string | null; thresholdMin: number; thresholdMax: number;
}
interface ApiKeyRow { id: string; key_prefix: string; label: string | null; created_at: string; last_used_at: string | null; revoked_at: string | null }
interface BillingRow { id: string; date: string; label: string; credits: number; balanceAfter: number; free: boolean; kind?: 'grant' | 'adjustment' }

// Refill packs, derived from CREDIT_PACKAGES so the label can never drift from what the
// pack actually grants (it once read "500 credits" after the pack became 1,000).
const REFILL_PACKS: { id: string; label: string }[] = CREDIT_PACKAGES.map((p) => ({
  id: p.id,
  label: `${p.credits.toLocaleString()} credits ($${p.usd})`,
}));

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function CreditsConsole({ embedded = false }: { embedded?: boolean } = {}) {
  const sections = useMemo(() => (embedded ? SECTIONS.filter((s) => s.id !== 'settings') : SECTIONS), [embedded]);
  const [authState, setAuthState] = useState<'loading' | 'in' | 'out'>('loading');
  const [email, setEmail] = useState<string | null>(null);
  const [mePlan, setMePlan] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('usage');
  const [copied, setCopied] = useState<string | null>(null);

  const [account, setAccount] = useState<AccountData | null>(null);
  const [accountLoading, setAccountLoading] = useState(false);
  const [autoRecharge, setAutoRecharge] = useState<AutoRecharge | null>(null);
  const [arBusy, setArBusy] = useState(false);
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [billing, setBilling] = useState<BillingRow[] | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  // CRM (GoHighLevel) connection
  const [crm, setCrm] = useState<{ connected: boolean; location_id?: string; provisioned?: boolean; label?: string | null } | null>(null);
  const [crmToken, setCrmToken] = useState('');
  const [crmLocation, setCrmLocation] = useState('');
  const [crmBusy, setCrmBusy] = useState(false);
  const [crmMsg, setCrmMsg] = useState<string | null>(null);

  const [justSavedCard, setJustSavedCard] = useState(false);
  const [justPurchased, setJustPurchased] = useState(false);
  const [referral, setReferral] = useState<{ link: string; qualified: number; creditsEarned: number; cap: number; reward: number } | null>(null);
  const [refCopied, setRefCopied] = useState(false);

  useEffect(() => {
    if (section !== 'referrals' || referral) return;
    fetch('/api/mcp/referral', { headers: getMIApiHeaders() })
      .then((r) => r.json())
      .then((j) => { if (j?.success) setReferral({ link: j.link, qualified: j.qualified, creditsEarned: j.creditsEarned, cap: j.cap, reward: j.reward }); })
      .catch(() => {});
  }, [section, referral]);

  const refreshAccount = useCallback(async () => {
    setAccountLoading(true);
    try {
      const res = await fetch('/api/mcp/account', { headers: getMIApiHeaders() });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.success) setAccount({
        balance: typeof j.balance === 'number' ? j.balance : null,
        personalBalance: typeof j.personalBalance === 'number' ? j.personalBalance : null,
        teamPool: j.teamPool ?? null,
        recentCalls: j.recentCalls ?? [],
        usage: j.usage ?? null,
      });
    } catch { /* keep prior */ }
    finally { setAccountLoading(false); }
  }, []);

  const refreshAutoRecharge = useCallback(async () => {
    try {
      const res = await fetch('/api/mcp/autorecharge', { headers: getMIApiHeaders() });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.success) setAutoRecharge(j.settings);
    } catch { /* keep prior */ }
  }, []);

  // NOTE: /api/mcp/keys takes its identity from the session token getMIApiHeaders(email)
  // supplies. The ?email= is only a claim it checks against that session.
  const refreshBilling = useCallback(async () => {
    try {
      const res = await fetch('/api/mcp/billing-history', { headers: getMIApiHeaders() });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.success) setBilling(j.history ?? []);
    } catch { /* keep prior */ }
  }, []);

  const refreshKeys = useCallback(async (forEmail: string) => {
    try {
      const res = await fetch(`/api/mcp/keys?email=${encodeURIComponent(forEmail)}`, { headers: getMIApiHeaders(forEmail) });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.success) setKeys(j.keys ?? []);
    } catch { /* keep prior */ }
  }, []);

  // NOTE: getMIApiHeaders() returns a Headers OBJECT — spreading it drops every entry
  // (Headers aren't own-enumerable), which silently strips the auth token. Always
  // mutate it in place for JSON POSTs.
  const startCardSetup = useCallback(async () => {
    setArBusy(true);
    try {
      const headers = getMIApiHeaders();
      headers.set('Content-Type', 'application/json');
      const res = await fetch('/api/mcp/autorecharge', { method: 'POST', headers, body: JSON.stringify({ action: 'setup' }) });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.url) { window.location.href = j.url; return; }
    } catch { /* fall through */ }
    setArBusy(false);
  }, []);

  const patchAutoRecharge = useCallback(async (patch: Record<string, unknown>) => {
    setArBusy(true);
    try {
      const headers = getMIApiHeaders();
      headers.set('Content-Type', 'application/json');
      const res = await fetch('/api/mcp/autorecharge', { method: 'POST', headers, body: JSON.stringify({ action: 'update', ...patch }) });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.success) setAutoRecharge(j.settings);
    } catch { /* keep prior */ }
    finally { setArBusy(false); }
  }, []);

  const createKey = useCallback(async () => {
    if (!email) return;
    setKeyBusy(true); setNewKey(null);
    try {
      const headers = getMIApiHeaders(email);
      headers.set('Content-Type', 'application/json');
      const res = await fetch(`/api/mcp/keys?email=${encodeURIComponent(email)}`, { method: 'POST', headers, body: JSON.stringify({ label: newKeyLabel.trim() || undefined, email }) });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.success && j.key) {
        setNewKey(j.key);
        setNewKeyLabel('');
        await refreshKeys(email);
        void refreshAccount(); // a first key grants signup credits
      }
    } catch { /* leave */ }
    finally { setKeyBusy(false); }
  }, [email, newKeyLabel, refreshKeys, refreshAccount]);

  const revokeKey = useCallback(async (id: string) => {
    if (!email) return;
    if (!(await confirmDialog({ title: 'Revoke this key?', message: 'Any agent using it will stop working immediately.', confirmLabel: 'Revoke key', cancelLabel: 'Keep key', danger: true }))) return;
    setKeyBusy(true);
    try {
      const res = await fetch(`/api/mcp/keys?id=${encodeURIComponent(id)}&email=${encodeURIComponent(email)}`, { method: 'DELETE', headers: getMIApiHeaders(email) });
      if (res.ok) await refreshKeys(email);
    } catch { /* leave */ }
    finally { setKeyBusy(false); }
  }, [email, refreshKeys]);

  const refreshCrm = useCallback(async () => {
    try {
      const res = await fetch('/api/mcp/crm-connection', { headers: getMIApiHeaders() });
      if (res.ok) setCrm(await res.json());
    } catch { /* leave */ }
  }, []);

  const connectCrm = useCallback(async () => {
    setCrmMsg(null);
    const token = crmToken.trim();
    const location_id = crmLocation.trim();
    if (!token || !location_id) { setCrmMsg('Enter both your Private Integration Token and Location ID.'); return; }
    setCrmBusy(true);
    try {
      // getMIApiHeaders() returns a Headers OBJECT — mutate in place, never spread (drops the token).
      const headers = getMIApiHeaders();
      headers.set('Content-Type', 'application/json');
      const res = await fetch('/api/mcp/crm-connection', { method: 'POST', headers, body: JSON.stringify({ token, location_id }) });
      const j = await res.json().catch(() => null);
      if (res.ok) { setCrmToken(''); setCrmLocation(''); setCrmMsg('Connected — your CRM is ready. Agents can now add contacts to it.'); await refreshCrm(); }
      else setCrmMsg(j?.error || 'Could not connect. Check the token scope and Location ID.');
    } catch { setCrmMsg('Could not reach the server. Try again.'); }
    finally { setCrmBusy(false); }
  }, [crmToken, crmLocation, refreshCrm]);

  const disconnectCrm = useCallback(async () => {
    if (!(await confirmDialog({ title: 'Disconnect this CRM?', message: 'Agents will no longer be able to add contacts to it.', confirmLabel: 'Disconnect', cancelLabel: 'Stay connected', danger: true }))) return;
    setCrmBusy(true);
    try {
      const res = await fetch('/api/mcp/crm-connection', { method: 'DELETE', headers: getMIApiHeaders() });
      if (res.ok) { setCrm({ connected: false }); setCrmMsg(null); }
    } catch { /* leave */ }
    finally { setCrmBusy(false); }
  }, []);

  const copy = useCallback((text: string, tag: string) => {
    navigator.clipboard.writeText(text);
    setCopied(tag);
    setTimeout(() => setCopied((c) => (c === tag ? null : c)), 1600);
  }, []);

  function switchAccount() {
    try {
      localStorage.removeItem('mi_beta_auth_token');
      localStorage.removeItem('mi_beta_2fa_token');
      localStorage.removeItem('mi_beta_email');
    } catch { /* ignore */ }
    window.location.href = '/app';
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    // Embedded: the app's ?section= picks the Settings card ("credits"), so the console tab rides on ?tab=.
    const sec = embedded ? params.get('tab') : params.get('section');
    if (sec && sections.some((s) => s.id === sec)) setSection(sec as Section);
    if (params.get('autorecharge') === 'saved') {
      setJustSavedCard(true);
      setSection('billing');
      setTimeout(() => { void refreshAutoRecharge(); }, 3000);
    }
    if (params.get('topup') === 'success') { setJustPurchased(true); setSection('billing'); }

    (async () => {
      try {
        const res = await fetch('/api/mcp/session', { headers: getMIApiHeaders() });
        const j = await res.json().catch(() => null);
        if (res.ok && j?.email) {
          try { localStorage.setItem('mi_beta_email', j.email); } catch { /* ignore */ }
          setEmail(j.email);
          setAuthState('in');
          void refreshAccount();
          void refreshAutoRecharge();
          void refreshKeys(j.email);
          void refreshBilling();
          void refreshCrm();
          fetch('/api/app/me', { headers: getMIApiHeaders(), credentials: 'same-origin' })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => { if (typeof d?.plan === 'string') setMePlan(d.plan); })
            .catch(() => {});
        } else {
          setAuthState('out');
        }
      } catch {
        setAuthState('out');
      }
    })();
  }, [refreshAccount, refreshAutoRecharge, refreshKeys, refreshBilling, refreshCrm, embedded, sections]);

  const refillLabel = useMemo(
    () => REFILL_PACKS.find((p) => p.id === autoRecharge?.refillPackage)?.label ?? autoRecharge?.refillPackage,
    [autoRecharge],
  );

  // ---- Logged-out ------------------------------------------------------------
  if (authState !== 'in') {
    if (embedded) {
      return (
        <p className="text-sm text-muted">{authState === 'loading' ? 'Loading your credits…' : 'Sign in again to see your credits and usage.'}</p>
      );
    }
    return (
      <main className="min-h-dvh bg-ground text-slate-100">
        <div className="mx-auto max-w-4xl px-5 py-8 sm:px-6">
          <McpNav active="account" />
          <section className="mt-20 text-center">
            <h1 className="text-2xl font-bold">Your Mindy MCP account</h1>
            <p className="mx-auto mt-3 max-w-md text-sm text-slate-400">Sign in to see your balance, usage, billing, and API keys.</p>
            <a href="/app" className="mt-6 inline-flex rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-400">Sign in</a>
            {authState === 'loading' && <p className="mt-4 text-[12px] text-slate-500">Checking your session…</p>}
          </section>
        </div>
      </main>
    );
  }

  const balance = account?.balance ?? null;
  const usage = account?.usage ?? null;
  const teamPool = account?.teamPool ?? null;
  // Unknown is never zero: a balance that could not be read shows a dash.
  const balanceText = typeof balance === 'number' ? balance.toLocaleString() : '—';
  const balanceLabel = teamPool ? 'team credits remaining' : 'credits remaining';
  // A pooled member's calls bill the TEAM pool, never their personal balance (payer.ts).
  const teamPoolNote = teamPool ? (
    <p className="mt-1 text-[12px] text-slate-400" data-testid="team-pool-balance-note">
      Shared by {teamPool.orgName || 'your team'}
      {teamPool.seatLimit ? ` (${teamPool.seatLimit} seats)` : ''}
      {teamPool.monthlyCredits ? `, refilled to ${teamPool.monthlyCredits.toLocaleString()} credits each month` : ''}.
      {' '}Your tool calls use these team credits.
      {account?.personalBalance ? ` Your personal balance (${account.personalBalance.toLocaleString()}) is kept separately.` : ''}
    </p>
  ) : null;

  // ---- Section bodies --------------------------------------------------------
  const sectionTitle: Record<Section, string> = {
    usage: 'Usage', activity: 'Activity', billing: 'Billing', team: 'Team', keys: 'API keys', crm: 'CRM connection', referrals: 'Refer & earn', settings: 'Settings',
  };

  const usageBody = (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-bold tabular-nums text-emerald-300">{balanceText}</span>
            <span className="text-sm text-slate-400">{balanceLabel}</span>
          </div>
          {teamPoolNote}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={refreshAccount} disabled={accountLoading} className="rounded-lg border border-white/10 bg-white/[0.06] px-3 py-1.5 text-[12px] text-slate-300 hover:bg-white/10 disabled:opacity-60">{accountLoading ? 'Refreshing…' : 'Refresh'}</button>
          <Link href="/mcp/pricing" className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-emerald-400">Top up</Link>
        </div>
      </div>
      {/* Embedded in Settings → Billing & credits, the subscriptions card already sits right above
          this console — showing it again here put the plan (and its trial-upgrade offer) on screen twice. */}
      {!embedded && <SubscriptionsCard email={email} upgradeHref="/mcp/pricing" />}
      {usage && usage.totalCalls > 0 ? (
        <>
          <UsageKpis usage={usage} />
          <div>
            <p className="mb-2 text-[12px] font-medium text-slate-400">Credits per day · last 7 days</p>
            <UsageOverTime byDay={usage.byDay} chartDays={7} />
          </div>
          <div>
            <p className="mb-3 text-[12px] font-medium text-slate-400">Spend by tool</p>
            <SpendByTool byTool={usage.byTool} />
          </div>
          {usage.capped && <p className="text-[11px] text-slate-600">Showing your {usage.windowDays}-day window (most recent 2,000 calls).</p>}
        </>
      ) : (
        <p className="text-[13px] text-slate-500">No tool calls yet. Connect Mindy to your agent and run a tool — your spend shows up here, broken down by tool and by day.</p>
      )}
    </div>
  );

  const activityBody = <ActivityLog calls={account?.recentCalls ?? []} />;

  const billingBody = (
    <div className="space-y-5">
      {/* Every plan they're on (Mindy Pro/Team, MCP credits plan) + Manage / cancel for each.
          Not when embedded: Settings shows the same card directly above the console. */}
      {!embedded && <SubscriptionsCard email={email} upgradeHref="/mcp/pricing" />}

      {/* Balance + top up */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-surface px-4 py-3.5">
        <div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-2xl font-bold tabular-nums text-emerald-300">{balanceText}</span>
            <span className="text-[13px] text-slate-400">{balanceLabel}</span>
          </div>
          {teamPoolNote}
        </div>
        <Link href="/mcp/pricing" className="rounded-lg bg-emerald-500 px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-emerald-400">Top up credits</Link>
      </div>

      {/* Pro credit add-ons: shown only to Pro members (free users would be buying a standalone
          plan, and pooled Team members cannot spend personal add-on credits). */}
      {mePlan === 'pro' && <ProCreditAddons email={email} />}

      {/* Auto-recharge — full controls */}
      <div className="rounded-xl border border-white/[0.07] bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[13px] font-semibold text-slate-100">Auto-recharge</p>
            <p className="mt-0.5 text-[12px] text-slate-500">Refill automatically when your balance runs low — no interruptions mid-task.</p>
          </div>
          {autoRecharge?.hasCard && (
            <button
              type="button" onClick={() => patchAutoRecharge({ enabled: !autoRecharge.enabled })} disabled={arBusy}
              role="switch" aria-checked={autoRecharge.enabled} aria-label="Toggle auto-recharge"
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${autoRecharge.enabled ? 'bg-emerald-500' : 'bg-white/15'} disabled:opacity-60`}
            >
              <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${autoRecharge.enabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </button>
          )}
        </div>
        {!autoRecharge?.hasCard ? (
          <>
            <button type="button" onClick={startCardSetup} disabled={arBusy} className="mt-3 rounded-lg bg-emerald-500 px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-emerald-400 disabled:opacity-60">{arBusy ? 'Starting…' : 'Add a card to enable'}</button>
            <NoRefundNote align="left" />
          </>
        ) : (
          <>
            {autoRecharge.paused && (
              <div className="mt-3 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-[12px] text-amber-200">Paused after a declined charge. Update your card below to resume.</div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3 text-[13px] text-slate-300">
              <label className="flex items-center gap-2">
                <span className="text-slate-400">When below</span>
                <select value={autoRecharge.thresholdCredits} onChange={(e) => patchAutoRecharge({ thresholdCredits: Number(e.target.value) })} disabled={arBusy} className="rounded-lg border border-white/10 bg-ground px-2 py-1.5 text-slate-200 outline-none focus:border-emerald-500/50">
                  {[50, 100, 200].map((n) => <option key={n} value={n}>{n} credits</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <span className="text-slate-400">refill with</span>
                <select value={autoRecharge.refillPackage} onChange={(e) => patchAutoRecharge({ refillPackage: e.target.value })} disabled={arBusy} className="rounded-lg border border-white/10 bg-ground px-2 py-1.5 text-slate-200 outline-none focus:border-emerald-500/50">
                  {REFILL_PACKS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
            </div>
            <p className="mt-3 text-[12px] text-slate-500">
              {autoRecharge.enabled ? 'On' : 'Off'} · refill {refillLabel} when below {autoRecharge.thresholdCredits}
            </p>
          </>
        )}
      </div>

      {/* Payment method */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-surface px-4 py-3.5">
        <div>
          <p className="text-[13px] font-semibold text-slate-100">Payment method</p>
          <p className="mt-0.5 text-[13px] text-slate-400">{autoRecharge?.hasCard && autoRecharge.cardBrand ? `${autoRecharge.cardBrand} ····${autoRecharge.cardLast4}` : 'No card on file.'}</p>
        </div>
        <button type="button" onClick={startCardSetup} disabled={arBusy} className="rounded-lg border border-white/10 bg-white/[0.06] px-3 py-1.5 text-[12px] text-slate-300 hover:bg-white/10 disabled:opacity-60">{autoRecharge?.hasCard ? 'Update card' : 'Add card'}</button>
      </div>

      {/* Billing history — every credit addition AND administrative adjustment, so the rows
          reconcile with the balance. Tool-call spend is under Activity. */}
      <div className="rounded-xl border border-white/[0.07] bg-surface p-4">
        <p className="text-[13px] font-semibold text-slate-100">Billing history</p>

        {billing === null ? (
          <p className="mt-2 text-[12px] text-slate-500">Loading…</p>
        ) : billing.length === 0 ? (
          <p className="mt-2 text-[12px] text-slate-500">No credits added yet. Top-ups, auto-recharges, grants and adjustments show up here as dated receipts. Tool-call spend is under Activity.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[360px] text-left text-[13px]">
              <thead>
                <tr className="text-[10.5px] uppercase tracking-[0.1em] text-slate-500">
                  <th className="pb-2 pr-4 font-medium">Date</th>
                  <th className="pb-2 pr-4 font-medium">Description</th>
                  <th className="pb-2 pr-4 text-right font-medium">Credits</th>
                  <th className="pb-2 text-right font-medium">Balance</th>
                </tr>
              </thead>
              <tbody>
                {billing.map((b) => (
                  <tr key={b.id} className="border-t border-white/[0.05]">
                    <td className="py-2 pr-4 tabular-nums text-slate-400">{fmtDate(b.date)}</td>
                    <td className="py-2 pr-4 text-slate-200">
                      {b.label}
                      {b.free && <span className="ml-2 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-500">free</span>}
                    </td>
                    <td className={`py-2 pr-4 text-right tabular-nums ${b.credits < 0 ? 'text-slate-400' : 'text-emerald-300'}`}>{b.credits < 0 ? `−${Math.abs(b.credits).toLocaleString()}` : `+${b.credits.toLocaleString()}`}</td>
                    <td className="py-2 text-right tabular-nums text-slate-500">{b.balanceAfter.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );

  const keysBody = (
    <div className="space-y-4">
      <p className="text-[13px] text-slate-400">
        Keyless sign-in is the default way to connect (see <Link href="/mcp" className="text-emerald-300 underline underline-offset-2 hover:text-emerald-200">Connect</Link>). API keys are for headless / CI use where a browser sign-in isn&apos;t possible.
      </p>

      {newKey && (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] p-4">
          <p className="text-[12px] font-semibold text-emerald-200">New key — copy it now. You won&apos;t see it again.</p>
          <div className="mt-2 flex items-center gap-2 rounded-lg border border-white/10 bg-ground px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-emerald-300">{newKey}</code>
            <button onClick={() => copy(newKey, 'newkey')} className="shrink-0 rounded-md border border-white/10 bg-white/[0.06] px-2 py-1 text-[11px] text-slate-300 hover:bg-white/10">{copied === 'newkey' ? 'Copied' : 'Copy'}</button>
          </div>
          <button onClick={() => setNewKey(null)} className="mt-2 text-[12px] text-slate-500 underline underline-offset-2 hover:text-slate-300">Done</button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.07] bg-surface px-4 py-3">
        <input
          value={newKeyLabel}
          onChange={(e) => setNewKeyLabel(e.target.value)}
          placeholder="Label (optional) — e.g. CI, laptop"
          className="min-w-0 flex-1 rounded-lg border border-white/10 bg-ground px-3 py-1.5 text-[13px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-emerald-500/50"
        />
        <button onClick={createKey} disabled={keyBusy} className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-400 disabled:opacity-60">{keyBusy ? 'Working…' : 'Create key'}</button>
      </div>

      {keys === null ? (
        <p className="text-[13px] text-slate-500">Loading keys…</p>
      ) : keys.filter((k) => !k.revoked_at).length === 0 ? (
        <p className="text-[13px] text-slate-500">No API keys yet. Create one above for headless use — or just connect keyless from the Connect tab.</p>
      ) : (
        <div className="divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.06]">
          {keys.filter((k) => !k.revoked_at).map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <code className="font-mono text-[13px] text-slate-200">{k.key_prefix}…</code>
                  {k.label && <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-slate-400">{k.label}</span>}
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">Created {fmtDate(k.created_at)} · Last used {k.last_used_at ? fmtDate(k.last_used_at) : 'never'}</p>
              </div>
              <button onClick={() => revokeKey(k.id)} disabled={keyBusy} className="shrink-0 rounded-lg border border-white/10 px-3 py-1.5 text-[12px] text-rose-300 hover:bg-rose-500/10 disabled:opacity-60">Revoke</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const settingsBody = (
    <div className="space-y-4">
      <div className="rounded-xl border border-white/[0.07] bg-surface px-4 py-3.5">
        <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-slate-500">Signed in as</p>
        <p className="mt-1 text-[14px] text-slate-100">{email}</p>
      </div>
      <div className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-surface px-4 py-3">
        <span className="text-[11px] uppercase tracking-wide text-slate-500">Endpoint</span>
        <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-emerald-300">{MCP_URL}</code>
        <button onClick={() => copy(MCP_URL, 'ep')} className="shrink-0 rounded-md border border-white/10 bg-white/[0.06] px-2 py-1 text-[11px] text-slate-300 hover:bg-white/10">{copied === 'ep' ? 'Copied' : 'Copy'}</button>
      </div>
      <div className="rounded-xl border border-white/[0.07] bg-surface px-4 py-3.5">
        <p className="text-[13px] font-semibold text-slate-100">Support</p>
        <p className="mt-0.5 text-[13px] text-slate-400">Questions or higher limits? <a href="mailto:admin@getmindy.ai" className="text-emerald-300 underline underline-offset-2 hover:text-emerald-200">admin@getmindy.ai</a></p>
      </div>
      <button onClick={switchAccount} className="rounded-lg border border-white/10 px-3.5 py-2 text-[13px] text-slate-300 hover:bg-white/10">Sign out / switch account</button>
    </div>
  );

  const crmBody = (
    <div className="space-y-4">
      <p className="text-[13px] text-slate-400">
        Connect your <b className="font-semibold text-slate-200">GoHighLevel</b> and the <code className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[12px] text-emerald-300">add_contacts_to_crm</code> tool can push contacts straight into your CRM — pair it with the contact-finder tools to build a list, then add them in one shot.
      </p>

      {crm?.connected ? (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-emerald-200">
                <span aria-hidden>●</span> Connected — GoHighLevel
                {crm.provisioned && <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-normal text-slate-400">provisioned</span>}
              </div>
              <p className="mt-0.5 truncate text-[12px] text-slate-400">Location <code className="font-mono text-slate-300">{crm.location_id}</code>{crm.label ? ` · ${crm.label}` : ''}</p>
            </div>
            <button onClick={disconnectCrm} disabled={crmBusy} className="shrink-0 rounded-lg border border-white/10 px-3 py-1.5 text-[12px] text-rose-300 hover:bg-rose-500/10 disabled:opacity-60">Disconnect</button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-white/[0.07] bg-surface p-4">
          <p className="text-[12px] text-slate-400">
            Paste a GoHighLevel <b className="text-slate-200">Private Integration Token</b> (with the <span className="text-slate-300">contacts</span> scope) and your <b className="text-slate-200">Location ID</b>. Create one in GHL → Settings → Private Integrations. Your token is encrypted before it&apos;s stored and never shown again.
          </p>
          <input
            value={crmToken}
            onChange={(e) => setCrmToken(e.target.value)}
            placeholder="Private Integration Token (pit-…)"
            type="password"
            className="w-full rounded-lg border border-white/10 bg-ground px-3 py-2 text-[13px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-emerald-500/50"
          />
          <input
            value={crmLocation}
            onChange={(e) => setCrmLocation(e.target.value)}
            placeholder="Location ID"
            className="w-full rounded-lg border border-white/10 bg-ground px-3 py-2 text-[13px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-emerald-500/50"
          />
          <button onClick={connectCrm} disabled={crmBusy} className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-400 disabled:opacity-60">{crmBusy ? 'Connecting…' : 'Connect GoHighLevel'}</button>
        </div>
      )}

      {crmMsg && <p className="text-[12px] text-slate-400">{crmMsg}</p>}
    </div>
  );

  const referralsBody = (
    <div className="space-y-6">
      <div className="rounded-2xl border border-amber-300/25 bg-amber-300/[0.05] p-6">
        <div className="text-[15px] font-semibold text-amber-100">Refer a friend — you both get {referral?.reward ?? 100} credits</div>
        <p className="mt-1 text-[13px] text-slate-400">
          Share your link. When a friend signs up and completes a verified sign-in (OAuth or MFA),
          you each earn {referral?.reward ?? 100} MCP credits. Up to {referral?.cap ?? 25} friends.
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            readOnly
            value={referral?.link ?? 'Loading your link…'}
            onFocus={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 rounded-lg border border-white/15 bg-ground px-3 py-2 font-mono text-[12.5px] text-slate-200"
          />
          <button
            type="button"
            disabled={!referral?.link}
            onClick={() => { if (referral?.link) { navigator.clipboard?.writeText(referral.link).then(() => { setRefCopied(true); setTimeout(() => setRefCopied(false), 1500); }).catch(() => {}); } }}
            className="shrink-0 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-[#3a2a00] hover:bg-amber-300 disabled:opacity-50"
          >
            {refCopied ? '✓ Copied' : 'Copy link'}
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-white/[0.07] bg-surface p-4">
          <div className="text-2xl font-bold tabular-nums text-emerald-300">{referral?.qualified ?? 0}</div>
          <div className="mt-1 text-[12px] text-slate-500">Friends joined (of {referral?.cap ?? 25})</div>
        </div>
        <div className="rounded-xl border border-white/[0.07] bg-surface p-4">
          <div className="text-2xl font-bold tabular-nums text-emerald-300">{(referral?.creditsEarned ?? 0).toLocaleString()}</div>
          <div className="mt-1 text-[12px] text-slate-500">Credits earned from referrals</div>
        </div>
      </div>
      <p className="text-[11.5px] leading-relaxed text-slate-600">
        Credits have no cash value and are non-transferable. Rewards require a verified sign-in and may be
        revoked for fraud or abuse. See the <a href="/legal/referral-terms" className="underline underline-offset-2 hover:text-slate-400">Referral Program Terms</a>.
      </p>
    </div>
  );

  const bodies: Record<Section, React.ReactNode> = {
    usage: usageBody, activity: activityBody, billing: billingBody, team: <TeamSection email={email} />, keys: keysBody, crm: crmBody, referrals: referralsBody, settings: settingsBody,
  };

  const consoleBody = (
    <>
        {justPurchased && (
          <div className="mt-6 flex items-center justify-between gap-3 rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-200">
            <span>Payment received — your credits have been added to your account.</span>
            <button onClick={() => setJustPurchased(false)} className="text-emerald-400/60 hover:text-emerald-300">Dismiss</button>
          </div>
        )}
        {justSavedCard && (
          <div className="mt-6 flex items-center justify-between gap-3 rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-200">
            <span>Card saved — auto-recharge is on. We&apos;ll refill automatically when your balance runs low.</span>
            <button onClick={() => setJustSavedCard(false)} className="text-emerald-400/60 hover:text-emerald-300">Dismiss</button>
          </div>
        )}

        <div className="mt-8 flex flex-col gap-6 md:flex-row md:gap-8">
          {/* Left rail */}
          <aside className="md:w-52 md:shrink-0">
            <nav className="flex gap-1 overflow-x-auto md:flex-col">
              {sections.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setSection(s.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] transition ${section === s.id ? 'bg-emerald-400/10 font-semibold text-slate-100 shadow-[inset_0_0_0_1px_rgba(52,211,153,0.28)]' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'}`}
                >
                  <span className="w-4 text-center text-[13px] opacity-85">{s.icon}</span>
                  {s.label}
                </button>
              ))}
            </nav>
          </aside>

          {/* Content */}
          <div className="min-w-0 flex-1">
            <h1 className="mb-5 text-[13px] font-medium uppercase tracking-[0.14em] text-slate-500">{sectionTitle[section]}</h1>
            {bodies[section]}
          </div>
        </div>
    </>
  );

  if (embedded) return <div>{consoleBody}</div>;

  return (
    <main className="min-h-dvh bg-ground text-slate-100">
      <div className="mx-auto max-w-4xl px-5 py-8 sm:px-6">
        <McpNav active="account" signedIn balance={balance} />
        {consoleBody}
      </div>
    </main>
  );
}
