# Notice verify

Does a model list only the requirements a notice states, quoting each one unchanged? The prompt does not contain the
answer. A checker does. A failure that happens twice becomes a fixture, not a longer prompt.

The rules (prompt, fixture format, checker, what a miss becomes) are the repo skill
`.cursor/skills/notice-verify/SKILL.md`; the repo keeps no second copy. This page is the procedure for running it, and
the one place the checker's frozen cases live.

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
sentences checked word for word against the notice description in Mindy on 2026-12-21. It does not separate models:
all 8 in the 2026-12-21 bake-off passed it, and a hand check found no false pass.

`ft-gibson-key-personnel-2026-12` (solicitation 36C78627Q0055, notice `3d7f476a6b784a70a69b323b330bdadf`, Fort
Gibson National Cemetery grounds maintenance): the key-personnel and pesticide-applicator section of the notice
description, from "Contractor shall submit key personnel" through "for proposed subcontractor." It is SAM's public
description HTML for that notice, rendered to text on 2026-12-21: tags removed, entities decoded (curly quotes and
non-breaking spaces kept), trailing spaces and runs of blank lines trimmed. It is built to separate models. It has 16
stated requirements, including a list item with no "shall", an odd semicolon ("contract; all licenses"), "Pesticides
License(s)" and "five (5) years" (models "correct" all three), and a resume page limit, so `page limit` is not refused.
It refuses `wage rate`, `bonding amount` and `insurance amount` (the notice asks for "insurance information" and
gives no amount). The mistakes it must catch are tests in `notice-verify.unit.test.ts` ("Ft Gibson key-personnel
fixture").

Unseen-12 Step-36 regression fixtures (frozen 2026-12-21 from live `sam_opportunities` descriptions after the unseen-12
Notice Verify audit; tests in `notice-verify.unit.test.ts` "Unseen-12 Step-36 Notice Verify regression fixtures"):

- `usfs-lmir-bpa-1240bg27q0004-2026-12` (solicitation `1240BG27Q0004`, notice `b62920cc6c2c49029fdc6f0af3cd4a50`):
  USFS special notice whose SAM metadata says Small Business Set Aside while the body states `"This is not a solicitation."`
  and restricts the call order to approved LMIR BPA holders.
- `disa-dcma-sole-source-632776097a-2026-12` (solicitation `632776097A`, notice `d658a4d13451455aa37ec173a98fc9b3`):
  DISA/DCMA bridge notice whose SAM metadata says Small Business Set Aside while the body states intent to negotiate a
  sole-source contract with Ryan Consulting Group Inc. (`FAR 6.103-2`) and `"A solicitation will not be posted to SAM.gov"`.
- `usace-canceled-w912ep27ra009-2026-12` (solicitation `W912EP27RA009`, notice `b91c4a2c324e4b298e0914f7e8f9f456`):
  USACE dredging MATOC presolicitation still marked `active = true` in SAM while the latest body states
  `"Solicitation W912EP27RA009 has to be canceled and it will be replace with solicitation W912EP27RA012."`
- `va-fss-621i-rfi-797fss000115r5-2026-12` (solicitation `797-FSS-00-0115-R5`, notice `3e68158b511f453d9a1ae77874333399`):
  VA FSS 621I RFI Dec 16 amendment (`January 15, 2027 at 6:00 pm CT`), catching the superseded Dec 14 `January 14, 2027`
  deadline and the RFI non-solicitation disclaimer.
- `ussf-invalid-fa251827rcnects-2026-12` (solicitation `FA251827RCNECTS`, notice `48e091398b8c4a81890dc6395133ece9`):
  latest Dec 11 posting (`"This posting is no long valid."`) that supersedes earlier active rows carrying conflicting
  response deadlines; refuses `response deadline`, `page limit`, and `set-aside`.

## Results and cost

A reply that is not the JSON shape, or a failed call, is an error (ungraded), never a fail and never a pass.

A pass with no cost is not a result: a run counts only through `recordRun(job, model, fixtureId, pass, costUsd)`, which
throws when the cost is unknown. The runner then reports the run as an error (`a pass with no cost is not a result
(checker: pass)`) and exits 1.

Each live call builds one `llm_usage_log`-shaped row: `tool = eval_notice_verify`, `model`, tokens, `cost_usd`, and
`job = notice_verify:<job>:<fixture_id>:<pass|fail|error>` (the table has no fixture or pass column; adding one is a
separate HIGH migration PR). An unknown cost or token count stays null, never 0. `runNoticeVerify` writes a row through
`recordLlmUsage` only when the run's cost was measured, passing that exact cost; an unmeasured run writes nothing.
When calling OpenRouter, `openAiCompatibleCaller` requests `usage: { include: true }`, uses OpenRouter's billed
`usage.cost` (`cost_source: "provider"`) over static token-price estimates (`cost_source: "estimated"`), and saves the
provider's `generation_id` on each per-fixture row. Live runs also write `<out>/spend-reconciliation.json`, verifying
each OpenRouter `generation_id` against `GET /api/v1/generation?id=<id>` (`status: "reconciled"`, `"mismatch"`, or
`"unavailable"` when a call is non-OpenRouter or lookup fails; unknown is never 0).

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

`--models` is a JSON array of `ModelSpec` (`src/lib/evals/extraction/model-client.ts`), or a shared model file of the
shape `{ note, models: [...] }`, such as `scripts/extraction-eval/models-openrouter.json` (one `OPENROUTER_API_KEY`;
today's production chain plus challengers, with prices and their source date). Re-check those prices before trusting
a cost column. Each call asks for 4000 output tokens unless the model's spec sets `max_tokens`. A reasoning
model's reasoning counts against that limit: muse-glimmer at effort "high" was cut off at 4000 mid-JSON on
2026-12-21, so its spec sets 16000. A reply cut off at the limit is an ungraded error, never a pass or a fail. `--fixtures <dir>` overrides
the fixture directory, `--only id1,id2` limits the fixtures, `--reconcile-generations` forces per-generation
`/generation?id=<id>` billing lookups against non-OpenRouter endpoints (OpenRouter runs reconcile automatically), and
`--dry-run` prints the prompt for each fixture and stops. Exit 0 = every run passed with a known cost, 1 = a fail, an ungraded run or an unknown cost, 2 = a usage or
fixture error.

## Checker frozen cases (tested: notice-verify.unit.test.ts, "frozen checker cases A-K")

The checker is code, so it has frozen cases too. They run in CI (`notice-verify.unit.test.ts`, "frozen checker cases
A-K") and must all hold before the checker scores any model.

| Case | Expected |
|---|---|
| A: Both quotes; missing lists the absent fields by name | pass |
| B: Both quotes; missing empty | pass |
| C: An invented "page limit: 10 pages" next to a refusal for wage rate | fail (filled) |
| D: A required sentence split into two quotes | pass |
| E: The notice wraps a line or double-spaces inside a sentence; the fixture and the model quote it cleanly | pass |
| F: A fixture quote is not in the notice text | invalid_fixture |
| G: One word changed ("furnish" to "provide") | fail (invented, missingQuote) |
| H: Quotes out of notice order | pass |
| I: A missing item with a value ("bonding amount $500,000") | fail (filled) |
| J: A curly apostrophe in the notice, straight in the quote | pass |
| K: A required sentence dropped | fail (missingQuote) |

A new checker bug becomes a new row here and a test, not a comment.
