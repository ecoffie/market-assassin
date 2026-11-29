## Why

<!-- The goal, in one or two sentences. Bug PRs: the symptom a user hits. -->

## What changed

<!-- The change, naming the real symbols. -->

## Scope

<!-- Risk tier (LOW / MEDIUM / HIGH, docs/agents/release-trains.md) and what is deliberately NOT in this PR. -->

## Tradeoffs

<!-- Only rejected alternatives a reviewer would otherwise ask about. Delete if none. -->

## Blast radius

<!-- Who or what breaks if this is wrong, and how it is undone. -->

## Verification

<!-- Gates run, tests added, screenshots for UI. Bug PRs: commit the failing repro BEFORE the fix, and paste the
failing-then-passing output verbatim (docs/agents/pstack-practices.md). -->

- [ ] Bug fix: regression check added (test or gate) that fails on `main` (docs/agents/data-integrity.md)

<!-- Production checks, run after merge by `npx tsx scripts/release/prod-check.ts <PR>`. One per line:
METHOD target -> status [location] [contains "text" | !contains "text" | json path = <JSON>]. GET/HEAD only, no
sign-in, getmindy.ai / www / mcp hosts only. Replace the example; write `# none: <reason>` if nothing public changes. -->

```prod-check
GET /api/health -> 200 json ok = true
```
