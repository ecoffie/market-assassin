# Credentials inventory

**No values, ever.** A key, token, password, prefix or partial value never goes in this repo, a PR, chat or a log.

**The inventory itself is private.** Which credentials exist, where each is set, its rotation status and who can rotate
it live in the private ops repository, not here: this repository is public, and that detail is operational
information.

## Rotating a credential (generic process)

1. **Mint** the new value with the provider (or with `scripts/` rotation tooling where it exists), never printing it.
2. **Set** it in the runtime environment through stdin (`printf '…' | vercel env add …` or the flag-set tool), never
   on a command line or in a file. Production picks it up on the next release build from `main`.
3. **Record the dates** in `src/lib/ops/credential-expiry.json` (dates only, YYYY-MM-DD or null for unknown) in the
   same PR as the rotation.
4. **Verify** with the daily credential health check (`/api/cron/credential-health`, `?test=true` for an on-demand
   run) and the next run of the jobs that use the credential. A green build is not proof.
5. **Revoke** the old value with the provider only after the check passes.

Unknown stays unknown: if a step could not be confirmed, record it as unknown in the private inventory, never as done.
