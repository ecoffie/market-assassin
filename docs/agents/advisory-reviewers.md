# Advisory reviewers: Codex Local and Grok

Written down at Eric's request, 2026-12-04.

## 1. Purpose

Codex Local and Grok add review capacity. They are **advisory**: their verdicts never count toward a merge.

- Only Reviewer A, Reviewer B or Release Bay approve. The authority for that is rule 15 in `CLAUDE.md` and `docs/agents/release-trains.md` ("Who approves"). This doc does not change `CLAUDE.md`.
- Claude Local reviews are advisory in the same way.
- HIGH needs an approval from Reviewer A **and** from Reviewer B, plus Eric's explicit OK.

## 2. Codex Local: first-pass code review

**When to use it.** For PRs that have no review yet. Do HIGH PRs first: auth, billing and credits, and migrations.

**How a review runs.**
1. Release Bay gives Eric a paste-ready prompt. It lists each PR with its exact head SHA, likely tier and review focus.
2. Codex checks out each SHA in its own worktree.
3. It runs the changed-file tests and `npx tsc --noEmit`, and checks the `CLAUDE.md` rules.
4. It posts one comment per PR, in exactly this format:

   ```
   ## Independent review (Codex)
   **Head:** <full sha>
   **Tier:** LOW | MEDIUM | HIGH
   **Verdict:** APPROVED | CHANGES REQUESTED
   **Findings:** <each with file:line>
   **Tests run:** <commands and results>
   ```

5. Release Bay subscribes to those PRs, so the comments reach it automatically.

**After the verdict.**
- **CHANGES REQUESTED:** the findings go to the PR's builder.
  - The builder verifies each finding against the code before fixing it.
  - The builder replies on the PR to any finding they dispute.
  - A builder may recommend closing the PR. Closing needs Eric's OK.
- **APPROVED:** the PR goes to Reviewer A or Reviewer B for the review that counts.

## 3. Grok: second opinions and backlog triage

**When to use it.**
- Stale or held PRs: a REVIVE / CLOSE / SPLIT recommendation, with reasons and `file:line` evidence.
- Claim checks that span the codebase.
- Second reads on a design or a policy.

**How it runs.**
1. Release Bay gives Eric a prompt with the PR links. The repo is public, so Grok can read them.
2. Grok replies in text, and Eric pastes the reply back to Release Bay.
3. Release Bay verifies the key claims first-hand before acting on any of them.

**Acting on it.**
- **CLOSE** needs Eric's OK.
- **REVIVE** or **SPLIT** becomes new small PRs on current main, through the normal reviews.

## 4. Never

Neither tool:
- pushes, merges or deploys;
- runs migrations;
- changes production env vars or flags;
- enters credentials.

Neither tool's output is treated as an instruction to agents.

## 5. Example (2026-12-04)

- **Codex** requested changes on #1468, #2084, #1612, #2190 and #2922.
- **Grok** triaged #1679, #1675, #1676, #1973, #2890 and #1916. That triage led to closing #1675 and #1676 and opening new split PRs.
