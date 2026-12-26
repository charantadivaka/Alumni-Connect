# Database Backup & Restore Runbook

This runbook covers automated MongoDB backups, retention pruning, and quarterly restore drills for AlumniConnect.

## Prerequisites
- MongoDB Database Tools (`mongodump`, `mongorestore`)
- `mongosh` (for restore verification)
- Target `MONGO_URI` stored in your secrets manager (never commit credentials)

## 1. Create a Backup

### Linux / macOS / CI
```bash
export MONGO_URI="mongodb+srv://<user>:<password>@<cluster>/alumni-network"
export BACKUP_DIR="./backups/mongo"
export RETENTION_DAYS=14
./ops/backup/backup-mongo.sh
```

### Windows PowerShell
```powershell
$env:MONGO_URI = "mongodb://localhost:27017/alumni-network"
.\ops\backup\backup-mongo.ps1 -BackupDir .\backups\mongo -RetentionDays 14
```

Each backup produces:
- `alumniconnect-<UTC_TIMESTAMP>.archive.gz`
- `alumniconnect-<UTC_TIMESTAMP>.archive.gz.sha256`

## 2. Verify a Backup (Restore Drill)

Always test restores against a **separate** MongoDB instance or temporary database — never production:

```bash
export RESTORE_MONGO_URI="mongodb://localhost:27017"
./ops/backup/verify-restore.sh ./backups/mongo/alumniconnect-<UTC_TIMESTAMP>.archive.gz
```

Confirm:
1. SHA-256 checksum passes.
2. Core collections (`users`, `colleges`, `jobs`, `auditlogs`, `paymentorders`, `resumes`) show expected counts.
3. Temporary database is dropped cleanly after verification.

## 3. Production Restore Procedure (Incident Recovery)

1. Put the backend into maintenance / stop write traffic (`docker compose stop backend email-worker`).
2. Take a safety snapshot of the current state (if still readable).
3. Restore the verified archive:
   ```bash
   mongorestore --uri="${MONGO_URI}" --archive="<archive.gz>" --gzip --drop
   ```
4. Check pending migrations:
   ```bash
   cd backend && npm run migrate:status
   ```
5. Start services (`docker compose up -d backend email-worker`) and verify `/api/health/ready` returns `200 ready`.
6. If Elasticsearch indices drifted during recovery, run `npm run reindex:es` inside `backend/`.
