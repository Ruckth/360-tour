#!/usr/bin/env bash
# Semgrep SAST, shared by CI and `bun run audit:sast`. Rules: .semgrep/html-sinks.yml (tested against its
# fixtures first) plus the registry rule files in .semgrep/registry-rules.txt at their pinned commit.
# Writes SARIF and JSON to output/semgrep/; scripts/semgrep-gate.mjs fails on ERROR findings and on scan
# errors missing from .semgrep/known-scan-errors.json. Warnings are report-only for now.
# Runs the pinned container when Docker is up, else a local semgrep, pipx or uv.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=1.185.0
IMAGE="semgrep/semgrep:$VERSION@sha256:67518c174185a2043fdbed16c70631b79209499b3671178e7194379b48295a0d"
out=output/semgrep
rules=$out/rules
mkdir -p "$out"
rm -f "$out/scan-complete" "$out/semgrep.json" "$out/semgrep.sarif"

# git checks the fetched content against the commit; anything else in the cache is refetched.
commit=$(sed -n 's/^commit //p' .semgrep/registry-rules.txt)
if [ ! -d "$rules/.git" ] || [ "$(git -C "$rules" rev-parse HEAD)" != "$commit" ] || [ -n "$(git -C "$rules" status --porcelain)" ]; then
  rm -rf "$rules"
  git init -q "$rules"
  git -C "$rules" fetch -q --depth 1 https://github.com/semgrep/semgrep-rules.git "$commit"
  git -C "$rules" -c advice.detachedHead=false checkout -q FETCH_HEAD
fi
configs=(--config .semgrep/html-sinks.yml)
while read -r file; do
  [ -f "$rules/$file" ] || { echo "Missing registry rule file $file at $commit" >&2; exit 2; }
  configs+=(--config "$rules/$file")
done < <(grep -v -E '^(#|commit |$)' .semgrep/registry-rules.txt)

semgrep() {
  if docker info >/dev/null 2>&1; then
    docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/src" -w /src "$IMAGE" semgrep "$@"
  # A local semgrep only if it is the pinned version: the scan-error baseline is version-sensitive.
  elif type -P semgrep >/dev/null && [ "$(command semgrep --version 2>/dev/null)" = "$VERSION" ]; then command semgrep "$@"
  elif command -v pipx >/dev/null; then pipx run "semgrep==$VERSION" "$@"
  elif command -v uvx >/dev/null; then uvx "semgrep@$VERSION" "$@"
  else echo "audit:sast needs Docker, semgrep, pipx or uv" >&2; exit 2
  fi
}
semgrep --test --metrics=off --config .semgrep/html-sinks.yml .semgrep/html-sinks.tsx
# 30 s per rule and file (default 5): slow runners must not turn a complete scan into timeouts.
semgrep scan "${configs[@]}" --metrics=off --timeout 30 --sarif-output="$out/semgrep.sarif" --json-output="$out/semgrep.json" "$@"
node scripts/semgrep-gate.mjs "$out/semgrep.json" "$out/semgrep.sarif"
