#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail
cd "$(dirname "$0")/.."

for file in post-install root/etc/init.d/easynet root/usr/lib/easynet/{control,et-start}; do
    test -x "$file"
    sh -n "$file"
done
for file in scripts/*.sh; do
    bash -n "$file"
done
node --test tests/*.test.mjs

if command -v ucode >/dev/null; then
    # Exercise the real pure functions without loading UCI or changing a router.
    model=root/usr/lib/easynet/model.uc
    {
        echo "'use strict';"
        sed -n '/^function check(/p; /^function parse(/,/^}/p; /^function poolSlices(/,/^}/p; /^function branchPlans(/,/^}/p' "$model"
        cat tests/routes.uc
    } | ucode -
elif [[ "${REQUIRE_UCODE:-0}" == 1 ]]; then
    echo "ucode required but not found" >&2
    exit 1
else
    echo "SKIP: install ucode to run the route planner tests."
fi
