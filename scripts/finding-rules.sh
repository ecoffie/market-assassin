#!/usr/bin/env bash
# A finding cannot go out with a naked cause, a typed date, or an unsearched absence (Eric, 2026-12-22).
# The one copy of the rules. Callers: scripts/pre-push-proof.sh (finding.md) and .github/workflows/finding-check.yml
# (every comment on the findings issue). It checks that the evidence is named, not that it is right.
# Usage: bash scripts/finding-rules.sh <file>
f="${1:-}"; { test -r "$f" && test ! -d "$f"; } || { echo "cannot read the finding"; exit 1; }
bad=0
grep -Ei 'probably|chose|because' "$f" | grep -v 'file:' && { echo "cause has no file"; bad=1; }
grep -E 'December|20[0-9]{2}-' "$f" | grep -v 'query:' && { echo "date has no query"; bad=1; }
grep -Ei 'nobody|no one|unclaimed' "$f" | grep -v 'search:' && { echo "absence has no search"; bad=1; }
exit $bad
