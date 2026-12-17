#!/usr/bin/env bash
set -euo pipefail

exec xvfb-run -a -s '-screen 0 1366x900x24' bash -euc '
    x11vnc -localhost -nopw -forever -shared -rfbport 5900 &
    vnc_pid=$!
    websockify --web /usr/share/novnc 6080 127.0.0.1:5900 &
    proxy_pid=$!
    trap '\''kill "$vnc_pid" "$proxy_pid" 2>/dev/null || true'\'' EXIT
    timeout --signal=INT --kill-after=15s 32m bash /opt/buyin/run.sh --login
'
