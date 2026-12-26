---
name: notice-verify
description: Checks that every claim traces to its source before it is stated, with nothing invented and anything missing said to be missing. Use for any work that states facts, numbers, quotes, requirements or results, including reports, answers, research, drafts, extractions, data checks and "is it fixed?" reports. Solicitations and notices are one use, with their own automated checker.
---

# Notice verify

Does every claim come from its source? Use this for any work that states facts. A solicitation notice is one kind of source. A database row, log, test run, web page, file, email or tool result is another.

The prompt does not contain the answer. A check does. A failure that happens twice becomes a test, not a longer prompt.

## The standard

- Every fact, number, quote and result exists in a source you opened in this work.
- Nothing is invented. Nothing the reader needs is left out.
- What the source states must stay separate from interpretation. Label any reading of it as interpretation.
- Missing information is said to be missing. Unknown is never zero, and "not checked" is never "passed".

## How to check a piece of work

1. **List the claims.** Take each fact, number, quote and result in the draft.
2. **Name the source of each.** Give the file, row, page, command output or document it came from. Memory and another agent's summary are not sources. If you rely on someone else's report, say so.
3. **Compare.** A quote must match word for word. A number must match exactly, with its date and scope. A result must come from a run you can show.
4. **Mark each claim:**
   - **verified**: the source says it, and you looked.
   - **interpretation**: your reading of a source, labelled.
   - **missing**: you looked, and it is not there.
   - **unverified**: you could not look. Say why.
5. **Fix or remove** anything that fails. Do not soften the wording to keep it.

Use a fixed check, such as a script, query, test or exact text match, wherever one can decide. It runs first. A model's opinion never overrules it.

## Prompt rules

When asking a model for claims from a source:

- Give it the source text. Ask only for what the source states.
- Ask for the unchanged quote, or the exact value, and where it came from.
- Tell it what to write when something is not there.
- Do not add a sample answer, expected headings, or "you are an expert".

## What a miss becomes

- A failure that happens twice becomes a frozen test case. Do not add it to the prompt.
- Do not edit a test case after a model misses it. Add a new one.
- Record the model, the case, pass or fail, and the cost. A pass with no recorded cost is not a result.
- Report no percentage until the same check has run on at least ten frozen cases.

## Notices and solicitations

This is the one use with an automated checker today. **The checker compares quotes with notice text. It does not check other kinds of claims.** For everything else, use the steps above and a check that fits the source.

In the `market-assassin` repository:

- Prompt: `NOTICE_VERIFY_PROMPT` in `src/lib/chat/eval/notice-verify.ts`, sent alone with the notice pasted in.
- Checker: `checkAnswer(fixture, answer)` in the same file. It fails on a dropped required sentence, a quote that is not in the notice, or a forbidden field filled in without "not in the notice".
- Test cases: one frozen file per notice in `src/lib/chat/eval/notice-verify-fixtures/`.
- Procedure: `docs/benchmarks/notice-verify/README.md`. Path authority: `scripts/ma-skill-registry.json`, `noticeVerify`.

For a notice:

- List only requirements the notice states. Quote each sentence unchanged and name the document it came from.
- If a field is absent, write "not in the notice."
- Do not add a page limit, volume, certification, dollar amount or past-performance example the notice does not contain.

Do not build a second checker or copy the code into this skill.

## Reporting

Say what was checked, against which source, and what was not checked. Reading this skill is not the same as running the check. Anything not run is `UNVERIFIED`.

To prove a customer workflow or a release works, also use `.cursor/skills/mindy-verification/SKILL.md`.
