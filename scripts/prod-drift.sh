#!/usr/bin/env bash
# Production drift check, run daily by .github/workflows/prod-drift.yml (see the header there).
# Needs: GH_TOKEN, REPO, MAX_DAYS, TITLE, BOT, GITHUB_SERVER_URL, GITHUB_RUN_ID; a full-history checkout of main.
set -euo pipefail
now=$(date +%s) since='' problem=''
held() { git show "$1:vercel.json" 2>/dev/null | jq -r '.git.deploymentEnabled.main == false' 2>/dev/null; }

if [ "$(held HEAD)" = true ]; then
  # The current hold started at the oldest commit of the newest unbroken run of held revisions.
  for c in $(git log --first-parent --format=%H -- vercel.json); do
    [ "$(held "$c")" = true ] || break
    since=$(git show -s --format=%cI "$c")
  done
  problem="Production auto-deploy has been held since ${since%%T*}. \`vercel.json\` sets \`git.deploymentEnabled.main\` to \`false\`, so merges to \`main\` never reach production on their own. Finish what the hold waits for (see DEPLOYMENT.md), deploy, then remove the hold."
else
  # A standalone assignment, so an API failure stops the run instead of reading as "no deployments".
  deploys=$(gh api --paginate "repos/$REPO/deployments?environment=Production&per_page=100" --jq '.[] | "\(.id):\(.sha)"')
  prod=''
  for d in $deploys; do
    state=$(gh api "repos/$REPO/deployments/${d%%:*}/statuses?per_page=1" --jq '.[0].state // ""')
    if [ "$state" = success ]; then prod=${d#*:}; break; fi
  done
  head=$(git rev-parse HEAD)
  if [ -z "$prod" ]; then
    problem="No successful Production deployment record exists. Check the Production builds in Vercel."
  elif ! git merge-base --is-ancestor "$prod" HEAD 2>/dev/null; then
    problem="Production runs \`${prod:0:8}\`, which is not on \`main\`. Check the Production deployments in Vercel."
  else
    # Age from the oldest undeployed commit on main's own (first-parent) line: when it landed on main.
    first=$(git rev-list --first-parent "$prod..HEAD" | tail -n 1)
    if [ -n "$first" ]; then
      since=$(git show -s --format=%cI "$first")
      problem="Production runs \`${prod:0:8}\`, and \`main\` is **$(git rev-list --count "$prod..HEAD") commits** ahead of it since ${since%%T*}. Auto-deploy is on, so check the failed or skipped Production builds in Vercel.

Compare: https://github.com/$REPO/compare/$prod...$head"
    fi
  fi
fi

# A problem without a start date (no usable deployment record) alerts at once.
age=0 days=''
[ -z "$since" ] || { age=$(( now - $(date -d "$since" +%s) )); days=$(( age / 86400 )); }
echo "Problem: ${problem:-none}; days: ${days:-n/a}"
issue=$(gh issue list -R "$REPO" --state open --author "$BOT" --search "in:title \"$TITLE\"" --json number,title \
  | jq -r --arg title "$TITLE" 'map(select(.title == $title))[0].number // empty')
if [ -z "$problem" ] || { [ -n "$since" ] && [ "$age" -le $(( MAX_DAYS * 86400 )) ]; }; then
  [ -z "$issue" ] || gh issue close -R "$REPO" "$issue" -c "Production is no longer behind main."
  exit 0
fi

note=''
[ -z "$days" ] || note="Age: **$days days** (limit $MAX_DAYS). "
body="$problem

${note}Updated by the [Production drift workflow]($GITHUB_SERVER_URL/$REPO/actions/runs/$GITHUB_RUN_ID), which closes this issue once production catches up."
if [ -n "$issue" ]; then gh issue edit -R "$REPO" "$issue" --body "$body"; else gh issue create -R "$REPO" --title "$TITLE" --body "$body"; fi
echo "::error::$TITLE${days:+ ($days days)}"
exit 1
