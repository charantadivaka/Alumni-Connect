# ADR 0002: MongoDB + Redis + Optional Elasticsearch + BullMQ Architecture

- **Status:** Accepted
- **Date:** 2026-12-26

## Context
AlumniConnect handles multi-tenant campus data (profiles, jobs, mentorship slots, payments, audit logs), real-time chat/presence, email/search background work, and weighted directory/job search — while still needing to run cleanly on low-cost or single-service dev/cloud deployments.

## Decision
1. **MongoDB (Mongoose)** is the single source of truth for all domain entities, with multi-collection critical writes wrapped in `withTransaction()` (ACID on Atlas/replica sets, graceful fallback on standalone dev DBs) and versioned via `migrate-mongo`.
2. **Redis (`ioredis`)** accelerates GET caching (user-scoped keys), distributed rate limiting (atomic Lua script), OTP consumption (atomic Lua script), Socket.IO horizontal scaling (`@socket.io/redis-adapter`), and BullMQ queues — with bounded in-memory fallbacks when disabled in development.
3. **Elasticsearch** is **optional**: when `ELASTICSEARCH_NODE` is configured, directory and job search use weighted ES scoring with `elasticsearch_fallback_total` metrics and automatic fallback to MongoDB queries if ES is degraded or unconfigured.
4. **BullMQ (`worker.js`)** isolates email delivery and Elasticsearch sync in dedicated worker replicas with exponential backoff retries, dedicated blocking Redis connections, and a scrubbed `DeadLetterQueue` (`DLQ`) inspectable via admin-only Bull Board (`/admin/queues`).

## Consequences
- **Pros:** High resilience (optional ES/Redis graceful degradation), horizontal API & worker scaling, non-blocking HTTP latency, and full observability via Prometheus/Grafana/Loki.
- **Cons:** More moving parts in full Docker Compose production deployments; requires operational runbooks for Redis outages, ES reindexing, and DLQ triage.
