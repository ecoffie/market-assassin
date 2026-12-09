#!/usr/bin/env bash
# SHA-guarded merge of ONE PR, only after Eric's own-words "merge N" in the Release Bay chat.
# Usage: merge.sh <PR> <full-head-sha> --eric "<Eric's exact words>" [--tier LOW|MEDIUM|HIGH]
# Refuses unless: head == sha, not draft, mergeable clean, newest verify success, no open
# CHANGES at the head, and enough counting reviews (HIGH: 2 distinct families that did not
# build it; LOW/MEDIUM: 1). Then merges with sha=, waits for main's Vercel deploy and checks
# getmindy.ai. Never deploys, never touches production otherwise. One PR per run.
source "$(dirname "$0")/lib.sh"
n=$1; sha=$2; shift 2; eric=""; tier=HIGH
while [ $# -gt 0 ]; do case $1 in --eric) eric=$2; shift 2;; --tier) tier=$2; shift 2;; *) echo "unknown arg $1"; exit 2;; esac; done
[ ${#sha} -eq 40 ] || { echo "REFUSED: give the full 40-char head SHA"; exit 2; }
grep -Eiq "merge[^0-9]*\b$n\b" <<<"$eric" || { echo "REFUSED: --eric must quote Eric's own words naming #$n"; exit 2; }

wait_main() {
  for _ in $(seq 1 60); do
    s=$(gh api "$R/commits/main/status" --jq '[.statuses[]|select(.context=="Vercel")|.state][0]')
    [ "$s" = success ] && return 0
    case $s in failure|error) echo "MAIN DEPLOY $s: STOP"; return 1;; esac
    sleep 20
  done; echo "main deploy timeout"; return 1
}

wait_main || exit 1
j=$(pr_json "$n"); head=$(jq -r .head.sha <<<"$j"); draft=$(jq -r .draft <<<"$j"); ms=$(jq -r .mergeable_state <<<"$j")
[ "$ms" = unknown ] && { sleep 3; ms=$(pr_json "$n" | jq -r .mergeable_state); }
[ "$head" = "$sha" ] || { echo "REFUSED: head moved to $head (re-review and re-ask Eric)"; exit 1; }
[ "$draft" = false ] || { echo "REFUSED: draft"; exit 1; }
[ "$ms" = clean ] || { echo "REFUSED: mergeable_state=$ms"; exit 1; }
v=$(verify_state "$sha"); [ "$v" = completed/success ] || { echo "REFUSED: verify $v"; exit 1; }
b=$(build_families "$n")
chg=$(verdicts_at "$n" "$sha" | awk '$2=="CHANGES"{print $1}' | sort -u | tr '\n' ' ')
c=$(counting_families "$n" "$sha" "$b"); got=$(wc -w <<<"$c"); need=2; [ "$tier" != HIGH ] && need=1
# A family whose newest verdict is APPROVED cleared its own earlier CHANGES; only block on families still at CHANGES.
open=""; for f in $chg; do grep -qw "$f" <<<"$c" || open="$open $f"; done
[ -z "${open// }" ] || { echo "REFUSED: CHANGES REQUESTED open from:$open"; exit 1; }
[ "$got" -ge "$need" ] || { echo "REFUSED: counting reviews $got/$need at $sha (built by: ${b:-unknown}; counting: ${c:-none})"; exit 1; }
echo "#$n OK to merge: tier=$tier built-by=${b:-?} counting=[$c] verify=success eric=\"$eric\""
r=$(gh api -X PUT "$R/pulls/$n/merge" -f sha="$sha" -f merge_method=merge --jq .sha) || { echo "MERGE FAILED"; exit 1; }
echo "#$n merged=$r"
sleep 15; wait_main && echo "main deploy success $(gh api "$R/commits/main" --jq .sha)"
curl -s -o /dev/null -w "getmindy.ai %{http_code}\n" https://getmindy.ai/
