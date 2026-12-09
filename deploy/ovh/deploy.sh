#!/usr/bin/env bash
# OVH 에서 실행: sudo /srv/moa/deploy.sh <커밋>   (/srv/moa/app 에 해당 커밋 소스가 있어야 함)
# 이미지 빌드 → NAS 마운트 확인 → 마이그레이션(추가만) → 컨테이너 교체 → 헬스 확인
set -euo pipefail
REV="${1:?commit}"
cd /srv/moa
mountpoint -q /srv/moa/nas/uploads || mount /srv/moa/nas/uploads
mountpoint -q /srv/moa/nas/uploads || { echo "NAS(/srv/moa/nas/uploads) 미마운트 — 중단"; exit 1; }
APP_REV="$REV" docker compose build
APP_REV="$REV" docker compose run --rm --no-deps moa node migrate.mjs
APP_REV="$REV" docker compose up -d
echo "$REV" > /srv/moa/CURRENT
for i in $(seq 1 30); do
  s=$(docker inspect -f '{{.State.Health.Status}}' moa 2>/dev/null || true)
  [ "$s" = healthy ] && { echo "moa healthy ($REV)"; exit 0; }
  sleep 2
done
echo "헬스체크 실패 — docker logs moa 확인"; exit 1
