# Runbook: Stuck BullMQ Jobs & Dead-Letter Queue (DLQ) Triage

## Symptoms
- Alerts `BullmqFailuresDetected` or `BullmqBacklogHigh` fire.
- `/api/health/ready` reports `dependencies.worker: "stale"` (in single-host setups).
- Users report missing OTP, reset-password, welcome, or mentorship emails.
- New jobs/profiles do not appear in Elasticsearch search results.

## Inspection Steps
1. Sign in as a super admin (`admin`) and open **`/admin/queues`** (Bull Board UI) to inspect:
   - `EmailQueue`
   - `SearchSyncQueue`
   - `DeadLetterQueue`
2. Check worker container health and logs:
   ```bash
   docker compose ps email-worker
   docker compose logs --tail=100 email-worker
   ```
3. Check Prometheus metrics:
   - `bullmq_queue_jobs{state="waiting"}`
   - `bullmq_queue_jobs{state="failed"}`
   - `circuit_breaker_state{dependency=~"smtp|elasticsearch"}`

## Resolution
- **Worker down / stale:** Restart with `docker compose restart email-worker` and confirm logs show `Background worker process started`.
- **Circuit breaker open (`smtp` or `elasticsearch`):** Fix the downstream outage first (SMTP credentials/rate limit, ES cluster health). Breakers auto-probe after `resetTimeoutMs` (`20–30s`).
- **SearchSync failures:** Safe to bulk-recover via `npm run reindex:es` inside `backend/`.
- **Email DLQ items:** Note that OTPs and reset tokens are **redacted** before entering `DeadLetterQueue`. Never fabricate/replay expired OTPs; instruct affected users to request a fresh OTP/reset link (or re-issue a college sub-admin welcome link from `/admin/sub-admins`).
- **Cleanup:** Remove triaged jobs from `DeadLetterQueue` in Bull Board once resolved so backlog alerts clear.
