#!/usr/bin/env bash
# Restore drill (acceptance for milestones A and A.5). Takes the newest backup (or the file given), checks its
# SHA-256, restores it into a SCRATCH Postgres built exactly like production (same image, same initdb roles with
# fresh random passwords), then runs apps/api/src/cli/restore-check.ts: migrations at code level, RLS self-check,
# no rows without tenant context, every tenant's audit chain re-hashed. The scratch container is always removed.
#   make restore-drill            (newest in ./backups)     scripts/restore-drill.sh path/to/terr-....dump
# A.5: the same drill, but the dump is fetched from S3 first.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${TERR_BACKUP_DIR:-$ROOT/backups}"
IMAGE="${TERR_PG_IMAGE:-pgvector/pgvector:pg18}"
FILE="${1:-$(ls -1t "$DIR"/terr-*.dump 2>/dev/null | head -1 || true)}"
[[ -n "$FILE" && -f "$FILE" ]] || { echo "no backup found in $DIR (run scripts/backup.sh first)" >&2; exit 1; }

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
if [[ -f "$FILE.sha256" ]]; then
  (cd "$(dirname "$FILE")" && sha256 -c "$(basename "$FILE").sha256" >/dev/null) || { echo "checksum mismatch: $FILE" >&2; exit 1; }
else
  echo "no checksum file next to $FILE" >&2
  exit 1
fi

pw() { openssl rand -hex 16; }
SU_PW="$(pw)"; OWNER_PW="$(pw)"; APP_PW="$(pw)"; SYSTEM_PW="$(pw)"
NAME="terr-restore-drill-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

START=$(date +%s)
docker run -d --name "$NAME" -p 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD="$SU_PW" -e POSTGRES_DB=terr \
  -e TERR_OWNER_PASSWORD="$OWNER_PW" -e TERR_APP_PASSWORD="$APP_PW" -e TERR_SYSTEM_PASSWORD="$SYSTEM_PW" \
  -v "$ROOT/docker/postgres/initdb:/docker-entrypoint-initdb.d:ro" "$IMAGE" >/dev/null

# Ready over TCP (the init-time server listens on the socket only, so this waits for the real start).
for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d terr >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d terr >/dev/null

# Objects end up owned by terr_owner whatever owned them at the source; grants (ACLs) are restored as dumped.
# Extensions are created by the initdb script (as superuser, like production), so their entries are skipped:
# terr_owner may not create or comment on them.
docker cp "$FILE" "$NAME:/tmp/restore.dump" >/dev/null
docker exec "$NAME" sh -c 'pg_restore -l /tmp/restore.dump | grep -v -E " (EXTENSION|COMMENT - EXTENSION) " > /tmp/restore.list'
docker exec "$NAME" pg_restore -U postgres -d terr --no-owner --role=terr_owner --exit-on-error -L /tmp/restore.list /tmp/restore.dump
RESTORED=$(date +%s)

PORT="$(docker port "$NAME" 5432/tcp | head -1 | sed 's/.*://')"
URL() { echo "postgres://$1:$2@127.0.0.1:$PORT/terr"; }
TERR_DRILL_APP_URL="$(URL terr_app "$APP_PW")" \
TERR_DRILL_SYSTEM_URL="$(URL terr_system "$SYSTEM_PW")" \
TERR_DRILL_OWNER_URL="$(URL terr_owner "$OWNER_PW")" \
TERR_DRILL_SUPERUSER_URL="$(URL postgres "$SU_PW")" \
  pnpm --silent --filter @terr/api restore:check

echo "restore drill ok: $(basename "$FILE") restored in $((RESTORED - START)) s, checked in $(( $(date +%s) - RESTORED )) s"
