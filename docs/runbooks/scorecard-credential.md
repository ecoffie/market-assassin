# Scorecard credential

**Owners.** Release Bay applies the migration, after two independent reviews and Eric's explicit OK on the exact commit. **Eric alone** creates the rotator password and sets the three server variables. No agent ever generates, sees, stores, types or relays the rotator password or `SCORECARD_ROTATOR_URL`, and no agent changes a production environment variable.

This repository is public. Do not put a password, a connection string, a project ref or a signing secret in this file, a commit, a log, a PR or a chat.

The weekday job holds no database password and no GitHub admin token. A second slot at 21:45 UTC publishes only after the run list confirms the scorecard job has not already succeeded that Eastern day. If the run list or a same-day jobs lookup cannot be read, the run skips, mints no password, and the summary says today's publish could not be confirmed. A failed credential exchange prints the route reason (`rotator is not configured`, `oidc audience rejected`, and the other fixed codes) plus the HTTP status. It does not print the token or any claim value. It requests a GitHub OIDC token (`id-token: write`). `POST https://getmindy.ai/api/scorecard/credential` checks the issuer, audience `scorecard-reader`, repository `ecoffie/market-assassin`, workflow `.github/workflows/daily-acquisition-scorecard.yml`, ref `refs/heads/main`, and event `schedule` or `workflow_dispatch`. The route then calls `scorecard_rotate_reader_password`, which sets a random `scorecard_reader` password with `VALID UNTIL` 30 minutes out and writes an audit row (run id, actor, expiry, never the password). The password is returned once over TLS.

`actions: write` remains on that job only so the successful run can upload the scorecard artifact. It is not permission to change secrets or administration.

## Why this design

A JWT signing secret in GitHub can mint `service_role`. A GitHub token that can write secrets can replace any Actions secret. Both are larger than this design. The workflow's only credential is a short-lived OIDC token that the route accepts solely for this workflow on `main`. The server holds `SCORECARD_ROTATOR_URL`. The function owner is the migration role, which created `scorecard_reader` and can alter that one role. On Supabase the migration runs as `postgres`, and a `SECURITY DEFINER` function owned by `postgres` may `ALTER ROLE` a role `postgres` created. The function `search_path` is `pg_catalog`. It hardcodes the role name and refuses a reused `jti` or more than six rotations in an hour.

The route's attack surface is one POST. A stolen OIDC token can be replayed until its `jti` is stored or it expires (GitHub tokens last a few minutes). A stolen rotator URL can ask for a 30-minute reader password, which can read the granted columns and cannot read `institute_sources.raw` or write. It cannot mint a service-role JWT and cannot change GitHub secrets.

A compromised Next.js process is wider than the rotator login. This route runs inside the production app, so that process can read the deployment's other environment variables. The route as written does not return them. The rotator login cannot.

`scorecard_reader` is not granted to `authenticator`. The scorecard connects with `pg` through the Supabase transaction pooler, port 6543, `sslmode=verify-full`. PostgREST is not on this path.

## What the two roles can do

The migration's final assertion block fails the whole migration (the runner applies it in one transaction, so nothing is kept) unless all of the following hold. The privilege job (`scripts/scorecard-privilege-ci.mjs`) proves each rule against a local Postgres 16, including drift that existed before the migration ran.

- **Memberships.** Neither role is a member of any role. The only member of either role is the migration role, which PostgreSQL 16 records as the creator. A membership the migration can revoke is revoked. One it cannot revoke fails the migration.
- **Direct grants.** Only these: `USAGE` on schema `public` for both roles, the reader's column `SELECT`s listed in the migration, `EXECUTE` on `scorecard_institute_resolution` for the reader, and `EXECUTE` on `scorecard_rotate_reader_password` for the rotator. Before granting, the migration revokes every other direct table, column, sequence, function, procedure and schema grant to either role. A grant made by another grantor that it cannot revoke fails the migration, as do database, type and default-privilege grants.
- **Effective privileges, PUBLIC included.** On every table, view and sequence in a schema either role can use, neither role holds any table-level privilege. The reader can `SELECT` exactly the granted columns, no more and no fewer, and cannot write any column. The rotator can use no column. A `GRANT ... TO PUBLIC` on any reachable table or column therefore fails the migration. It is not silently inherited.
- **Ownership.** Neither role owns anything. Both functions and the audit table are owned by the migration role (`CREATE OR REPLACE` would otherwise keep an earlier owner, so the migration sets it explicitly).
- **Policies.** `scorecard_reader_select` is exactly `FOR SELECT TO scorecard_reader USING (true)` on the two tables. No other policy names either role.
- **Row visibility (unknown is never zero).** Row level security with no applicable policy returns zero rows, not an error, so the scorecard would report a measured zero. Every table the reader can `SELECT` must either have RLS off or carry a permissive `FOR SELECT` (or `FOR ALL`) policy `TO scorecard_reader` or `TO PUBLIC` whose `USING` clause is literally `true`. A conditional PUBLIC policy (for example on `auth.uid()`) hides every row from this role just the same, so it does not count, and any restrictive policy that applies to the reader fails the migration. If production has RLS on `cron_jobs`, `cron_job_runs`, `sam_opportunities`, `agency_forecasts` or `agency_pain_points_db`, the migration fails and names the table. Adding a reader policy there is a separate decision for Eric, not something to patch at release time.
- **Workflow identity.** `scorecard_rotate_reader_password` accepts only `p_workflow_ref` equal to `ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main`. The route checks both `workflow_ref` and `job_workflow_ref` for the same exact value before it calls the function.

So `scorecard_rotator` holds no privilege except `EXECUTE` on `scorecard_rotate_reader_password` plus what every login receives through PUBLIC. It is not a superuser, has no BYPASSRLS or CREATEROLE, has no table or column privilege, and cannot execute `scorecard_institute_resolution`.

**What PUBLIC still gives every login, including these two.** These are not table privileges: `CONNECT` and `TEMP` on the database, reading the system catalogs, and `EXECUTE` on any function that never revoked it from PUBLIC (PostgreSQL's default for new functions). The migration does not revoke PUBLIC privileges on other objects. That would change every other role in the database. Instead it lists, as a `WARNING` in the migration output, every `SECURITY DEFINER` function outside `pg_catalog` and `information_schema` that either role can execute. Release Bay copies that list into the release record. Any function on it that reads or writes data the scorecard must not reach goes to Eric before the rotator password is set. To rerun the list at any time:

```sql
SELECT r.rolname, p.oid::regprocedure
FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE r.rolname IN ('scorecard_reader', 'scorecard_rotator') AND p.prosecdef
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND has_schema_privilege(r.oid, n.oid, 'USAGE') AND has_function_privilege(r.oid, p.oid, 'EXECUTE');
```

The reader's `default_transaction_read_only` is a session default it may switch off. Its write boundary is the ACL above plus RLS, which the privilege job checks with the setting turned off.

## Rate limit

`scorecard_rotate_reader_password` takes a transaction-scoped advisory lock before the replay check and the hourly count. A second concurrent call waits until the first call's transaction ends, by which time the first audit row is visible, and only then counts. Two calls cannot both pass the same count. The privilege job proves it: with five rotations already in the hour, call A rotates and holds its transaction open. Call B is shown to wait, then is refused as `rate` once A commits. Exactly one succeeds and the hour holds six rows. Against the earlier migration, the same test failed (B passed the count and then failed on the concurrent role update).

## Sessions: what 30 minutes limits and what it does not

`VALID UNTIL` is checked only when a session **authenticates**. A reader session that logged in before its password expired keeps working after the 30 minutes. A rotation does not end it either: a new password affects only new logins. The pooler can also keep a server connection open as `scorecard_reader` after the client leaves. What bounds an open session:

- `idle_session_timeout = 60s`: an idle session ends after a minute.
- `idle_in_transaction_session_timeout = 15s` and `statement_timeout = 20s` limit an open transaction and a single statement.
- `CONNECTION LIMIT 3`.

None of these ends a session that keeps sending short statements. To end active sessions at once (for example after an exposure), an authorized operator (Release Bay with Eric's OK, or Eric) runs this as the migration role:

```sql
ALTER ROLE scorecard_reader NOLOGIN;     -- no new login, whatever the password
SELECT pid, usename, pg_terminate_backend(pid) AS ended
FROM pg_stat_activity
WHERE usename IN ('scorecard_reader', 'scorecard_rotator') AND pid <> pg_backend_pid();
```

`pg_terminate_backend` needs the `pg_signal_backend` role, or the privileges of the role that owns the session. Any row with `ended = false` was not ended, and that session ends within 60 seconds once idle. Re-run the `SELECT` until it returns no rows. Restore with `ALTER ROLE scorecard_reader LOGIN` only after the cause is fixed. The next run then rotates a fresh password. Do the same for `scorecard_rotator` if the rotator URL is exposed (see Break-glass).

## Production setup (Eric only for every secret step)

Nothing below happens before two independent reviews and Eric's explicit OK on the exact commit. No agent performs a step marked **Eric**.

1. **Release Bay:** confirm `npm run migrate -- --only 20261119_scorecard_reader.sql` (dry run) targets production, a backup exists, and it names only this file. Apply with `npm run migrate -- --go --only 20261119_scorecard_reader.sql`, never a bare `--go`. The migration fails, keeping nothing, if the assertion block finds anything unexpected. Copy the `scorecard:` WARNING list (if any) into the release record. Then run the Agent 4 checks below.
2. **Eric:** create the rotator password on his own machine and set it without it appearing on screen, in shell history or in any file:
   - Generate: `openssl rand -hex 32` piped into the password manager entry, or use the password manager's generator (64 hex characters; hex avoids URL-encoding).
   - Set: connect with `psql` as the migration role (`postgres`), run `\password scorecard_rotator`, and paste it twice. psql hashes it client-side, so the plain text never appears in the server log. Do **not** use `ALTER ROLE ... PASSWORD '...'`, which can be logged. Do not set `VALID UNTIL` on the rotator.
3. **Eric:** in Vercel → project `market-assassin` → Settings → Environment Variables → **Production** only, mark each one Sensitive:

   | Variable | Value | Where the value comes from |
   |---|---|---|
   | `SCORECARD_ROTATOR_URL` | `postgresql://scorecard_rotator.<project-ref>:<rotator password>@<pooler host>:6543/postgres?sslmode=verify-full` | Supabase dashboard → Connect → **Transaction pooler** gives the host and the `<project-ref>` suffix of the user name. The password is the one from step 2. |
   | `SCORECARD_READER_HOST` | `<pooler host>` (must end `.pooler.supabase.com`) | The same Transaction pooler host. Not a secret. |
   | `SCORECARD_READER_USER` | `scorecard_reader.<project-ref>` (must start `scorecard_reader`) | The same project ref. Not a secret. |

   Do not add any of these to GitHub. In GitHub → Settings → Secrets and variables → Actions, confirm none of `SCORECARD_ROTATOR_URL`, `SCORECARD_DATABASE_URL`, `SCORECARD_JWT_SECRET`, `SCORECARD_READONLY_JWT` exists, and delete `SCORECARD_JWT_SECRET` and `SCORECARD_READONLY_JWT` from GitHub and Vercel if present.
4. **Eric:** a variable takes effect only on a new deployment. Eric triggers it (or lets the next merge to `main` deploy). Agents never run `vercel --prod`, `promote` or `redeploy`.
5. **Verification. No secret needed; any agent may do it, read-only.**
   - **Route deployed:** `curl -s -X POST https://getmindy.ai/api/scorecard/credential` returns HTTP 401 `{"reason":"credential is missing"}`. That proves only that the route is live. The token is checked before the variables, so it says nothing about them. Never call the route with a token.
   - **Variables and rotation:** the next scheduled run, or an Eric-started `workflow_dispatch` on `main`, of *Daily acquisition scorecard*. In the job log:

     | Log line | Meaning |
     |---|---|
     | `scorecard numbers are unknown: rotator is not configured (http 503)` | `SCORECARD_ROTATOR_URL` is not in the serving deployment (unset, or not redeployed). |
     | `scorecard numbers are unknown: reader host is not configured (http 503)` | `SCORECARD_READER_HOST` or `SCORECARD_READER_USER` is missing or does not match the suffix/prefix rules. |
     | `scorecard numbers are unknown: rotator connection failed (http 503)` | The rotator URL's host, user, password or TLS was refused. Eric re-checks the URL. Agents do not look at it. |
     | `scorecard numbers are unknown: rotation refused (http 401)` | The rotator connected but the function refused (for example the migration is not applied). |
     | `scorecard numbers are unknown: rotation rate limited (http 429)` | Six rotations in the last hour. Wait an hour. |
     | The summary contains the scorecard (not a zero, not "unknown") | Working. |
   - **Audit:** `SELECT count(*), max(created_at), max(expires_at) - max(created_at) FROM public.scorecard_credential_audit;` gains exactly one row per run, and the last gap is about 30 minutes. The table has no password column.
   - **Roles:** the Agent 4 queries below.

## Break-glass

If the rotator password or URL may be exposed: Release Bay or Eric ends both roles' sessions (Sessions above). Then **Eric** repeats steps 2–4 with a new password, restores `ALTER ROLE scorecard_reader LOGIN` (and `scorecard_rotator LOGIN` if it was disabled), and the next run verifies. This is not a calendar task. Reader passwords continue to expire every run.

## Audit

The table `scorecard_credential_audit` records `jti`, `run_id`, `actor`, `event_name`, `repository`, `workflow_ref`, `expires_at`, and `created_at`. It has no password column. RLS is enabled and only the migration role holds privileges on it. Release Bay notes in the private status file who applied the migration and when, and that Eric set the rotator password and variables (date only). Never record a value.

## Revocation and rollback

1. **Eric** removes `SCORECARD_ROTATOR_URL` (and the two reader variables) from Vercel Production and redeploys. The job then logs `rotator is not configured`.
2. With Eric's OK, the migration role runs `psql -v ON_ERROR_STOP=1 -f supabase/rollbacks/20261119_scorecard_reader.down.sql`. It runs in one transaction. In order, it:
   - removes LOGIN from both roles and ends their open sessions (it warns instead of failing for any session it may not end; those end within 60 seconds);
   - drops the two policies and both functions;
   - revokes every remaining grant and membership;
   - runs `DROP OWNED BY` and drops both roles;
   - deletes the ledger row.
3. **Safe to re-run.** Every step is guarded with `IF EXISTS` or a catalog check. After a full rollback, a failed one (nothing was kept) or a hand-run subset, running the file again finishes the remaining steps. The privilege job runs it twice, and once after a partial rollback.
4. **Audit history is kept.** `scorecard_credential_audit` stays, owned by the migration role. Re-applying the migration later reuses it. It is dropped only if Eric decides, with the separate commented statement at the bottom of the rollback file.
5. **If `DROP ROLE` fails** with "cannot be dropped because some objects depend on it": the DETAIL lists the objects. Dependencies in this database are already removed by `DROP OWNED BY`, so the rest are in another database of the cluster. Read the DETAIL first. Then, connected to that database as the migration role: `REASSIGN OWNED BY scorecard_reader TO CURRENT_USER; DROP OWNED BY scorecard_reader;` (and the same for `scorecard_rotator`), and re-run the rollback.

## Agent 4

Without production, the pull-request job `Scorecard privileges` applies the migration to a local Postgres 16 and checks:

- the grants, the hidden `raw` column and refused writes;
- rotation, replay and expiry;
- concurrent rotations at the limit;
- applying it twice;
- drift reconciled: a direct table or column grant, a membership in `pg_read_all_data`, a stray member, a foreign function owner and a same-name policy with `USING (false)`;
- drift refused: a PUBLIC table grant, a PUBLIC column grant, an extra audit column and an object owned by the reader;
- the rollback: open sessions end, audit history is kept, it runs twice, it completes after a partial rollback, and the migration re-applies afterwards.

After production setup, run this as a role that can read `pg_roles`, and the second query as `scorecard_reader`:

```sql
SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolinherit, rolconnlimit, rolvaliduntil
FROM pg_roles
WHERE rolname IN ('scorecard_reader', 'scorecard_rotator');

SELECT am.roleid::regrole AS role, am.member::regrole AS member
FROM pg_auth_members am
WHERE am.roleid IN ('scorecard_reader'::regrole, 'scorecard_rotator'::regrole)
   OR am.member IN ('scorecard_reader'::regrole, 'scorecard_rotator'::regrole);

SELECT current_user, current_setting('default_transaction_read_only'),
       current_setting('transaction_read_only'),
       has_column_privilege(current_user, 'public.institute_sources', 'raw', 'SELECT') AS raw_select,
       has_table_privilege(current_user, 'public.institute_sources', 'INSERT') AS can_insert;
```

`scorecard_reader` and `scorecard_rotator` must not be superuser, BYPASSRLS, CREATEROLE or INHERIT, with connection limits 3 and 2. The membership query returns only the migration role as a member. The reader session is read-only, and `raw_select` and `can_insert` are false. A second call with the same `jti` does not change the password.
