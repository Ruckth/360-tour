#!/usr/bin/env bash
set -euo pipefail

base=${1:?Pass the base commit SHA}
head=${2:?Pass the head commit SHA}
range="$head"

# A newly created branch has no before SHA. A force push may require fetching it.
if [[ "$base" != 0000000000000000000000000000000000000000 ]]; then
  if ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    git fetch --no-tags origin "$base"
  fi
  range="$base..$head"
fi

exec gitleaks git --redact --log-opts="$range"
