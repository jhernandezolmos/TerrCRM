#!/usr/bin/env bash
# Logical backup (nightly on the host). pg_dump custom format via the SAME Postgres image as the
# server (no client/server version skew), plus a SHA-256 file and a manifest. Keeps the newest $TERR_BACKUP_KEEP.
#   Local / CI:  TERR_BACKUP_DATABASE_URL=postgres://... scripts/backup.sh
#   Host:        TERR_COMPOSE_FILE=/opt/terr/compose.prod.yaml TERR_BACKUP_S3_BUCKET=... scripts/backup.sh
# Backups contain personal data: the directory is created 0700 and is gitignored. Never prints the URL.
set -euo pipefail

DIR="${TERR_BACKUP_DIR:-./backups}"
KEEP="${TERR_BACKUP_KEEP:-14}"
IMAGE="${TERR_PG_IMAGE:-pgvector/pgvector:pg18@sha256:63e9cea029fb69c2afb405eadc3e39e40d0619028d7745d203c04fd3352d3f2d}"
COMPOSE_FILE="${TERR_COMPOSE_FILE:-compose.yaml}"
S3_BUCKET="${TERR_BACKUP_S3_BUCKET:-}"
AWS_REGION="${TERR_AWS_REGION:-eu-central-1}"

umask 077
mkdir -p "$DIR"
DIR="$(cd "$DIR" && pwd)"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="terr-$TS"
FILE="$DIR/$NAME.dump"

# Host only (S3 configured). A lost metric is safe: the alarms treat silence as failure (infra/lib/guard-stack.ts).
publish() {
  [[ -n "$S3_BUCKET" ]] || return 0
  aws cloudwatch put-metric-data --namespace Terr --region "$AWS_REGION" --metric-data "MetricName=$1,Value=$2,Unit=$3" >/dev/null \
    || echo "metric $1 not published" >&2
}

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

# Before the dump: a full disk is a likely reason for the dump to fail.
if [[ -n "$S3_BUCKET" ]]; then
  DISK_PCT="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')" || DISK_PCT=""
  if [[ -n "$DISK_PCT" ]]; then publish DiskUsedPercent "$DISK_PCT" Percent; fi
fi

START=$(date +%s)
if [[ -n "${TERR_BACKUP_DATABASE_URL:-}" ]]; then
  docker run --rm -i --network host -e PGURL="$TERR_BACKUP_DATABASE_URL" "$IMAGE" sh -c 'pg_dump --format=custom "$PGURL"' > "$FILE"
  VERSION="$(docker run --rm "$IMAGE" pg_dump --version)"
else
  docker compose -f "$COMPOSE_FILE" exec -T postgres pg_dump -U postgres -d terr --format=custom > "$FILE"
  VERSION="$(docker compose -f "$COMPOSE_FILE" exec -T postgres pg_dump --version)"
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

if [[ -n "$S3_BUCKET" ]]; then
  aws s3 cp "$FILE" "s3://$S3_BUCKET/pg/$NAME.dump" --region "$AWS_REGION" --sse AES256 --only-show-errors
  aws s3 cp "$DIR/$NAME.dump.sha256" "s3://$S3_BUCKET/pg/$NAME.dump.sha256" --region "$AWS_REGION" --sse AES256 --only-show-errors
  aws s3 cp "$DIR/$NAME.json" "s3://$S3_BUCKET/pg/$NAME.json" --region "$AWS_REGION" --sse AES256 --only-show-errors
  publish BackupSucceeded 1 Count
fi

ls -1t "$DIR"/terr-*.dump | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f "$old" "$old.sha256" "${old%.dump}.json"
done

echo "backup ok: $FILE ($BYTES bytes)${S3_BUCKET:+ -> s3://$S3_BUCKET/pg/$NAME.dump}"

# Nightly audit chain check, in its own container so it cannot starve the running api. Never changes the backup's result.
if [[ -n "$S3_BUCKET" && -z "${TERR_BACKUP_DATABASE_URL:-}" ]]; then
  if docker compose -f "$COMPOSE_FILE" run --rm --no-deps -T api node dist/cli/audit-verify.js; then
    publish AuditVerified 1 Count
  else
    echo "AUDIT CHAIN BROKEN OR NOT CHECKED: see the output above" >&2
  fi
fi
