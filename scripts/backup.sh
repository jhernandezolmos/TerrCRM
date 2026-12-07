#!/usr/bin/env bash
# Logical backup (milestone A; nightly on the host). pg_dump custom format via the SAME Postgres image as the
# server (no client/server version skew), plus a SHA-256 file and a manifest. Keeps the newest $TERR_BACKUP_KEEP.
#   Local / CI:  TERR_BACKUP_DATABASE_URL=postgres://... scripts/backup.sh
#   Host:        scripts/backup.sh            (no URL: dumps the Compose `postgres` service)
# On AWS (A.5) the files then go to the private, versioned S3 bucket; WAL archiving is configured there.
# Backups contain personal data: the directory is created 0700 and is gitignored. Never prints the URL.
set -euo pipefail

DIR="${TERR_BACKUP_DIR:-./backups}"
KEEP="${TERR_BACKUP_KEEP:-14}"
IMAGE="${TERR_PG_IMAGE:-pgvector/pgvector:pg18}"

umask 077
mkdir -p "$DIR"
DIR="$(cd "$DIR" && pwd)"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="terr-$TS"
FILE="$DIR/$NAME.dump"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

START=$(date +%s)
if [[ -n "${TERR_BACKUP_DATABASE_URL:-}" ]]; then
  # Streams to stdout: no bind mount, so no file-ownership surprises between host and container.
  docker run --rm -i --network host -e PGURL="$TERR_BACKUP_DATABASE_URL" "$IMAGE" sh -c 'pg_dump --format=custom "$PGURL"' > "$FILE"
  VERSION="$(docker run --rm "$IMAGE" pg_dump --version)"
else
  docker compose exec -T postgres pg_dump -U postgres -d terr --format=custom > "$FILE"
  VERSION="$(docker compose exec -T postgres pg_dump --version)"
fi

BYTES=$(wc -c < "$FILE" | tr -d ' ')
if [[ "$BYTES" -lt 1024 ]]; then
  echo "backup is suspiciously small ($BYTES bytes): $FILE" >&2
  exit 1
fi
(cd "$DIR" && sha256 "$NAME.dump" > "$NAME.dump.sha256")
cat > "$DIR/$NAME.json" <<JSON
{"file":"$NAME.dump","created_at":"$TS","bytes":$BYTES,"sha256":"$(cut -d' ' -f1 "$DIR/$NAME.dump.sha256")","pg_dump":"$VERSION","seconds":$(( $(date +%s) - START ))}
JSON

# Retention: newest $KEEP dumps (14 daily locally; on S3 lifecycle rules add 8 weekly, HANDOVER-aws §3.2).
ls -1t "$DIR"/terr-*.dump | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f "$old" "$old.sha256" "${old%.dump}.json"
done

echo "backup ok: $FILE ($BYTES bytes)"
