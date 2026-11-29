# Batch Ask: answer a list of people's questions in one pass (design, not built)

Status: DESIGN ONLY (2026-11-29). Owner: Agent 1 (engine + server), Agent 2 (the /app page). Review: Agent 4.
Build order: after the scheduled Ask Mindy regression. **Depends on #2708** (the regression's batch plumbing), which
is not merged yet. Nothing here sends anything to anyone. The four open questions below are Eric's to answer before any
build, and the storage migration needs its own approval.

## Why

Eric's manual-work survey: on 2026-11-28 he answered about 13 people's questions by opening 13 chats and typing
"use mindy" plus each question. Batch Ask turns that into one list in, one reviewable set of answers out.

## Who and where

- **Internal / coach tool.** Visible only to staff and coaches (the existing admin/coach role checks), behind a new
  flag `BATCH_ASK` with an exact-email allowlist (default off, no `*`).
- **Workspace:** answers run in the caller's own workspace, or in a coach's client workspace through
  `resolveActiveWorkspace` (the same scoping as Ask Mindy today). A client workspace that cannot be confirmed answers
  nothing (fail closed).
- **Surface:** a page in /app (Agent 2), e.g. Tools → Batch Ask.

## Input

- Paste a table (CSV/TSV from a sheet) or upload `.csv` / `.xlsx`, using the existing upload parsing (xlsx is already
  an allowed Ask Mindy upload type).
- Columns: `name`, `contact`, `question`, and optional `company` / `uei`.
- Rows are validated before anything runs: an empty question, a UEI that is not 12 characters, or an over-long row is
  flagged and skipped, never guessed at.
- **v1 limit: 25 rows per batch.**

## What reaches the model (privacy)

- **Only the question, plus the company/UEI when given** (as a context line: "Company: X (UEI Y)").
- **The person's name and contact never reach the model,** the tools, the trace or any log. They live only in the batch's
  rows, so the answer card can be labelled with whose question it was.
- **Names and emails inside the question text are scrubbed** before the turn runs. The row's own name and contact
  values, plus any email address, are replaced with a neutral placeholder ("the customer"). Known limit: a third party's
  name written in free text that matches no row value and is not an email (for example "my partner Jane at Acme") cannot
  be reliably detected. The page shows each question as it will be sent, and the caller can edit it before running.
- Rows hold third parties' contact details, so they are stored under the caller's workspace with RLS and table
  grants revoked from PUBLIC/anon/authenticated (service role only). Retention: deleted after 30 days, or on demand.
- Public repository: test fixtures use synthetic names and the `example.com` domain only.

## Engine (reuse, do not rebuild)

- Each row is one **normal Ask Mindy turn** through `/api/app/chat` as the caller: the same tools, the same trust
  rules (unknown is never zero, no data-freshness dates, sourced claims, claim guard where enabled), the same metering
  and research cap.
- **New display hint `answer_card`** (`src/lib/chat/display-hint.ts` is a closed enum today; it adds one value). It is
  a system note asking for a compact answer: two to four sentences, then two or three key facts each with its source,
  then one next step. It changes presentation only, never which tools run or what may be claimed.
- **Batch plumbing from the scheduled regression** (`src/lib/chat/eval/regression-run.ts`): a batch is a run, a row is
  a prompt, and a worker fire processes rows until its time budget, then resumes. That plumbing already handles a
  stored per-row result, a time budget and a failed row (stored as failed, never as answered).
  - **Recommendation: server-side worker** (a cron fire every few minutes picks up open batches), so the browser can
    close. Results stream into the page as rows finish.
  - Alternative: the page sends rows one at a time from the browser (no new backend for answering), but the tab must
    stay open for ~15 minutes for 13 rows.

## Output

- **One answer card per person:** their name (from the row), the question, the short answer, the 2–3 key facts with
  source links, and one next step. A row that failed says so, with a "Run again" button. Never a blank card that
  reads as an answer.
- **Review sheet:** one downloadable `.xlsx` / `.csv` with person, question, answer, facts, sources, next step,
  status and credits used.
- **Per-person actions in v1: "Copy answer" and "Download" only.**

## It never sends anything

CLAUDE.md rule 8: no customer contact without Eric's explicit instruction. v1 has no email, no SMS, no CRM write and no
"send to all". Drafting emails (for example into the caller's connected Gmail as drafts through the existing
`create_email_draft`, which never sends) is a later step that needs its own approval.

## Credits and cost

- Each row is metered as a normal turn. Before a batch starts, the page shows the row count, the expected cost and the
  caller's remaining research cap. If the cap would run out mid-batch, it says how many rows will get the standard
  engine instead.
- No new pricing, and no change to plans or credits.

## Storage (needs a migration, approval required)

- `batch_ask_jobs` (job_id, workspace, created_by, status running/completed/failed, row_count, created_at,
  finished_at).
- `batch_ask_rows` (job_id, row_no, name, contact, question, company, uei, status, answer, facts jsonb, next_step,
  error, credits, created_at).
- RLS on, grants revoked from PUBLIC/anon/authenticated, service role only, idempotent, and a 30-day retention job.

## Acceptance

1. 13 synthetic rows (the size of Eric's 2026-11-28 batch) produce 13 cards. Every fact on every card traces to its
   turn's tool evidence (the benchmark's deterministic grader). No data-freshness dates.
2. No row name or contact value, and no email address, appears in any model request, trace or log, including when it
   was written inside the question text (a test intercepts the chat calls). The free-text limit above is stated on
   the page.
3. A failed row is shown as failed with "Run again", and the sheet marks it failed.
4. A client-workspace batch run by a coach reads only that client's vault.
5. Nothing is sent: no email, SMS or CRM call anywhere in the code path (a source test).

## Open questions (Agent 4 / Eric)

1. Server worker (recommended) or browser-driven for v1?
2. Who besides Eric: all coaches, or an allowlist?
3. Row limit (25 proposed) and retention (30 days proposed).
4. Should the cards also go into the person's own Mindy account if they have one? Recommended: no for v1.
