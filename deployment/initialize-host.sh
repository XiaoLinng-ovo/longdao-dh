#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"

data=/data/longdao-dh
if [[ $(realpath -m -- "$data") != "$data" ]]; then
    printf 'Expected a dedicated data directory at %s\n' "$data" >&2
    exit 1
fi
install -d -m 0700 "$data"
for path in postgres redis objects caddy caddy/data caddy/config runtime identity backups; do
    if [[ $(realpath -m -- "$data/$path") != "$data/$path" ]]; then
        printf 'Unexpected link at %s\n' "$data/$path" >&2
        exit 1
    fi
    if [[ ! -d "$data/$path" ]]; then
        install -d -m 0700 "$data/$path"
    fi
done
chown 1000:1000 "$data/runtime" "$data/identity"

if [[ -e .env || -e api.env ]]; then
    test -f .env && test -f api.env && test -f s3.json
    exit
fi

db_password=$(openssl rand -hex 32)
storage_password=$(openssl rand -hex 32)
release=${1:?Image release required}
{
    printf 'POSTGRES_IMAGE=postgres:17-bookworm\nREDIS_IMAGE=redis:7.4-alpine\n'
    printf 'STORAGE_IMAGE=chrislusf/seaweedfs:4.55\nCADDY_IMAGE=caddy:2-alpine\n'
    printf 'WEB_IMAGE=longdao-dh-web:%s\nAPI_IMAGE=longdao-dh-api:%s\n' "$release" "$release"
    printf 'POSTGRES_PASSWORD=%s\n' "$db_password"
} > .env

{
    printf 'NODE_ENV=production\nWEB_ORIGIN=https://dh.longdaoec.com\n'
    printf 'PUBLIC_TEST_RELEASE=%s\n' "$release"
    printf 'DATABASE_URL=postgresql://longdao:%s@postgres:5432/longdao_commerce\n' "$db_password"
    printf 'REDIS_URL=redis://redis:6379/0\nENABLE_WORKERS=false\nENABLE_VIDEO_DOWNLOADS=false\n'
    printf 'ACCOUNT_CLOSURE_ENABLED=false\nACCOUNT_LIFECYCLE_WORKER_ENABLED=false\n'
    printf 'ACCOUNT_CLOSURE_LEDGER_DIR=/identity/ledger\nACCOUNT_CLOSURE_LEDGER_ID=%s\n' "$(</proc/sys/kernel/random/uuid)"
    printf 'SETTINGS_ENCRYPTION_KEY=%s\nEMAIL_VERIFICATION_SECRET=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)"
    printf 'STORAGE_PROVIDER=minio\nSTORAGE_ENDPOINT=http://storage:8333\nSTORAGE_PUBLIC_ENDPOINT=https://dh.longdaoec.com\n'
    printf 'STORAGE_BUCKET=longdao-assets\nSTORAGE_ACCESS_KEY=longdao-storage\nSTORAGE_SECRET_KEY=%s\n' "$storage_password"
} > api.env

printf '{"identities":[{"name":"longdao-storage","credentials":[{"accessKey":"longdao-storage","secretKey":"%s"}],"actions":["Admin","Read","List","Write","Tagging"]}]}\n' "$storage_password" > s3.json
chown root:1000 s3.json
chmod 0640 s3.json
