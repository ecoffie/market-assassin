# Legacy `agencies_source IS NULL` backfill

Status: reviewed code, NOT run. Needs Eric's explicit approval before any production execution.

## Problem

Migration `20261216_agencies_source_provenance.sql` added `agencies_source` with no backfill, so every
agency list saved before it is NULL ("provenance unknown, not enforced"). The confirmed-agency boundary
(#3506) therefore never applied to those customers, including customers who typed non-DoD agencies and
still received DoD notices.

Measured on production, read-only, 2026-12-22 (`user_notification_settings`):

| Rows | Count |
|---|---|
| `agencies_source = 'user_confirmed'` | 2 |
| `agencies_source IS NULL`, non-empty `agencies` | 1,377 |
| `agencies_source IS NULL`, empty `agencies` | 9,838 |
| `auto_seeded` | 0 |

Of the 1,377 NULL lists, 788 share an identical list with at least one other customer, and one list
(Mindy's `deriveAgenciesFromProfile` top 10) sits on 192 rows. Those are Mindy's, not the customers'.
Enforcing NULL as confirmed would narrow those 192 customers to ten agencies nobody chose.

## Why NULL is still not enforced

An explicit customer preference is a constraint; an inferred one is a ranking signal
(`docs/agents/principles.md`). NULL mixes both, so runtime enforcement
(`shouldEnforceAgencyFilter`) is unchanged. The data is fixed instead, row by row, only where there is
positive evidence the customer wrote the list.

## What counts as evidence

`src/lib/profile/agencies-legacy-provenance.ts`. A row is promoted to `user_confirmed` only when all hold:

1. provenance NULL and the list non-empty;
2. an entry in a form Mindy's automatic writers never produce: a quick-pick chip (`VA`, `DHS`, `Army Corps`
   ...) or a bare acronym typed into the free-text box (`DOI`, `dhs`), and that entry is not one the
   customer only searched (`captureSearchedAgency` appends searched strings, an inferred preference);
3. every entry resolves to a known agency (the boundary silently ignores unresolved entries, and the
   alias table has no `DoW`, so promoting such a list would drop DoD for a customer who wrote "DoW");
4. no entry resolves to a DoD component (this change is for customers who chose non-DoD agencies; a list
   naming DoD is a wider, separate decision).

Dry run against the 1,377 production lists on 2026-12-22 (agency strings only, planner run offline):

| Outcome | Rows |
|---|---|
| promote (`customer_authored`) | 36 |
| `includes_defense` (typed, names DoD) | 251 |
| `unresolved_entries` (typed, an entry does not resolve) | 137 |
| `no_authorship_evidence` (full official names, uppercase SAM names, searched strings) | 953 |

## Run (operator, not an agent)

```bash
npx tsx scripts/promote-legacy-agencies-source.ts                 # dry run, writes nothing
npx tsx scripts/promote-legacy-agencies-source.ts --go --limit 5  # canary
npx tsx scripts/promote-legacy-agencies-source.ts --go            # the rest
```

Safeguards: only `agencies_source` (and `updated_at`) is written, never `agencies`; every update is
compare-and-set (`agencies_source IS NULL` and the list still equals the planned one); the manifest is
written to `tmp/` before the first update (gitignored, it holds emails).

## Rollback

```bash
npx tsx scripts/promote-legacy-agencies-source.ts --rollback tmp/agencies-source-promotion-<ts>.json --go
```

Restores NULL only where the row is still `user_confirmed` with the planned list. A customer who has
edited since is left alone.

## Verify after a real run

Read-only: `agencies_source = 'user_confirmed'` count equals 2 plus the written count; the next daily
alert and briefing for a promoted customer contain no DoD notice; a customer with a NULL derived list
still receives the same mix as before.

## Not covered (decision needed)

The 137 + 251 + 953 rows above stay NULL. Whether a customer wants a boundary on those cannot be proven
from stored data; it needs the customer's own confirmation in the product (for example a one-time
"confirm your target agencies" prompt), which is a product decision.
