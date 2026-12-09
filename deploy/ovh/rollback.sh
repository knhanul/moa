#!/usr/bin/env bash
# OVH 안에서만 되돌리기 (Alibaba 는 해지 예정이라 사용하지 않음)
#   sudo /srv/moa/rollback.sh image <이전태그>      앱만 이전 이미지로 (DB·파일 그대로)
#   sudo /srv/moa/rollback.sh db <백업폴더>          moa DB 를 백업 덤프로 되돌림 (현재 DB 는 먼저 덤프해 둠)
set -euo pipefail
cd /srv/moa
case "${1:-}" in
  image)
    TAG="${2:?tag}"; docker image inspect "local/moa:$TAG" >/dev/null
    APP_REV="$TAG" docker compose up -d --no-build; echo "$TAG" > CURRENT; echo "앱을 $TAG 로 되돌림";;
  db)
    DIR="${2:?backup dir}"; test -s "$DIR/moa.dump"
    SAFE=/var/backups/moa/pre-rollback-$(date +%Y%m%d-%H%M%S); mkdir -p "$SAFE"; chmod 700 "$SAFE"
    docker exec nuni-db pg_dump -U postgres -d moa -Fc > "$SAFE/moa.dump"
    docker stop moa
    docker exec nuni-db psql -U postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE moa" -c "CREATE DATABASE moa OWNER moa"
    docker exec -i nuni-db pg_restore -U moa -d moa --no-owner --no-acl < "$DIR/moa.dump"
    docker start moa; echo "DB 를 $DIR 로 되돌림 (직전 상태: $SAFE)";;
  *) sed -n '2,5p' "$0"; exit 1;;
esac
