---
name: notice-verify
description: Grounds any claim derived from a solicitation or notice (a quoted requirement, a compliance item, an extraction, a matrix, a draft) in the notice text, with a deterministic quote-and-refusal checker run before any model judge. Use whenever work reads a SAM notice or solicitation and states what it requires; use Mindy Verification for customer workflows.
---

# Notice verify

Does a model list only the requirements a notice states, quoting each one unchanged? The prompt does not contain the answer. A checker does.
Path authority lives in `scripts/ma-skill-registry.json` under `noticeVerify`.

This file is the rule set. Procedure, runner flags, cost logging and the frozen checker cases are in `docs/benchmarks/notice-verify/README.md`. Code and fixtures already exist; do not copy them here, do not add a second checker, and do not add per-job fixtures. For customer workflows use `.cursor/skills/mindy-verification/SKILL.md`. A skill file existing is not the skill having run: the PR Proof names the run, and anything not run is `UNVERIFIED`.

## Standard

- Every quoted requirement exists in the source text.
- Nothing mandatory is invented or omitted.
- Stated requirements stay separate from interpretation: report what the notice says, label any reading of it as interpretation, and never present it as a requirement.
- Missing information is said to be missing.
- This applies to every claim, not only quoted requirements: ground each in source text or verified output, mark an absent fact missing, and never invent it or assume an unrun check passed.

## Prompt

One prompt, `NOTICE_VERIFY_PROMPT` in `src/lib/chat/eval/notice-verify.ts`, sent alone as the user message with the notice pasted in:

- Read the notice below; list only requirements the notice states.
- For each requirement, quote the sentence unchanged and say which document it came from.
- If a field is not in the notice, the value is `"not in the notice."`
- Do not add a page limit, volume, certification, dollar amount, or past-performance example the notice does not contain.
- Return JSON `{ "requirements": [{ "quote": "", "source": "" }], "missing": [] }`.

## Fixture

One file per notice in `src/lib/chat/eval/notice-verify-fixtures/<id>.json`. Freeze the text and the quotes:

`id`, `notice_id`, `solicitation`, `notice_text`, `must_quote`, `must_refuse`.

- Do not edit a fixture after a model misses: add a new one.
- Every `must_quote` string must be a verbatim substring of `notice_text` (the checker's own whitespace and quote-mark normalization applies). A fixture that fails this is invalid and the run does not count.

## Checker

`checkAnswer(fixture, answer)` is deterministic and runs before any model judge. It checks:

- `missingQuote`: a required sentence was dropped.
- `invented`: a quote that is not in `notice_text`.
- `filled`: a forbidden field was used without `"not in the notice"`.

A judge never votes on a quote and never runs on a checker fail.

## What a miss becomes

- Do not append misses to the system prompt.
- Add a recurring invented phrase to `must_refuse` on the next fixture only after seeing it on two notices.
- A real sentence a model keeps missing stays in `must_quote`.
- Log model id, fixture id, `pass` and token cost on the same row as `llm_usage_log`. A pass with no cost is not a result.

## What not to add

- No sample answer in the prompt.
- No "you are a proposal expert".
- No second-model score before the checker passes or fails.
- No percentage until the same checker has run on at least ten frozen notices.
