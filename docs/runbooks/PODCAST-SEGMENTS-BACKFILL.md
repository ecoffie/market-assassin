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

## Step 0 · Review the diff yourself first

```bash
git status
git diff
```

Check: correctness, anything that could damage existing data or Mindy's RAG tables, the atomic claim logic with 4 parallel workers, migration idempotency (generated tsvector column, RLS, grants), and that `--dry-run` in the queue script writes nothing. Fix real bugs in place and run `node --check` on both scripts.

**STOP:** list your findings and fixes before going on.

## Step 1 · Commit the code (before touching the database)

```bash
git branch --show-current   # must be feat/podcast-transcript-segments
git add supabase/migrations/20261206_podcast_transcript_segments.sql scripts/transcribe-govcon-podcast.js scripts/queue-podcast-transcriptions.js docs/runbooks/PODCAST-SEGMENTS-BACKFILL.md
git commit -m "podcast: timed transcript segments, search function, segments-only backfill mode, queue flags"
git push -u origin feat/podcast-transcript-segments
```

Do not commit `node_modules` or `.env.local`. The pre-push gate runs checks; if it fails, fix and re-push.

## Step 2 · Apply the migration through the runner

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
2. Commit any fixes, push, open a PR to `main` with the verification numbers in the body. Do **not** merge.
3. In GOS (`~/govcon-giants-os/.claude/worktrees/guest-clips`), add a log row to `02_production/guest-clips/LEDGER.md` with the final counts and spend, commit, push.

## Not in this runbook (next)

- **Daily pickup of new episodes:** needs an API route deployed first, a 200 on prod, then a `cron_jobs` row (never `vercel.json`). Separate task.
- **Guest-clip queue (GC-01 … GC-11):** once segments exist, each video's clip search becomes a `search_podcast_segments` query. Runbook to follow in GOS.
