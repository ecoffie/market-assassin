#!/usr/bin/env bash
set -euo pipefail

# Judges what is COMMITTED, because that is what a push sends. finding.md is also read from the working tree, because a
# finding can be sent without being committed.
#
# Results are read into variables or files, never piped into `grep -q`: with pipefail, `grep -q` stopping early makes a
# long match look like no match, and the check would be skipped.

#
# --draft is for the pre-push hook (Eric, 2026-12-22, "Allow draft pushes"): a preview exists only after a push, so
# missing or stale screen proof is a warning there. Everything else still fails. GitHub runs this without --draft, so
# its check stays red until the proof is committed.

fail() { echo "$1"; exit 1; }

draft=no
case "$#:${1:-}" in 0:) ;; 1:--draft) draft=yes ;; *) fail "unknown option: $*" ;; esac
owed=""
# Screen proof that is missing or out of date. Returns only for a draft push, and whatever proof is there is still
# checked after it.
no_proof() { test "$draft" = yes || fail "$1"; owed="${owed:-$1}"; }

# Plain bytes, so that a stray character cannot change what a pattern matches.
export LC_ALL=C

top="$(git rev-parse --show-toplevel 2>/dev/null)" && test -n "$top" || fail "not in a git repository"
cd "$top"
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

# Customer-visible: the named paths, all code behind pages and components, screen and style files, published text, and
# the shared code that decides what search and the maps show. Other shared code under src/lib is NOT covered.
visible_paths='^src/.*(route\.ts|dashboard|alert|insight-)|^src/(app|components)/.*\.[cm]?[jt]s$'
visible_paths+='|^src/.*\.(tsx|jsx|css|scss|html)$|^src/content/|^public/.*\.(html|css|js)$'
visible_paths+='|^src/lib/(search|opportunities|discovery|maps|recompete|saved-searches)/'
# Never customer-visible: tests, fixtures and documents. Published text under src/content is added back below.
hidden_paths='\.(test|spec)\.[cm]?[jt]sx?$|(^|/)__(tests|fixtures|mocks|snapshots)__/|^tests/|^docs/|^tasks/|\.mdx?$'
visible="$(grep -E "$visible_paths" <<<"$changed" | grep -Ev "$hidden_paths" || true)"
published="$(grep -E '^src/content/.*\.mdx?$' <<<"$changed" || true)"

check_screen() {
  local sha url
  if git show "$head:proof/screen.txt" 2>/dev/null | tr -d '\r' >"$tmp/screen.txt"; then
    # Committing the proof makes a new commit, so the proof may name an earlier commit only if nothing outside proof/
    # changed since then.
    sha="$(awk '$1 == "sha" && NF == 2 { print $2; exit }' "$tmp/screen.txt")"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && git merge-base --is-ancestor "$sha" "$head" 2>/dev/null \
      && git diff --quiet "$sha" "$head" -- . ':(exclude)proof' \
      || no_proof "proof is not this commit"
    url='^url https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:[0-9]+)?([/?#][^[:space:]]*)?$'
    test -n "$(grep -E "$url" "$tmp/screen.txt" || true)" || fail "no preview url"
  else
    no_proof "no screen proof"
  fi
  git show "$head:proof/screen.png" >"$tmp/screen.png" 2>/dev/null || { no_proof "no screenshot"; return 0; }
  command -v node >/dev/null || fail "cannot check the screenshot: node is not installed"
  node - "$tmp/screen.png" <<'JS' >/dev/null 2>&1 || fail "screenshot is not a readable PNG at least 300 by 300"
// Decodes the whole image: every block's checksum and order, then the pixel data, which must fill the stated size
// exactly.
const { inflateSync } = require('node:zlib')
const png = require('node:fs').readFileSync(process.argv[2])
const need = (ok) => { if (!ok) process.exit(1) }
const crc = (bytes) => {
  let c = ~0
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0) }
  return ~c >>> 0
}
need(png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
const blocks = []
let at = 8
while (at < png.length) {
  const end = at + 8 + png.readUInt32BE(at)
  need(crc(png.subarray(at + 4, end)) === png.readUInt32BE(end))
  blocks.push({ type: png.toString('latin1', at + 4, at + 8), data: png.subarray(at + 8, end) })
  at = end + 4
}
// One header, a palette at most once, the image data in one run, one end. Blocks whose name starts with a small letter
// are optional extras and may sit anywhere between.
const order = blocks.map((b) => (/^[a-z]/.test(b.type) ? 'x' : { IHDR: 'H', PLTE: 'P', IDAT: 'D', IEND: 'E' }[b.type] ?? '?'))
need(/^Hx*(Px*)?D+x*E$/.test(order.join('')) && blocks.at(-1).data.length === 0)
const header = blocks[0].data
need(header.length === 13)
const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)]
const [depth, color, compression, filter, interlaced] = header.subarray(8)
const [channels, depths] = {
  0: [1, [1, 2, 4, 8, 16]], 2: [3, [8, 16]], 3: [1, [1, 2, 4, 8]], 4: [2, [8, 16]], 6: [4, [8, 16]],
}[color] ?? [0, []]
need(width >= 300 && height >= 300 && width * height <= 2e8 && depths.includes(depth))
need(compression === 0 && filter === 0 && interlaced <= 1)
const palette = blocks.find((b) => b.type === 'PLTE')?.data.length ?? 0
need(palette % 3 === 0 && palette <= 768 && (color !== 3 || palette > 0))
const passes = interlaced
  ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
  : [[0, 0, 1, 1]]
const pixels = inflateSync(Buffer.concat(blocks.filter((b) => b.type === 'IDAT').map((b) => b.data)))
let offset = 0
for (const [x, y, dx, dy] of passes) {
  const row = 1 + Math.ceil((Math.ceil((width - x) / dx) * channels * depth) / 8)
  for (let line = y; line < height; line += dy) { need(pixels[offset] <= 4); offset += row }
}
need(offset === pixels.length)
JS
}
if test -n "$visible$published"; then check_screen; fi

# Each claim and its evidence must be on the same line. "May" and "March" are also ordinary words, so they count as
# dates only with a capital and beside a number.
word='(^|[^[:alpha:]])'
end='([^[:alpha:]]|$)'
cause="probably|because|${word}chose$end"
cause_proof='file:[[:space:]]*[^[:space:]:]+:[0-9]+'
months='january|february|april|june|july|august|september|october|november|december'
short='(jan|feb|apr|jun|jul|aug|sept?|oct|nov|dec)\.?'
day='(^|[^0-9.])([12]?[0-9]|3[01])(st|nd|rd|th)?'
date="20[0-9]{2}-|[0-9]{1,2}/[0-9]{1,2}/[0-9]{2}|$word($months)$end|$word$short [0-9]|$day $short$end"
date_word="$word(May|March|Mar\.?) [0-9]|$day (May|March|Mar\.?)$end"
date_proof='query:[[:space:]]*[^[:space:]].*result:[[:space:]]*[^[:space:]]'
absence='nobody|no one|unclaimed'
absence_proof='search:[[:space:]]*[^[:space:]].*output:[[:space:]]*[^[:space:]]'
blank='query:[[:space:]]*result:|search:[[:space:]]*output:'

# Lines of standard input that lack the evidence $1.
lacking() { grep -aEiv -- "$1" || true; }

check_finding() {
  test -z "$({ grep -aEi -- "$cause" "$1" || true; } | lacking "$cause_proof")" || fail "cause has no file and line"
  test -z "$({ grep -aEi -- "$date" "$1" || true; } | lacking "$date_proof")" || fail "date has no query and result"
  test -z "$({ grep -aE -- "$date_word" "$1" || true; } | lacking "$date_proof")" || fail "date has no query and result"
  test -z "$({ grep -aEi -- "$absence" "$1" || true; } | lacking "$absence_proof")" \
    || fail "absence has no search and output"
  test -z "$(grep -aEi -- "$blank" "$1" || true)" || fail "a query or search is blank"
}

kind="$(git cat-file -t "$head:finding.md" 2>/dev/null || true)"
if test -n "$kind"; then
  test "$kind" = blob || fail "cannot read finding.md"
  git show "$head:finding.md" >"$tmp/finding.md"
  check_finding "$tmp/finding.md"
fi
if test -e finding.md || test -L finding.md; then
  test -f finding.md && test -r finding.md || fail "cannot read finding.md"
  check_finding finding.md
fi

if test -n "$owed"; then
  echo "WARNING: $owed. Draft push only: the GitHub check stays red, and this must not be undrafted or merged, until proof/ is committed."
  exit 0
fi
echo "pre-push proof ok"
exit 0
