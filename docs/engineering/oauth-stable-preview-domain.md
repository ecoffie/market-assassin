# Stable preview domain for OAuth redirect URLs (design note, 2026-11-29)

Status: proposal only. Nothing here is configured. Each step that touches Vercel domains, provider consoles or env vars
needs Eric's OK.

## Problem

Google and Microsoft accept only **exactly registered** redirect URIs:
- Google allows no wildcards.
- Microsoft allows wildcards only in limited, non-production cases.

Every Vercel preview has a new hostname (`market-assassin-git-<branch>-…vercel.app`), so the connected-apps callback
(`/api/app/connected-apps/callback`, built by `redirectUri()` in `src/lib/connected-apps/config.ts` from
`CONNECTED_APPS_REDIRECT_BASE`) cannot be tested on a preview without adding a new URI to both consoles each time. That
is part of the manual key and OAuth work Eric reported.

## Options

| | How | For | Against |
|---|---|---|---|
| **A. Branch-bound preview domain** (recommended) | In Vercel project → Domains, add `oauth-preview.getmindy.ai` and assign it to the git branch `oauth-preview`. Register `https://oauth-preview.getmindy.ai/api/app/connected-apps/callback` once in Google and Azure. To test OAuth, push the branch under test to `oauth-preview`. | One fixed URI, registered once. No code change: set `CONNECTED_APPS_REDIRECT_BASE=https://oauth-preview.getmindy.ai` in the Preview env, scoped to that branch only. Production is untouched. | One branch under OAuth test at a time. A DNS CNAME is needed. |
| B. Manually moved alias | `vercel alias set <preview-url> oauth-preview.getmindy.ai` per test. | Same fixed URI. | A manual Vercel command each time, which is the kind of hand step we are removing. Easy to leave pointing at a stale build. |
| C. Redirect broker on production | Register only the production callback; production forwards the code to a preview named in signed `state`. | No new domain. | Production code handles preview flows and exchanges codes with the production secret for a preview. This is an open-redirect and token-exfiltration surface. **Not recommended.** |
| D. Separate dev OAuth clients | A second Google/Azure client with `http://localhost:3000/...` redirects. | Good for local work. | Doesn't cover Vercel previews. It is also a third set of secrets to rotate, the very toil this work is meant to remove. |

## Recommendation

Option A:
1. Add the domain and assign it to the `oauth-preview` branch.
2. Register the one callback URI in both consoles, against the **existing** clients, or against a separate "preview"
   client if Eric prefers to isolate it.
3. Set `CONNECTED_APPS_REDIRECT_BASE` for that branch's Preview env only.
4. Keep the preview's connected-apps allowlist (`CONNECTED_APPS_ALLOWLIST`) to internal test accounts.

The daily credential check (`/api/cron/credential-health`) already verifies the client ID and secret with the
`redirect_uri` it is given. Once A is in place it can run against the preview base too, so a broken preview
registration shows up without a manual click-through.

Supabase sign-in (Google/Azure through Supabase Auth) is separate. Its Redirect URLs allowlist accepts wildcards, so it
needs no stable domain.
