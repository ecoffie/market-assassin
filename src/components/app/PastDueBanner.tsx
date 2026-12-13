'use client';

/**
 * Red "your payment didn't go through" strip at the top of /app (growth Phase 1, guardrail: 1-click fix).
 *
 * Shows ONLY when the signed-in user's own live subscriptions (the same read as Settings → Billing,
 * /api/app/billing/subscriptions) include one that is past_due or unpaid. The button opens Stripe's hosted
 * Billing Portal on the customer that holds THAT subscription (/api/app/billing/portal with subscriptionId).
 * A failed read shows nothing: unknown is not "past due". Cannot be dismissed while it applies.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { authedFetch } from '@/components/app/authHeaders';

interface Sub { id: string; status: string; billedTo: string; planName?: string; appTier?: 'pro' | 'team' | null }

/** The signed-in user's past-due MINDY APP subscription, if any. Other products on the shared Stripe account and
 *  MCP plans carry appTier null and never trigger this Mindy-worded banner. */
export function pastDueSubscription(subs: Sub[] | null | undefined): Sub | null {
  return (subs || []).find((s) => s.appTier != null && (s.status === 'past_due' || s.status === 'unpaid')) ?? null;
}

export default function PastDueBanner({ email }: { email: string | null }) {
  // Keyed by the email it was read for: a different signed-in email never sees the previous account's flag.
  const [found, setFound] = useState<{ email: string; sub: Sub | null } | null>(null);
  const sub = found && found.email === email ? found.sub : null;
  const [opening, setOpening] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!email) return;
    let off = false;
    (async () => {
      try {
        const r = await authedFetch(`/api/app/billing/subscriptions?email=${encodeURIComponent(email)}`, email);
        const j = await r.json();
        if (!off && r.ok && j?.success) setFound({ email, sub: pastDueSubscription(j.subscriptions) });
      } catch { /* unknown → show nothing */ }
    })();
    return () => { off = true; };
  }, [email]);

  if (!email || !sub) return null;

  const openPortal = async () => {
    setOpening(true);
    setErr(null);
    try {
      const r = await authedFetch('/api/app/billing/portal', email, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // subscriptionId: open the customer that owns THIS past-due plan (several customers can share an address).
        body: JSON.stringify({ email, billedTo: sub.billedTo, subscriptionId: sub.id, returnUrl: window.location.href }),
      });
      const j = await r.json();
      if (j?.success && j.url) { window.location.href = j.url; return; }
      setErr(j?.error || 'Could not open billing. Please try again.');
    } catch {
      setErr('Could not open billing. Please try again.');
    }
    setOpening(false);
  };

  return (
    <div
      role="alert"
      data-testid="past-due-banner"
      className="shrink-0 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 md:px-6 py-3 bg-[#c62828] text-white"
    >
      <span className="h-9 w-9 shrink-0 rounded-lg bg-white/15 inline-flex items-center justify-center" aria-hidden>
        <AlertTriangle className="h-5 w-5" />
      </span>
      <span className="min-w-[220px] flex-1">
        <span className="block text-base font-bold leading-snug">Your last payment didn&apos;t go through</span>
        <span className="block text-sm text-white">Update your card to keep access to Mindy. It takes about a minute.</span>
        {err && <span className="block text-sm font-semibold text-white" data-testid="past-due-error">{err}</span>}
      </span>
      <button
        type="button"
        onClick={openPortal}
        disabled={opening}
        className="h-10 px-5 rounded-lg bg-white text-[#c62828] text-sm font-bold inline-flex items-center gap-1.5 shadow-sm hover:bg-[#fff1f1] disabled:opacity-70"
      >
        {opening ? 'Opening…' : 'Update card'} <span aria-hidden>→</span>
      </button>
    </div>
  );
}
