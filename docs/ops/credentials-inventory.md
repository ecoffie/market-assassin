# Credentials inventory (key rotation, step 1, 2026-11-29)

**No values, ever.** This file names credentials and how they are managed. A key, a prefix or a partial value never
goes in this repo, a PR, chat or a log.

- **Built from:** the environment variables the code reads (`src/`, `scripts/`), the GitHub Actions secrets
  (`.github/workflows`) and `docs/agents/platform.md`. There is no `.env.example`.
- **Unknown means unknown:**
  - "Where set" for Vercel is inferred from runtime use; nobody has listed the Vercel env yet.
  - "Who can rotate" is unknown wherever no one has confirmed it.
- **Provider policies** quote the provider's own docs (read 2026-11-29); "not stated" means those pages don't say.
- **Daily check:** `/api/cron/credential-health` (PR pending) already checks the rows marked ✔.

## External provider credentials

| Credential (env var) | Used for | Where set | Provider expiry policy | Mint / revoke API | Who can rotate |
|---|---|---|---|---|---|
| ✔ `ANTHROPIC_API_KEY`, `BRIEFING_ANTHROPIC_API_KEY` | Ask Mindy, documents, briefings | Vercel (runtime), local | Keys carry `expires_at` ("or null if it never expires"), per the Admin API list schema | Admin API **lists** keys. Create/archive pages were not found in the docs read: **unknown** | unknown |
| ✔ **Rotation** (the sync jobs fail over in this order, `samKeySlots` in `src/lib/sam/key-health.ts`): `SAM_API_KEY_1`…`_10`, then `SAM_API_KEY`, then `SAM_API_KEY_BACKUP` (set as of 2026-12-05: Production `SAM_API_KEY`, `_2`–`_5`; Preview `SAM_API_KEY`, `_1`; `SAM_API_KEY_BACKUP` in neither). **Specialty:** `SAM_GOV_API_KEY`, `SAM_ENTITY_API_KEY`, `SAM_CONTRACT_AWARDS_API_KEY`, `SAM_SUBAWARD_API_KEY`, `SAM_HIERARCHY_API_KEY` | SAM.gov opportunities, entities, awards, hierarchy (shared, metered quota). The daily check probes every rotation key it finds, once per distinct value; a 429 is reported as rate-limited (unknown), not failed. First live run 2026-11-29: `SAM_API_KEY` 401, `_2` 401, `_3` working but rate-limited. Impact measured the same day in `cron_job_runs`: from 2026-11-25 the three `sync-sam-opportunities-*` jobs failed about half their runs (401 "Invalid Credentials", later "every SAM key is unusable"), and `sam_opportunities` gained 0 rows on 2026-11-26. **Rotated 2026-11-29 (Eric approved):** production `SAM_API_KEY` replaced with a key that returned 200 against SAM, piped through stdin and never printed. **Status refresh (2026-12-05, env/secret names and timestamps only; no value read or probed):** production `SAM_API_KEY` created 2026-11-29 11:21 UTC (the rotation); production `SAM_API_KEY_2`, `_4` and `_5` created 2026-11-29 15:48 UTC; `_3` 2026-11-22 12:48 UTC. Whether `_2`/`_4`/`_5` work against SAM is **unknown** (not probed). Preview `SAM_API_KEY` and `SAM_API_KEY_1` date from 2026-07-25 17:20 UTC (not rotated). The GitHub Actions secret `SAM_API_KEY` was last updated 2026-11-27 09:53 UTC, before the rotation (value unknown). Local `.env.local` `_2` status is unknown. The specialty keys were not checked | Vercel (Production: `SAM_API_KEY`, `_2`–`_5`; Preview: `SAM_API_KEY`, `_1`), local; `SAM_API_KEY` also a **GitHub Actions secret** (updated 2026-11-27 09:53 UTC) | **Not stated** in the open.gsa.gov pages read (personal or system-account keys). Confirm on the SAM.gov account before relying on a cycle | Not stated; keys are viewed and regenerated on sam.gov ("Account Details", with a one-time password) | unknown (the sam.gov account holder) |
| ✔ `RESEND_API_KEY` | All Mindy email (`sendEmail`, mail.getmindy.ai) | Vercel (runtime), local | Not stated | **Yes:** `POST /api-keys`, `DELETE /api-keys/{id}` | unknown |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (+ `STRIPE_TEST_*`) | Payments, webhooks | Vercel (runtime) | Set at rotation: old key expires now or at a chosen time; "both the old and new keys work for up to 7 days" | Dashboard "Rotate key" (schedulable). API: not stated | unknown |
| ✔ `CONNECTED_APPS_GOOGLE_CLIENT_ID` / `_SECRET` | Google Workspace connected apps (OAuth) | Vercel (runtime) | Not stated. Clients inactive for six months are deleted | Console only, as far as the docs say. **Two secrets at once** are allowed (add, switch, disable, delete) | unknown |
| ✔ `CONNECTED_APPS_MICROSOFT_CLIENT_ID` / `_SECRET` | Microsoft 365 connected apps (OAuth) | Vercel (runtime) | **Max 24 months**; Microsoft recommends under 12 | Portal flow documented; Graph add/remove not stated on the page read | unknown |
| `NEXT_PUBLIC_CONNECTED_APPS_GOOGLE_PICKER_KEY` | Google Picker (public browser key) | Vercel | unknown | unknown | unknown |
| `GCP_SA_JSON` (+ `GCP_SERVICE_ACCOUNT_JSON`, `GOOGLE_SERVICE_ACCOUNT_JSON`), `SAM_ARCHIVER_SA_JSON` | BigQuery (awards warehouse), SAM archiver | Vercel (runtime), **GitHub Actions secrets** | unknown (GCP service-account key policy not checked yet) | GCP IAM supports key create/delete (to confirm against the org policy) | unknown |
| `OPENAI_API_KEY` | Embeddings and LLM fallbacks | Vercel (runtime) | unknown | unknown | unknown |
| `GROQ_API_KEY`, `GROK_API_KEY`, `PERPLEXITY_API_KEY`, `SERPER_API_KEY`, `JSEARCH_API_KEY` | LLM and search providers | Vercel (runtime) | unknown | unknown | unknown |
| `APIFY_TOKEN`, `APIFY_PROXY_PASSWORD` | DIBBS and off-SAM scraping | Vercel (runtime) | unknown | unknown | unknown |
| `GOVINFO_API_KEY`, `CONGRESS_API_KEY`, `USAJOBS_API_KEY` | Federal data sources | Vercel (runtime) | unknown | unknown | unknown |
| `GHL_API_KEY` | GoHighLevel CRM | Vercel (runtime) | unknown | unknown | unknown (an OPEN item already asks to rotate the GHL Private Integration Token; see CLAUDE.md) |
| `ZOOM_CLIENT_ID` / `_SECRET` | Zoom | Vercel (runtime) | unknown | unknown | unknown |
| `SLACK_BOT_TOKEN`, `SLACK_LEAD_WEBHOOK_URL`, `SLACK_OPS_WEBHOOK_URL` | Ops alerts (`sendOpsAlert`) | Vercel (runtime) | unknown | unknown | unknown |
| `KV_REST_API_TOKEN` (+ `KV_REST_API_URL`) | Vercel KV | Vercel (integration-managed) | unknown | unknown | unknown |
| `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `DATABASE_URL`, `SUPABASE_DB_URL`, `SUPABASE_REPLICA_URL` | Database | Vercel (runtime), local; service role + URL also **GitHub Actions secrets** | unknown | unknown | unknown |
| `MCP_LIVE_TOKEN` (+ `MCP_LIVE_URL`) | Live MCP smoke test | **GitHub Actions secret** | unknown | Mindy-issued | unknown |

## Mindy's own secrets (self-generated, no provider expiry)

Rotating these is a Mindy decision; the impact is what matters.

| Secret | What breaks if it changes without care |
|---|---|
| `CRON_SECRET` | Every scheduled job until the dispatcher and the routes see the new value (both read the same env var) |
| `ADMIN_PASSWORD`, `SHOP_ADMIN_PASSWORD` | Admin endpoints. **Also see the secretbox note below** |
| `TWO_FACTOR_SECRET`, `MI_AUTH_TOKEN` | Signed-in sessions and 2FA |
| `EMAIL_ACTION_SECRET` | Links in sent emails. **Has built-in rotation:** set the old value as `EMAIL_ACTION_SECRET_PREVIOUS` during the overlap |
| `MCP_OAUTH_SIGNING_SECRET` | MCP OAuth tokens (all connectors re-authenticate) |
| `CONNECTED_APPS_STATE_SECRET`, `CONNECTED_APPS_TOKEN_ENC_KEY` | In-flight OAuth flows; stored connected-app tokens. **Has a key id** (`CONNECTED_APPS_TOKEN_KEY_ID`) so the key can rotate |
| `CRM_TOKEN_ENC_KEY` | Stored CRM tokens (see note) |
| `CHAT_LEDGER_SECRET`, `LOG_DIGEST_KEY`, `SOW_DRAIN_KEY`, `VIDEO_RESOURCE_KEY`, `VAULT_RESOURCE_KEY` | Their signed values or links |

**Secretbox fallback (found while building this list):** `src/lib/crypto/secretbox.ts` encrypts stored CRM tokens with
`CRM_TOKEN_ENC_KEY`. If that is unset, it falls back to `MCP_OAUTH_SIGNING_SECRET`, then `ADMIN_PASSWORD`. So unless
`CRM_TOKEN_ENC_KEY` is set in production (unknown), rotating the admin password or the MCP signing secret could stop
stored CRM tokens from decrypting. Confirm before rotating either.

## Gaps to close (for steps 2 and 3)

1. List the actual Vercel env (names only, prod and preview) and mark each row's "Where set" as confirmed.
2. SAM.gov key expiry: confirm the cycle on the sam.gov account (the docs read do not state it).
3. Anthropic Admin API: confirm whether keys can be **created** by API (only listing was found).
4. Name who can rotate each credential (account owner per provider).
5. Confirm whether `CRM_TOKEN_ENC_KEY` is set in production.
6. SAM keys after the 2026-11-29 rotation (refreshed 2026-12-05 from env/secret metadata):
   - Production `SAM_API_KEY_2`, `_4` and `_5` were created 2026-11-29 15:48 UTC, after the rotation. Confirm they work with `credential-health?test=true` (validity unknown).
   - The GitHub Actions secret `SAM_API_KEY` was last updated 2026-11-27 09:53 UTC, before the rotation (value unknown). Verify it, and rotate it if it is the old rejected key.
   - Vercel Preview `SAM_API_KEY` and `SAM_API_KEY_1` date from 2026-07-25 and were not rotated. Decide whether preview needs refreshed keys.
   - `SAM_API_KEY_BACKUP` is in the failover order but set in neither Production nor Preview.
   - Local `.env.local` `SAM_API_KEY_2` status is unknown. Confirm it, and refresh it if stale.
   - The specialty keys (`SAM_GOV_API_KEY`, `SAM_ENTITY_API_KEY`, …) were not part of this check.
