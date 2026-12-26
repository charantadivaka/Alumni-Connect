# Runbook: Elasticsearch Reindex & Drift Recovery

## When to Run
- Alert `ElasticsearchFallbackSpike` fires (`elasticsearch_fallback_total` rising).
- `/api/health/ready` reports `dependencies.elasticsearch: "degraded"`.
- After restoring MongoDB from backup or changing index mappings (`JOBS_MAPPING` / `USERS_MAPPING`).
- Stale or missing users/jobs appear in alumni directory or job search results.

## Pre-Checks
1. Confirm Elasticsearch is reachable and healthy:
   ```bash
   curl -s http://127.0.0.1:9200/_cluster/health | jq .
   ```
2. Check backend logs for ES errors or circuit breaker transitions:
   - Loki query: `{service="backend"} |= "Elasticsearch"` or `|= "CircuitBreaker"`.

## Reindex Procedure
Run inside `backend/` (or via `docker compose exec backend`):
```bash
npm run reindex:es
```
Or in Docker Compose:
```bash
docker compose exec backend node scripts/reindex-es.js
```
`reindex-es.js` bulk-indexes all non-admin users and active jobs in batches and prunes orphaned ES documents via `deleteByQuery`.

## Verification
1. Inspect CLI summary output (`errors: 0`, expected `indexed` and `pruned` counts).
2. Confirm `/api/health/ready` returns `dependencies.elasticsearch: "connected"`.
3. Run a spot search on `/api/jobs?search=...` and `/api/match/directory?search=...`.
4. Confirm `elasticsearch_fallback_total` stops increasing in Prometheus/Grafana.
