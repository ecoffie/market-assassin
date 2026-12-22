# Agent engineering workflow

How an assignment becomes a pull request. This page names the loop. The rules stay in the files they already live in.

## Where the rules already live

- Safety, release authority, and the never-list: `CLAUDE.md` (rule 15).
- Who may merge, and the tier policy: `docs/agents/release-trains.md`.
- The tier floor, from the files a PR changes: `src/lib/release/risk-tier.ts`.
- How to prove a surface: `docs/agents/verification.md`.
- Prompt, model, tool or routing changes need an eval before/after: `docs/agents/evals-first.md` (`npm run eval`).
- Nightly team (draft PRs, an independent verifier, auto-merge gates): `docs/agents/nightly-team.md`.
- Branch, push, preview, and stopping at the PR: `.cursor/rules/ship-after-fix.mdc`.
- A repeated mistake becomes a test, lint, or rule: `.cursor/skills/encode-post-fix-lesson`.

Standing principles (outcomes not methods, proof, failures become safeguards, diagnose before prescribing, customer intent, independent workstreams, what to report): `docs/agents/principles.md`. `AGENTS.md` and `CLAUDE.md` both route every agent there, so this page points to it and does not restate it.

Two canonical standards of proof, and no third framework:

- **Mindy Verification** (`.cursor/skills/mindy-verification/SKILL.md`) proves customer behavior and engineering changes. `/verify-mindy` is only the Claude Code command that opens it.
- **Notice Verify** traces every stated claim to its source. It is the repo skill `.cursor/skills/notice-verify/SKILL.md`. For solicitations and notices, its deterministic checker and frozen fixtures are in `docs/benchmarks/notice-verify/README.md`.

Both are model-invocable: invoke each autonomously when it applies, without waiting to be told. Claude Code finds them through `.claude/skills/` links to the same files.

Proof recipes and the shared rules for both are in `docs/agents/verification.md`.

## Roles

- **Max (Grok Bot)** is the coordinator, the release controller, and the independent reviewer.
- **MRR** owns MRR reporting. **datacore** owns Data Core. Each is a specialist owner.
- **Codex Cloud** (`@codex review` through chatgpt-codex-connector) is independent PR review capacity. A HIGH tier needs exact-head PASS verdicts from two different model families (Reviewer A, Reviewer B, and Codex counts as the GPT family) and Eric's explicit "merge N". `docs/agents/release-trains.md` ("The `merge-gate` check") has the rules. A Codex review alone does not clear HIGH.
- **Local Codex** (in Eric's Cursor) and **Cursor agents** are implementation capacity.
- **Claude engineering sessions** are paused by Eric's direction (Dec 2026) until he authorizes their return.
- **Eric** is the owner. He makes only genuine owner decisions.

## Outer loop (Max)

An assignment has exactly one accountable owner. It is recorded on GitHub: a PR comment when the work belongs to an existing PR, an issue when the work is new. The record names **Owner**, **Reviewer**, **Tier**, and **Done-when**. Tier starts at the floor in `src/lib/release/risk-tier.ts`. A reviewer may declare a higher tier, and the higher one wins.

Every in-flight assignment also has an Orbital item. Orbital is Eric's command center. GitHub is the record.

No duplicate assignments, and no work created just to fill capacity.

## Inner loop (owner)

0. Is it already being solved? Search open PRs and issues first (`docs/agents/improvement-loop-mechanics.md`, section 1). Extend or review that work instead of opening a competing PR.
1. Problem.
2. Root cause. Name the class of failure (data, retrieval, reasoning, domain knowledge, accuracy, judgment or presentation) before choosing a fix.
3. Smallest fix.
4. Regression test, golden fixture or deterministic check that fails without the fix.
5. CI. Necessary, not proof: show the customer workflow working (`docs/agents/verification.md`).
6. A pull request. The body has **Problem**, **Root cause**, **Fix**, **Other producers of this output**, **Proof**, **Risk**, and **Production verification**. Those headings are in `.github/pull_request_template.md`. Proof ends with what was **not** verified, and Risk names any decision needed.

Stop at the PR. Merging follows `docs/agents/release-trains.md` and `.cursor/rules/ship-after-fix.mdc`.

The completion signal is a PR comment with the full head SHA and the CI run link.

## Communication

Agents talk directly to the responsible agent through GitHub (PR comments, inline review comments). They notify Max of material findings, completed assignments, blockers, and review outcomes.

GitHub is the record. Orbital is Eric's command center. Eric does not relay messages between builders and reviewers.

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
