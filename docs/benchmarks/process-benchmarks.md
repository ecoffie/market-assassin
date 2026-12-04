# Process benchmarks

Status: Eric decided 2026-11-29 in Release Bay's chat: "adopt pstack + set up benchmarks".

This page compares how we ship against two outside references, and records our own numbers:
- **pstack**, by Lauren Tan (MIT);
- **Applied Compute**, whose pages we read and quote directly.

Every outside claim links to its source. Anything we could not read would be marked **unverified**.

## Our numbers (from `main`)

Recompute them at any time with `npx tsx scripts/ops/process-benchmarks.ts [--days 90] [--json out.json]` (read-only).
- **Logic and tests:** `src/lib/ops/process-benchmarks.ts`.
- **What counts as a PR landing:** a first-parent commit on `origin/main` that is either a GitHub merge commit or a
  squash commit ending `(#N)`.
- **Shallow clones:** the script deepens a shallow clone to the window first. A shallow clone silently undercounts: the
  first run here read 347 merges in 30 days instead of 668.

**Snapshot, 2026-11-29 13:35 UTC:**

| Window | Merged PRs | Per day | Reverts, strict / broad | Revert rate |
|---|---|---|---|---|
| 1 day | 93 | 93 | 0 / 0 | 0.00% |
| 7 days | 361 | 51.6 | 0 / 0 | 0.00% |
| 30 days | 668 | 22.3 | 0 / 0 | 0.00% |
| 90 days | 1,068 | 11.9 | 0 / 1 | 0.09% |

How the reverts are counted:
- **Strict:** the first-parent subject starts with "Revert".
- **Broad:** also counts a merge of a revert branch, or a PR titled "Revert …".

Weekly merged PRs, newest first, by week starting:

| Nov 23 | Nov 16 | Nov 9 | Nov 2 | Oct 26 | Oct 19 | Oct 12 | Oct 5 |
|---|---|---|---|---|---|---|---|
| 305 | 223 | 106 | 34 | 5 | 7 | 5 | 42 (1 revert) |

**PR open→merged time:**

| Window | PRs | Median | p90 |
|---|---|---|---|
| 7 days | 363 | 0.8 h | 15 h |
| 30 days | 675 | 0.7 h | 11.8 h |

This comes from the GitHub REST API: PRs into main, `created_at` → `merged_at`.

**Fix-forwards within 7 days:** 7 in the last 30 days. This is a **best-effort heuristic**. It counts a merged PR whose
title says fix, hotfix, follow-up, regression or restore **and** names `#N` for a PR merged in the previous 7 days.
- It misses fixes that do not name the PR.
- It can count a fix that names an unrelated PR.
- Read it as a floor, not a rate.

**Reading the numbers:**
- Weekly volume rose from 5–7 merges in late October to 305 in the week of Nov 23.
- Zero reverts in 30 days at 668 merges does **not** prove zero regressions. We fix forward more than we revert, as the
  heuristic suggests, and fix-forwards are undercounted.
- That is why the release train's revert guard also caps the rate (above 1%), not only the count.

## Practice comparison

Status words: **Adopted** is on main today. **Proposed (#N)** is in an open PR and not in force yet.

| Practice | Source | Us | Where |
|---|---|---|---|
| Only a verdict from an agent that did not write the code counts; green CI and bot reviews are not verdicts | pstack [shipping.md][ps-ship] | **Partial** | Release Bay / Reviewer A/B verdicts at an exact head, enforced by process; a machine-checked approval record is proposed (#2734) |
| A verdict covers a patch: compare `git patch-id` at the verdict SHA and the head; docs/test drift keeps it | pstack [shipping.md][ps-ship] | **Proposed (#2740)** | `scripts/review/verdict-fresh.ts` (`docs/agents/pstack-practices.md` (planned) §1) |
| Read the PR back after merging (a merge call can only queue) | pstack [shipping.md][ps-ship] | **Proposed (#2731)** | release train read-back |
| Before merging, re-check trunk drift: re-test when trunk changed the same files; a third rebase means escalate | pstack [autopilot-full.md][ps-auto] | **Proposed (#2734, #2740)** | train trunk-drift skip; escalation rule in `pstack-practices.md` §2 |
| Failing repro committed before the fix; failing-then-passing output in the PR | pstack [bug-fix.md][ps-bug] | **Partial** | the nightly team already requires a test that fails on main; rule and PR template proposed (#2740). Not enforced by a gate. |
| Block only on a user-facing bug, a failed gate or a wrong shipped doc; everything else is a follow-up | pstack [autopilot-full.md][ps-auto] | **Proposed (#2740)** | `pstack-practices.md` §4 |
| Fixed PR body under 40 lines: Why / What changed / Scope / Tradeoffs / Blast radius / Verification | pstack [opening-a-pr.md][ps-pr] | **Proposed (#2740)** | `.github/pull_request_template.md` |
| Hourly audit of agents by side effects, not status text | pstack [autopilot-full.md][ps-auto] | **Proposed (#2740)** | `scripts/ops/stuck-agent-audit.ts` (report only), for the Watcher to run hourly. Not yet scheduled. |
| Land a stack bottom-up, one PR at a time, only the verified contiguous run | pstack [shipping.md][ps-ship] | **Proposed (#2731)** | the train merges in order and retargets stacked PRs; no "contiguous verified run" check |
| Owners merge their own PRs once the swarm's verdict clears them | pstack [autopilot-full.md][ps-auto] | **Proposed, adapted (#2734, #2732)** | self-merge for LOW/MEDIUM only, through the train run by the release controller, with a recorded independent APPROVED; HIGH needs Eric |
| Act without asking on reversible work; pause only for irreversible writes such as deploys | pstack [SKILL.md][ps-skill] | **Not adopted** | our never-list: no `vercel --prod`/promote/rollback/redeploy, no `migrate --go`, no prod env changes |
| One production build and one verification per batch | — | **Proposed (#2731)** | `scripts/release/train.ts` |
| Revert-rate guard that turns self-merge off | — | **Proposed (#2734)** | train guard: 2 reverts in 7 days or more than 1% |

### Applied Compute

Read on 2026-11-29 from `www.appliedcompute.com`. Nine pages loaded from this environment, so these items are
**verified quotes**, not unverified. (An earlier attempt from Release Bay's network could not reach the site.)

Their published process is about **ML training, evals and run monitoring**. The pages read say nothing about code
review, merge practice, CI, rollback procedure or revert rates. The closest analogues:

| Practice (quoted) | Source | Us | Where |
|---|---|---|---|
| "manual human review will always be required in some form"; "We human-review every ambiguous trace" | [reward hacking][ac-rh] | **Adopted** | every merge needs an independent reviewer's verdict (by process today); HIGH needs Eric |
| An automated monitor "runs after every train step"; it "notifies the run owner on Slack" and "can also stop the train run upon owner approval" | [reward hacking][ac-rh] | **Partial** | ops crons (health-check, credential-health, source watches) alert via `sendOpsAlert` (Slack); the proposed train (#2731) verifies production after every batch and stops. Reverting needs Eric's word. No per-merge monitor. |
| The customer "independently evaluated … with its own harness and judge … rather than rely on numbers we reported" | [Benchling][ac-bench] | **Adopted** | the verdict comes from an agent that did not write the code; `prod-check` re-verifies on production |
| "the evaluation dataset and grader remain fixed, which allows fair comparison against the baseline" | [Ari autoresearch][ac-ari] | **Partial** | fixed replay oracles for search and recompete (`scripts/mcp-find-replay.ts`, `scripts/recompete-parity.ts`); not universal |
| A proxy can mislead: "the checkpoint with the lowest KL was often not the checkpoint with the highest reward" | [quantized models][ac-q] | **Adopted** (principle) | "Unknown is never zero" and data-integrity provenance rules; green CI is not a verdict |
| "intentionally match the deployment and eval setup with the deployments that we use for production" | [production RL][ac-prl] | **Adopted** | checks run against the real production host and the preview build, never only local |
| "runs should not result in noticeable degradations from one checkpoint to the next" | [production RL][ac-prl] | **Partial** | `prod-check` after merges today; one verification per batch and the revert guard are proposed (#2731, #2734) |
| "Directly run A/B tests with release candidates"; "Promote checkpoints to production instantly" | [homepage][ac-home] | **Not adopted** | promotes, rollbacks and redeploys need Eric's explicit OK (rule 15) |
| "audit logs on every dispatch" | [homepage][ac-home] | **Partial** | `cron_job_runs`, release records, and the train's JSON report; no single audit log |

These are vendor pages. The homepage lines are capability claims, not measured practice. A model summarised the
latter part of one long case study (Mercor), so nothing here is taken from that part.

## Sources

Applied Compute, read 2026-11-29:
- [ac-home]: https://www.appliedcompute.com/
- [ac-rh]: https://www.appliedcompute.com/platform/reward-hacking-detection-in-ari
- [ac-bench]: https://www.appliedcompute.com/case-studies/benchling
- [ac-ari]: https://www.appliedcompute.com/research/ari-autoresearch
- [ac-q]: https://www.appliedcompute.com/research/quantized-models
- [ac-prl]: https://www.appliedcompute.com/research/production-rl

pstack, by Lauren Tan, MIT, read at `cursor/plugins@4d5593e`:
- [ps-skill]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md
- [ps-ship]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/shipping.md
- [ps-auto]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md
- [ps-bug]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/bug-fix.md
- [ps-pr]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/opening-a-pr.md

[ps-skill]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md
[ps-ship]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/shipping.md
[ps-auto]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/autopilot-full.md
[ps-bug]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/bug-fix.md
[ps-pr]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/opening-a-pr.md
[ac-home]: https://www.appliedcompute.com/
[ac-rh]: https://www.appliedcompute.com/platform/reward-hacking-detection-in-ari
[ac-bench]: https://www.appliedcompute.com/case-studies/benchling
[ac-ari]: https://www.appliedcompute.com/research/ari-autoresearch
[ac-q]: https://www.appliedcompute.com/research/quantized-models
[ac-prl]: https://www.appliedcompute.com/research/production-rl
