#!/usr/bin/env bash
# SDD-339: DB-IP "IP to City Lite"(CC BY 4.0) mmdb 월 1회 갱신.
# 사용: backend/scripts/update_dbip.sh [저장경로]   (기본 backend/data/dbip-city-lite.mmdb, AI_MED_GEOIP_PATH 와 맞출 것)
# cron 예: 0 4 2 * * /path/to/backend/scripts/update_dbip.sh
# 출처 표기: "IP geolocation by DB-IP.com" — 코드 상수 DBIP_ATTRIBUTION 참조.
set -euo pipefail

DEST="${1:-${AI_MED_GEOIP_PATH:-$(cd "$(dirname "$0")/.." && pwd)/data/dbip-city-lite.mmdb}}"
mkdir -p "$(dirname "$DEST")"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 이번 달 파일이 아직 없으면(월초 지연) 지난달 파일로 시도한다.
for offset in 0 1; do
  YM="$(date -u -v-"${offset}"m +%Y-%m 2>/dev/null || date -u -d "-${offset} month" +%Y-%m)"
  URL="https://download.db-ip.com/free/dbip-city-lite-${YM}.mmdb.gz"
  if curl -fsSL --max-time 300 -o "$TMP/dbip.mmdb.gz" "$URL"; then
    gunzip -f "$TMP/dbip.mmdb.gz"
    # 빈 파일·깨진 파일로 기존 DB 를 덮어쓰지 않도록 크기 확인 후 원자적 교체
    if [ "$(wc -c < "$TMP/dbip.mmdb")" -gt 1000000 ]; then
      mv "$TMP/dbip.mmdb" "$DEST.new" && mv "$DEST.new" "$DEST"
      echo "갱신 완료: $YM → $DEST"
      exit 0
    fi
  fi
done
echo "갱신 실패: DB-IP 다운로드 불가" >&2
exit 1
