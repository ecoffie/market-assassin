#!/usr/bin/env bash
# Shared helpers for the Release Bay scripts. Read-only except where a caller says otherwise.
set -euo pipefail
REPO="${RELEASE_BAY_REPO:-ecoffie/market-assassin}"
R="repos/$REPO"

pr_json() { gh api "$R/pulls/$1"; }

# Newest non-skipped `verify` run on a commit: "status/conclusion".
verify_state() {
  gh api "$R/commits/$1/check-runs?per_page=100" \
    | jq -r '[.check_runs[]|select(.name=="verify" and .conclusion!="skipped")]|sort_by(.started_at)|last|if .==null then "none" else "\(.status)/\(.conclusion)" end'
}

# Model families that built the PR, from commit trailers (space-separated, sorted, unique).
# claude: Claude-Session / Co-Authored-By: Claude …   gemini/codex: Agent-Session: …-gemini… / …codex…
build_families() {
  gh api "$R/pulls/$1/commits?per_page=100" | jq -r '.[].commit.message' | awk '
    /^Claude-Session:/ || /^Co-Authored-By: Claude/ {print "claude"}
    /^Agent-Session:/ { l=tolower($0); if (l ~ /gemini|ag-[0-9]/) print "gemini"; else if (l ~ /codex|gpt/) print "codex"; else if (l ~ /grok/) print "grok"; else if (l ~ /claude|sonnet|opus/) print "claude" }
  ' | sort -u | tr '\n' ' ' | sed 's/ $//'
}

# Review verdicts at an exact head, one per line: "<family> <APPROVED|CHANGES> <source>".
# Sources: "## Independent review (Reviewer X)" comments naming the full head SHA, and the
# Codex GitHub reviewer's state comment (commit_sha == head, status completed).
verdicts_at() {
  local n=$1 head=$2
  gh api "$R/issues/$n/comments?per_page=100" | jq -r --arg h "$head" '
    def fam(b): (b|ascii_downcase) as $l
      | if ($l|test("grok")) then "grok"
        elif ($l|test("\\*\\*model:\\*\\*[^\\n]*(codex|gpt)|reviewer b \\(codex")) then "codex"
        elif ($l|test("\\*\\*model:\\*\\*[^\\n]*gemini|\\bag-[0-9]\\b — (pass|needs)")) then "gemini"
        elif ($l|test("claude|sonnet|opus")) then "claude"
        else "unknown" end;
    .[] |
    if (.body|test("codex-review-state")) then
      (.body|capture("commit_sha.:.(?<s>[0-9a-f]{40}).,.has_any_findings.:(?<f>[a-z]+),.has_unresolved_findings.:(?<u>[a-z]+),.status.:.(?<st>[a-z]+)")?) as $c
      | select($c != null and $c.s == $h and $c.st == "completed")
      | "codex \(if $c.f == "false" then "APPROVED" else "CHANGES" end) codex-bot"
    elif ((.body|test("(?i)independent review|reviewer [ab]")) and (.body|contains($h))
          and (.body|test("^(FLIP|Routing|Nudge|Assignment|Release Bay|@codex)")|not)) then
      (.body|test("(?i)changes requested|needs changes")) as $chg
      | (.body|test("(?i)verdict[:* ]*(\\*\\*)?\\s*(✅ )?approved|— (delta )?pass\\b|\\bPASS @")) as $ok
      | select($chg or $ok)
      | "\(fam(.body)) \(if $chg then "CHANGES" else "APPROVED" end) comment-\(.id)"
    else empty end'
}

# Counting approvals: APPROVED, no later CHANGES from the same family, family not a builder.
# Prints the distinct counting families, space-separated.
counting_families() {
  local n=$1 head=$2 builders=$3
  verdicts_at "$n" "$head" | awk -v b=" $builders " '
    { last[$1]=$2 }
    END { for (f in last) if (last[f]=="APPROVED" && f!="unknown" && index(b," " f " ")==0) print f }
  ' | sort -u | tr '\n' ' ' | sed 's/ $//'
}
