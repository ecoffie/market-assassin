#!/usr/bin/env bash
# The skill as a command that fails the push (Eric, 2026-12-22). One script, two callers:
#   .githooks/pre-push                      before the tests and before anything leaves the machine
#   .github/workflows/pre-push-proof.yml    the same script on GitHub, which --no-verify cannot skip
# By hand: bash scripts/pre-push-proof.sh
#
# proof/ and finding.md are git-ignored: a commit cannot contain its own sha, and this repository is public. GitHub
# therefore fills proof/ from the PR body first; `node scripts/prepush-screen-proof.mjs --from-pr <N>` does it here.
# Its own shell on purpose: under the hook's `pipefail`, `grep -q` closing the pipe early made a large diff read as
# "nothing matched", and the check was skipped.

changed="$(git diff --name-only origin/main...HEAD)" || { echo "cannot read the diff against origin/main"; exit 1; }

# tests, docs, scripts, admin pages and scheduled routes can carry these names, but there is no customer screen to show
changed="$(printf '%s\n' "$changed" | node "$(dirname "$0")/prepush-screen-proof.mjs" --can-be-seen)" || { echo "cannot tell which files a customer sees"; exit 1; }

# customer-visible files: routes, dashboard, alerts, anything rendered
if printf '%s\n' "$changed" | grep -Eq 'route\.ts|dashboard|alert|insight-'; then
  test -f proof/screen.txt || { echo "no screen proof"; exit 1; }
  grep -q "^sha $(git rev-parse HEAD)$" proof/screen.txt || { echo "proof is not this commit"; exit 1; }
  grep -q '^url https://' proof/screen.txt || { echo "no preview url"; exit 1; }
  test -f proof/screen.png || { echo "no screenshot"; exit 1; }
fi

# a finding cannot go out with a naked cause, a typed date, or an unsearched absence
if test -f finding.md; then bash "$(dirname "$0")/finding-rules.sh" finding.md || exit 1; fi

# the same proof in the PR body, where reviewers see it; the preview must run this commit and the picture be newer
# than it. Also covers pages, components and libraries behind them, whose names the pattern above does not match.
exec node "$(dirname "$0")/prepush-screen-proof.mjs" "$@"
