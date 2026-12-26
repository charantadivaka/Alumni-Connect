# Runbook: Redis Outage or Degradation

## Symptoms
- `/api/health/ready` reports `dependencies.redis: "error"`.
- Logs contain `Redis connection error`, `Redis storeOtp failed`, or `Redis invalidation error`.
- Prometheus shows `cache_requests_total` flatlining or `bullmq_queue_jobs` stopped updating.
- Socket.IO cross-instance broadcasts degrade to single-instance only.

## Expected Graceful Behavior
- **API GET caching:** bypassed (requests hit MongoDB directly).
- **Rate limiting:** falls back to bounded in-memory `Map` per container (max 10,000 keys).
- **OTPs:** falls back to in-memory `Map` (single-instance only — **do not** scale horizontally during an outage).
- **Emails:** direct SMTP fallback runs when enqueueing fails.
- **Readiness:** API stays `200 ready` as long as MongoDB is connected.

## Immediate Checks
1. Check Redis container / managed service status:
   ```bash
   docker compose ps redis
   docker compose logs --tail=100 redis
   ```
2. Verify connectivity & memory:
   ```bash
   docker compose exec redis redis-cli ping
   docker compose exec redis redis-cli info memory
   ```
3. Check disk space for AOF persistence (`--appendonly yes`).

## Recovery Steps
1. Restart Redis if unresponsive:
   ```bash
   docker compose restart redis
   ```
2. Restart `backend` and `email-worker` once Redis is healthy so BullMQ workers and the Socket.IO Redis adapter re-attach cleanly:
   ```bash
   docker compose restart backend email-worker
   ```
3. Verify recovery:
   - `GET /api/health/ready` reports `redis: "connected"`.
   - Check `/admin/queues` for any jobs stuck or moved to `DeadLetterQueue`.
   - Monitor MongoDB CPU/latency as caches warm back up.
