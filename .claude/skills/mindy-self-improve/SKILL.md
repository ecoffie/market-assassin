---
name: mindy-self-improve
description: Mindy's self-check loop. Use after a production deploy, on the daily schedule, or when Eric asks "is Mindy getting better". Runs live probes through the Mindy MCP connector, grades each pass/fail check, files self-fix issues for the lane that owns each failure, and re-checks after the fixes merge. Never merges, relabels or assigns reviewers.
---

# Mindy self-check loop

Goal: Mindy answers the way a customer expects, every time. The measure is `probes.json`: real customer questions with explicit pass/fail checks. The target is `target_pass_rate` (0.95), held over time.

**Release authority is unchanged** (`CLAUDE.md` rule 15, `docs/agents/release-trains.md`). This loop files issues, routes them to a lane and re-tests fixes. It never merges, reverts, deploys, relabels PRs, assigns reviewers or writes `next:*` owner labels. The release controller routes and merges.

## Budget

- **One scheduled cycle per day**, plus at most **3 targeted re-probes per day** after relevant merges. Re-probes cover only the probes for the changed area.
- **Stop early** when the connector is unavailable or a tool errors repeatedly. Record those checks as UNGRADED; don't retry in a loop.

## One cycle

1. **Probe.** For every probe in `probes.json`, call its tool through the Mindy connector (`mcp__Mindy__<tool>`) with its args, exactly as a customer would.
2. **Grade.** Save each tool output as JSON and run `node .claude/skills/mindy-self-improve/grade.mjs <probe-id> <output.json>`. Each check has a jq predicate in `asserts` (same order as `checks`); the predicate is the check, the prose only describes it. Each check is PASS, FAIL (quote the exact offending field or value) or UNGRADED (tool error, timeout, or a predicate that cannot evaluate on the output), and UNGRADED counts as not passed. Never overrule a predicate by reading the prose; if a predicate is wrong, fix it by PR. No blended scores. Run probes one at a time and save each grade before the next call.
3. **Score.** Pass rate = passed checks / all checks. Record the cycle (date, production SHA, per-probe results, pass rate) in the private ledger `govcon-proposals/ops-notes/mindy-scoreboard.md`. That keeps customer-shaped output out of this public repo.
4. **File.** For each FAIL not already covered by an open `self-fix` issue, open one with **only** the labels `self-fix` and `lane:app-design`. The body must include:
   - the probe id, tool, args, the failing check and the actual output, trimmed to the relevant fields;
   - the file(s) most likely at fault and, if known, the merge SHA that introduced it;
   - **the failing check the fix must pass**, written as test cases ("red on main, green with the fix"); the fix lands in the app AND the MCP tool (rule 9);
   - a suggested owning lane: Data Core (data, sync, contacts, spending, warehouse), Ask Mindy (chat answers, chat tools, evals) or Mindy App (app UI and routes, MCP tool presentation).

   Group failures with the same root cause into one issue.
5. **Route.** Tell the owning lane about the issue directly, with the issue link, and ask for a draft PR with "Fixes #N" and a FLIP on the release thread. Routing is a message to the lane, never a label.
6. **Re-test before review.** When the fix's FLIP posts, run the PR head's code against the probe's real rows and run the PR's tests. Post PASS or FAIL with the output on the PR. If a live preview check needs a signed-in session, hand it to the local executor as a read-only job: signed-in browser only, never type a password or code, preview only.
7. **Re-check after merge.** Once the fix is on production, re-run the issue's probe. PASS: comment the evidence and close the issue. FAIL: reopen the issue with the new evidence and route it back to the same lane. **After 3 failed attempts**, add the label `stuck` and report it to Eric with the evidence.
8. **Grow the set.** When a self-fix closes, or a customer report reveals a new failure shape, add a probe (PR to this file), so the fix can't regress silently.

## Escalation

Eric isn't pinged for each failure. Report the cycle score and any `stuck` issue. The **only** immediate alert is a probe showing production broken for customers right now: an outage, sign-in or checkout broken, wrong charges, data loss, or a security exposure. Only Eric can approve restoring production.

## Rules

- Public data only, in probes and in issues: this repo is public. Never paste customer emails or private account data.
- A probe's checks and their `asserts` change only by PR, with the reason given. Never loosen a check to get to green. A new check needs a predicate, and a predicate that misses a real failure gets a test in `src/lib/self-check/probe-asserts.unit.test.ts`.
- A control that depends on a live notice must be date-relative (judged against `$now`), so it stays valid when the notice closes or is amended.
- Unknown is never a pass and never zero.
