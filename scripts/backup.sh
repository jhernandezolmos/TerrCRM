#!/usr/bin/env bash
# Nightly logical backup (milestone A). On AWS: upload to the S3 backup bucket under pg/ via the
# instance role; WAL archiving (pgBackRest or WAL-G) is configured separately. Locally: ./backups/.
set -euo pipefail
echo "TODO(milestone A): pg_dump -Fc as terr_owner -> ${TERR_BACKUP_TARGET:-./backups} (+ WAL archiving)" >&2
exit 1
