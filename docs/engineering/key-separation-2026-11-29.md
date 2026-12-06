# Key separation with zero downtime (2026-11-29)

Status: code in this PR; **every env step below needs Eric's OK**. Auth and security change: Agent 4 reviews.

## Problem (confirmed in production 2026-11-29)

Production has `ADMIN_PASSWORD` but neither `CRM_TOKEN_ENC_KEY` nor `MCP_OAUTH_SIGNING_SECRET`. So today the admin
password:

| Purpose | Code | Effect of rotating the admin password today |
|---|---|---|
| Encrypts stored CRM tokens (`user_crm_connections.token_encrypted`) | `src/lib/crypto/secretbox.ts` (fallback chain) | every stored CRM token becomes unreadable (`getCrmConnection` → "not connected") |
| Signs MCP OAuth access tokens | `src/lib/mcp/oauth/tokens.ts` | every connector's access token fails; clients refresh |
| Signs doc-continuation tokens | `src/lib/mcp/doc-continuation.ts` | in-flight free continuations bill as new retrievals |

Connected apps are already separate (`CONNECTED_APPS_TOKEN_ENC_KEY`, no fallback, by design).

## Design: a key ring per purpose

`src/lib/crypto/key-ring.ts` separates **writing** from **reading**:
- `current`: the dedicated secret when set, otherwise the legacy chain exactly as before. Until the env changes,
  deploying this changes nothing.
- `accepted`: every secret a read may try, current first.

| Purpose | Writes with | Reads/verifies with |
|---|---|---|
| CRM tokens (secretbox default key) | `CRM_TOKEN_ENC_KEY` (else `MCP_OAUTH_SIGNING_SECRET`, else `ADMIN_PASSWORD`) | all three in turn. AES-GCM's auth tag makes a wrong key fail cleanly. The ring tries the admin password even after `MCP_OAUTH_SIGNING_SECRET` is set, because that is what today's rows use |
| MCP access tokens | `MCP_OAUTH_SIGNING_SECRET` (else `ADMIN_PASSWORD`) | both, constant-time |
| Doc-continuation tokens | same | both, constant-time |

Refresh tokens and authorization codes are opaque random strings stored as sha256. **They do not depend on any of
these secrets**, so no connector user is logged out by any step here.

### Longest token lifetime (from the code)

- Access tokens: `ACCESS_TTL_SEC = 3600` (1 hour), in `src/lib/mcp/oauth/tokens.ts`.
- Doc-continuation tokens: `CONTINUATION_TTL_SEC = 6 * 60 * 60` (6 hours), in `src/lib/mcp/doc-continuation.ts`.

So the legacy verify can be dropped once **6 hours** have passed since the new signing secret went live. This plan
waits **24 hours** for margin.

## Re-encrypting stored CRM tokens

`scripts/ops/reencrypt-crm-tokens.ts` (logic in `src/lib/crypto/reencrypt-crm.ts`):
- **Dry run (default):** rows by state (current key / legacy key / undecryptable), plus sample refs. A ref is a
  12-hex sha256 of the row key. No email, token or key is ever printed.
- **`--go`:**
  - refuses unless new ciphertexts would use `CRM_TOKEN_ENC_KEY`;
  - re-encrypts legacy rows only, each with a compare-and-set on the old ciphertext, so a row the app changed
    meanwhile is skipped, never overwritten;
  - reads each row back and verifies it decrypts with the current key;
  - re-plans from a fresh read;
  - exits non-zero unless every written row verifies.
- Undecryptable rows are reported and never touched.

## Rollout (in order; each env step needs Eric's OK)

1. **Merge this PR.** No behaviour change: with only `ADMIN_PASSWORD` set, `current` is the admin password, as today.
2. **Set the two new secrets in Vercel production:** `CRM_TOKEN_ENC_KEY` and `MCP_OAUTH_SIGNING_SECRET`.
   - **Order matters: set `CRM_TOKEN_ENC_KEY` in the same change as, or before, `MCP_OAUTH_SIGNING_SECRET`.** If the MCP
     secret is set first, secretbox's writer falls back to it, so new CRM tokens would be encrypted with the MCP
     signing secret and the two would not be separated. secretbox logs a warning (names only) in that state.
   - Each is a fresh random value of 32 or more characters; the two must differ from each other and from the admin
     password.
   - Set them as secrets (the agreed secret-setting tool, or the Vercel dashboard). Never paste a value in chat, a PR
     or a log.
3. **Deploy** (a redeploy picks up the env).
   - From now on, new CRM tokens are encrypted with the new key and new MCP tokens are signed with the new secret.
   - Old ones still read.
   - Check: the MCP connector still works for an existing session, and a CRM push for an existing connection still
     works.
4. **Run the re-encrypt:** dry run, then `--go`. Expected result: `legacy 0` afterwards.
5. **Wait 24 hours** after step 3 (the longest token lifetime is 6 hours).
6. **Remove the fallbacks** (a small follow-up PR):
   - secretbox decrypts with `CRM_TOKEN_ENC_KEY` only;
   - tokens and continuation verify with `MCP_OAUTH_SIGNING_SECRET` only;
   - neither falls back to the admin password.

   The follow-up PR's tests assert that the admin password alone no longer reads or verifies anything.
7. **Only now may `ADMIN_PASSWORD` rotate.** After step 6 it guards admin endpoints only.

**Rollback:**
- Steps 2–4 are safe to undo: unsetting the new secrets returns writes to the admin password.
  - Ciphertexts already written with `CRM_TOKEN_ENC_KEY` would then be unreadable, so never unset `CRM_TOKEN_ENC_KEY`
    after step 4 without re-encrypting back first.
  - Never rotate the admin password before step 6.

## Tests (`src/lib/crypto/key-separation.unit.test.ts`)

- Before the env change, behaviour is unchanged.
- A CRM token encrypted under the admin password decrypts after both new secrets are set.
- New writes use `CRM_TOKEN_ENC_KEY`: they decrypt at ring position 0, and the admin password alone cannot read them.
- Tampered input fails without echoing a key. A dedicated key (connected apps) is still the only candidate for its
  own ciphertexts.
- MCP and continuation tokens signed with the admin password verify during the overlap; new ones are signed with the
  new secret; unknown-secret tokens are rejected.
- Re-encrypt:
  - the plan prints refs only;
  - apply moves legacy rows, verifies them by read-back, and skips rows changed meanwhile;
  - undecryptable rows are untouched;
  - it refuses to run before `CRM_TOKEN_ENC_KEY` is set.
