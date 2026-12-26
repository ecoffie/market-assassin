/**
 * A /welcome choice that records WHICH DOOR the user walked through.
 *
 * ⚠️ NAVIGATION MUST NOT WAIT ON TELEMETRY. The whole premise of /welcome is that nothing
 * there is a gate; making a link await a fetch would quietly make it one. `sendBeacon`
 * hands the event to the browser and returns immediately, surviving the page unload — the
 * one API designed for exactly this.
 *
 * ⚠️ Falls back to a keepalive fetch when sendBeacon is unavailable, and swallows every
 * failure: a telemetry problem must never cost a user their click.
 */
'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { encodeWelcomeChosen, WELCOME_CHOSEN_KEY } from '@/lib/mindy/welcome-gate';
import { stashChatDraft } from '@/lib/welcome/ask-first';

export type WelcomeChoice = 'ask_mindy' | 'explore_map' | 'connect_mcp' | 'personalize_company';

export function ChoiceLink({
  href, choice, className, children, email, intent, next, draft,
}: {
  href: string;
  choice: WelcomeChoice;
  className?: string;
  children: ReactNode;
  /** Keys the local welcome-gate record only; never sent to the server (it derives identity from the token). */
  email?: string | null;
  intent?: string | null;
  next?: string | null;
  /** A question to leave in Mindy chat's box (never sent for the user), for the "ask" door. */
  draft?: string;
}) {
  const record = () => {
    if (draft) {
      let store: Storage | null = null;
      try { store = window.sessionStorage; } catch { /* unavailable */ }
      stashChatDraft(store, draft);
    }
    // The router has done its job once a door is chosen: remember it in THIS browser so /app never
    // sends this account back to /welcome (welcome-gate.ts). Synchronous, before navigation, and
    // never a gate — a blocked storage write just means the panel rule has to carry it.
    try {
      localStorage.setItem(WELCOME_CHOSEN_KEY, encodeWelcomeChosen(email || readEmail(), choice, Date.now()));
    } catch {
      /* storage blocked */
    }
    try {
      const payload = JSON.stringify({ choice, intent, next });
      // The server records a choice only for a VERIFIED session, so a signed-in visitor's token must
      // travel as a header — which a beacon cannot carry. Signed in: keepalive fetch with the token.
      const token = readToken();
      if (token) {
        void fetch('/api/welcome/choice', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-mi-auth-token': token },
          body: payload, keepalive: true,
        }).catch(() => {});
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
        navigator.sendBeacon('/api/welcome/choice', new Blob([payload], { type: 'application/json' }));
        return;
      }
      void fetch('/api/welcome/choice', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: payload, keepalive: true,
      }).catch(() => {});
    } catch {
      /* telemetry is never worth a broken link */
    }
  };

  return <Link href={href} onClick={record} className={className}>{children}</Link>;
}

/** The signed MI session token, when the browser has one. The server derives the email from it. */
function readToken(): string | null {
  try {
    return localStorage.getItem('mi_beta_auth_token');
  } catch {
    return null;
  }
}

/** The browser's signed-in email, used only to key the local welcome-gate record (welcome-gate.ts). */
function readEmail(): string | null {
  try {
    return localStorage.getItem('mi_beta_email');
  } catch {
    return null;
  }
}
