#!/usr/bin/env bash
#
# Regression for scripts/pre-push-proof.sh. Every case runs the real script in a throwaway git repository.
#
# Run:                    bash tests/pre-push-proof.test.sh
# Against another copy:   PROOF_SCRIPT=/path/to/old.sh bash tests/pre-push-proof.test.sh

set -uo pipefail

# Hermetic fixtures: see "Rules for any test that CREATES or MUTATES git repositories" in
# docs/agents/release-and-worktrees.md.
unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE \
      GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR \
      GIT_PREFIX GIT_NAMESPACE GIT_CEILING_DIRECTORIES
i=0; while [ $i -lt 64 ]; do unset "GIT_CONFIG_KEY_$i" "GIT_CONFIG_VALUE_$i"; i=$((i+1)); done
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

die() { echo "  ✗ CONTAINMENT: $1" >&2; exit 2; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)" || die "cannot find the repository"
SCRIPT="${PROOF_SCRIPT:-$ROOT/scripts/pre-push-proof.sh}"
[ -f "$SCRIPT" ] || die "no script at $SCRIPT"

TMP_RAW="$(mktemp -d "${TMPDIR:-/tmp}/proof-test-XXXXXX")" || die "mktemp failed"
[ -n "$TMP_RAW" ] && [ -d "$TMP_RAW" ] || die "mktemp gave no usable directory"
TMP="$(cd "$TMP_RAW" && pwd -P)" || die "cannot enter the temporary directory"
case "$TMP" in */proof-test-??????) ;; *) die "unexpected path $TMP" ;; esac
[ -z "$(ls -A "$TMP")" ] || die "$TMP is not empty"
trap 'rm -rf "$TMP"' EXIT

passed=0; failed=0; n=0

# A new repository whose origin/main holds one commit, on branch "work".
repo() {
  n=$((n+1)); R="$TMP/r$n"
  mkdir "$R" || die "cannot create $R"
  cd "$R" || die "cannot enter $R"
  git init -q -b main . || die "git init failed"
  [ "$(git rev-parse --show-toplevel)" = "$R" ] || die "git is not using $R"
  echo a >a; save a
  git update-ref refs/remotes/origin/main HEAD
  git checkout -q -b work
}
save() { git add -A && git commit -qm "$1" || die "commit failed in $PWD"; }
put() { mkdir -p "$(dirname "$1")" && echo "${2:-x}" >"$1" || die "cannot write $1"; }
# makepng <file> [kind]: a 300x300 PNG. The first four kinds are valid; each other kind is broken in the named way.
makepng() {
  node - "$1" "${2:-rgb}" <<'JS' || die "cannot make a PNG"
const { deflateSync } = require('node:zlib')
const [file, kind] = process.argv.slice(2)
const crc = (bytes) => {
  let c = ~0
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0) }
  return ~c >>> 0
}
const block = (type, data = Buffer.alloc(0)) => {
  const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4)
  size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body))
  if (kind === 'wrong checksum' && type === 'IDAT') sum[0] ^= 1
  return Buffer.concat([size, body, sum])
}
// [color type, channels, bit depth]
const [color, channels, depth] = {
  rgba: [6, 4, 8], palette: [3, 1, 8], 'no palette': [3, 1, 8], 'rgb 1-bit': [2, 3, 1], 'rgba 4-bit': [6, 4, 4],
}[kind] ?? [2, 3, 8]
const side = kind === 'single pixel' ? 1 : 300
const header = Buffer.alloc(13)
header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4)
header[8] = depth; header[9] = color
header[10] = kind === 'compression 99' ? 99 : 0
header[11] = kind === 'filter 99' ? 99 : 0
header[12] = { interlaced: 1, 'interlace 2': 2 }[kind] ?? 0
// Interlaced: seven passes, as [columns, rows], each row led by a filter byte.
const passes = header[12]
  ? [[38, 38], [37, 38], [75, 37], [75, 75], [150, 75], [150, 150], [300, 150]]
  : [[side, kind === 'too few pixels' ? 10 : side]]
const size = passes.reduce((sum, [w, h]) => sum + h * (1 + Math.ceil((w * channels * depth) / 8)), 0)
const data = deflateSync(Buffer.alloc(size))
const parts = [Buffer.from('89504e470d0a1a0a', 'hex'), block('IHDR', kind === 'short header' ? header.subarray(0, 10) : header)]
if (kind === 'palette') parts.push(block('PLTE', Buffer.alloc(3)))
if (kind === 'split image data') parts.push(block('IDAT', data.subarray(0, 9)), block('tEXt', Buffer.from('a')), block('IDAT', data.subarray(9)))
else if (kind !== 'no image data') parts.push(block('tEXt', Buffer.from('a')), block('IDAT', data))
parts.push(block('IEND', kind === 'data in the end block' ? Buffer.from('a') : undefined))
require('node:fs').writeFileSync(file, Buffer.concat(parts))
JS
}
makepng "$TMP/good.png"
png() { mkdir -p proof && cp "$TMP/good.png" proof/screen.png || die "cannot write the PNG"; }
proof() { png; printf 'sha %s\nurl %s\n' "${1:-$(git rev-parse HEAD)}" "${2:-https://preview.example.com/app}" >proof/screen.txt; }
# want <exit code> <text the output must contain> <name> [script options]
want() {
  local out code
  out="$(bash "$SCRIPT" "${@:4}" 2>&1)"; code=$?
  if [ "$code" = "$1" ] && [[ "$out" == *"$2"* ]]; then passed=$((passed+1)); printf '  ✓ %s\n' "$3"
  else failed=$((failed+1)); printf '  ✗ %s: wanted exit %s "%s", got exit %s "%s"\n' "$3" "$1" "$2" "$code" "$out"; fi
}
OK="pre-push proof ok"

echo "Which changes need a screenshot"
needs() { repo; put "$1"; save x; want 1 "no screen proof" "needs proof: $1"; }
free() { repo; put "$1"; save x; want 0 "$OK" "no proof needed: $1"; }
needs src/app/api/x/route.ts
needs src/app/x/page.tsx
needs src/app/globals.css
needs src/app/opportunity-map/template.html
needs src/content/institute/paper.md
needs src/lib/search/query-intent.ts
needs src/lib/opportunities/map-data.ts
needs src/lib/discovery/sql.ts
needs src/lib/alerts/send.ts
needs src/app/opportunity-map/template-html.ts
needs src/app/opportunity-map/login-modal.ts
needs src/components/public-site/pricing/faqs.ts
needs "src/app/é \"q\"/page.tsx"
free note.md
free docs/alerts-dashboard.md
free tasks/alert-plan.md
free src/components/dashboard/README.md
free src/lib/billing/x.ts
free scripts/audit-ops-alert-delivery.mjs
free scripts/benchmarks-dashboard/build-data.cjs
free supabase/migrations/20260101_alert_log.sql
free src/app/api/alerts/preferences/x.unit.test.ts
free src/lib/search/x.spec.ts
free src/app/x/page.unit.test.tsx
free src/app/dashboard/__fixtures__/a.html
repo; put src/app/x/page.tsx; put src/app/x/page.test.tsx; save x; want 1 "no screen proof" "a test beside a screen does not hide the screen"
repo; put src/app/x/page.tsx; for i in $(seq 6000); do echo >"zz_long_file_name_padding_padding_$i"; done; save x
want 1 "no screen proof" "a screen among 6,000 changed files"
repo; put src/app/x/page.tsx; save x; git update-ref refs/remotes/origin/main HEAD; git rm -q src/app/x/page.tsx; save x
want 1 "no screen proof" "a deleted screen"

echo "What counts as proof"
screen() { repo; put src/app/x/page.tsx; save x; }
screen; proof; want 1 "no screen proof" "proof not committed"
save proof; want 0 "$OK" "proof committed"
rm -r proof; want 0 "$OK" "committed proof, later deleted from the folder only"
git checkout -q -- proof; cd src || die "no src"; want 0 "$OK" "run from a subfolder"
cd "$R" || die "no $R"; git checkout -q --detach; want 0 "$OK" "detached HEAD with proof"
put src/app/x/page.tsx y; save y; want 1 "proof is not this commit" "screen changed after the proof"
screen; git checkout -q --detach; want 1 "no screen proof" "detached HEAD without proof"
screen; proof "$(git rev-parse origin/main)"; save p; want 1 "proof is not this commit" "proof names an older commit"
screen; proof 0123456789012345678901234567890123456789; save p; want 1 "proof is not this commit" "proof names an unknown commit"
screen; proof "$(git rev-parse --short HEAD)"; save p; want 1 "proof is not this commit" "proof names a short sha"
for u in "" "https://" "https://x" "http://preview.example.com" "https:///app" "https://a.example.com two"; do
  screen; proof; printf 'sha %s\nurl %s\n' "$(git rev-parse HEAD)" "$u" >proof/screen.txt; save p
  want 1 "no preview url" "bad url: '$u'"
done
screen; proof; rm proof/screen.png; save p; want 1 "no screenshot" "no screenshot"
BAD="not a readable PNG"
screen; proof; : >proof/screen.png; save p; want 1 "$BAD" "empty screenshot"
screen; proof; echo text >proof/screen.png; save p; want 1 "$BAD" "text named .png"
screen; proof; head -c 60 "$TMP/good.png" >proof/screen.png; save p; want 1 "$BAD" "cut-off PNG"
for k in "no image data" "too few pixels" "wrong checksum" "single pixel" "no palette" "short header" "compression 99" \
  "filter 99" "interlace 2" "rgb 1-bit" "rgba 4-bit" "data in the end block" "split image data"; do
  screen; proof; makepng proof/screen.png "$k"; save p; want 1 "$BAD" "broken PNG: $k"
done
for k in rgba palette interlaced; do screen; proof; makepng proof/screen.png $k; save p; want 0 "$OK" "good PNG: $k"; done
screen; proof; printf 'sha %s\r\nurl https://preview.example.com\r\n' "$(git rev-parse HEAD)" >proof/screen.txt; save p
want 0 "$OK" "proof with Windows line endings"

echo "GitHub checkouts"
# GitHub's test merge: first parent is main, second is the PR head.
ci_merge() {
  git checkout -q --detach origin/main; put "${1:-m}" m; save "main moved"
  git update-ref refs/remotes/origin/main HEAD
  git merge -q --no-ff -m merge work || die "merge failed"
}
screen; proof; save p; ci_merge; want 0 "$OK" "test merge after main moved, with proof"
screen; ci_merge; want 1 "no screen proof" "test merge without proof"
screen; proof; save p; put src/app/x/page.tsx y; save y; ci_merge; want 1 "proof is not this commit" "test merge with old proof"
screen; proof; save p; ci_merge; put src/app/x/page.tsx hand; git add -A; git commit -q --amend --no-edit
want 1 "proof is not this commit" "merge with a hand edit is judged whole"
repo; put note.md; save x; ci_merge src/app/x/page.tsx
want 0 "$OK" "a screen changed only on main is not this PR's"
screen; proof; save p; git clone -q --depth 1 --branch work "file://$R" "$TMP/shallow" || die "clone failed"
cd "$TMP/shallow" || die "no clone"; want 1 "fetch full history" "shallow clone"
repo; git checkout -q --orphan other; save x; want 1 "fetch full history" "no shared history"

echo "finding.md"
finding() { repo; printf '%b\n' "$2" >finding.md; want "$1" "$3" "$2"; }
finding 0 'All fine' "$OK"
finding 1 'It probably broke' "cause has no"
finding 1 'because file:' "cause has no"
finding 1 'because file: a.ts' "cause has no"
finding 0 'because file: src/a.ts:3' "$OK"
finding 0 'It chose wrong file:src/a.ts:3' "$OK"
finding 1 'because file: a.ts:1\nbecause of luck' "cause has no"
finding 1 'On 2026-12-22 it ran' "date has no"
finding 1 '2026-12-22 query:' "date has no"
finding 1 '2026-12-22 query: result: 1' "date has no"
finding 1 '2026-12-22 query: select 1 result:' "date has no"
finding 0 '2026-12-22 query: select 1 result: 1' "$OK"
for d in December 'January 5' 'Mar 3' '3 May' '4th Oct' 'Sept. 9' 'since July' '12/22/2026'; do finding 1 "Ran $d" "date has no"; done
finding 1 'Ran 3rd March' "date has no"
finding 1 'Ran May 3' "date has no"
finding 1 'Ran \xff December' "date has no"
for l in 'It may decode a march order; 16/33' 'Step 1 may fail under load' 'HTTP 500 may occur' 'PR #3638 may break' \
  'The customer-chosen NAICS filter worked' 'Because of X (File: src/a.ts:3)' 'Ran 2026-12-22 (Query: select 1; Result: 1)' \
  'Nobody has it (Search: gh pr list; Output: none)'; do finding 0 "$l" "$OK"; done
finding 1 '2026-12-22 query: result: 1 result: 2' "is blank"
finding 1 'unclaimed search: output: none output: none' "is blank"
finding 1 'Nobody claimed it' "absence has no"
finding 1 'nobody search:' "absence has no"
finding 1 'unclaimed search: gh pr list output:' "absence has no"
finding 0 'No one has it search: gh pr list output: none' "$OK"
repo; echo 'because of luck' >finding.md; save x; rm finding.md; want 1 "cause has no" "a committed finding, deleted from the folder only"
repo; mkdir finding.md; want 1 "cannot read" "finding.md is a folder"
repo; put finding.md/sub.txt 'because of luck'; save x; rm -r finding.md; want 1 "cannot read" "a committed finding.md folder"
repo; ln -s nothing.md finding.md; want 1 "cannot read" "finding.md is a broken link"
mkdir "$TMP/plain" && cd "$TMP/plain" || die "no plain folder"; want 1 "not in a git repository" "outside a repository"
repo; for i in $(seq 20000); do echo "because of luck $i"; done >finding.md; want 1 "cause has no" "20,000 bad lines"

echo "Draft pushes (--draft, used by the pre-push hook)"
D="Draft push only"
# both <text> <name>: the hook lets this commit through with a warning, and GitHub fails the same commit.
both() { want 0 "WARNING: $1. $D" "hook warns: $2" --draft; want 1 "$1" "GitHub fails: $2"; }
repo; put src/app/x/page.tsx; save x; both "no screen proof" "no proof"
screen; proof; save p; put src/app/x/page.tsx y; save later; both "proof is not this commit" "stale proof"
screen; proof; rm proof/screen.png; save p; both "no screenshot" "no screenshot"
screen; proof; save p; want 0 "$OK" "hook accepts good proof" --draft
free_draft() { repo; put docs/x.md; save x; want 0 "$OK" "hook: no proof needed" --draft; }; free_draft
screen; proof; makepng proof/screen.png "wrong checksum"; save p; want 1 "$BAD" "hook stops: broken screenshot" --draft
screen; proof "" "http://x"; save p; want 1 "no preview url" "hook stops: bad preview address" --draft
# Out-of-date or half-missing proof is still checked for what is there.
later() { save p; put src/app/x/page.tsx later; save later; }
screen; proof; echo text >proof/screen.png; later; want 1 "$BAD" "hook stops: stale proof, broken screenshot" --draft
screen; proof "" "http://x"; later; want 1 "no preview url" "hook stops: stale proof, bad preview address" --draft
screen; proof; rm proof/screen.png; later; want 0 "WARNING: proof is not this commit" "hook warns: stale proof, no screenshot" --draft
screen; mkdir proof; echo text >proof/screen.png; save p; want 1 "$BAD" "hook stops: broken screenshot, no screen.txt" --draft
screen; png; save p; both "no screen proof" "screenshot without screen.txt"
repo; put src/app/x/page.tsx; put finding.md 'because of luck'; save x
want 1 "cause has no file and line" "hook stops: finding failure behind missing proof" --draft
repo; put src/app/x/page.tsx; save x; git update-ref -d refs/remotes/origin/main; git checkout -q --orphan alone; save y; git branch -D main -q
want 1 "cannot compare with" "hook stops: unknown changes" --draft
repo; want 1 "unknown option" "a mistyped option" --drafts

echo "$passed passed, $failed failed"
[ "$failed" = 0 ] && [ "$passed" -gt 0 ]
