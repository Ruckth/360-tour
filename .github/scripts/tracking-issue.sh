#!/usr/bin/env bash
# Keeps one open issue per problem: opens or updates it while PROBLEM is set, closes it once PROBLEM is empty.
# Needs: GH_TOKEN (issues: write), TITLE, PROBLEM, and the GITHUB_* variables Actions sets.
set -euo pipefail
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
# Only issues this bot opened: anyone can open an issue with the same title in a public repository.
issue=$(gh issue list -R "$GITHUB_REPOSITORY" --state open --author app/github-actions --search "in:title \"$TITLE\"" \
  --json number,title | jq -r --arg title "$TITLE" 'map(select(.title == $title))[0].number // empty')

if [ -z "$PROBLEM" ]; then
  [ -z "$issue" ] || gh issue close -R "$GITHUB_REPOSITORY" "$issue" -c "Passing again: $run"
  exit 0
fi

body="$PROBLEM

Latest failed run: $run

This issue closes itself after the next passing run."
if [ -n "$issue" ]; then
  gh issue edit -R "$GITHUB_REPOSITORY" "$issue" --body "$body"
else
  gh issue create -R "$GITHUB_REPOSITORY" --title "$TITLE" --body "$body"
fi
