---
name: verify-ask-mindy
description: Customer-level verification of Ask Mindy answers. Drives the regression prompts through the real chat route on a preview deployment (or local dev) with a signed-in TEST account, grades every answer against its tool evidence, and compares before/after so a regression on any scenario blocks release. Use for every PR that changes Ask Mindy answers.
---

# verify-ask-mindy

Proves an Ask Mindy change against what a customer actually gets, not against unit tests. Modelled on pstack's
create-verification-skill (Launch → Doctor → Drive → Evidence → Cleanup). Reuses `scripts/ask-mindy-baseline.mts`
and `src/lib/chat/eval/grade.ts`; scenarios live in `tests/fixtures/ask-mindy-regression.json` (R1–R10).

An answer about one federal notice (its requirements, quotes, page limits, bonding, wage rates) is graded first by the
deterministic notice checker, before any model judge: `.claude/skills/notice-verify/SKILL.md`.

**Release rule:** every PR that changes Ask Mindy answers attaches the before/after table from step 4. Any
scenario that gets worse (pass → partial/fail, partial → fail, or graded → missing) blocks release.

## Hard limits (never relax)

- **Test account only.** Never a real customer's account, Vault or session. Never enter a password or one-time
  code (CLAUDE.md rule 8): use an MI auth token from an already signed-in test session, supplied by the operator.
- **Preview or local, never production.** Trace events (the evidence the grader needs) are off in production by
  design (`ASK_MINDY_TRACE_EVENTS` is ignored when `VERCEL_ENV=production`).
- **Flags only through allowlist mode, for the test email only** (`ASK_MINDY_RULES_LAYER` / `ASK_MINDY_RECIPES` =
  `allowlist` + `*_ALLOWLIST=<test email>`), on the preview environment. Setting any flag is the release
  coordinator's action (Agent 4), not the harness's.
- **Evidence stays outside the repo** (answers can carry customer-adjacent data). Default output: the OS temp dir.
- Never commit, share or paste answers that contain a real company's data.

## 1. Launch

Pick one target and record which commit it serves.

- **Preview (preferred):** the Vercel preview URL for the PR's head commit (the Vercel bot comment on the PR).
  The preview must have `ASK_MINDY_TRACE_EVENTS=true` and `ASK_MINDY_TRACE_RESULT_CHARS=200000`.
- **Local dev:** `ASK_MINDY_TRACE_EVENTS=true ASK_MINDY_TRACE_RESULT_CHARS=200000 npm run dev` with a linked
  `.env.local` (`npm run env:link-worktree -- <worktree>`; never a hand-typed symlink).

## 2. Doctor (refuse to drive if any check fails)

1. **Build stamp.** The health endpoint publishes no commit by design, so map the preview to its commit through
   GitHub: `gh api "repos/ecoffie/market-assassin/deployments?sha=<head sha>" --jq '.[0].id'` then
   `gh api repos/ecoffie/market-assassin/deployments/<id>/statuses --jq '.[0].environment_url'` must equal the
   target URL. Local: `git rev-parse HEAD`.
2. **Signed-in test session.** `MI_AUTH_TOKEN` is set (from the operator) and belongs to the test email: a single
   `POST /api/app/chat` with `{ email, message: "ping" }` returns `200` and an SSE `session` event, not `401`.
3. **Trace on.** That same ping's stream contains `trace` events. No trace → the grader cannot see evidence: stop.
4. **Flag state matches the run's intent.** Record the expected flags for this run (off for a "before" run on
   main; allowlist-on for the PR's "after" run when the PR is flag-gated). Confirm from the turn trace notices of
   a FIND prompt (for example `fit_ranking_note` appears only when `ASK_MINDY_RECIPES` is on for the test email).

## 3. Drive

```bash
npx tsx scripts/ask-mindy-baseline.mts --host <target> --email <test email> --out /tmp/ask-mindy/<label>
# token from MI_AUTH_TOKEN (or --token). Subset: --only R1,R3
```

Each scenario's prompt is sent through the real `/api/app/chat` route with an empty history. The script saves
`<id>.json` (answer, tool evidence, notices, grade) and `summary.json` per run, and exits non-zero unless every
scenario passes (partials are never passes).

**Competition suite (every Ask Mindy change; Eric, 2026-11-28: "test this competition question in 20 to 40
variations").** Agent 4's 35 prompts in `tests/fixtures/ask-mindy-competition.json` (trade, geography, set-asides,
other trades, agencies/timing, follow-ups), graded by `src/lib/chat/eval/competition-grade.ts` with one check per PASS
criterion against the turn's own tool evidence:

```bash
npx tsx scripts/ask-mindy-baseline.mts --set competition --host <target> --email <test email> \
  --profile-trade <the test account's profile trade> --out /tmp/ask-mindy/<label>-competition --md /tmp/ask-mindy/competition.md
```

Follow-ups (C31–C35) run in their parent's conversation. C35 runs on the Map surface and passes only with a
confirm-carded save that the answer does not claim is done. Run before and after the change; any prompt that passed
before and fails after blocks release, like R1–R10. Attach `competition.md` to the PR.

**Claude + MCP baseline benchmark** (`tests/fixtures/claude-mcp-baseline/`): `--set claude-mcp-baseline [--judge]
[--report tasks/ask-mindy-vs-claude-mcp-<date>.md]`. Any HARD `worse` blocks release unless Eric accepts it in
writing on the PR.

## 4. Evidence and before/after

- **Re-grade without model calls:** `npx tsx scripts/ask-mindy-baseline.mts --regrade /tmp/ask-mindy/<label>`.
- **Before/after table (attach to the PR):**
  `npx tsx scripts/ask-mindy-baseline.mts --compare /tmp/ask-mindy/before /tmp/ask-mindy/after --md /tmp/ask-mindy/table.md`
  (use `official` as the before side to compare with the recorded 2026-11-13 baseline). Exit 1 on any
  regression.
- **Baseline proof (one-time, per harness change):** a run against commit `f03700fd` (where the official
  baseline was recorded: 1 pass, 2 partial, 7 fail) must reproduce that per-scenario result, and
  `--compare official <run>` must exit 0 for it; a run of a deliberately worse build must exit 1.

## 5. Cleanup

- Delete the run directories when the PR is merged (`rm -rf /tmp/ask-mindy/<label>`); keep only `table.md`.
- Revert any preview allowlist the coordinator set for the run.
- Nothing is written to the repo, the database or any customer record by this harness.

## Features (per recipe)

- `features/where-to-start.md`
- `features/opportunity-deep-dive.md`
- `features/profile-setup.md`
