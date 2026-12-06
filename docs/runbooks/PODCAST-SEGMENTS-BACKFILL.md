# Runbook: timed transcripts for every GovCon Giants podcast episode

**Run this in Codex** from the worktree `~/Market Assasin/wt-podcast-segments` (branch `feat/podcast-transcript-segments`). Start Codex with the model your plan supports:

```bash
cd ~/Market\ Assasin/wt-podcast-segments
codex -m gpt-6.2-sol
```

Then tell Codex: **"Read docs/runbooks/PODCAST-SEGMENTS-BACKFILL.md and execute it step by step. Stop at every STOP line and show me the output before continuing."**

---

## Purpose

Production needs exact guest quotes WITH timestamps from the podcast archive (guest clips for every video, see GOS `02_production/guest-clips/LEDGER.md`). Supabase `podcast_transcription_jobs` holds 343 transcripts as plain text with no timecodes, and the Libsyn feed now has 934 episodes. This runbook:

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

1. **RAG overwrite:** new episodes must never wipe an existing `mindy_rag_documents`/`mindy_rag_chunks` row. Insert new chunks before deleting old ones (or skip the refold when the doc already has real content), and fail loudly if chunk insert fails. Consider dropping `--include-tagged` if it adds risk; report how many tagged episodes there are.
2. **Atomic segment write:** replace segments + mark the job `done` in ONE transaction. Do it in a `SECURITY DEFINER` (or service-role) Postgres function, e.g. `replace_podcast_segments(job_id, expected_attempts, segments jsonb)`, that checks claim ownership, deletes, inserts, updates the job, and rolls back on any error. Add it to the migration.
3. **Parent-table RLS:** check production's actual RLS and grants on `podcast_transcription_jobs` (read-only query first). Enable RLS and revoke `anon`/`authenticated` on it if they are open, in the same migration. **STOP and report** what production shows before changing it.
4. **Explicit grants:** revoke client privileges on the new table and sequence; grant `service_role` what the worker needs.
6. **Stranded claims:** reclaim `in_progress` rows older than a timeout (e.g. 30 min); recheck `status='completed'` in the segment claim update.
7. **Errors:** check every Supabase result; exit non-zero on unrecovered DB errors; do not count failed updates.
8. **Validation:** accept short non-empty transcripts that have segments; reject non-numeric, negative or reversed timestamps.
9. (minor) Search across segment boundaries: index a 2-segment window or document the limit.
10. (minor) Make the queue dry-run report match live behaviour.
11. **Pre-push gate blocker (found 2026-12-06):** `git push` is blocked by the repo gate: "new un-ranged select in a writing script — 1 NEW un-ranged list select(s) under scripts/". Find the new list `.select()` without `.range()`/`.limit()` in the two scripts and bound it. The gate's two oracle FAILs (players, events) are pre-existing and non-blocking; do not touch them. Never use `--no-verify`.

**Note:** the branch is NOT on GitHub yet (every push so far was blocked by the gate). The local commits are the only copy: do not reset or delete the worktree.

Run `node --check` on both scripts and re-test the migration locally if you can (Codex used PGlite before). Then re-review your own diff against the list above.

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
npm run migrate -- --go
npm run migrate:status     # 20261206 now applied
```

Verify the columns and table exist (write a tiny node script using the service-role client, or run SQL in the runner's style):
- `podcast_transcription_jobs` has `segment_status, segment_attempts, segment_error, segment_count, segments_provider, segmented_at, episode_published_at`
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

Expect about 589 inserted and 2 updated. Then retry the 2 oversized YouTube Live episodes with `--retry-failed` in Step 5.

**STOP:** show the counts.

## Step 5 · Transcribe the new episodes (4 workers)

```bash
for i in 1 2 3 4; do WORKER_ID=$i PROVIDER=groq node scripts/transcribe-govcon-podcast.js --retry-failed > /tmp/podcast-w$i.log 2>&1 & done; wait
grep -h -E "Completed|Failed|Total audio|Total spend" /tmp/podcast-w*.log
```

These write `transcript_text`, timed segments and refresh Mindy's RAG chunks for the NEW episodes (same path as May). If Groq rate-limits heavily, drop to 2 workers. Re-run the same command to resume; it is idempotent.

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
