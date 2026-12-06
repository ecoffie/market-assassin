# G2 — Signed-in testing without passwords (PROPOSAL, 2026-12-05)

**Status:** proposal only. Nothing here is built. **Tier: HIGH (auth / access control).** Needs Eric's decisions (§7), Agent 4 review and coordinator sequencing before any build PR.

**Goal:** agent browser checks (Playwright) can run signed-in journeys, e.g. #1880 (anonymous watch claim on sign-in) and #2984, on a Vercel preview and read-only on production. Nobody types a password or one-time code, and the session can never touch billing, admin or another person's account.

## 1. How sign-in works today (facts, from code on main)

- **A Mindy session is an HMAC-signed token, not a cookie.**
  - Minted by `createMIAuthSessionToken(email)` in `src/lib/two-factor-session.ts`.
  - Payload: `{ email, exp, verifiedAt, authLevel }`. TTL: 30 days.
  - The browser keeps it in `localStorage.mi_beta_auth_token` and sends it as `x-mi-auth-token`.
- **The server checks only the signature, `exp`, and (optionally) the email.** It never reads `authLevel`.
- **No revocation exists.** There is no denylist, session version or per-user epoch, and `/api/auth/refresh-mi-session` re-issues a fresh 30-day token from any valid one.
- **What a browser needs to appear signed in:**
  - Opportunity Map: `mi_beta_auth_token` alone. It decodes the email client-side.
  - `/app`'s fast path also needs `mi_beta_email` and `mi_beta_authenticated_at` (an ISO timestamp less than 12 hours old).
  - No auth cookie is involved. A preview additionally needs Vercel's protection bypass header and must verify with the same signing secret.
- **The parts are partly there already:**
  - `scripts/provision-regression-account.ts` creates `regression@…` with a discarded random password and has `--mint-token`.
  - `scripts/browser-verify.mjs --seed-auth` injects the token. It sets only two of the three `/app` keys, so `/app` falls back to the sign-in screen.
- **Staff by email domain.** `getStaffRole` treats `@getmindy.ai`, `@govcongiants.com` and `@govconedu.com` as **staff** once identity is verified. Staff read as Pro and pass `requireStaff`. A test account on a staff domain is therefore over-privileged.

## 2. Proposal

### 2.1 A dedicated, non-staff test account
- One account per environment, for example `e2e-preview@<test domain>` and `e2e-prod-readonly@<test domain>`.
- The address is on a domain Eric controls that is **not** a staff domain, and is never Eric's, never `demo@`, and never a customer's.
- The provision script **refuses** any email for which `getStaffRole() !== 'none'`, any address with a purchase or Stripe customer, and `demo@`.
- Plan: free, or a Pro grant via `applyMemberGrant` with `grantSource: 'e2e'` when a journey needs Pro. That is recorded in `mi_admin_grants` like any grant.

### 2.2 A scoped test token (`authLevel: 'e2e'`)
- **Minting.**
  - A new `createE2ETestSessionToken(email, { ttlMs, env })` mints `authLevel: 'e2e'` with an extra `scope: 'e2e'`, `env: 'preview' | 'prod-readonly'` and an `epoch` field.
  - **TTL is hours, not days.** Default 2h, max 24h. The run mints a fresh token each time; nothing long-lived is stored.
- **Verification is enforced server-side, in one place.** `verifyTwoFactorSessionToken` returns `scope`, and `getVerifiedIdentity` / `verifyUserOwnsEmail` pass it up. An e2e token is valid only when all of these hold:
  1. the email is in the env allowlist `E2E_TEST_EMAILS` (empty = feature off);
  2. `E2E_SESSIONS` is not `off`, as a kill switch;
  3. `epoch` equals the current KV value `e2e:epoch:<email>` (bump it = revoke every outstanding token);
  4. on production, only when `env === 'prod-readonly'`, and only for safe methods (GET/HEAD) plus an explicit allowlist of read-only POST routes, such as search queries.
- **Hard refusals, whatever the scope:** an e2e identity gets **403** on billing, checkout, Stripe portal, trial upgrade, team upgrade/seats, change-email, MFA/2FA setup, every `/api/admin/*` route, member grants, and token refresh. `refresh-mi-session` never re-issues an e2e token.
  - Implemented as one helper, `refuseE2E(identity)`, called by those routes.
  - A **guard test** enumerates the route files that write billing/account/admin state and fails CI if any lacks it, the same pattern as `inventory-truth.unit.test.ts`.
- **Staff never applies.** `verifyMIAccess` treats an e2e identity as `identityVerified` for its own email only, and `getStaffRole` is forced to `'none'` for it, as defense in depth on top of §2.1.

### 2.3 Where the token lives
- **Never committed, never in a PR, comment, log or artifact.**
- Minted at run time by the executor that already holds the signing secret: a GitHub Actions job with repository secrets, or Eric's machine. It is passed to Playwright through an env var and written only into the browser's localStorage via `page.addInitScript`.
- `browser-verify.mjs` gains the missing `mi_beta_authenticated_at` key, and refuses production unless the token's `env` is `prod-readonly`.
- Preview protection uses the existing `VERCEL_AUTOMATION_BYPASS_SECRET`.

### 2.4 Rotation and revocation
- Per account: bump `e2e:epoch:<email>` in KV, which kills all outstanding tokens at once.
- Global: `E2E_SESSIONS=off`.
- Short TTL means a leaked token is dead within hours even with no action.

### 2.5 Audit
- Every mint writes an audit row: `access_grants` with `capability: 'e2e_session'`, actor, env, TTL and expiry. The token itself is never logged.
- Every request served on an e2e identity is tagged in the existing request/call logs (`auth_scope: 'e2e'`), so test traffic can be told apart and excluded from customer metrics and funnels.

## 3. Use cases
- **#1880:** anonymous watches are claimed on sign-in. Sign in on a preview, then verify the claim.
- **#2984:** the signed-in journey named in that PR.
- Regression journeys for Ask Mindy and the Map, replacing `--allow-production-seed-auth` with a `prod-readonly` token.

## 4. Build plan (after approval)
1. **PR A (HIGH, auth):** the token scope plus central verification (allowlist, kill switch, epoch, prod read-only), `refuseE2E` on the sensitive routes, no refresh of e2e tokens, and staff forced off.
   - **Eval:** a new route guard test (every billing/account/admin write route refuses an e2e identity: red on main, green after), plus unit tests for each verification rule.
2. **PR B (HIGH):** provision script (non-staff guard, customer guard, audit row, `--mint` to a 0600 file or a pipe only) and the `browser-verify.mjs` fix.
   - **Eval:** a script dry-run refuses staff, customer and `demo@` addresses; one Playwright journey reaches signed-in `/app` and the Map on a preview.
3. **PR C:** the #1880 / #2984 journeys as Playwright specs.

## 5. What this does not do
- No change for real users' sign-in, and no new way for anyone to sign in as a real person.
- No production writes from tests.
- No password or one-time code is entered by an agent at any point.

## 6. Risks
- A bug in `refuseE2E` coverage exposes a write route to test traffic. Mitigations: the CI guard test, the e2e allowlist being test accounts only, and the account having nothing to lose.
- Test traffic counted as usage. Mitigation: the `auth_scope` tag, and excluding the accounts from metrics.

## 7. Decisions for Eric
1. The test-account domain (must not be a staff domain) and the account names.
2. Whether production read-only journeys are wanted at all, or preview only.
3. Who runs the executor (GitHub Actions secrets vs. Eric's machine) and therefore who holds the signing secret.
4. Default and maximum TTL (proposed 2h / 24h).
5. Whether the e2e account may hold a Pro grant (needed for Pro journeys).
