## What

<!-- What changed and why, in plain words. -->

## Tests

<!-- What proves it: tests added, gates run, screenshots for UI changes. -->

- [ ] Bug fix: regression check added (test or gate) that fails on `main` (docs/agents/data-integrity.md)

## Production checks

<!--
Run after merge by `npx tsx scripts/release/prod-check.ts <this PR number>`, once production serves the merge commit.
One check per line: METHOD target -> status [location] [clause ...], with optional extra "-> status" steps to
follow a redirect.
- Clauses: contains "text" · !contains "text" · json path.to[0].field = <JSON value>
- v1 rules: GET or HEAD only, no sign-in, only getmindy.ai / www.getmindy.ai / mcp.getmindy.ai.
- Paths starting with / resolve on https://getmindy.ai.
Delete the examples and add what proves THIS change is live. Write `none` in a comment if nothing public changes.
-->

```prod-check
GET /prime-lookup -> 308 /prime-lookup.html -> 200
GET /api/app/uei-check?email=probe@example.com -> 401 contains "Strong authentication"
GET /api/health -> 200 json ok = true
```
