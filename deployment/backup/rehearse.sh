#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/longdao-dh

stamp=${1:?Backup timestamp required}
[[ $stamp =~ ^[0-9]{8}T[0-9]{15}Z$ ]]
bundle=/data/longdao-dh/backups/$stamp
secrets=/data/longdao-dh/recovery-secrets/$stamp
(cd "$bundle" && sha256sum -c SHA256SUMS)
(cd "$secrets" && sha256sum -c SHA256SUMS)

stage=$(mktemp -d /data/longdao-dh/backups/.rehearsal.XXXXXX)
network=longdao-dh-restore-${stage##*.}
pg=$network-pg
store=$network-store
cleanup() {
    docker rm -fv "$pg" "$store" >/dev/null 2>&1 || true
    docker network rm "$network" >/dev/null 2>&1 || true
    if [[ $stage == /data/longdao-dh/backups/.rehearsal.* ]]; then rm -r -- "$stage"; fi
}
trap cleanup EXIT

api_image=$(sed -n 's/^API_IMAGE=//p' "$secrets/.env")
pg_image=$(sed -n 's/^POSTGRES_IMAGE=//p' "$secrets/.env")
store_image=$(sed -n 's/^STORAGE_IMAGE=//p' "$secrets/.env")
tar -C "$stage" -xzf "$bundle/objects.tar.gz"
mkdir "$stage/identity" "$stage/fixture"
tar -C "$stage/identity" -xzf "$secrets/identity.tar.gz"
install -o 0 -g 1000 -m 0640 "$secrets/s3.json" "$stage/s3.json"

docker network create --internal "$network" >/dev/null
docker run -d --pull never --name "$pg" --network "$network" --memory 768m --cpus 1 \
    -e POSTGRES_DB=longdao_commerce -e POSTGRES_HOST_AUTH_METHOD=trust "$pg_image" >/dev/null
docker run -d --pull never --name "$store" --network "$network" --memory 1g --cpus 1 \
    -v "$stage/s3.json:/etc/seaweedfs/s3.json:ro" "$store_image" \
    mini -dir=/data -s3.config=/etc/seaweedfs/s3.json -bucket=longdao-assets -admin.ui=false >/dev/null

ready() {
    docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d longdao_commerce >/dev/null 2>&1 &&
        docker exec "$store" nc -z -w 1 127.0.0.1 8333 >/dev/null 2>&1
}
for _ in {1..30}; do
    if ready; then break; fi
    sleep 2
done
ready
docker exec -i "$pg" pg_restore -U postgres -d longdao_commerce --no-owner --no-privileges \
    --single-transaction --exit-on-error < "$bundle/commerce.dump"

run_api() {
    docker run --rm -i --pull never --network "$network" --memory 512m --cpus 1 --user 0:0 \
        --env-file "$secrets/api.env" -e "DATABASE_URL=postgresql://postgres@$pg:5432/longdao_commerce" \
        -e "STORAGE_ENDPOINT=http://$store:8333" -v "$stage/identity:/identity:ro" \
        -v "$stage/objects:/production-backup:ro" -v "$stage/fixture:/fixture" \
        -v /opt/longdao-dh/backup/objects.mjs:/app/backup-objects.mjs:ro "$api_image" "$@"
}

run_api node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { closeDatabase, query } from './apps/server/dist/infrastructure/postgres.js';
import { assertClosureRecoveryReady } from './apps/server/dist/infrastructure/account-closure-access.js';
import { getPlatformSmtpConfig, smtpConfigurationIssues } from './apps/server/dist/modules/settings/smtp.js';

try {
  const { rows: [state] } = await query(`SELECT (SELECT count(*)::int FROM schema_migrations) AS migrations,
      EXISTS (SELECT 1 FROM platform_administrators) AS has_admin`);
  assert.ok(state.has_admin && state.migrations > 0);
  await assertClosureRecoveryReady();
  const smtp = await getPlatformSmtpConfig();
  assert.deepEqual(smtpConfigurationIssues(smtp), []);
  console.log('Restored database, administrator, identity ledger and SMTP settings. Migrations:', state.migrations);
} finally {
  await closeDatabase();
}
JS

run_api node /app/backup-objects.mjs restore /production-backup </dev/null

if [[ $(find "$stage/objects/files" -type f -print -quit) == '' ]]; then
    run_api node --input-type=module <<'JS'
import { getObjectStorage } from './apps/server/dist/infrastructure/storage.js';
await getObjectStorage().putObject({ objectKey: 'backup-rehearsal.txt', body: 'longdao backup rehearsal', mimeType: 'text/plain' });
JS
    run_api node /app/backup-objects.mjs export /fixture </dev/null
    run_api node --input-type=module <<'JS'
import { getObjectStorage } from './apps/server/dist/infrastructure/storage.js';
const storage = getObjectStorage();
await storage.deleteObject(storage.defaultBucket, 'backup-rehearsal.txt');
JS
    run_api node /app/backup-objects.mjs restore /fixture </dev/null
fi
echo 'RESTORE_REHEARSAL_PASSED'
