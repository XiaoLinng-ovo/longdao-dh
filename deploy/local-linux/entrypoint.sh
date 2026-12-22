#!/bin/sh
set -eu
cd /app
mkdir -p /data/bootstrap /data/buyin /data/chrome /data/object-storage /tmp/.X11-unix /opt/diantoushi
rm -f /data/chrome/SingletonLock /data/chrome/SingletonCookie /data/chrome/SingletonSocket /tmp/.X99-lock
if [ -f /mnt/local-assets/diantoushi.crx ] && [ ! -f /opt/diantoushi/manifest.json ]; then
  python3 - <<'PYEXT'
import io, struct, zipfile
b = open("/mnt/local-assets/diantoushi.crx", "rb").read()
if b[:4] != b"Cr24": raise SystemExit("Invalid extension package")
v, h = struct.unpack_from("<II", b, 4)
if v != 3: raise SystemExit("Only CRX3 is supported")
with zipfile.ZipFile(io.BytesIO(b[12+h:])) as z: z.extractall("/opt/diantoushi")
PYEXT
fi
export DISPLAY=:99
export BUYIN_CHROME_CHANNEL=chromium
export BUYIN_CHROME_PROFILE=/data/chrome
Xvfb :99 -screen 0 1440x900x24 -ac +extension RANDR >/tmp/xvfb.log 2>&1 &
Xvfb_PID=$!
trap 'kill "${WEB_PID:-}" "${SERVER_PID:-}" "$Xvfb_PID" "${CHROME_PID:-}" "${VNC_PID:-}" 2>/dev/null || true' EXIT TERM INT
sleep 1
set --
if [ -f /opt/diantoushi/manifest.json ]; then
  set -- --load-extension=/opt/diantoushi --disable-extensions-except=/opt/diantoushi
fi
chromium --no-sandbox --disable-dev-shm-usage --disable-gpu --disable-software-rasterizer \
  --disable-background-networking --disable-component-update --disable-default-apps --disable-sync \
  --disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints \
  --window-size=1440,900 \
  --user-data-dir=/data/chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=9223 "$@" \
  about:blank >/tmp/chromium.log 2>&1 &
CHROME_PID=$!
x11vnc -display :99 -rfbport 5900 -forever -shared -nopw -cursor arrow -quiet >/tmp/x11vnc.log 2>&1 &
VNC_PID=$!
if [ ! -f /app/.local/bootstrap/connection.json ]; then
  mkdir -p /app/.local/bootstrap
  printf '%s' '{"DATABASE_URL":"postgresql://longdao:longdao@postgres:5432/longdao","SETTINGS_ENCRYPTION_KEY":"local-docker-settings-key-2026-very-long","REDIS_URL":"redis://redis:6379/0","ENABLE_WORKERS":"true","ENABLE_VIDEO_DOWNLOADS":"true","ACCOUNT_LIFECYCLE_WORKER_ENABLED":"false","BUYIN_COLLECTOR_ENABLED":"true","BUYIN_COLLECTOR_CDP_URL":"http://127.0.0.1:9223","BUYIN_COLLECTOR_HEADLESS":"false","BUYIN_COLLECTOR_PYTHON":"/opt/buyin-venv/bin/python","ENABLE_MOCK_AI_PROVIDERS":"true","BUYIN_COLLECTOR_ROOT":"/app/爬取抖音百应","BUYIN_COLLECTOR_RUNS_DIR":"/data/buyin/runs","BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN":"true","BUYIN_COLLECTOR_PLUGIN_DOWNLOADS":"true","BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS":"true","BUYIN_PLUGIN_DESKTOP_VNC_PORT":"5900","STORAGE_PROVIDER":"minio","STORAGE_BUCKET":"longdao-local","STORAGE_ENDPOINT":"http://minio:9000","STORAGE_ACCESS_KEY":"minioadmin","STORAGE_SECRET_KEY":"minioadmin","STORAGE_REGION":"us-east-1","WEB_ORIGIN":"http://127.0.0.1:4173","API_BASE_URL":"same-origin"}' | node scripts/runtime-settings.mjs import --from=-
fi
for item in 'ENABLE_WORKERS=true' 'ENABLE_VIDEO_DOWNLOADS=true' 'ENABLE_MOCK_AI_PROVIDERS=true' 'ACCOUNT_LIFECYCLE_WORKER_ENABLED=false' 'BUYIN_COLLECTOR_ENABLED=true' 'BUYIN_COLLECTOR_CDP_URL=http://127.0.0.1:9223' 'BUYIN_COLLECTOR_LOGIN_CDP=true' 'BUYIN_COLLECTOR_HEADLESS=false' 'BUYIN_COLLECTOR_PYTHON=/opt/buyin-venv/bin/python' 'BUYIN_COLLECTOR_ROOT=/app/爬取抖音百应' 'BUYIN_COLLECTOR_RUNS_DIR=/data/buyin/runs' 'BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN=true' 'BUYIN_COLLECTOR_PLUGIN_DOWNLOADS=true' 'BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS=true' 'STORAGE_PROVIDER=minio' 'STORAGE_BUCKET=longdao-local' 'STORAGE_ENDPOINT=http://rustfs:9000' 'STORAGE_ACCESS_KEY='"$RUSTFS_ACCESS_KEY" 'STORAGE_SECRET_KEY='"$RUSTFS_SECRET_KEY" 'STORAGE_REGION=us-east-1' 'WEB_ORIGIN=http://127.0.0.1:4173' 'API_BASE_URL=same-origin'; do
  key=${item%%=*}; value=${item#*=}
  if [ -n "$value" ]; then printf '%s' "$value" | node scripts/runtime-settings.mjs set --key="$key" >/dev/null; else printf '%s' "" | node scripts/runtime-settings.mjs set --key="$key" --allow-empty >/dev/null; fi
done
npm run db:seed:server >/tmp/seed.log 2>&1 || { cat /tmp/seed.log; exit 1; }
node apps/server/dist/index.js >/tmp/server.log 2>&1 &
SERVER_PID=$!
for i in $(seq 1 60); do if curl -fsS http://127.0.0.1:4000/api/health >/tmp/health.json 2>/dev/null; then break; fi; sleep 1; done
if [ ! -s /tmp/health.json ]; then cat /tmp/server.log; exit 1; fi
PUBLIC_WEB_HOST=0.0.0.0 PUBLIC_WEB_PORT=4173 PUBLIC_API_TARGET=http://127.0.0.1:4000 node scripts/serve-public-web.mjs >/tmp/web.log 2>&1 &
WEB_PID=$!
wait "$SERVER_PID"
