#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/longdao-dh

root=/data/longdao-dh/backups
secret_root=/data/longdao-dh/recovery-secrets
stamp=$(date -u +%Y%m%dT%H%M%S%NZ)
install -d -m 0700 "$root" "$secret_root"
exec 9>"$root/.lock"
flock -n 9
pending=$(mktemp -d "$root/.pending-$stamp.XXXXXX")
secret_pending=''
cleanup() {
    if [[ -d $pending ]]; then rm -r -- "$pending"; fi
    if [[ -n $secret_pending && -d $secret_pending ]]; then rm -r -- "$secret_pending"; fi
}
trap cleanup EXIT
secret_pending=$(mktemp -d "$secret_root/.pending-$stamp.XXXXXX")

docker compose exec -T postgres pg_dump -U longdao -d longdao_commerce --format=custom --no-owner --no-privileges > "$pending/commerce.dump"
docker compose exec -T postgres pg_restore --list < "$pending/commerce.dump" > /dev/null
mkdir "$pending/objects"
docker compose run --rm --no-deps --pull never -T --user 0:0 \
    -v "$pending/objects:/backup" -v /opt/longdao-dh/backup/objects.mjs:/app/backup-objects.mjs:ro \
    api node /app/backup-objects.mjs export /backup
tar -C "$pending" -czf "$pending/objects.tar.gz" objects
rm -r -- "$pending/objects"
(cd "$pending" && sha256sum commerce.dump objects.tar.gz > SHA256SUMS)

install -m 0600 .env api.env s3.json "$secret_pending/"
tar -C /data/longdao-dh/identity -czf "$secret_pending/identity.tar.gz" ledger
secret_files=(.env api.env s3.json identity.tar.gz)
bootstrap=/data/longdao-dh/identity/bootstrap/connection.json
if [[ -f $bootstrap ]]; then
    install -m 0600 "$bootstrap" "$secret_pending/bootstrap.json"
    secret_files+=(bootstrap.json)
fi
(cd "$secret_pending" && sha256sum "${secret_files[@]}" > SHA256SUMS)
mv -T -- "$secret_pending" "$secret_root/$stamp"
mv -T -- "$pending" "$root/$stamp"
printf 'BACKUP_COMPLETE %s\n' "$stamp"
