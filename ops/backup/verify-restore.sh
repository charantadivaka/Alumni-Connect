#!/usr/bin/env bash
set -euo pipefail

# Verify a MongoDB backup archive by checking its SHA-256 hash and restoring
# into a temporary database (never overwrites production).
# Usage:
#   RESTORE_MONGO_URI="mongodb://localhost:27017" ./ops/backup/verify-restore.sh ./backups/mongo/alumniconnect-....archive.gz

ARCHIVE_PATH="${1:?Usage: $0 <path-to-archive.gz>}"
RESTORE_MONGO_URI="${RESTORE_MONGO_URI:?RESTORE_MONGO_URI environment variable is required}"
TEMP_DB="alumni_restore_check_$(date +%s)"

if [[ -f "${ARCHIVE_PATH}.sha256" ]]; then
  echo "[verify] Checking SHA-256 checksum"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "${ARCHIVE_PATH}.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "${ARCHIVE_PATH}.sha256"
  fi
fi

echo "[verify] Restoring into temporary DB: ${TEMP_DB}"
mongorestore --uri="${RESTORE_MONGO_URI}" --archive="${ARCHIVE_PATH}" --gzip --nsFrom="*.*" --nsTo="${TEMP_DB}.*" --drop

echo "[verify] Inspecting restored collection counts"
mongosh "${RESTORE_MONGO_URI}/${TEMP_DB}" --quiet --eval "db.getCollectionNames().forEach(c => print(c + ': ' + db[c].countDocuments()))"

echo "[verify] Dropping temporary DB: ${TEMP_DB}"
mongosh "${RESTORE_MONGO_URI}/${TEMP_DB}" --quiet --eval "db.dropDatabase()"

echo "[verify] Restore verification succeeded"
