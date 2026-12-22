#!/usr/bin/env bash
# Checks one comment on the findings issue with scripts/finding-rules.sh and marks it: 👍 passes, 👎 plus a reply is
# rejected. Run by .github/workflows/finding-check.yml with REPO, ISSUE and COMMENT_ID set.
set -euo pipefail
dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
api="repos/$REPO/issues"
gh api "$api/comments/$COMMENT_ID" --jq .body > "$dir/finding"
if bash "$(dirname "$0")/finding-rules.sh" "$dir/finding" > "$dir/why" 2>&1; then mark=+1; other=-1; else mark=-1; other=+1; fi
# An edited comment is judged again, so the earlier mark must go first: never both.
gh api "$api/comments/$COMMENT_ID/reactions?per_page=100" \
  --jq ".[] | select(.user.login == \"github-actions[bot]\" and .content == \"$other\") | .id" > "$dir/old"
while read -r id; do gh api -X DELETE "$api/comments/$COMMENT_ID/reactions/$id"; done < "$dir/old"
gh api "$api/comments/$COMMENT_ID/reactions" -f content="$mark" > /dev/null
echo "comment $COMMENT_ID: $mark"
if [ "$mark" = "-1" ]; then
  { echo "**Rejected:** https://github.com/$REPO/issues/$ISSUE#issuecomment-$COMMENT_ID"; echo
    sed 's/^/    /' "$dir/why"; echo
    echo "Put the evidence on the same line (\`file:\`, \`query:\` or \`search:\`) and edit the comment. It is checked again."; } > "$dir/reply"
  gh api "$api/$ISSUE/comments" -F body=@"$dir/reply" --jq .html_url
fi
