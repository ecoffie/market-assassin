#!/usr/bin/env bash
set -euo pipefail

# Judges what is COMMITTED, because that is what a push sends. finding.md is also read from the working tree, because a
# finding can be sent without being committed.
#
# Results are read into variables or files, never piped into `grep -q`: with pipefail, `grep -q` stopping early makes a
# long match look like no match, and the check would be skipped.

fail() { echo "$1"; exit 1; }

cd "$(git rev-parse --show-toplevel)"
tmp="$(mktemp -d)" && test -n "$tmp" || fail "cannot make a temporary folder"
trap 'rm -rf "$tmp"' EXIT

base="origin/main"
git rev-parse --verify "$base" >/dev/null 2>&1 || base="main"

# GitHub checks out a test merge of main and the PR. The proof is for the PR's own head, so judge that. Only an exact
# automatic merge onto main counts: a merge with hand edits is judged whole.
head="HEAD"
if git rev-parse --verify 'HEAD^2' >/dev/null 2>&1 && git merge-base --is-ancestor 'HEAD^1' "$base" 2>/dev/null; then
  auto="$(git merge-tree --write-tree 'HEAD^1' 'HEAD^2' 2>/dev/null || true)"
  if test "$auto" = "$(git rev-parse 'HEAD^{tree}')"; then head="HEAD^2"; fi
fi

# No shared history (a shallow CI checkout) means the changed files are unknown. Unknown is a failure, not a pass.
git merge-base "$base" "$head" >/dev/null 2>&1 || fail "cannot compare with $base: fetch full history"
changed="$(git diff -z --no-renames --name-only "$base...$head" | tr '\0' '\n')"

# Customer-visible: the named paths, screen and style files, published text, and the shared code that decides what
# search and the maps show. Other shared code under src/lib is NOT covered.
visible_paths='route\.ts|dashboard|alert|insight-'
visible_paths+='|^src/.*\.(tsx|jsx|css|scss|html)$|^src/content/|^public/.*\.(html|css|js)$'
visible_paths+='|^src/lib/(search|opportunities|discovery|maps|recompete|saved-searches)/'
# Never customer-visible: tests, fixtures and documents. Published text under src/content is added back below.
hidden_paths='\.(test|spec)\.[cm]?[jt]sx?$|(^|/)__(tests|fixtures|mocks|snapshots)__/|^tests/|^docs/|^tasks/|\.mdx?$'
visible="$(grep -E "$visible_paths" <<<"$changed" | grep -Ev "$hidden_paths" || true)"
published="$(grep -E '^src/content/.*\.mdx?$' <<<"$changed" || true)"

if test -n "$visible$published"; then
  git show "$head:proof/screen.txt" >"$tmp/screen.txt" 2>/dev/null || fail "no screen proof"
  # Committing the proof makes a new commit, so the proof may name an earlier commit only if nothing outside proof/
  # changed since then.
  sha="$(awk '$1 == "sha" && NF == 2 { print $2; exit }' "$tmp/screen.txt")"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && git merge-base --is-ancestor "$sha" "$head" 2>/dev/null \
    && git diff --quiet "$sha" "$head" -- . ':(exclude)proof' \
    || fail "proof is not this commit"
  url='^url https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:[0-9]+)?([/?#][^[:space:]]*)?$'
  test -n "$(grep -E "$url" "$tmp/screen.txt" || true)" || fail "no preview url"
  git show "$head:proof/screen.png" >"$tmp/screen.png" 2>/dev/null || fail "no screenshot"
  # A PNG starts with a fixed signature and an IHDR block holding a width and height, and ends with an IEND block.
  start="$(od -An -v -tx1 -N24 "$tmp/screen.png" | tr -d ' \n')"
  end="$(tail -c 12 "$tmp/screen.png" | od -An -v -tx1 | tr -d ' \n')"
  [[ "$start" =~ ^89504e470d0a1a0a0000000d49484452([0-9a-f]{8})([0-9a-f]{8})$ ]] \
    && test "${BASH_REMATCH[1]}" != 00000000 && test "${BASH_REMATCH[2]}" != 00000000 \
    && test "$end" = 0000000049454e44ae426082 \
    || fail "screenshot is not a PNG image"
fi

# Each claim and its evidence must be on the same line. "May" and "March" are also ordinary words, so they count as
# dates only beside a number.
cause='probably|chose|because'
cause_proof='file:[[:space:]]*[^[:space:]:]+:[0-9]+'
word='(^|[^[:alpha:]])'
months='january|february|april|june|july|august|september|october|november|december'
short='(jan|feb|mar|march|apr|may|jun|jul|aug|sept?|oct|nov|dec)\.?'
date="20[0-9]{2}-|[0-9]{1,2}/[0-9]{1,2}/[0-9]{2}|$word($months)([^[:alpha:]]|\$)"
date+="|$word$short [0-9]|[0-9](st|nd|rd|th)? $short([^[:alpha:]]|\$)"
date_proof='query:[[:space:]]*[^[:space:]].*result:[[:space:]]*[^[:space:]]'
absence='nobody|no one|unclaimed'
absence_proof='search:[[:space:]]*[^[:space:]].*output:[[:space:]]*[^[:space:]]'

# Lines of file $1 that match $2 but lack the evidence $3.
missing() {
  { grep -aEi -- "$2" "$1" || true; } | { grep -aEv -- "$3" || true; }
}

check_finding() {
  test -z "$(missing "$1" "$cause" "$cause_proof")" || fail "cause has no file and line"
  test -z "$(missing "$1" "$date" "$date_proof")" || fail "date has no query and result"
  test -z "$(missing "$1" "$absence" "$absence_proof")" || fail "absence has no search and output"
}

if git cat-file -e "$head:finding.md" 2>/dev/null; then
  git show "$head:finding.md" >"$tmp/finding.md"
  check_finding "$tmp/finding.md"
fi
if test -e finding.md; then
  test -f finding.md && test -r finding.md || fail "cannot read finding.md"
  check_finding finding.md
fi

echo "pre-push proof ok"
exit 0
