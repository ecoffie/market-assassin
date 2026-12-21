# Notice verify

Does a model list only the requirements a notice states, quoting each one unchanged? The prompt does not contain the
answer. A checker does. A failure that happens twice becomes a fixture, not a longer prompt.

Code: `src/lib/chat/eval/notice-verify.ts` (next to the Ask Mindy eval judge, `benchmark-judge.ts`).
Runner: `scripts/eval/notice-verify.mts`. Fixtures: `docs/benchmarks/notice-verify/fixtures/`, one file per notice.

## 1. Prompt

`NOTICE_VERIFY_PROMPT`, sent as the only (user) message, with the notice pasted in at `{{notice_text}}`. Do not add
headings, page limits, a sample matrix, a sample answer or "you are a proposal expert". The model may choose how to
split a sentence. It may not invent one.

## 2. Fixture

One file per notice. Freeze the text. Freeze the quotes. Do not edit a fixture after a model misses: add a new one.
`must_quote` strings are copied from the notice; if one is not in `notice_text`, the fixture is wrong and the runner
refuses to run it (`fixtureProblems`). `must_refuse` phrases are lower case (the checker lower-cases the answer).

`winhall-brook-2026-12` (solicitation W912WJ27QA010, notice `cfaa7f223ed9404b9c474ad7106fe2be`): both `must_quote`
sentences checked word for word against the notice description in Mindy on 2026-12-21.

## 3. Checker

`checkAnswer` runs before any model judge. A judge does not get a vote on a quote.

- `missingQuote`: the answer dropped a required sentence, or the fixture quote is not in the notice. A sentence the
  model split counts as quoted when its pieces (two or more quotes, each part of the sentence) cover every word of it.
- `invented`: a quote is not in the notice text.
- `filled`: a forbidden field appears and "not in the notice" is not its own value. Accepted forms:
  `page limit: not in the notice`, `page limit is not in the notice`, `not in the notice: page limit`, and an object
  `{"field": "page limit", "value": "not in the notice."}`. "Not in the notice" for one field never excuses another,
  in the same string, the same object or the same answer.

Eric chose these two rules on 2026-12-21 ("Close both holes"); his first version excused every field when the phrase
appeared anywhere, and failed a split sentence.

A reply that is not the JSON shape, or a failed call, is an error (ungraded), never a fail and never a pass.

## 4. What a miss becomes

Do not append the miss to the prompt.

1. If `invented` is a phrase the model keeps adding, add it to `must_refuse` on the NEXT fixture, only after it has
   been seen on two notices.
2. If `missingQuote` is a real sentence, it is already in `must_quote`. The prompt stays the same. The model fails
   until it quotes the sentence.
3. Each run builds one `llm_usage_log` row: `tool = eval_notice_verify`, `model`, tokens, `cost_usd`, and
   `job = notice_verify:<fixture_id>:<pass|fail|error>`. A pass with no cost is not a result: the summary does not
   count it. By default the row is appended to `<out>/llm_usage_log.jsonl`, not the database: the Supabase in
   `.env.local` is production, and a production write needs Eric's explicit approval. `--log-db` also inserts it into
   `llm_usage_log`; use it only with that approval or with env pointed at a test database.

## 5. What not to add

- No sample answer in the prompt.
- No "you are a proposal expert."
- No score from a second model until the checker has passed or failed.
- No percentage until the same checker has run on at least ten frozen notices (`MIN_NOTICES_FOR_RATE`). Below that
  the runner prints counts only.

## Running

Offline, on saved replies (no model call, no usage row):

    npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --answers <dir with <fixture_id>.json replies>

Live (paid; one call per fixture per model; usage rows go to `<out>/llm_usage_log.jsonl`):

    npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --models <model-specs.json> --out <dir>

`--models` is a JSON array of `ModelSpec` (`src/lib/evals/extraction/model-client.ts`). `--dry-run` prints the
prompt for each fixture and stops.
