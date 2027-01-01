#!/usr/bin/env bash
# 每日加密备份：pg_dump | openssl AES-256-CBC，保留 30 天；备份文件不含明文。
set -euo pipefail

: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD required}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE required}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/paybuddy}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-paybuddy}"
PGDATABASE="${PGDATABASE:-paybuddy}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/paybuddy-$STAMP.sql.enc"

PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$PGDATABASE" \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -out "$OUT"

chmod 600 "$OUT"
echo "{\"event\":\"backup.created\",\"file\":\"$OUT\",\"at\":\"$STAMP\"}"
find "$BACKUP_DIR" -name 'paybuddy-*.sql.enc' -type f -mtime +"$RETENTION_DAYS" -delete
