#!/usr/bin/env bash
# The proof gate (Eric, 2026-12-22). .githooks/pre-push runs it first; run it yourself before sending finding.md.
# A failing check is the result. proof/ and finding.md are gitignored: a commit cannot contain its own SHA, and
# this repository is public while proof/screen.png is a signed-in screen.

# customer-visible files: routes, dashboard, alerts, anything rendered
# fail closed: a diff that cannot be read is not "nothing changed"
changed="$(git diff --name-only origin/main...HEAD)" || { echo "cannot read what changed"; exit 1; }
if printf '%s\n' "$changed" | grep -Eq 'route\.ts|dashboard|alert|insight-|page\.tsx|src/components/'; then
  test -f proof/screen.txt || { echo "no screen proof"; exit 1; }
  grep -q "^sha $(git rev-parse HEAD)$" proof/screen.txt || { echo "proof is not this commit"; exit 1; }
  grep -q '^url https://' proof/screen.txt || { echo "no preview url"; exit 1; }
  test -f proof/screen.png || { echo "no screenshot"; exit 1; }
fi

# a finding cannot go out with a naked cause, a typed date, or an unsearched absence
if test -f finding.md; then
  grep -Ei 'probably|chose|because' finding.md | grep -v 'file:' && { echo "cause has no file"; exit 1; }
  grep -E 'December|20[0-9]{2}-' finding.md | grep -v 'query:' && { echo "date has no query"; exit 1; }
  grep -Ei 'nobody|no one|unclaimed' finding.md | grep -v 'search:' && { echo "absence has no search"; exit 1; }
fi
exit 0
