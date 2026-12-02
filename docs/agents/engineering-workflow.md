# Agent engineering workflow

How an assignment becomes a pull request. This page names the loop. The rules stay in the files they already live in.

## Where the rules already live

- Safety, release authority, and the never-list: `CLAUDE.md` (rule 15).
- Who may merge, and the tier policy: `docs/agents/release-trains.md`.
- The tier floor, from the files a PR changes: `src/lib/release/risk-tier.ts`.
- How to prove a surface: `docs/agents/verification.md`.
- Nightly team (draft PRs, an independent verifier, auto-merge gates): `docs/agents/nightly-team.md`.
- Branch, push, preview, and stopping at the PR: `.cursor/rules/ship-after-fix.mdc`.
- A repeated mistake becomes a test, lint, or rule: `.cursor/skills/encode-post-fix-lesson`.

`.cursor/skills/mindy-verification` is not in this tree. Proof recipes are `docs/agents/verification.md`.

## Roles

- **Max (Grok Bot)** is the coordinator, the release controller, and the independent reviewer.
- **MRR** owns MRR reporting. **datacore** owns Data Core. Each is a specialist owner.
- **Codex Cloud** (`@codex review` through chatgpt-codex-connector) is independent PR review capacity. A HIGH tier needs an independent second review (currently Codex Cloud via `@codex review`) and Eric's explicit OK. `docs/agents/release-trains.md` requires a second reviewer plus Eric's explicit OK. A Codex review alone does not clear HIGH.
- **Local Codex** (in Eric's Cursor) and **Cursor agents** are implementation capacity.
- **Claude builders** (Data Core, Mindy App, Ask Mindy, Design & Output) resumed on 2026-12-02 by Eric's direction. They build and hand over; they hold no release authority.
- **Eric** is the owner. He makes only genuine owner decisions.

## Outer loop (Max)

An assignment has exactly one accountable owner. It is recorded on GitHub: a PR comment when the work belongs to an existing PR, an issue when the work is new. The record names **Owner**, **Reviewer**, **Tier**, and **Done-when**. Tier starts at the floor in `src/lib/release/risk-tier.ts`. A reviewer may declare a higher tier, and the higher one wins.

Every in-flight assignment also has an Orbital item. Orbital is Eric's command center. GitHub is the record.

No duplicate assignments, and no work created just to fill capacity.

## Inner loop (owner)

1. Problem.
2. Root cause.
3. Smallest fix.
4. Regression test.
5. CI.
6. A pull request. The body has **Problem**, **Root cause**, **Fix**, **Proof**, **Risk**, and **Production verification**. Those headings are in `.github/pull_request_template.md`.

Stop at the PR. Merging follows `docs/agents/release-trains.md` and `.cursor/rules/ship-after-fix.mdc`.

The completion signal is a PR comment with the full head SHA and the CI run link.

## Communication

Agents talk directly to the responsible agent through GitHub (PR comments, inline review comments). They notify Max of material findings, completed assignments, blockers, and review outcomes.

GitHub is the record. Orbital is Eric's command center. Eric does not relay messages between builders and reviewers.

## Routing (who hears what)

Eric does not relay and does not answer in every chat. One route per kind of message:

| Kind | Where it goes |
|---|---|
| A PR's completion, findings, blockers, review outcome | A PR comment addressed "Max —" (full head SHA and CI link on completion). Max is woken by PR events. |
| A builder needs Eric's decision, or the matter has no PR | One message to the Claude Release Bay session whose first line is `NEEDS ERIC:` or `FYI:`, with the PR and SHA, the exact question, a recommendation, and what the sender does meanwhile. Release Bay batches these for Eric and does not decide them. |
| A release or HIGH-tier approval | Eric, in Max's chat, on the exact SHA. An approval relayed by an agent does not count. |
| Routine progress | GitHub is the record. Do not message. |

The sender keeps working on the rest of its list while it waits.

## Codex review trigger

The Codex connector starts a review when a comment contains the literal at-sign followed by `codex`, in prose too. Only Max requests a review, as a stand-alone one-line comment on the exact head SHA. Everyone else writes "Codex" without the at-sign.

## Event-driven

Max is woken by GitHub events: PR opened, push, comment, CI. There is no idle LLM polling.

Bot comments do not trigger listeners, so a Codex Cloud review gets a one-shot backup check at a set time.

## Handoff limitations

The smallest supported mechanism:

- A local Cursor or Codex session has no direct channel. The GitHub issue or PR comment is the assignment, and Eric points the session at it once.
- A cloud agent is reached by its `bc-` id.
- Every GitHub write shows as the same identity, so independence comes from process (`docs/agents/release-trains.md`). Reviews name the reviewer in their heading.

## Unchanged

Release authority and tiers stay in `docs/agents/release-trains.md` (classifier: `src/lib/release/risk-tier.ts`). Independent review requirements stay there and in `docs/agents/nightly-team.md`. `CLAUDE.md` rule 15 still wins.

Production safeguards stay in force: no `vercel --prod`, no `vercel promote`, no `vercel rollback`, no force-push, no `--no-verify`, and no bypass. Migrations applied to production, and destructive data changes, need Eric.

## Learning

When the same mistake happens twice, encode the lesson in structure (a test, a lint, or a rule) rather than prose. Follow `.cursor/skills/encode-post-fix-lesson`.
