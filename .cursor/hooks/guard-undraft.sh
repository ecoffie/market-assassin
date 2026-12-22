#!/bin/bash
# Cursor beforeShellExecution hook: an agent may not run `gh pr ready` while a required check on the PR head is not green.
# The enforcing control is .github/workflows/undraft-guard.yml (it returns the PR to draft whatever clicked "ready"); this
# hook only stops the agent earlier, with the reason, so it never leaves draft in the first place.
#
# Cheap by design: every shell command passes through here, so anything that is not an undraft returns before any node
# or network work. A `gh pr ready` whose PR cannot be identified is denied (the check is the point of the hook). It
# FAILS OPEN on its own errors after that (no token, no network: undraft-guard.ts --check exits 3); only a clear "a
# required check is not green" (exit 1) denies.

set -u
input=$(cat)
allow() { echo '{"permission":"allow"}'; exit 0; }

case "$input" in
  *"pr ready"*|*markPullRequestReadyForReview*) ;;
  *) allow ;;
esac

command=$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).command||""))}catch{}})' 2>/dev/null)
[ -n "$command" ] || allow

deny() {
  printf '{"permission":"deny","user_message":%s,"agent_message":%s}\n' "$(printf '%s' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))')" "$(printf '%s' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))')"
  exit 2
}

if printf '%s' "$command" | grep -Eq 'markPullRequestReadyForReview'; then
  deny "Undrafting by GraphQL is blocked: run \`gh pr ready <number>\` instead, so the required checks on the head are verified first (scripts/release/undraft-guard.ts)."
fi

root=$(git rev-parse --show-toplevel 2>/dev/null) || allow

# One segment per command in a chain (`a && gh pr ready 1 ; gh pr ready 2`): each `gh pr ready` is judged on its own,
# and `--undo` only excuses the segment it is in.
segments=$(printf '%s' "$command" | tr ';&|' '\n\n\n')
while IFS= read -r seg; do
  printf '%s' "$seg" | grep -Eq '(^|[[:space:]])gh[[:space:]]+pr[[:space:]]+ready([[:space:]]|$)' || continue
  printf '%s' "$seg" | grep -Eq -- '(^|[[:space:]])--undo([[:space:]]|$)' && continue
  args=$(printf '%s' "$seg" | sed -E 's/.*gh[[:space:]]+pr[[:space:]]+ready//')
  target=""
  skip=0
  for tok in $args; do
    if [ "$skip" -eq 1 ]; then skip=0; continue; fi
    case "$tok" in
      --repo|-R) skip=1 ;;
      -*) ;;
      *) target="$tok"; break ;;
    esac
  done
  target=${target//\"/}; target=${target//\'/}
  pr=""
  case "$target" in
    "") pr=$(gh pr view --json number -q .number 2>/dev/null) ;;
    *[!0-9]*)
      pr=$(printf '%s' "$target" | grep -Eo '/pull/[0-9]+' | grep -Eo '[0-9]+' | head -1)
      [ -n "$pr" ] || pr=$(gh pr view "$target" --json number -q .number 2>/dev/null) ;;
    *) pr="$target" ;;
  esac
  # A `gh pr ready` whose PR cannot be identified is not allowed through: the check is the point of the hook.
  [ -n "$pr" ] || deny "Could not tell which pull request \`gh pr ready ${target}\` marks ready, so its required checks could not be verified. Pass the PR number: \`gh pr ready <number>\`."
  out=$(cd "$root" && npx --no-install tsx scripts/release/undraft-guard.ts --check "$pr" 2>&1)
  rc=$?
  [ "$rc" -eq 1 ] && deny "$out"
done <<< "$segments"
allow
