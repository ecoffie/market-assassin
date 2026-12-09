---
name: mindy-self-improve
description: Mindy's self-improvement loop. Use after a production deploy, on a schedule, or when Eric asks "is Mindy getting better". Runs live probes through the Mindy MCP connector, scores each pass/fail check, opens self-fix issues for builder lanes on failures, and re-checks after the fixes merge, until the pass rate reaches the target. Credits are not a constraint; aim for the best outcome.
---

# Mindy self-improvement loop

Goal: Mindy answers like a customer expects, every time. The measure is `probes.json`: real customer questions with explicit pass/fail checks. The loop runs until the pass rate reaches `target_pass_rate` (0.95) and stays there, or until every remaining failure is stuck after 3 fix attempts.

Release authority is unchanged (`CLAUDE.md` rule 15, `docs/agents/release-trains.md`): this loop opens fixes and re-checks. It never merges, reverts or deploys. MEDIUM and HIGH fixes still go into Eric's merge batch.

## One cycle

1. **Probe.** For every probe in `probes.json`, call its tool through the Mindy connector (`mcp__Mindy__<tool>`) with its args, as a customer would. Credits are unlimited, so run them all. After a merge, also run any probe covering the changed area 2–3 times with varied realistic inputs.
2. **Grade.** Apply each check literally to the output: PASS, FAIL (with the exact offending field or value) or UNGRADED (tool error or timeout, which counts as not passed). No blended scores; report per check.
3. **Score.** Pass rate = passed checks / all checks. Record the cycle (date, main SHA, per-probe results, pass rate) in the private ledger `govcon-proposals/ops-notes/mindy-scoreboard.md`. That keeps customer-shaped output out of this public repo.
4. **Fix.** For each FAIL not already covered by an open `self-fix` issue, open one with `.claude/skills/release-bay/scripts/assign.sh <lane> --new "<title>" <task.md>`, then add the `self-fix` label. The task must include:
   - the probe id, tool, args, the failing check and the actual output (trimmed to the relevant fields);
   - the merge SHA that most likely introduced it (`git log` on the changed area since the last passing cycle), if known;
   - "Reproduce this Mindy call as a failing test first (red on main), fix at the real layer in the app AND the MCP tool (rule 9), then green."
   Choose the lane with the shorter `next:ag-*` queue. Group failures with the same root cause into one issue.
5. **Shepherd.** FLIPs go through `release-bay` (flip-intake → Codex + Grok → Eric's merge word for MEDIUM and HIGH).
6. **Re-check.** After a fix merges and deploys, re-run that issue's probe. PASS closes the issue, and a regression probe is added if the case wasn't already covered. FAIL reopens it, linking the attempt. **After 3 failed attempts**, label it `stuck` and list it in Eric's daily summary with all evidence.
7. **Grow the set.** When a self-fix closes, or a customer report reveals a new failure shape, add a probe so it can't regress silently.

## Escalation

Eric is not pinged per failure; everything goes in the 7:13am daily summary. The **only** immediate alert: a probe showing production is broken for customers right now (outage, sign-in or checkout broken, wrong charges, data loss, a security exposure). Only Eric can approve restoring production. Open the fix issue at the same time.

## Rules

- Public data only in probes and issues (this repo is public). Never paste customer emails or private account data into an issue.
- A probe's checks change only by PR, with the reason. Never loosen a check to get green.
- Unknown is never a pass and never zero.
