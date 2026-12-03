# Pipeline watcher

A deterministic check (no model) for the gaps between agents. It runs on the owner's Mac, reads GitHub as the signed-in
`gh` user, and posts only when something is stale. Rules (unit-tested): `src/lib/pipeline-watch/rules.ts`. Wiring:
`scripts/pipeline-watch/watch.ts`.

| Rule | Fires when | Waiting on |
|---|---|---|
| `ready-unreviewed` | a ready PR with a `lane:*` label has no "Independent review" at its current head for 1 hour; the nudge is addressed "Assignment for Grok <name> —" | the lane's primary reviewer (`lane:data` Reviewer B, `lane:mrr-ask` Grok MRR, `lane:app-design` Reviewer A) |
| `no-lane-label` | a ready PR in the pipeline has no `lane:*` label for 1 hour | Max |
| `required-change-open` | any review at the current head asked for changes 1 hour ago and no new "Max —" handoff has answered it | Max wakes the builder (a PR comment does not reach a Claude builder; use send_message) |
| `approved-not-advanced` | an approving review at the current head, no request for changes at it, nothing posted for 2 hours | Max: LOW/MEDIUM to the train; HIGH needs a second review and the owner's OK on the exact SHA |
| `codex-unresolved` | Codex Cloud completed a review of the CURRENT head, its machine-readable status says it has unresolved findings, and 4 hours have passed with no newer "Max —" handoff that mentions Codex | the builder |

**Known limitation:** with no "Max —" handoff comment, the waiting clock falls back to the PR's last update, so any push, comment or label resets it (the watcher's own nudge never counts as a handoff). A handoff comment gives a precise clock.

Only PRs that entered the pipeline are watched: not a draft, updated in the last 7 days, no `no-watch` label, and either a
lane label or a "Max —" handoff comment. The old backlog is out of scope. Production serving main and stale-PR triage
are separate monitors. The watcher also lists Codex Local pull-queue jobs stuck in `codex-local-running` over 30 minutes.

## What it does when a rule fires

- One comment per PR per run, addressed "Max —", with the findings. It repeats at most every 6 hours and at most 3 times
  per (rule, PR, head); a hidden marker stops a repeat even if the state file is lost. At most 5 nudges per run.
- One rolling issue, "Pipeline watch" (label `pipeline-watch`), updated in place only when its content changes. Orbital
  or a person can read it.
- It runs as the shared `ecoffie` identity on purpose: Max's listeners ignore bot comments, so an Action's nudge would
  not wake him. With nothing stale it makes read calls and no writes.

## Run and install

```
npx tsx scripts/pipeline-watch/watch.ts --dry      # prints findings and the summary; writes nothing
```

Every 15 minutes with launchd. Save as `~/Library/LaunchAgents/ai.getmindy.pipeline-watch.plist` (replace `REPO_DIR`),
then `launchctl load` it:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.getmindy.pipeline-watch</string>
  <key>WorkingDirectory</key><string>REPO_DIR</string>
  <key>ProgramArguments</key><array>
    <string>/bin/zsh</string><string>-lc</string>
    <string>npx tsx scripts/pipeline-watch/watch.ts</string>
  </array>
  <key>StartInterval</key><integer>900</integer>
  <key>StandardOutPath</key><string>/tmp/pipeline-watch.log</string>
  <key>StandardErrorPath</key><string>/tmp/pipeline-watch.log</string>
</dict></plist>
```

Stop it with `launchctl unload`. Add the `no-watch` label to a PR to exclude it. Needs the Mac on and `gh` signed in.

**Notes (Grok MRR review of #2938):** PR titles are untrusted, so every at-sign is removed from a title before it goes into a nudge or the summary. Bot comments (Vercel, Codex) never count as a PR moving after an approval. A re-handoff at the same head with no push wakes no reviewer; the watcher does not flag that yet.
