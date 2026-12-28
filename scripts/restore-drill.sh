#!/usr/bin/env bash
# Restore drill: downloads a backup from S3 (if --from-s3 or s3://... given) or uses a local dump,
# restores into a fresh ephemeral Postgres 18 container, verifies checksum + pg_restore + RLS/audit
# invariants via restore-check (using pnpm locally or the pinned api container on the prod host).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${TERR_PG_IMAGE:-pgvector/pgvector:pg18@sha256:63e9cea029fb69c2afb405eadc3e39e40d0619028d7745d203c04fd3352d3f2d}"
COMPOSE_FILE="${TERR_COMPOSE_FILE:-$ROOT/compose.prod.yaml}"
AWS_REGION="${TERR_AWS_REGION:-eu-central-1}"
TMP_DL=""

ARG="${1:-}"
if [[ "$ARG" == "--from-s3" ]]; then
  BUCKET="${TERR_BACKUP_S3_BUCKET:?TERR_BACKUP_S3_BUCKET must be set for --from-s3}"
  LATEST=$(aws s3api list-objects-v2 --bucket "$BUCKET" --prefix "pg/terr-" --region "$AWS_REGION"     --query "sort_by(Contents[?ends_with(Key, '.dump')], &LastModified)[-1].Key" --output text)
  if [[ -z "$LATEST" || "$LATEST" == "None" ]]; then
    echo "no backup dump found in s3://$BUCKET/pg/" >&2
    exit 1
  fi
  TMP_DL=$(mktemp -d)
  BASE=$(basename "$LATEST")
  aws s3 cp "s3://$BUCKET/$LATEST" "$TMP_DL/$BASE" --region "$AWS_REGION" --only-show-errors
  aws s3 cp "s3://$BUCKET/${LATEST}.sha256" "$TMP_DL/${BASE}.sha256" --region "$AWS_REGION" --only-show-errors
  FILE="$TMP_DL/$BASE"
elif [[ "$ARG" == s3://* ]]; then
  TMP_DL=$(mktemp -d)
  BASE=$(basename "$ARG")
  aws s3 cp "$ARG" "$TMP_DL/$BASE" --region "$AWS_REGION" --only-show-errors
  aws s3 cp "${ARG}.sha256" "$TMP_DL/${BASE}.sha256" --region "$AWS_REGION" --only-show-errors
  FILE="$TMP_DL/$BASE"
elif [[ -n "$ARG" ]]; then
  FILE="$ARG"
else
  FILE="$(ls -1t "${TERR_BACKUP_DIR:-$ROOT/backups}"/terr-*.dump 2>/dev/null | head -1 || true)"
fi

if [[ -z "${FILE:-}" || ! -f "$FILE" ]]; then
  echo "no backup dump found; pass a path, s3://..., or --from-s3" >&2
  exit 1
fi

sha256check() { if command -v sha256sum >/dev/null; then sha256sum -c "$@"; else shasum -a 256 -c "$@"; fi; }
if [[ -f "$FILE.sha256" ]]; then
  (cd "$(dirname "$FILE")" && sha256check "$(basename "$FILE").sha256")
else
  echo "no checksum file next to $FILE" >&2
  exit 1
fi

pw() { openssl rand -hex 16; }
SU_PW="$(pw)"; OWNER_PW="$(pw)"; APP_PW="$(pw)"; SYSTEM_PW="$(pw)"
NAME="terr-restore-drill-$$"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  [[ -n "$TMP_DL" ]] && rm -rf "$TMP_DL" || true
}
trap cleanup EXIT

START=$(date +%s)
docker run -d --name "$NAME" -p 127.0.0.1::5432   -e POSTGRES_PASSWORD="$SU_PW" -e POSTGRES_DB=terr   -e TERR_OWNER_PASSWORD="$OWNER_PW" -e TERR_APP_PASSWORD="$APP_PW" -e TERR_SYSTEM_PASSWORD="$SYSTEM_PW"   -v "$ROOT/docker/postgres/initdb:/docker-entrypoint-initdb.d:ro" "$IMAGE" >/dev/null

for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d terr >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d terr >/dev/null

docker cp "$FILE" "$NAME:/tmp/restore.dump" >/dev/null
docker exec "$NAME" sh -c 'pg_restore -l /tmp/restore.dump | grep -v -E " (EXTENSION|COMMENT - EXTENSION) " > /tmp/restore.list'
docker exec "$NAME" pg_restore -U postgres -d terr --no-owner --role=terr_owner --exit-on-error -L /tmp/restore.list /tmp/restore.dump
RESTORED=$(date +%s)

PORT="$(docker port "$NAME" 5432/tcp | head -1 | sed 's/.*://')"
URL() { echo "postgres://$1:$2@127.0.0.1:$PORT/terr"; }

if command -v pnpm >/dev/null 2>&1 && [[ -f "$ROOT/pnpm-workspace.yaml" ]]; then
  TERR_DRILL_APP_URL="$(URL terr_app "$APP_PW")"   TERR_DRILL_SYSTEM_URL="$(URL terr_system "$SYSTEM_PW")"   TERR_DRILL_OWNER_URL="$(URL terr_owner "$OWNER_PW")"   TERR_DRILL_SUPERUSER_URL="$(URL postgres "$SU_PW")"     pnpm --silent --filter @terr/api restore:check
else
  # On the production host (no pnpm): run compiled restore-check inside the pinned api image.
  API_IMG="$(docker compose -f "$COMPOSE_FILE" config --images | grep '/terr/api' | head -n 1)"
  docker run --rm --network host     -e TERR_DRILL_APP_URL="$(URL terr_app "$APP_PW")"     -e TERR_DRILL_SYSTEM_URL="$(URL terr_system "$SYSTEM_PW")"     -e TERR_DRILL_OWNER_URL="$(URL terr_owner "$OWNER_PW")"     -e TERR_DRILL_SUPERUSER_URL="$(URL postgres "$SU_PW")"     "$API_IMG" node dist/cli/restore-check.js
fi

echo "restore drill ok: $(basename "$FILE") restored in $((RESTORED - START)) s, checked in $(( $(date +%s) - RESTORED )) s"
