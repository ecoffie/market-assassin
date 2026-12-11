# Handoff: BigQuery "unknown is never zero" fixes (2026-12-06)

For: Gemini Builder 2. From: the benchmarks session (Claude). Nothing below is started; no branch exists for it.

## The rule

CLAUDE.md safety rule 5: unknown is never zero. When BigQuery fails or the cache is cold, the answer is "unavailable", never "not found" or 0.

## How BigQuery fails here

- `queryCached` (`src/lib/bigquery/cache.ts`) does NOT throw. On failure it returns `[]` and marks the cache key:
  - DEGRADED: the live query failed;
  - UNAVAILABLE: cache-only cold miss.
- A caller must check one of these after the call: `bqResultState(cacheKey, rowCount)`, `bqUnavailable(key, rowCount)` or `bqDegraded(key)`.
  - A caller that only checks `rows.length` turns a failure into "not found".
- `bqQuery` (`src/lib/bigquery/client.ts`) throws. `isBigQueryQuotaExceeded` is in client.ts.

## Bugs to fix, in priority order

Line numbers are approximate. Re-check each site on current `main` before you change it.

1. **`src/lib/contractor/history-by-uei.ts` (~line 225).**
   - Live BQ can answer with no profile. Then the code says "fall through to registry".
   - Check `bqUnavailable(profileCacheKey(uei), 0)` / `bqDegraded` before falling through.
   - On a failure, return `{...base, resolution: 'unavailable', degraded: true}`. Never return a registry "not found".
2. **`src/lib/contractor/name-resolution.ts`.**
   - `searchAwardNames()` (~132) treats empty `searchRecipients` rows as "no match". Surface an unavailable/degraded status when the search failed.
   - `uniqueBySlug()` (~150) swallows `resolveCanonicalSlug` and `getRollupOrSingleBySlug` errors with `.catch(() => null)`. A failure is then reported as "no unique match".
3. **`src/lib/gov-contacts/sblo-lookup.ts` `lookupSbloContactEnriched` (~266).**
   - `if (!rows.length) return curated;` hides a failed `searchRecipients` call.
   - Return `{...curated, bqDegraded: true}` (or the equivalent field) when the search did not answer.
4. **`src/mcp/tools/capability-market-match.ts` (~512).**
   - The competitors section can come back degraded. When `competitorOutcome.value?._meta?.degraded`, push it to `sectionsFailed`.
5. **`src/mcp/tools/pursuit-dossier.ts` (~230).**
   - `degraded` should also be true when `depth.value?._meta?.degraded`.
6. **`src/mcp/tools/market-depth.ts` (~123).**
   - `res?.capableDepth ?? 0` fabricates a 0. When the result is missing or degraded, set `capable_depth = null`.

Also proposed, but do NOT build without Eric's approval: durable quota-event telemetry (a table of BQ quota and failure events). It needs a migration, so it is a HIGH change.

## Requirements (from CLAUDE.md)

- One worktree, one branch from `origin/main`. Never commit to `main`.
- Each fix gets a test that fails on `main` and passes with the fix. Mock the cache state, don't call BigQuery.
- One fix = every surface: the app path and the MCP tool. The tool catalog gate must pass (`docs/agents/mcp.md`).
- Push only through the pre-push gate: `git -c core.hooksPath="$PWD/.githooks" push`. Never `--no-verify`.
- If a PR is opened, open it as a draft. These are LOW/MEDIUM data-integrity fixes and go through the normal reviewer process.
- No migrations, no production env or flag changes, no `vercel --prod`.
