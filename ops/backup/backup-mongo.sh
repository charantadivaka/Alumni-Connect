#!/usr/bin/env bash
set -euo pipefail

# AlumniConnect MongoDB Backup Script
# Usage:
#   MONGO_URI="mongodb://..." ./ops/backup/backup-mongo.sh
# Optional env vars:
#   BACKUP_DIR=./backups/mongo
#   RETENTION_DAYS=14

MONGO_URI="${MONGO_URI:?MONGO_URI environment variable is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups/mongo}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_PATH="${BACKUP_DIR}/alumniconnect-${TIMESTAMP}.archive.gz"

mkdir -p "${BACKUP_DIR}"

echo "[backup] Starting mongodump -> ${ARCHIVE_PATH}"
mongodump --uri="${MONGO_URI}" --archive="${ARCHIVE_PATH}" --gzip

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "${ARCHIVE_PATH}" > "${ARCHIVE_PATH}.sha256"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "${ARCHIVE_PATH}" > "${ARCHIVE_PATH}.sha256"
fi

echo "[backup] Pruning archives older than ${RETENTION_DAYS} days"
find "${BACKUP_DIR}" -type f \( -name "alumniconnect-*.archive.gz" -o -name "alumniconnect-*.sha256" \) -mtime +"${RETENTION_DAYS}" -delete

echo "[backup] Completed: ${ARCHIVE_PATH}"
