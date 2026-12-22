#!/usr/bin/env bash
set -euo pipefail

# Results are read into variables, never piped into `grep -q`: with pipefail, `grep -q` stopping early makes a long
# match look like no match, and the check would be skipped.

base="origin/main"
git rev-parse --verify "$base" >/dev/null 2>&1 || base="main"

# No shared history (a shallow CI checkout) means the changed files are unknown. Unknown is a failure, not a pass.
git merge-base "$base" HEAD >/dev/null 2>&1 || { echo "cannot compare with $base: fetch full history"; exit 1; }
changed="$(git -c core.quotePath=false diff --no-renames --name-only "$base"...HEAD)"

# Customer-visible: the named paths, plus any screen or style file under src/ that is not a test.
visible="$(grep -E 'route\.ts|dashboard|alert|insight-|^src/.*\.(tsx|css)$' <<<"$changed" | grep -Ev '^src/.*\.(test|spec)\.tsx$' || true)"

if test -n "$visible"; then
  test -f proof/screen.txt || { echo "no screen proof"; exit 1; }
  # Committing the proof makes a new commit, so the proof may name an earlier commit only if nothing outside proof/
  # changed since then.
  sha="$(awk '$1 == "sha" && NF == 2 { print $2; exit }' proof/screen.txt)"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && git merge-base --is-ancestor "$sha" HEAD 2>/dev/null \
    && git diff --quiet "$sha" HEAD -- . ':(exclude)proof' \
    || { echo "proof is not this commit"; exit 1; }
  grep -q '^url https://' proof/screen.txt || { echo "no preview url"; exit 1; }
  test -f proof/screen.png || { echo "no screenshot"; exit 1; }
fi

# Lines of finding.md that match $1 but lack the marker $2.
missing() {
  { grep -Ei -- "$1" finding.md || true; } | { grep -v -- "$2" || true; }
}

if test -f finding.md; then
  test -r finding.md || { echo "cannot read finding.md"; exit 1; }
  if test -n "$(missing 'probably|chose|because' 'file:')"; then
    echo "cause has no file"
    exit 1
  fi
  if test -n "$(missing 'December|20[0-9]{2}-' 'query:')"; then
    echo "date has no query"
    exit 1
  fi
  if test -n "$(missing 'nobody|no one|unclaimed' 'search:')"; then
    echo "absence has no search"
    exit 1
  fi
fi

echo "pre-push proof ok"
exit 0
