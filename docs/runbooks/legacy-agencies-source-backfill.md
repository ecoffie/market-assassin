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
3. every entry resolves to a known agency (the boundary silently ignores unresolved entries, so promoting
   a list with one would narrow the feed to the resolved subset);
4. no entry resolves to a DoD component (this change is for customers who chose non-DoD agencies; a list
   naming DoD is a wider, separate decision). DoD components include the combatant commands (`SOCOM`,
   `CENTCOM`, `AFRICOM`, `EUCOM`, `INDOPACOM`/`PACOM`, `NORTHCOM`, `SOUTHCOM`, `STRATCOM`, `TRANSCOM`,
   `CYBERCOM`, `SPACECOM`, and their spelled-out names), `NGB`/National Guard and `NSA`, and the Department
   of War names (`DoW`, "Department of War"). These are recognised by a local set in
   `agencies-legacy-provenance.ts`, deliberately NOT by `src/data/agency-aliases.json`: that table also drives
   Decision Makers search, target events and discovery, where mapping them to DoD widened e.g. `SOCOM` to the
   whole "Defense" department. The DoD check runs before the unresolved-entry check, so a list naming `DoW`
   or `NSA` is `includes_defense`. Matching ignores case, punctuation and surrounding whitespace.
5. the customer has not answered "show me others too" in the confirm-your-target-agencies prompt
   (`aggregated_profile.agency_list_decision.keep_others = true`, reason `keeps_others`). The row is skipped
   in the plan and again in the write (the UPDATE refuses it), so an answer given between plan and write is
   honoured too. Run the backfill only after that prompt (#3629) is live; until then the key never exists.

Dry run against the 1,377 production lists on 2026-12-22 (agency strings only, planner run offline), BEFORE
the combatant-command / NGB / NSA / DoW alias fix. Re-run the dry run: lists that name those entries move
from `customer_authored` or `unresolved_entries` to `includes_defense`, so the promote count can only fall:

| Outcome | Rows |
|---|---|
| promote (`customer_authored`) | 36 |
| `includes_defense` (typed, names DoD) | 251 |
| `unresolved_entries` (typed, an entry does not resolve) | 137 |
| `no_authorship_evidence` (full official names, uppercase SAM names, searched strings) | 953 |
| `includes_searched` (a typed entry plus one the customer searched for, which may have been appended for them) | added after this count; re-run the dry run |

## Run (operator, not an agent)

```bash
npx tsx scripts/promote-legacy-agencies-source.ts                 # dry run, writes nothing
npx tsx scripts/promote-legacy-agencies-source.ts --go --limit 5  # canary
npx tsx scripts/promote-legacy-agencies-source.ts --go            # the rest
```

Arguments fail closed: `--flag value` and `--flag=value` both work, and any unknown or mistyped flag
(`--limt 5`), stray positional, repeated flag or `--rollback` combined with `--limit` exits non-zero before
anything is read or written, so a mistyped canary can never become a full run.

Safeguards: only `agencies_source` (and `updated_at`) is written, never `agencies`; every update is
compare-and-set (`agencies_source IS NULL` and the list still equals the planned one, the list compared as a
quoted Postgres array literal so commas, quotes and backslashes in an agency name cannot break the match);
the manifest (`tmp/agencies-source-promotion-<ts>.jsonl`, gitignored and pinned by a test, it holds emails) is written before the
first update and then gets one `written` line, carrying the exact `updated_at` the backfill stamped, after
each update that changed a row; that `updated_at` is read back from the UPDATE (`RETURNING`), not taken
from the client clock, so a `BEFORE UPDATE` trigger cannot break the rollback match. A crash mid-run therefore leaves an exact record of what was written. (A
crash in the instant between an update and its manifest line would leave one row written but unrecorded;
reconcile by comparing `agencies_source = 'user_confirmed'` with the manifest count after any aborted run.)

## Rollback

```bash
npx tsx scripts/promote-legacy-agencies-source.ts --rollback tmp/agencies-source-promotion-<ts>.jsonl --go
```

Reverts only rows the manifest records as `written` (a `planned` line, or a row the backfill's own
compare-and-set skipped, is never reverted), and only while the row is still `user_confirmed`, still has the
written list and still carries the backfill's exact `updated_at`. A customer who saved after the backfill,
even with an identical list, is left alone. Rollback refuses a manifest from another host and takes no `--limit`.

## Verify after a real run

Read-only: `agencies_source = 'user_confirmed'` count equals 2 plus the written count; the next daily
alert and briefing for a promoted customer contain no DoD notice; a customer with a NULL derived list
still receives the same mix as before.

## Known precision limits

The evidence test cannot see who typed a chip-shaped entry before provenance was recorded:

- `inferProfileSuggestions` (`src/app/app/onboarding/page.tsx`) turns keywords in the business description
  into chip-shaped agency suggestions (`GSA`, `DHS`, `DOE` ...). Before migration `20261216` such a list
  looks exactly like a typed one. Most of its suggestions include `DoD` and are excluded by gate 4, but one
  without `DoD` could be promoted although the customer only accepted a default.
- `seedMemberWorkspaceDefaults` (`src/lib/profile/workspace-member-seed.ts`) wrote the workspace owner's
  default agencies onto a member's row. Before the column existed (its `column === 'missing'` path) no
  provenance was recorded, so a member row can carry the owner's typed chips as NULL.

Both leave the boundary on a list the member did not choose; the dry-run sample is the place to spot-check
them before `--go`. Rows written after the migration carry their own provenance and are not in scope.

## Not covered (decision needed)

The 137 + 251 + 953 rows above stay NULL. Whether a customer wants a boundary on those cannot be proven
from stored data; it needs the customer's own confirmation in the product (for example a one-time
"confirm your target agencies" prompt), which is a product decision.
