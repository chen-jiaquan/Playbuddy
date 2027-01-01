#!/usr/bin/env bash
# 加密备份恢复与季度演练：从 .sql.enc 解密后用 psql 恢复到目标库。
set -euo pipefail

: "${BACKUP_FILE:?BACKUP_FILE required}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE required}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD required}"
PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-paybuddy}"
PGDATABASE="${PGDATABASE:-paybuddy}"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "BACKUP_FILE_NOT_FOUND: $BACKUP_FILE" >&2
  exit 1
fi

openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in "$BACKUP_FILE" \
  | PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$PGDATABASE"

echo "{\"event\":\"backup.restored\",\"file\":\"$BACKUP_FILE\",\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}"
