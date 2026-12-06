# Runbook: timed transcripts for the GovCon Giants podcast archive

Worktree `~/Market Assasin/wt-podcast-segments`, branch `feat/podcast-transcript-segments`.

**Eric runs the production rollout in his own terminal.** Codex may prepare the PR, run dry-runs and read-only checks, and report the results. Each **ERIC RUNS** block is a handoff. Codex stops before that block and waits for Eric's output.

```bash
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
```

Use Node 24 and this checkout's own `node_modules`. Keep `.env.local`, snapshots and worker logs private.

## Goal and scope

Add searchable timed segments to the podcast archive. Queue about 589 new jobs, retry 2 existing jobs, and add segments to 343 completed episodes. The existing transcripts are preserved in `--segments-only` mode. Use the segment text and timestamps for quotes because the second transcription can differ from the stored transcript.

`search_podcast_segments` matches within an individual segment and returns adjacent text as context. Use a shorter query when a phrase crosses a boundary. Success means all completed jobs have `segment_status='done'` and the search returns useful timestamps. Estimated Groq spend is about $19 for 466 hours of audio.

On December 6, 2026 the live feed had 935 items, including 114 with transcript tags, and 934 unique sources met the queue's link and audio rules. A read-only production query joined those sources to the jobs and RAG tables.

| Cohort | Sources | With a RAG doc | Without a doc | Blank | Metadata or empty headings only | With other text | With chunks | Eligible for the prior fill |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| New jobs | 589 | 397 | 192 | 0 | 1 | 396 | 397 | 0 |
| Existing noncompleted jobs | 2 | 2 | 0 | 0 | 0 | 2 | 2 | 0 |
| Existing completed jobs | 343 | 343 | 0 | 0 | 0 | 343 | 343 | 0 |

Metadata-only means the document contains only the title, episode metadata, source and permalink, and any empty Show Notes or Transcript headings. The one metadata-only document already had chunks. **RAG writes are out of scope.** The worker and replacement RPC write only podcast jobs and segments, so `--include-tagged` can remain enabled without changing Ask Mindy retrieval.

## Steps 0–1 · Review and publish the branch

The production catalog check on December 6, 2026 found RLS enabled and forced on `public.podcast_transcription_jobs`, one policy, no `PUBLIC` table privileges, no effective `anon` or `authenticated` table or column privileges, and service-role access. The migration preserves that posture. The new table, sequence, and RPCs have explicit grants, and segment replacement and completion share one transaction.

Run syntax checks, the unranged-select audit and the CI-tracked regression tests. Push through the repository gate. See [initial review](PODCAST-SEGMENTS-REVIEW-2026-12-06.md) and [PR review](https://github.com/ecoffie/market-assassin/pull/3128#pullrequestreview-6211950857).

```bash
node --check scripts/queue-podcast-transcriptions.js
node --check scripts/transcribe-govcon-podcast.js
node --check scripts/podcast-backfill-preflight.js
node scripts/audit-unranged-selects.mjs
npx vitest run tests/unit/podcast-segments-migration.test.ts tests/unit/podcast-backfill-cli.test.ts
```

**STOP — ERIC RUNS**. Eric approves the exact HIGH-A head in Max’s chat. Max merges after both independent reviews and the required checks pass. The merge starts the normal `main` deployment.

## Step 2 · Dry-run, snapshot and apply

Wait until production serves the merge. From an up-to-date `main` checkout, with the same production database connection the migration runner uses, collect the read-only output.

```bash
npm run migrate:status
npm run migrate
node --env-file=.env.local scripts/podcast-backfill-preflight.js --check-migration-role
```

**STOP.** Show the output. Only `20261206_podcast_transcript_segments.sql` should be pending, and the migration role check must pass.

**ERIC RUNS — preflight and private snapshot.** Use the same terminal for the later commands so `podcast_run_dir` persists. The preflight checks that the migration role can bypass forced RLS. The snapshot is captured in one read-only transaction before apply or any live worker, and contains existing job rows and Libsyn RAG document IDs and SHA-256 hashes. Keep its directory and files private.

```bash
umask 077
podcast_run_dir=$(mktemp -d "${TMPDIR:-/tmp}/podcast-backfill.XXXXXXXX")
node --env-file=.env.local scripts/podcast-backfill-preflight.js --snapshot "$podcast_run_dir/pre-run.json"
```

**STOP.** Confirm the snapshot exists and the read-only preflight passed before applying.

**ERIC RUNS — apply.**

```bash
npm run migrate -- --go --only 20261206_podcast_transcript_segments.sql
```

Then verify read-only status and the created RPC owner.

```bash
npm run migrate:status
node --env-file=.env.local scripts/podcast-backfill-preflight.js --check-rpc
```

**STOP.** Show both results. The replacement must be a `SECURITY DEFINER` function whose owner has `BYPASSRLS` or superuser privileges, and `service_role` must be able to use it. The check reads `pg_proc.proowner` and `pg_roles`. If it cannot confirm bypass, pause for explicit review of the owner's effective jobs-table policies before running a worker.

## Step 3 · One-episode canary

```bash
PROVIDER=groq node scripts/transcribe-govcon-podcast.js --segments-only --dry-run
```

**STOP.** Show the dry-run count. Expect approximately 343 jobs. Investigate a difference greater than 5% before any paid run.

**ERIC RUNS — canary.** Run this before starting other workers. Check its exit status. The command exits nonzero for any lost save, a failed job, or zero completed jobs.

```bash
PROVIDER=groq node scripts/transcribe-govcon-podcast.js --segments-only --canary
```

**STOP.** Require exit status 0, `Completed: 1`, `Failed: 0`, and `Claims lost: 0`. If any save is lost, stop the rollout even if the worker logged other successful work.

Run the read-only canary verification against the snapshot. It checks the saved row count and the SHA-256 hash of the original transcript.

```bash
node --env-file=.env.local scripts/podcast-backfill-preflight.js --verify-canary "$podcast_run_dir/pre-run.json"
```

Query `search_podcast_segments` with a short phrase found in those segments. Confirm the canary episode and its `start_s`.

**STOP.** Show the evidence before queueing.

## Step 4 · Queue the missing episodes

```bash
node scripts/queue-podcast-transcriptions.js --min-seconds=0 --include-tagged --dry-run
```

**STOP.** Show the projected insert, metadata refresh, and publication-date-only counts. Expect about 589 inserts and 2 metadata refreshes. Investigate a difference greater than 5% before writing.

**ERIC RUNS — queue.**

```bash
node scripts/queue-podcast-transcriptions.js --min-seconds=0 --include-tagged
```

**STOP.** Show the actual counts and compare with the dry run. Investigate a difference greater than 5% before the workers.

## Steps 5–6 · Run workers

**ERIC RUNS — foreground worker supervisor.** Save this Bash supervisor in the private run directory. It saves separate logs and terminates the remaining workers on interruption or a worker failure. Each worker stops on its first lost save.

```bash
cat > "$podcast_run_dir/run-workers.bash" <<'BASH'
podcast_workers() (
  worker_logs=$1
  shift
  mkdir -m 700 "$worker_logs" || exit 1
  stop_podcast_workers() {
    for worker in $(jobs -pr); do kill -TERM "$worker" 2>/dev/null || true; done
    wait
  }
  trap 'stop_podcast_workers; exit 130' INT TERM
  worker_pids=()
  for worker in 1 2 3 4; do
    WORKER_ID=$worker PROVIDER=groq node scripts/transcribe-govcon-podcast.js "$@" >"$worker_logs/$worker.log" 2>&1 &
    worker_pids+=("$!")
  done
  while ((${#worker_pids[@]})); do
    running=()
    for worker_pid in "${worker_pids[@]}"; do
      if kill -0 "$worker_pid" 2>/dev/null; then
        running+=("$worker_pid")
      else
        wait "$worker_pid" || { stop_podcast_workers; exit 1; }
      fi
    done
    worker_pids=("${running[@]}")
    if ((${#worker_pids[@]})); then sleep 1; fi
  done
)
podcast_workers "$@"
BASH
```

**ERIC RUNS — Step 5, new or incomplete jobs.** This writes regular transcripts and timed segments. Use a new log directory on each restart.

```bash
bash "$podcast_run_dir/run-workers.bash" "$podcast_run_dir/new" --retry-failed
```

**STOP.** Show exit status, completions, failures, lost claims, and estimated spend. Investigate any lost save or nonzero exit before proceeding.

**ERIC RUNS — Step 6, remaining completed jobs.**

```bash
bash "$podcast_run_dir/run-workers.bash" "$podcast_run_dir/segments" --segments-only --retry-failed
```

**STOP.** Show the same worker evidence.

## Step 7 · Verify

Report job counts by `status` and `segment_status`, total timed segment rows, failed or stranded jobs, and estimated Groq spend from the logs. Show episode titles and start times for `search_podcast_segments('"mentor protege" joint venture', 10)`. Expect Schoonover Ep 221, Ep 88 and Koprince Ep 81 among the results.

## Step 8 · Record and hand back

**ERIC RUNS — ledger update and push.** In `~/govcon-giants-os/.claude/worktrees/guest-clips`, add the final counts and spend to `02_production/guest-clips/LEDGER.md`, commit and push.

## Stop and rollback

**Kill switch.** Press Ctrl-C in the foreground canary or supervisor terminal. The supervisor sends `SIGTERM` to all of its remaining workers. Confirm the worker processes exited before any rollback. A provider request already accepted may still be billed. Each worker gives media processing and the save at most 25 minutes from the claim timestamp. A processing timeout records a job failure inside the lease. An uncertain save still stops the worker and leaves recovery to the 30-minute claim expiry. An abandoned claim becomes recoverable after 30 minutes. Use fresh log directories when resuming.

**ERIC RUNS — data rollback only if needed.** Use the private `pre-run.json` and the run logs to review the affected jobs. Cross-check newly inserted rows by ID, source path, creation time and the queue run before deleting only those approved rows. Export their segments first because the foreign key cascades on job deletion. Restore any changed pre-existing job fields from the saved row by ID, with a guard on the reviewed live `updated_at` value. Confirm the affected IDs inside the transaction before committing. The RAG hashes are comparison evidence, since this rollout writes no RAG data.

**ERIC RUNS — schema rollback only if needed.** Stop all workers and take a private export of any timed segments to retain. Run the following in a reviewed transaction. Keep the original migration ledger entry for audit. Reintroduce the schema with a reviewed forward migration if work resumes after schema rollback.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.search_podcast_segments(TEXT, INT);
DROP FUNCTION IF EXISTS public.replace_podcast_segments(UUID, INT, JSONB, TEXT, TEXT, NUMERIC);
DROP TABLE IF EXISTS public.podcast_transcript_segments;
DROP INDEX IF EXISTS public.podcast_transcription_jobs_segment_status_idx;
ALTER TABLE public.podcast_transcription_jobs
  DROP COLUMN IF EXISTS segment_status,
  DROP COLUMN IF EXISTS segment_attempts,
  DROP COLUMN IF EXISTS segment_error,
  DROP COLUMN IF EXISTS segment_count,
  DROP COLUMN IF EXISTS segments_provider,
  DROP COLUMN IF EXISTS segmented_at,
  DROP COLUMN IF EXISTS claim_started_at,
  DROP COLUMN IF EXISTS episode_published_at;
NOTIFY pgrst, 'reload schema';
COMMIT;
```
