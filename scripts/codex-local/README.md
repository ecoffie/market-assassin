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
| The script posts the result, not Codex, after a secret scan; a secret-shaped result is withheld, emails are removed | `redact()` |
| The CLI refuses to start if `codex exec` lacks `--sandbox` or `--output-last-message` | `checkCodexCli()` |

The repository is public: job text and results are public. Never put a secret in a job.

## Install (once, on the Mac)

Needs `gh` signed in, the `codex` CLI signed in, `node`, and a checkout of the repo. Check first:

```
npx tsx scripts/codex-local/pull-queue.ts --dry
```

Then run it every 5 minutes with launchd. Save as `~/Library/LaunchAgents/ai.getmindy.codex-local-queue.plist`
(replace `REPO_DIR`), then `launchctl load` it:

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

- **Secret values:** before a result is posted, the script loads the secret VALUES it can find on this Mac (the repo's `.env*` files and the Codex login file) and withholds the result if any value appears in it, in addition to the secret-shaped patterns. Values shorter than 12 characters are ignored because they would match ordinary text.
- **HOME:** Codex runs with a temporary `HOME` that is deleted afterwards. The Codex login is reached only through an explicit `CODEX_HOME`.
- **Network:** the script cannot prove the read-only sandbox blocks network access for commands a job runs; that is a property of the installed Codex CLI, and the Codex process itself must reach the model API. Defence in depth is the allowlisted author, the read-only sandbox, a clean checkout with no `.env.local`, a minimal environment, a temporary HOME and the value scan above. Check it once per Codex CLI upgrade: queue a job that asks Codex to run `curl -sS -m 5 https://example.com` and confirm the result says it failed. If it succeeds, stop the queue.
