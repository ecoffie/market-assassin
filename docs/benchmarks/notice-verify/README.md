# Notice verify

Does a model list only the requirements a notice states, quoting each one unchanged? The prompt does not contain the
answer. A checker does. A failure that happens twice becomes a fixture, not a longer prompt.

The rules (prompt, fixture format, checker, frozen checker cases, who calls it) are the skill:
`.claude/skills/notice-verify/SKILL.md` (planned) in its own PR, stacked on #3553. This page is the procedure for running it.

- Code: `src/lib/chat/eval/notice-verify.ts` (next to the Ask Mindy eval judge). One prompt, one parser
  (`parseAnswer`), one fixture validator (`validateFixture` / `fixtureProblems`), one checker (`checkAnswer`).
- Fixtures: `src/lib/chat/eval/notice-verify-fixtures/`, one file per notice, named `<id>.json`. This is the only
  fixture location.
- Runner: `scripts/eval/notice-verify.mts`.

One shared skill for every job that reads a notice: Ask Mindy (`ask`), extraction (`extract`), a compliance matrix
(`matrix`), a draft (`draft`) and a model bake-off (`bakeoff`). The caller passes the job name. The prompt and the
checker never see it, and the prompt names no product. There is no separate checker per job, and the bake-off gets no
fixtures of its own.

## Fixtures

Freeze the text. Freeze the quotes. Do not edit a fixture after a model misses: add a new one. Store `notice_text` as
SAM gives it (line breaks, double spaces and curly quotes included). A `must_quote` that is not in `notice_text` after
the checker's own normalization (whitespace collapsed, curly quotes straightened) means the fixture is wrong: the runner
refuses to run it before any model is called (`fixtureProblems`), and `runNoticeVerify` returns `invalid_fixture`.

`winhall-brook-2026-12` (solicitation W912WJ27QA010, notice `cfaa7f223ed9404b9c474ad7106fe2be`): both `must_quote`
sentences checked word for word against the notice description in Mindy on 2026-12-21.

## Results and cost

A reply that is not the JSON shape, or a failed call, is an error (ungraded), never a fail and never a pass.

A pass with no cost is not a result: a run counts only through `recordRun(job, model, fixtureId, pass, costUsd)`, which
throws when the cost is unknown. The runner then reports the run as an error (`a pass with no cost is not a result
(checker: pass)`) and exits 1.

Each live call builds one `llm_usage_log`-shaped row: `tool = eval_notice_verify`, `model`, tokens, `cost_usd`, and
`job = notice_verify:<job>:<fixture_id>:<pass|fail|error>` (the table has no fixture or pass column; adding one is a
separate HIGH migration PR). An unknown cost or token count stays null, never 0. `runNoticeVerify` writes a row through
`recordLlmUsage` only when the run's cost was measured, passing that exact cost; an unmeasured run writes nothing.

No percentage until the same checker has run on at least ten distinct frozen notices (`MIN_NOTICES_FOR_RATE`). Below
that the runner prints counts only.

## Running

`--job <ask|extract|matrix|draft|bakeoff>` is required.

Offline, on saved replies (no model call, no usage row; a saved reply has no cost, so it is checked but is never a
result):

    npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --job bakeoff --answers <dir with <fixture_id>.json replies>

Live (paid; one call per fixture per model; the prompt is sent as the only, user, message):

    npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --job bakeoff --models <model-specs.json> --out <dir>

Usage rows go to `<out>/llm_usage_log.jsonl` by default, not the database: the Supabase in `.env.local` is production,
and a production write needs Eric's explicit approval. `--log-db` also inserts each row into `llm_usage_log`; use it
only with that approval or with env pointed at a test database.

`--models` is a JSON array of `ModelSpec` (`src/lib/evals/extraction/model-client.ts`). `--fixtures <dir>` overrides
the fixture directory, `--only id1,id2` limits the fixtures, and `--dry-run` prints the prompt for each fixture and
stops. Exit 0 = every run passed with a known cost, 1 = a fail, an ungraded run or an unknown cost, 2 = a usage or
fixture error.
