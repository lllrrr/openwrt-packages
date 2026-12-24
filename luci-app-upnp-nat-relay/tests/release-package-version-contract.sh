#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKFLOW="$ROOT/.github/workflows/release.yml"
MAKEFILE="$ROOT/package/luci-app-upnp-nat-relay/Makefile"

version="$(tr -d '[:space:]' < "$ROOT/VERSION")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "FAIL: VERSION must be a semantic version, got: $version" >&2
  exit 1
}

grep -Fq 'PKG_VERSION:=$(shell cat $(dir $(realpath $(lastword $(MAKEFILE_LIST))))../../VERSION)' "$MAKEFILE" || {
  echo "FAIL: package Makefile no longer reads the repository VERSION file" >&2
  exit 1
}

grep -Fq 'cp "$GITHUB_WORKSPACE/$REPO_NAME/VERSION" ./VERSION' "$WORKFLOW" || {
  echo "FAIL: release workflow does not copy VERSION into the SDK root where the package Makefile expects it" >&2
  exit 1
}

grep -Fq 'if ! printf '\''%s\n'\'' "$package_files" | grep -q -- "$expected_tag"; then' "$WORKFLOW" || {
  echo "FAIL: release workflow does not reject packages whose filenames lack the expected version" >&2
  exit 1
}

echo "release-package-version contract: OK (VERSION=$version)"