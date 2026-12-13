#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
version=2.6.4
target=x86_64-unknown-linux-musl
sha256=352c0866da709415a837405a6ce4f51b8dfae27e5d5c1da1fb4d8f7338e46795
work="$repo/.build"
archive=${EASYTIER_ARCHIVE:-"$work/EasyTier-$version.tar.gz"}
mkdir -p "$work" "$repo/vendor"
if [[ ! -f "$archive" ]]; then
    if [[ -n "${EASYTIER_ARCHIVE:-}" ]]; then
        echo "Missing archive: $archive" >&2
        exit 1
    fi
    curl --proto '=https' -fsSL --retry 3 \
        "https://codeload.github.com/EasyTier/EasyTier/tar.gz/refs/tags/v$version" \
        -o "$archive.part"
    mv "$archive.part" "$archive"
fi
printf '%s  %s\n' "$sha256" "$archive" | sha256sum -c -
# Extract clean sources on every run. Keep the Cargo target cache.
stage=$(mktemp -d "$work/src.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tar -xzf "$archive" -C "$stage"
cd "$stage/EasyTier-$version"
# Keep the parent plugin commit out of the upstream version string.
export GIT_CEILING_DIRECTORIES="$work"
cmp LICENSE "$repo/vendor/LICENSE.EasyTier"
export CARGO_TARGET_DIR="$work/target"
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=musl-gcc
export CC_x86_64_unknown_linux_musl=musl-gcc
export CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=12
export CARGO_PROFILE_RELEASE_STRIP=symbols CARGO_PROFILE_RELEASE_OPT_LEVEL=2
cargo build --release --locked --target "$target" --package easytier \
    --bin easytier-core --bin easytier-cli -j "${JOBS:-4}"
for name in easytier-core easytier-cli; do
    install -m 0755 "$CARGO_TARGET_DIR/$target/release/$name" "$repo/vendor/$name"
    sha256sum "$repo/vendor/$name"
done
