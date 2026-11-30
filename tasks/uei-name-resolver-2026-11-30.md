# UEI from company name: dry-run resolver, later write, confirm prompt (2026-11-30)

**Ask (Eric, via Release Bay):** only 24 of ~130 paying customers have a UEI on file. That blocks the outcome loop's
"you won" (#2682). Eric: "we can find their UEI by searching their company names in Mindy, that is not a gap."

**Status:** the dry-run resolver is built (this PR). Nothing is written. The production dry run is arranged by Release
Bay through the executor. The write is a separate step that needs Eric's OK on the plan hash.

## 1. Resolver (built)

- Logic: `src/lib/identity/uei-name-resolve.ts` (pure, unit-tested on synthetic data).
- Tooling: `scripts/resolve-customer-ueis.ts` (dry run only).
- **Population:** paying customers from `loadCustomerHealthData`. That's the customer-health definition: Stripe subscriptions in active/trialing/past_due/unpaid plus lifetime Mindy purchases, with comp and test accounts excluded. Customers who already have `user_identity_profile.uei` are skipped.
- **Inputs per customer:**
  - names: Vault `legal_name`, Vault `dba`, Stripe customer name;
  - domains: login email, Vault `contact_email`, Vault `website`. Personal-mail and .gov/.mil domains are dropped;
  - state: Vault `hq_state`.
- **Lookup:** our `sam_entities` mirror only, through `lookupLocalEntitiesByName` (whole-word, legal + DBA) and `lookupLocalEntitiesByWebsite`. Never a live SAM call. Both "&" and "and" spellings are queried.

| Class | Rule | Goes to |
|---|---|---|
| EXACT | one ACTIVE registration whose normalized legal/DBA name equals a customer name, corroborated, from a complete (untruncated) lookup, and the customer's domain does not point at another registration | the later write |
| LIKELY | one strong candidate short of EXACT (no corroboration, not active, truncated lookup, or found only by website) | confirm prompt |
| AMBIGUOUS | several candidates (several exact names, several on the domain, or several partial names) | confirm prompt with choices |
| NONE | no name/domain on file, nothing in the mirror, or one uncorroborated partial-name hit | the existing UEI prompt (#2625) |
| UNAVAILABLE | a mirror read failed | retried; never counted as NONE |

**Corroboration** is one of:
- the registration's `entity_url` host is the customer's domain;
- a registered POC email is on the customer's domain;
- the registration state equals the Vault state.

A **Stripe customer name** is often a person's name, so it can only make EXACT with *domain* corroboration. State alone is not enough for it.

**Evidence** is recorded per candidate:
- UEI, legal and DBA names;
- which customer name matched, and whether on the legal or DBA field;
- `found_by` (name or website);
- corroboration list;
- registration status;
- mirror `as_of`.

**Output:**
- stdout: counts per class and reason, query counts, `liveSamCalls: 0`, plan row count and plan hash. No names, emails or UEIs.
- `--out <path>`: the full plan plus the confirm queue. It contains emails, so it is written mode 0600 and refused inside the repo.
- The plan hash is sha256 of the canonical JSON of the sorted EXACT rows, including evidence and mirror `as_of`. A mirror re-sync therefore changes the hash, which works as a drift guard.

## 2. Later write (NOT built; Eric's OK on the plan hash first)

- **Migration owner: Agent 2** (2026-11-30). The columns ship in `supabase/migrations/20261130_uei_confirmation.sql` on Agent 2's confirm-flow branch, because that flow writes first: `uei_source` (CHECK user_entered | sam | inferred_name_match | admin), `uei_evidence` JSONB, `uei_confirmed_at`, and `uei_rejected TEXT[]` ("Not us" memory). Do not write a second migration.
- **The writer must skip any UEI listed in that owner's `uei_rejected`.**
- **Target columns** (as originally proposed, now owned by Agent 2's migration):
  - `user_identity_profile.uei_source TEXT`, CHECK in (`user_entered`, `sam`, `inferred_name_match`, `admin`); NULL means unknown.
  - `user_identity_profile.uei_evidence JSONB`: the candidate evidence above.
  - No backfill of `uei_source` on existing rows. It stays NULL (unknown), the same rule as `legal_name_source`.
- **Writer:** re-reads each row by the LOWERCASED email (`lower(user_email)`, the same key the dry run uses) and writes only when `uei IS NULL` at write time (a guarded update, never an upsert). It refuses if the recomputed plan hash differs from the approved one. It writes EXACT rows only. It never touches `legal_name` or `legal_name_source`.
- **Consumers:** anything that says "you won" from an inferred UEI should be able to show "matched by company name". The outcome loop reads `uei_source`.

## 3. Confirm prompt for LIKELY and AMBIGUOUS (follow-up; not built)

- **Where:** the existing UEI prompt slot at the customer's first Market Map (`src/lib/identity/uei-prompt.ts`, #2625). It uses the same dismissal memory (ask at most twice) and never shows in Coach Mode.
- **What:** "Is this your company?" with the candidate's legal name, city/state and UEI.
  - LIKELY: one card with **Yes** and **Not mine**.
  - AMBIGUOUS: up to 3 cards plus **None of these**.
  - Every card also has **Enter my UEI**, which falls back to today's input.
- **On Yes:** save with `uei_source='user_entered'`. The customer confirmed it, so it is no longer an inference. Keep the candidate evidence in `uei_evidence`.
- **On Not mine / None of these:** remember the rejected UEIs so the same candidate is never offered again, and fall back to the plain UEI input.
- **Data source:** serve candidates from a server route that runs `resolveUei` for the signed-in user on demand (mirror reads only). Never ship another customer's data to the client.
- **Precedent:** this is how Stripe and HubSpot present an inferred company ("We found your company: is this you?"). It's a contextual, one-tap confirm instead of a form.
