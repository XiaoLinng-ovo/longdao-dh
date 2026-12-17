#!/usr/bin/env bash
set -euo pipefail
umask 077
exec flock -n -E 75 /data/browser.lock \
    python /opt/buyin/buyin_hot_video.py --out-dir /data/output "$@"
