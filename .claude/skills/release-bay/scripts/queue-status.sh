#!/usr/bin/env bash
# What's ready: one line per open, non-draft PR (or the PR numbers given).
# READY = verify green + mergeable clean + enough counting reviews at the exact head
# (HIGH needs 2 distinct non-builder families; pass --tier N=LOW|MEDIUM to need 1).
source "$(dirname "$0")/lib.sh"
declare -A TIER
args=()
for a in "$@"; do case $a in --tier) ;; *=LOW|*=MEDIUM|*=HIGH) TIER[${a%%=*}]=${a#*=} ;; *) args+=("$a") ;; esac; done
if [ ${#args[@]} -eq 0 ]; then
  mapfile -t args < <(gh api "$R/pulls?state=open&per_page=100" | jq -r '.[]|select(.draft==false and (.labels|map(.name)|index("no-auto-merge")|not))|.number')
fi
printf '%-6s %-9s %-10s %-9s %-15s %-15s %s\n' PR HEAD VERIFY MERGE BUILT-BY COUNTING STATUS
for n in "${args[@]}"; do
  j=$(pr_json "$n"); head=$(jq -r .head.sha <<<"$j"); ms=$(jq -r .mergeable_state <<<"$j")
  [ "$ms" = unknown ] && { sleep 2; ms=$(pr_json "$n" | jq -r .mergeable_state); }
  v=$(verify_state "$head"); b=$(build_families "$n"); c=$(counting_families "$n" "$head" "$b")
  need=2; [ "${TIER[$n]:-HIGH}" != HIGH ] && need=1
  got=$(wc -w <<<"$c"); chg=$(verdicts_at "$n" "$head" | awk '$2=="CHANGES"{print $1}' | sort -u | tr '\n' ',' | sed 's/,$//')
  st=READY; why=()
  [ "$v" = completed/success ] || { st=WAIT; why+=("verify $v"); }
  [ "$ms" = clean ] || { st=WAIT; why+=("merge $ms"); }
  [ -n "$chg" ] && { st=WAIT; why+=("changes:$chg"); }
  [ "$got" -ge "$need" ] || { st=WAIT; why+=("reviews $got/$need"); }
  printf '%-6s %-9s %-10s %-9s %-15s %-15s %s\n' "#$n" "${head:0:8}" "${v#completed/}" "$ms" "${b:-?}" "${c:--}" "$st${why:+ (${why[*]})}"
done
