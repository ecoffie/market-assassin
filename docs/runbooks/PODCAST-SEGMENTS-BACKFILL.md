# Runbook: timed transcripts for every GovCon Giants podcast episode

**Run this in Codex** from the worktree `~/Market Assasin/wt-podcast-segments` (branch `feat/podcast-transcript-segments`). Start Codex with the model your plan supports:

```bash
cd ~/Market\ Assasin/wt-podcast-segments
codex -m gpt-6.2-sol
```

Then tell Codex: **"Read docs/runbooks/PODCAST-SEGMENTS-BACKFILL.md and execute it step by step. Stop at every STOP line and show me the output before continuing."**

---

## Purpose

Production needs exact guest quotes WITH timestamps from the podcast archive (guest clips for every video, see GOS `02_production/guest-clips/LEDGER.md`). Supabase `podcast_transcription_jobs` holds 343 transcripts as plain text with no timecodes, and the live Libsyn feed had 935 items on 2026-12-06. This runbook:

1. adds a `podcast_transcript_segments` table (start/end/text per segment), segment status columns, and a `search_podcast_segments(q, max_rows)` search function;
2. queues the 589 episodes not yet in the table (and retries 2 stuck ones);
3. transcribes them with Groq `whisper-large-v3-turbo` (`verbose_json`, timestamps);
4. adds timed segments to the 343 already-transcribed episodes **without** changing their `transcript_text` or Mindy's RAG chunks (`--segments-only`).

**Expected cost:** about 466 hours of audio × $0.04/hr ≈ **$19** on Groq.
**Success:** every row in `podcast_transcription_jobs` with `status='completed'` has `segment_status='done'`, and `search_podcast_segments('"mentor protege" joint venture')` returns rows with timestamps.

## What is already done (by Claude, 2026-12-06)

- Groq verified: HTTP 200, an 8-minute test episode returned 97 timed segments.
- Code written, syntax-checked, NOT yet applied:
  - `supabase/migrations/20261206_podcast_transcript_segments.sql` (additive, idempotent)
  - `scripts/transcribe-govcon-podcast.js` (verbose_json, `saveSegments`, `--segments-only`, segment claim)
  - `scripts/queue-podcast-transcriptions.js` (`--min-seconds`, `--include-tagged`, `--dry-run`, stores `episode_published_at`)
- Queue dry run (writes nothing): 934 candidates, **589 new**, 2 to refresh, rest already completed.
- `node_modules` is a real install made with Node 24 (`export PATH="/opt/homebrew/opt/node@24/bin:$PATH"`; the repo requires 24.x and the pre-push gate refuses a symlink). Use that PATH for every command. `.env.local` is copied in. Never print keys.

## Hard rules

- **Never** print or log `.env.local` values.
- **Never** drop, truncate or bulk-delete existing data. The only deletes allowed are the per-episode `podcast_transcript_segments` replacement inside `saveSegments`.
- **Never** change `transcript_text` or `mindy_rag_chunks` for the 343 existing completed rows. Use `--segments-only` for those.
- Do **not** add a `vercel.json` cron. Do **not** deploy. This is scripts + one migration.
- If any step's numbers differ from the expected ones by more than 5%, STOP and report.

---

## Step 0 · Fix the review findings FIRST

A Codex review already ran (read-only, 2026-12-06) and said **hold the rollout**: 5 blockers, 3 majors, 2 minors. Full report: `docs/runbooks/PODCAST-SEGMENTS-REVIEW-2026-12-06.md`. Fix every blocker and major in place:

1. **RAG overwrite:** keep `--include-tagged`. The live Libsyn feed had **114 of 935** items with a transcript tag on 2026-12-06. The replacement RPC fills a RAG document only when its text is blank and it has zero chunks. Existing feed notes, transcripts and chunks are protected. A chunk insert error rolls back the replacement and job completion.
2. **Atomic segment write:** replace segments + mark the job `done` in ONE transaction. Do it in a `SECURITY DEFINER` (or service-role) Postgres function, e.g. `replace_podcast_segments(job_id, expected_attempts, segments jsonb)`, that checks claim ownership, deletes, inserts, updates the job, and rolls back on any error. Add it to the migration.
3. **Parent-table RLS (resolved):** a read-only production catalog query on 2026-12-06 verified that `public.podcast_transcription_jobs` had RLS enabled and forced, one policy, no `PUBLIC` table privileges, and no effective `anon` or `authenticated` table or column privileges. `service_role` retained access. Eric directed us to leave the parent table's RLS, policies and grants as they are.
4. **Explicit grants:** revoke client privileges on the new table and sequence; grant `service_role` what the worker needs.
6. **Stranded claims:** both modes can reclaim `in_progress` rows after 30 minutes using `claim_started_at`, with a fallback to `updated_at` for older rows. The claim update rechecks eligibility and increments the mode's attempt counter. Completion and failure writes require that counter and the matching status. The retry cap still applies to ordinary pending and failed jobs. Expired claims are recoverable even if their worker stopped on its last attempt.
7. **Errors:** check every Supabase result; exit non-zero on unrecovered DB errors; do not count failed updates.
8. **Validation:** accept short non-empty transcripts that have segments; reject non-numeric, negative or reversed timestamps.
9. **Search limit:** `search_podcast_segments` matches individual segments and returns the matching segment's exact stored start and end times. Neighbor text is available as context. A phrase spanning a boundary requires a shorter query that fits within one segment.
10. **Queue projections:** use the same feed eligibility and write decisions for dry-run and live mode. Report new jobs, metadata refreshes and publication-date-only updates separately. Live counters reflect successful writes, with concurrent row changes reported separately.
11. **Pre-push gate:** the local `node scripts/audit-unranged-selects.mjs` run initially flagged the segment claim update's `select('*').maybeSingle()` receipt. The worker now reads a won claim by ID and attempt with `limit(1)`. Claim and queue writes request exact affected-row counts. The audit passes, and the baseline and hooks remain intact. The gate's two oracle failures (players, events) were pre-existing and non-blocking. Never use `--no-verify`.

**Note:** keep the worktree until the branch is verified on GitHub.

Local verification on Node 24 passed syntax checks on both scripts, `git diff --check`, the un-ranged select audit and the Supabase error audit. PGlite applied the checked-in jobs and RAG migrations and applied the segments migration twice. Tests covered role access, stale claims, timestamp validation, segment and RAG rollback, and search timestamps. Mocked CLI checks covered both claim modes, database error exits and dry-run projections against synthetic jobs and feed items.

**STOP:** show the fix list with file:line for each, and the production RLS/grants finding from item 3.

## Step 1 · Commit the code (before touching the database)

```bash
git branch --show-current   # must be feat/podcast-transcript-segments
git add supabase/migrations/20261206_podcast_transcript_segments.sql scripts/transcribe-govcon-podcast.js scripts/queue-podcast-transcriptions.js docs/runbooks/PODCAST-SEGMENTS-BACKFILL.md
git commit -m "podcast: timed transcript segments, search function, segments-only backfill mode, queue flags"
git push -u origin feat/podcast-transcript-segments
```

Do not commit `node_modules` or `.env.local`. The pre-push gate runs checks; if it fails, fix and re-push.

## Step 2 · Merge, then apply the migration through the runner

The runner (`scripts/migrate.ts`) only applies a migration that is byte-identical on `origin/main` and in the serving production build. So:
1. Open the PR to `main` with the fixes and the review findings resolved. **STOP: Eric approves and merges the PR** (Codex does not merge).
2. Wait for the production deploy of that merge to finish (the guard checks the serving build).
3. Then apply from an up-to-date checkout of `main`:

```bash
npm run migrate:status
npm run migrate            # dry run: must list ONLY 20261206_podcast_transcript_segments.sql as pending
```

**STOP:** show the dry-run output. If anything else is pending, do not continue.

```bash
npm run migrate -- --go --only 20261206_podcast_transcript_segments.sql
npm run migrate:status     # 20261206 now applied
```

Verify the columns and table exist (write a tiny node script using the service-role client, or run SQL in the runner's style):
- `podcast_transcription_jobs` has `segment_status, segment_attempts, segment_error, segment_count, segments_provider, segmented_at, claim_started_at, episode_published_at`
- `podcast_transcript_segments` exists and is empty
- `search_podcast_segments` exists

## Step 3 · One-episode live test (segments-only)

```bash
PROVIDER=groq node scripts/transcribe-govcon-podcast.js --segments-only --dry-run   # expect ~343
PROVIDER=groq node scripts/transcribe-govcon-podcast.js --segments-only --limit=1
```

Verify: that job now has `segment_status='done'` and `segment_count > 0`; `podcast_transcript_segments` has that many rows; its `transcript_text` is unchanged (compare `transcript_chars` before/after); calling `search_podcast_segments` with a phrase from it returns that episode with a `start_s`.

**STOP:** show the evidence.

## Step 4 · Queue the missing episodes (live)

```bash
node scripts/queue-podcast-transcriptions.js --min-seconds=0 --include-tagged --dry-run   # expect 589 new, 2 refresh
node scripts/queue-podcast-transcriptions.js --min-seconds=0 --include-tagged
```

Expect about 589 new jobs and 2 metadata refreshes. Compare publication-date-only updates with their separate dry-run count. Then retry the 2 oversized YouTube Live episodes with `--retry-failed` in Step 5.

**STOP:** show the counts.

## Step 5 · Transcribe the new episodes (4 workers)

```bash
for i in 1 2 3 4; do WORKER_ID=$i PROVIDER=groq node scripts/transcribe-govcon-podcast.js --retry-failed > /tmp/podcast-w$i.log 2>&1 & done; wait
grep -h -E "Completed|Failed|Total audio|Total spend" /tmp/podcast-w*.log
```

These write `transcript_text` and timed segments for the new episodes and fill any blank RAG document that has zero chunks. If Groq rate-limits heavily, drop to 2 workers. Re-run the same command to resume.

## Step 6 · Add segments to the 343 existing episodes (4 workers)

```bash
for i in 1 2 3 4; do WORKER_ID=$i PROVIDER=groq node scripts/transcribe-govcon-podcast.js --segments-only --retry-failed > /tmp/podcast-seg-w$i.log 2>&1 & done; wait
grep -h -E "Completed|Failed|Total audio|Total spend" /tmp/podcast-seg-w*.log
```

## Step 7 · Verify the whole set

Report:
- count of `podcast_transcription_jobs` by `status` and by `segment_status`
- total rows in `podcast_transcript_segments`
- any rows with `segment_status='failed'` or `status='failed'` and their errors
- total Groq spend from the logs
- `search_podcast_segments('"mentor protege" joint venture', 10)`: show episode titles + `start_s` (expect Schoonover Ep 221, Ep 88 and Koprince Ep 81 among the results)

## Step 8 · Record and hand back

1. Append a What / Why / Proof entry to `docs/MARKETING-FEATURE-LITERATURE.md` only if this becomes user-facing (it is not yet; skip unless it is).
2. Commit any later fixes on a new branch and open a follow-up PR with the verification numbers. Do **not** merge.
3. In GOS (`~/govcon-giants-os/.claude/worktrees/guest-clips`), add a log row to `02_production/guest-clips/LEDGER.md` with the final counts and spend, commit, push.

## Not in this runbook (next)

- **Daily pickup of new episodes:** needs an API route deployed first, a 200 on prod, then a `cron_jobs` row (never `vercel.json`). Separate task.
- **Guest-clip queue (GC-01 … GC-11):** once segments exist, each video's clip search becomes a `search_podcast_segments` query. Runbook to follow in GOS.
