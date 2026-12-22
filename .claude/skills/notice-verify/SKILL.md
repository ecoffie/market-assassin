---
name: notice-verify
description: Use whenever work reads a solicitation or SAM notice, or makes a claim from one, such as an Ask Mindy answer, requirement extraction, a compliance matrix, a proposal draft or a model bake-off. A quoted requirement must exist in the notice, nothing mandatory may be invented or dropped, and anything missing is said to be missing. It uses one prompt, frozen fixtures and one deterministic checker that runs before any model judge.
---

# Notice Verify

The standard of proof for anything derived from a federal notice. A fluent answer is not proof. If a claimed quote is not in the source, the check fails. This skill sets the standard, not the research process, the report structure or the implementation.

This file is the only copy of the skill (`.claude/skills/notice-verify/SKILL.md`; `.cursor/skills/notice-verify` is a symlink to it). The prompt, parser, fixture validator and checker are code, in one place. Use them; never paste a checker into a prompt or a second file. Path authority: `scripts/ma-skill-registry.json` under `noticeVerify`.

| What | Where |
|---|---|
| Prompt (no answer, no product name, no sample) | `NOTICE_VERIFY_PROMPT` / `renderNoticePrompt` in `src/lib/chat/eval/notice-verify.ts` |
| Reply parser (a non-JSON reply is an error, never an empty answer) | `parseAnswer` |
| Fixture validator (a `must_quote` not in the notice means the fixture is wrong and the run does not count) | `fixtureProblems` / `validateFixture` |
| Checker (runs before any model judge) | `checkAnswer` |
| Frozen fixtures, one file per notice | `src/lib/chat/eval/notice-verify-fixtures/` |
| Runner, procedure, frozen checker cases, cost rules | `scripts/eval/notice-verify.mts`, `docs/benchmarks/notice-verify/README.md` |

## Rules

- **The same prompt, fixture and checker for every job.** Ask Mindy (`ask`), extraction (`extract`), compliance matrix (`matrix`), draft (`draft`) and bake-off (`bakeoff`). The caller passes the job name; the prompt and the checker never see it. There is no separate checker per job.
- **The checker decides quotes.** A model judge gets no vote on whether a quote is real. It may score only what the checker has already passed.
- **What fails:**
  - `missingQuote`: a required sentence is not quoted. Split quotes count when, joined in notice order, they cover the sentence.
  - `invented`: a quote that is not in the notice. Whitespace and curly quotes are normalized; words are not.
  - `filled`: a forbidden field (a page limit, bonding amount or wage rate the notice does not state) is given a value.
- **Keep what the notice states apart from interpretation.** A requirement is the notice's own words with its source. An inference, an assumption or a recommendation is labelled as such and never presented as a requirement. The checker enforces the quotes; the answer's prose must keep the same line.
- **A draft may cite only quotes that passed.** One that cites an invented quote does not ship.
- **Freeze fixtures.** Never edit a fixture after a model misses; add a new one. Store the notice text as SAM gives it.
- **A miss becomes a fixture, never a longer prompt.** Add an invented phrase to `must_refuse` only after it shows up on two notices. A real sentence a model drops is already in `must_quote`; the prompt stays the same.
- **A pass with no cost is not a result.** `recordRun` throws when the cost is unknown. Unknown cost and token counts stay null, never 0.
- **No percentage until the same checker has run on at least ten frozen notices** (`MIN_NOTICES_FOR_RATE`). Below that, report counts.
- **Report what could not be checked.** A missing fixture, an unreadable reply or an unavailable notice is reported as such, never as a pass.
