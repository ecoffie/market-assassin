# One-time follow-on NAICS backfill

[Issue #3154 and the approved order](https://github.com/ecoffie/market-assassin/issues/3154#issuecomment-7607515868)
cover one production transaction. The preceding read-only lookup verified 774 USAspending
award-detail NAICS codes, found zero conflicts, and got a confirmed 404 for two awards.
Those two rows will receive SQL `NULL`. The plan uses award-level evidence exclusively.

## Dry run

Keep `targets.json` and `lookups.jsonl` from the exact-award dry run in the same
private directory outside all repository worktrees. Preserve both inputs and the
pre-write backup privately. Keep raw IDs and evidence out of Git and GitHub.

```sh
node scripts/backfill-recompete-followon-naics.mjs --plan-dir "$PLAN_DIR"
```

Expect 776 targets, 774 verified, zero conflicts, two with no match, and the
plan hash `ec47d68b61c8a829e8cabcc7bd390008c23659e1e95f381b7a6678394d1b8737`.
This command reads the private files locally and prints aggregate results.

## Apply after review and merge

From the reviewed script on current `main`, use the approved production DB
connection. If a fresh worktree needs local environment credentials, use
`npm run env:link-worktree -- <absolute-worktree-path>` from the primary checkout.
The script checks the current remote `main` copy and pins the reviewed plan hash
before opening the database connection.

```sh
node scripts/backfill-recompete-followon-naics.mjs --plan-dir "$PLAN_DIR" \
  --apply --expect-plan ec47d68b61c8a829e8cabcc7bd390008c23659e1e95f381b7a6678394d1b8737
```

The script locks the table against concurrent writes with a bounded wait and
confirms that exactly the same 776 corrupt targets remain. It writes a private
backup with prior values and award-level source before issuing the `UPDATE`.
That statement sets `naics_code` only. The table's normal update triggers still
run on the targeted rows, including its computed fields and `updated_at`.
Any mismatch in the affected rows or remaining corrupt count rolls back the
transaction.

Expect 776 changed and zero remaining after commit. Report before and after counts
on #3154. If the run aborts or the outcome is uncertain, retain the backup and
check the database read-only before deciding how to proceed.
