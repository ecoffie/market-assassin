# Codex Local pull queue

Codex Local has no inbound channel, so an assignment used to wait until someone pasted it. This script lets a scheduler on
the owner's Mac pick up GitHub issues labelled `codex-local`, run each as a **read-only** Codex job, and post the result
back on the issue. With nothing labelled it makes one `gh` call and exits: no model runs and nothing is billed.

Rules (unit-tested): `src/lib/codex-local/pull-queue.ts`. Wiring: `scripts/codex-local/pull-queue.ts`.

## Queue a job

Create an issue as an allowed author and add the label `codex-local`. The body needs two declarations on their own lines:

```
**Tier:** LOW
**Mode:** read-only

## Job
What to look at, in plain words. Example: run `git rev-parse origin/main` and `node -v`, report both.
```

Only `LOW` or `MEDIUM` and only `read-only` are accepted. Anything else is refused with a comment and the label
`codex-local-refused`. To retry after fixing the text, remove `codex-local-refused` and add `codex-local` again. After a run the issue carries `codex-local-done` or `codex-local-failed`; a job never runs twice.

## What is enforced in code (not in a prompt)

| Guard | How |
|---|---|
| No job without the label, an open issue, an allowed author (`CODEX_LOCAL_ALLOWED_AUTHORS`, default `ecoffie`) | `decide()` |
| Tier LOW or MEDIUM, mode read-only, no conflicting duplicate lines, body at most 8,000 characters | `parseJobSpec()` |
| One job per run, a daily cap (default 6), a lock so two ticks never overlap, a 10-minute timeout | CLI |
| Codex runs with `--sandbox read-only` on a fresh detached worktree of `origin/main`, so no `.env.local` exists in it | CLI |
| Codex receives only `PATH HOME USER LANG TERM CODEX_HOME TMPDIR SHELL`; no credential from the caller's environment | `minimalEnv()` |
| `CODEX_HOME` is the queue's own Codex home (`CODEX_LOCAL_CODEX_HOME`, no default), never `~/.codex` or your `CODEX_HOME` | `resolveQueueCodexHome()` |
| The CLI refuses to start unless that home has **no MCP servers**: its `config.toml` (and any project `.codex/config.toml` in the job checkout) must not mention `mcp_servers`, and `codex mcp list --json` must print `[]`. Checked before a job is claimed and again in the job's checkout | `configDeclaresMcpServers()`, `mcpListVerdict()` |
| The script posts the result, not Codex, after a secret scan; a secret-shaped result is withheld, emails are removed | `redact()` |
| The CLI refuses to start if `codex exec` lacks `--sandbox` or `--output-last-message` | `checkCodexCli()` |

The repository is public: job text and results are public. Never put a secret in a job.

## Install (once, on the Mac)

Needs `gh` signed in, `node`, a checkout of the repo, and the `codex` CLI.

**1. Give the queue its own Codex home.** MCP servers are separate processes that run outside Codex's read-only
sandbox, so a server configured in your everyday `~/.codex/config.toml` would let a job act on a real service. The queue
never uses that home. Create a separate one that holds only a login:

```
mkdir -p ~/.codex-queue && CODEX_HOME=~/.codex-queue codex login
CODEX_HOME=~/.codex-queue codex mcp list
```

The second command must report no servers. Do not add a `config.toml` with `mcp_servers` to this home; the script
refuses to start if it finds one or if `codex mcp list --json` is not `[]`.

**2. Check.**

```
CODEX_LOCAL_CODEX_HOME=$HOME/.codex-queue npx tsx scripts/codex-local/pull-queue.ts --dry
```

It prints `setup OK` or a setup problem (exit 2).

**3. Run the network canary (Reviewer B's gate, below) once on this Codex CLI before enabling the schedule.**

Then run it every 5 minutes with launchd. Save as `~/Library/LaunchAgents/ai.getmindy.codex-local-queue.plist`
(replace `REPO_DIR` and `HOME_DIR`), then `launchctl load` it. launchd runs the script from whatever branch is checked out in
`REPO_DIR`, not from `origin/main` (jobs themselves always run on a fresh `origin/main` checkout), so keep that checkout on
`main` and pull it when the queue changes:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.getmindy.codex-local-queue</string>
  <key>WorkingDirectory</key><string>REPO_DIR</string>
  <key>ProgramArguments</key><array>
    <string>/bin/zsh</string><string>-lc</string>
    <string>npx tsx scripts/codex-local/pull-queue.ts --repo-dir REPO_DIR</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>CODEX_LOCAL_CODEX_HOME</key><string>HOME_DIR/.codex-queue</string>
  </dict>
  <key>StartInterval</key><integer>300</integer>
  <key>StandardOutPath</key><string>/tmp/codex-local-queue.log</string>
  <key>StandardErrorPath</key><string>/tmp/codex-local-queue.log</string>
</dict></plist>
```

Stop it with `launchctl unload` on the same file. Delete the `codex-local` label from an issue to cancel a queued job.

## v1 limits

Read-only jobs only. A build mode (draft PRs) is a later change, after read-only jobs have run cleanly. The queue
reads GitHub as the signed-in `gh` user, and every agent shares that identity, so the author check narrows who can queue
work but does not prove who did. The label (only collaborators can add one) is the second control.

## What the queue can and cannot prove (Reviewer B, #2928)

- **Secret values:** before a result is posted, the script loads the secret VALUES it can find on this Mac (the repo's `.env*` files, both Codex login files and the `gh` token) and withholds the result if any value appears in it, in addition to the secret-shaped patterns. Values shorter than 12 characters are ignored because they would match ordinary text.
- **HOME:** Codex runs with a temporary `HOME` that is deleted afterwards. The Codex login is reached only through the queue's own `CODEX_HOME`.
- **MCP servers (Reviewer A, #2928):** the read-only sandbox does not cover MCP tools, so the queue's Codex home must have none, and the script enforces it (table above). Other files readable by absolute path (an SSH key, `~/.aws`, a Vercel token) are caught only by the secret-shape patterns; that is the stated residual risk of posting results to a public repo.
- **Network:** the script cannot prove the read-only sandbox blocks network access for commands a job runs; that is a property of the installed Codex CLI, and the Codex process itself must reach the model API. Defence in depth is the allowlisted author, the read-only sandbox, a clean checkout with no `.env.local`, a minimal environment, a temporary HOME and the value scan above. Check it once per Codex CLI upgrade: queue a job that asks Codex to run `curl -sS -m 5 https://example.com` and confirm the result says it failed. If it succeeds, stop the queue.
