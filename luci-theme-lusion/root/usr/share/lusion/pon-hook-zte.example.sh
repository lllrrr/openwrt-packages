#!/bin/sh
# Optional explicit hook for ZTE zte-ponctl devices.
# Lusion already auto-probes zte-ponctl via /usr/libexec/lusion-pon-zte when
# /etc/lusion/pon-hook.sh and pon.json are absent; install this hook only if
# you want to override the auto probe or pin the legacy hook behaviour.
#
# Install:
#   cp /usr/share/lusion/pon-hook-zte.example.sh /etc/lusion/pon-hook.sh
#   chmod +x /etc/lusion/pon-hook.sh
#
exec /usr/libexec/lusion-pon-zte
