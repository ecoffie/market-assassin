**Owner:** <!-- one accountable owner -->
**Reviewer:** <!-- named in the review heading -->
**Tier:** <!-- LOW, MEDIUM, or HIGH. Floor: src/lib/release/risk-tier.ts. A reviewer may declare a higher tier. -->

## Problem

<!-- What is wrong, in plain words. -->

## Root cause

<!-- Why it happens. -->

## Fix

<!-- The smallest change, and why. -->

## Other producers of this output

<!-- Name the output this PR fixes (a table, file, API field, email, page or prompt). List every function, route, cron, fallback or script that produces it, with the git grep you ran and what it returned, or "none found". Say which ones this PR fixes and why each other one needs no change. Example: git grep -nE "export (async )?function generate[A-Za-z0-9_]*Briefing[A-Za-z0-9_]*" origin/main -- src -->

## Proof

<!-- Run `node scripts/proof-block.mjs "<command>" ...` on the final commit and paste what it prints. The merge-gate fails a PR whose Proof has no command with its output, no `# exit 0`, or a `Head:` stamp that is not the PR head, so regenerate it after the last push. CI green is necessary, not proof: show the customer workflow working (docs/agents/verification.md). A named file or symbol claim ("`src/lib/x.ts` does not mention `y`") is run against the file at the head: write the full path. End with **Not verified:** each gap and why, or none. -->

- [ ] Bug fix: regression check added (test or gate) that fails on `main` (docs/agents/data-integrity.md)

## Self-review

<!-- Run `node scripts/self-check.mjs` on the final commit and paste its `## Self-review` block, with every Answer filled in. The merge-gate fails a block whose `Head:` is not the PR head, a blank Answer, or a branch file left unnamed. -->

## Risk

<!-- What this can break. Name the tier when a file raises it. Name any decision you need from Eric. -->

## Production verification

<!--
How to confirm the merge is live. Write none when nothing public changes.
Run after merge by `npx tsx scripts/release/prod-check.ts <this PR number>`, once production serves the merge commit.
One check per line: METHOD target -> status [location] [clause ...], with optional extra "-> status" steps to
follow a redirect.
- Clauses: contains "text" · !contains "text" · json path.to[0].field = <JSON value>
- v1 rules: GET or HEAD only, no sign-in, only getmindy.ai / www.getmindy.ai / mcp.getmindy.ai.
- Paths starting with / resolve on https://getmindy.ai.
Delete the examples and add what proves THIS change is live. Write `none` in a comment if nothing public changes.
Loop: docs/agents/engineering-workflow.md.
-->

```prod-check
GET /prime-lookup -> 308 /prime-lookup.html -> 200
GET /api/app/uei-check?email=probe@example.com -> 401 contains "Strong authentication"
GET /api/health -> 200 json ok = true
```
