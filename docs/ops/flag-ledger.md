# Flag ledger

Every Vercel environment-variable change made with `scripts/release/flag-set.ts`. **This file is public**: values are
recorded only for booleans and small integers; lists are a count, and secrets and free text are never written.
Production changes are made by Eric or a named human operator only (the script asks for terminal confirmation).
Approvals cite references (PR, verdict, message link), never people other than Eric. A `REMOVED, NOT RE-ADDED` row means
a `--replace` lost the variable and it must be re-added; `UNCONFIRMED` means the CLI reported success but the listing did
not show the variable.

| When (UTC) | Name | Env | Change | Value class | Approval | Operator |
|---|---|---|---|---|---|---|
