#!/bin/bash
# Cursor beforeShellExecution hook: an agent may not run `gh pr ready` while a required check on the PR head is not green.
# The enforcing control is .github/workflows/undraft-guard.yml (it returns the PR to draft whatever clicked "ready"); this
# hook only stops the agent earlier, with the reason, so it never leaves draft in the first place.
#
# Cheap by design: every shell command passes through here, so anything that is not an undraft returns before any node
# or network work. It FAILS OPEN on its own errors (no token, no network, odd input); only a clear "a required check is
# not green" (undraft-guard.ts --check exits 1) denies.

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

printf '%s' "$command" | grep -Eq '(^|[;&|[:space:]])gh[[:space:]]+pr[[:space:]]+ready([[:space:]]|$)' || allow
printf '%s' "$command" | grep -Eq -- '--undo' && allow

pr=$(printf '%s' "$command" | grep -Eo 'gh[[:space:]]+pr[[:space:]]+ready[[:space:]]+[^;&|]*' | grep -Eo '(^|[[:space:]])[0-9]+([[:space:]]|$)' | head -1 | tr -d '[:space:]')
root=$(git rev-parse --show-toplevel 2>/dev/null) || allow
[ -n "$pr" ] || pr=$(gh pr view --json number -q .number 2>/dev/null)
[ -n "$pr" ] || allow

out=$(cd "$root" && npx --no-install tsx scripts/release/undraft-guard.ts --check "$pr" 2>&1)
rc=$?
if [ "$rc" -eq 1 ]; then
  deny "$out"
fi
allow
