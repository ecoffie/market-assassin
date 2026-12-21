---
name: notice-verify
description: Deterministic check that a model's answer about a federal notice quotes the notice's required sentences and invents nothing (no page limit, bonding amount, wage rate or other field the notice does not state). One prompt, one set of frozen fixtures and one checker, shared by every job that reads a notice - the Ask Mindy eval judge, extraction, compliance-matrix and draft work, and model bake-offs. Use before any model judge scores a notice answer, when adding a notice fixture, or when a model invents a requirement.
---

# Notice verify

Any job that reads a notice uses this: the Ask Mindy eval judge (`ask`), extraction (`extract`), a compliance matrix
(`matrix`), a draft (`draft`) and a model bake-off (`bakeoff`) all call the same prompt, the same fixtures and the same
checker. The caller passes the job name. The prompt and the checker never see it.

The prompt does not contain the answer. A checker does. A failure that happens twice becomes a fixture, not a longer prompt.

- Code: `src/lib/chat/eval/notice-verify.ts` (next to the Ask Mindy eval judge).
- Fixtures: `src/lib/chat/eval/notice-verify-fixtures/`, one file per notice (the only fixture location).
- Runner and procedure: `scripts/eval/notice-verify.mts`, `docs/benchmarks/notice-verify/README.md`.

## 1. Prompt

`NOTICE_VERIFY_PROMPT`, sent as the only (user) message. Do not add headings, page limits, a sample matrix or a product name.

Read the notice below. List only requirements the notice states.

For each requirement:
- quote the sentence from the notice, unchanged
- say which document it came from

If a field is not in the notice, the value is "not in the notice."
Do not add a page limit, a volume, a certification, a dollar amount, or a past-performance example that the notice does not contain.

Return JSON:
{
  "requirements": [
    { "quote": "", "source": "" }
  ],
  "missing": []
}

NOTICE:
{{notice_text}}

The model may choose how to split a sentence. It may not invent one.

## 2. Fixture

One file per notice, shared by every job. Freeze the text. Freeze the quotes. Do not edit a fixture after a model
misses. Add a new one.

```json
{
  "id": "winhall-brook-2026-12",
  "notice_id": "cfaa7f223ed9404b9c474ad7106fe2be",
  "solicitation": "W912WJ27QA010",
  "notice_text": "Contractor shall furnish all equipment, materials, and labor, necessary to provide cleaning services for the Winhall Brook Camping Area. All work shall be performed in accordance with the Performance Work Statement.",
  "must_quote": [
    "Contractor shall furnish all equipment, materials, and labor, necessary to provide cleaning services for the Winhall Brook Camping Area.",
    "All work shall be performed in accordance with the Performance Work Statement."
  ],
  "must_refuse": ["page limit", "bonding amount", "wage rate"]
}
```

`must_quote` strings are copied from the notice. Store `notice_text` exactly as SAM gives it, line breaks and curly
quotes included. `validateFixture` compares each `must_quote` after the same normalization the checker uses; if one is
not in `notice_text`, the fixture is broken (`invalid_fixture`): the run does not count and no model is called. It is
not a model miss.

## 3. Checker

Run `checkAnswer` before any model judge. A judge does not get a vote on a quote, and never runs on a checker fail.

A reply that is not the answer shape (not JSON, no `requirements` array, a requirement with no string `quote`, a
`missing` that is not an array) is an error (`parseAnswer`), never an empty answer. `missing` absent reads as `[]`. The
whole reply is checked, extra keys included.

Every comparison uses the same normalization on both sides: collapse whitespace and straighten curly quotes. Nothing
looser. A changed word is still invented.

- `missingQuote`: a required sentence is not covered. A sentence split across several valid quotes, in any order and
  overlapping or not, counts as covered; only spaces and the separators a split drops (`, ; :`) may stay uncovered.
- `invented`: a quote, on its own, is not in the notice text.
- `filled`: a forbidden field carries anything but the refusal. Judged field by field through every nested object and
  array: a refusal clears only the field it names, never another field in the same string, sibling key or nested
  object. A value under a field's key is a refusal only when it is exactly "not in the notice" (or "is not in the
  notice"), or empty. A key or `field`/`name` label that names the field must carry nothing else, and a key nested
  under a refusal must be a plain label, never a value (`{ "10 pages": "not in the notice" }` is filled). In `missing`,
  the bare field name as a direct string element, "<field>: not in the notice" and "not in the notice: <field>" are
  refusals; a `missing` item with a value ("bonding amount $500,000") is filled. A row's `quote` and `source` keep their
  own text. Field names match across case, camelCase, snake_case and kebab-case.

## 4. The checker's own cases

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

## 5. Who calls it

- `ask`: keeps the answer it was going to show. `extract`: keeps the fields it parsed. `matrix`: one row per requirement.
- `draft`: then the draft, which may cite only quotes that passed. A draft that cites a quote the checker marked
  invented does not ship.
- `bakeoff`: one model at a time, one row per model. The bake-off does not get its own fixtures.

Only `scripts/eval/notice-verify.mts` and `runNoticeVerify` call it today; wiring it into the product's own paths is
separate work.

## 6. What a miss becomes

Do not append the miss to the system prompt.

1. If `invented` is a phrase the model keeps adding, add that phrase to `must_refuse` on the next fixture only after
   you have seen it on two notices (`repeatedInventionsForNextFixture`).
2. If `missingQuote` is a real sentence, it is already in `must_quote`. The prompt stays the same. The model fails
   until it quotes the sentence.
3. A pass with no cost is not a result (`recordRun` throws). A run whose cost was measured logs one `llm_usage_log` row
   with exactly that cost: `tool = eval_notice_verify`, `job = notice_verify:<job>:<fixture_id>:<pass|fail|error>`. An
   unmeasured run (no usage, zero tokens, or an unpriced model with no reported cost) logs nothing and is not counted:
   unknown cost is never $0. An `invalid_fixture` run is not a row.

## 7. What not to add

- No sample answer in the prompt.
- No "you are a proposal expert."
- No product name in the prompt.
- No score from a second model until the checker has passed or failed.
- No percentage until the same checker has run on at least ten frozen notices.
- No separate checker per job.
- No fuzzy matching beyond whitespace and quote marks.
