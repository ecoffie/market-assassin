/**
 * resolveAccess — the single source of truth for "what access does this email have."
 *
 * Precedence (PRD-trial-vs-paid-access.md §3):
 *   1. Full paid?  (existing briefings entitlement — KV `briefings:` + Supabase
 *      access_briefings + lifetime/bundle)               → 'pro' (permanent)
 *   2. Trial active? (trial_ends_at > now AND the global MINDY_TRIAL_OPEN switch is ON)
 *                                                          → 'pro' (temporary)
 *   3. Else                                               → 'free'
 *
 * THE SCAR (CLAUDE.md): a hardcoded global BETA_END_DATE once collapsed sends 922→1.
 * So: the date is PER-USER (never a global calendar gate in code); the switch is an
 * ENV flag; and EVERY failure path falls open to 'free' (alerts still work), NEVER to
 * broken/no-access.
 */

import { createClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';
import { hasBriefingsAccess } from '@/lib/briefings/access';

export type AccessLevel = 'pro' | 'free';
export type AccessSource = 'stripe' | 'lifetime' | 'trial' | 'free';

export interface AccessResult {
  level: AccessLevel;
  source: AccessSource;
  trialEndsAt: string | null; // ISO, when source === 'trial'
}

export type TriStateAccessResult =
  | AccessResult
  | { level: 'unknown'; source: 'unknown'; trialEndsAt: null };

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

/** Is the global trial window open? Defaults to ON unless explicitly turned off. */
export function isTrialOpen(): boolean {
  const flag = (process.env.MINDY_TRIAL_OPEN || '').trim().toLowerCase();
  // Treat 'off' / 'false' / '0' as closed; anything else (incl. unset) = open.
  return !['off', 'false', '0', 'no'].includes(flag);
}

export async function resolveAccess(email: string): Promise<AccessResult> {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized) return { level: 'free', source: 'free', trialEndsAt: null };

  // 1) Full paid — reuse the existing entitlement gate (KV briefings: + Supabase
  //    access_briefings + expiry). This is the permanent Pro signal.
  try {
    if (await hasBriefingsAccess(normalized)) {
      return { level: 'pro', source: 'stripe', trialEndsAt: null };
    }
  } catch (err) {
    // Fail OPEN to the trial/free check — never block on an entitlement error.
    console.warn(`[resolveAccess] paid check failed for ${normalized}; continuing`, err);
  }

  // 1b) Team is a SUPERSET of Pro. Every Pro gate must light up for a Team member.
  //     We can't rely on access_briefings being co-written with access_team — older
  //     provisioning + admin grants set access_team alone, which silently bounced
  //     paying Team users out of Pro-only surfaces (chat). So treat access_team=true
  //     as Pro-level here, at the single source of truth. Fail OPEN like every other
  //     path — an errored lookup drops to the trial/free check, never blocks.
  try {
    const sb = getSupabase();
    if (sb) {
      const { data } = await sb
        .from('user_profiles')
        .select('access_team')
        .eq('email', normalized)
        .maybeSingle();
      if (data?.access_team) {
        return { level: 'pro', source: 'stripe', trialEndsAt: null };
      }
    }
  } catch (err) {
    console.warn(`[resolveAccess] team check failed for ${normalized}; continuing`, err);
  }

  // 2) Trial — per-user trial_ends_at, gated by the global switch.
  // The date can live on EITHER table: user_profiles (once a user logs in + creates a
  // profile) OR user_notification_settings (email-only beta users who haven't logged
  // into v1.0 yet — the seed cohort lives here). Check both; earliest-existing wins.
  if (isTrialOpen()) {
    try {
      const sb = getSupabase();
      if (sb) {
        const [profileRes, notifRes] = await Promise.all([
          sb.from('user_profiles').select('trial_ends_at').eq('email', normalized).maybeSingle(),
          sb.from('user_notification_settings').select('trial_ends_at').eq('user_email', normalized).maybeSingle(),
        ]);
        const ends =
          profileRes.data?.trial_ends_at ||
          notifRes.data?.trial_ends_at ||
          null;
        if (ends && new Date(ends).getTime() >= Date.now()) {
          return { level: 'pro', source: 'trial', trialEndsAt: ends };
        }
      }
    } catch (err) {
      // Fail OPEN to free — an expired/missing/errored trial drops cleanly to free.
      console.warn(`[resolveAccess] trial check failed for ${normalized}; → free`, err);
    }
  }

  // 3) Free — the safe default. Alerts + limited research still work.
  return { level: 'free', source: 'free', trialEndsAt: null };
}

/**
 * Tri-state access check for fail-closed callers (e.g. repeat-trial checkout guard) that MUST
 * distinguish confirmed absence of paid/trial access ('free') from a read outage ('unknown').
 *
 * Unlike resolveAccess() — which deliberately degrades to 'free' so UI surfaces never break —
 * resolveAccessTriState() returns 'free' ONLY when every entitlement and trial source (KV
 * briefings key, user_profiles, and user_notification_settings when MINDY_TRIAL_OPEN is on)
 * was read cleanly with zero errors and confirmed neither paid nor trialing. Any positive
 * paid/trial signal still returns 'pro' even if another source errored.
 */
export async function resolveAccessTriState(email: string): Promise<TriStateAccessResult> {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized) return { level: 'unknown', source: 'unknown', trialEndsAt: null };

  let degraded = false;

  // 1) KV briefings entitlement
  try {
    const kvAccess = await kv.get(`briefings:${normalized}`);
    if (kvAccess) return { level: 'pro', source: 'stripe', trialEndsAt: null };
  } catch (err) {
    degraded = true;
    console.warn(`[resolveAccessTriState] KV check failed for ${normalized}:`, err);
  }

  // 2) Supabase paid + team + per-user trial sources
  const sb = getSupabase();
  if (!sb) {
    return { level: 'unknown', source: 'unknown', trialEndsAt: null };
  }

  const trialOpen = isTrialOpen();
  try {
    const profileQuery = sb
      .from('user_profiles')
      .select(
        'access_briefings, briefings_expires_at, access_team, trial_ends_at, access_assassin_standard, access_assassin_premium, access_content_standard, access_content_full_fix, access_hunter_pro, access_recompete, access_contractor_db',
      )
      .eq('email', normalized)
      .maybeSingle();
    const notifQuery = trialOpen
      ? sb
          .from('user_notification_settings')
          .select('trial_ends_at')
          .eq('user_email', normalized)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null });

    const [profileRes, notifRes] = await Promise.all([profileQuery, notifQuery]);

    const p = profileRes.data as {
      access_briefings?: boolean | null;
      briefings_expires_at?: string | null;
      access_team?: boolean | null;
      trial_ends_at?: string | null;
      access_assassin_standard?: boolean | null;
      access_assassin_premium?: boolean | null;
      access_content_standard?: boolean | null;
      access_content_full_fix?: boolean | null;
      access_hunter_pro?: boolean | null;
      access_recompete?: boolean | null;
      access_contractor_db?: boolean | null;
    } | null;

    if (
      p?.access_team ||
      p?.access_assassin_standard ||
      p?.access_assassin_premium ||
      p?.access_content_standard ||
      p?.access_content_full_fix ||
      p?.access_hunter_pro ||
      p?.access_recompete ||
      p?.access_contractor_db
    ) {
      return { level: 'pro', source: 'stripe', trialEndsAt: null };
    }
    if (p?.access_briefings) {
      const expiresMs = p.briefings_expires_at ? new Date(p.briefings_expires_at).getTime() : null;
      if (expiresMs === null || (Number.isFinite(expiresMs) && expiresMs >= Date.now())) {
        return { level: 'pro', source: 'stripe', trialEndsAt: null };
      }
    }
    if (trialOpen) {
      // Check BOTH trial_ends_at columns independently so an expired user_profiles.trial_ends_at
      // can never mask a live future user_notification_settings.trial_ends_at (or vice versa).
      const now = Date.now();
      const trialCandidates = [
        p?.trial_ends_at ?? null,
        (notifRes.data as { trial_ends_at?: string | null } | null)?.trial_ends_at ?? null,
      ];
      for (const ends of trialCandidates) {
        if (!ends) continue;
        const endsMs = new Date(ends).getTime();
        if (Number.isFinite(endsMs) && endsMs >= now) {
          return { level: 'pro', source: 'trial', trialEndsAt: ends };
        }
      }
    }

    if (profileRes.error || notifRes.error) {
      degraded = true;
      console.warn(
        `[resolveAccessTriState] Supabase read error for ${normalized}:`,
        profileRes.error?.message || notifRes.error?.message,
      );
    }
  } catch (err) {
    degraded = true;
    console.warn(`[resolveAccessTriState] Supabase check threw for ${normalized}:`, err);
  }

  if (degraded) {
    return { level: 'unknown', source: 'unknown', trialEndsAt: null };
  }
  return { level: 'free', source: 'free', trialEndsAt: null };
}

/** Convenience: does this email get Pro-level access right now? */
export async function hasProAccess(email: string): Promise<boolean> {
  return (await resolveAccess(email)).level === 'pro';
}
