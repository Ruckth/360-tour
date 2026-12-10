#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

# SHA-256 digests from the upstream v2.7.1 GitHub release assets.
version=v2.7.1
case "$(uname -sm)" in
  "Darwin arm64")
    asset=osv-scanner_darwin_arm64
    sha256=b22c02877a811c8f78956e8643efa554932b7378f590d13f8e97d4e9448a29f3
    ;;
  "Darwin x86_64")
    asset=osv-scanner_darwin_amd64
    sha256=b8420d5485ba792626315f1bf9a5a2046e971d38eea75bf9090c38852dbc3b1b
    ;;
  "Linux aarch64")
    asset=osv-scanner_linux_arm64
    sha256=983d22fbad9724514e3fcc6acc83b5fa64c5ffa6b0d9f510028f22c1b223ff81
    ;;
  "Linux x86_64")
    asset=osv-scanner_linux_amd64
    sha256=fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8
    ;;
  *)
    printf 'No pinned OSV-Scanner binary for %s\n' "$(uname -sm)" >&2
    exit 1
    ;;
esac

# Kept between runs (CI caches this folder); the checksum is verified every time.
download_dir="${XDG_CACHE_HOME:-$HOME/.cache}/360-tour/osv-scanner/$version"
mkdir -p "$download_dir"
if ! (cd "$download_dir" && printf '%s  %s\n' "$sha256" "$asset" | shasum -a 256 --check --status 2>/dev/null); then
  curl --fail --silent --show-error --location --retry 2 --max-time 90 \
    "https://github.com/google/osv-scanner/releases/download/$version/$asset" \
    --output "$download_dir/$asset"
  (cd "$download_dir" && printf '%s  %s\n' "$sha256" "$asset" | shasum -a 256 --check)
fi
chmod +x "$download_dir/$asset"
"$download_dir/$asset" scan source --lockfile=bun.lock
