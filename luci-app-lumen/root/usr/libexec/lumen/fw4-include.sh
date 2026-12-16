#!/bin/sh
# SPDX-License-Identifier: MIT
# FW4 reload/restart hook for Lumen: restores table inet lumen & reconciles fw4 rules

/usr/libexec/lumen/lumen-ctl fw-heal >/dev/null 2>&1 &
exit 0
