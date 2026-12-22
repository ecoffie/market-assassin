#!/usr/bin/env bash
set -euo pipefail

base="origin/main"
git rev-parse --verify "$base" >/dev/null 2>&1 || base="main"

if git diff --name-only "$base"...HEAD | grep -Eq 'route\.ts|dashboard|alert|insight-'; then
  test -f proof/screen.txt || { echo "no screen proof"; exit 1; }
  grep -q "^sha $(git rev-parse HEAD)$" proof/screen.txt || { echo "proof is not this commit"; exit 1; }
  grep -q '^url https://' proof/screen.txt || { echo "no preview url"; exit 1; }
  test -f proof/screen.png || { echo "no screenshot"; exit 1; }
fi

if test -f finding.md; then
  if grep -Ei 'probably|chose|because' finding.md | grep -qv 'file:'; then
    echo "cause has no file"
    exit 1
  fi
  if grep -E 'December|20[0-9]{2}-' finding.md | grep -qv 'query:'; then
    echo "date has no query"
    exit 1
  fi
  if grep -Ei 'nobody|no one|unclaimed' finding.md | grep -qv 'search:'; then
    echo "absence has no search"
    exit 1
  fi
fi

echo "pre-push proof ok"
exit 0
