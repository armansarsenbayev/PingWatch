# PingWatch

Uptime monitoring service: scheduled HTTP checks, incidents, Telegram alerts and public status pages.

> Work in progress. The full README with architecture, API reference and a demo walkthrough
> comes with the first release.

## Run locally

```bash
cp .env.example .env    # set POSTGRES_PASSWORD, JWT_SECRET and GRAFANA_ADMIN_PASSWORD
docker compose up --build
curl http://localhost:3000/health/live
```

## API so far

Interactive docs: http://localhost:3000/docs (generated from the request schemas).

| Endpoint                                                | What it does                                          |
| ------------------------------------------------------- | ----------------------------------------------------- |
| `POST /api/v1/auth/register`, `POST /api/v1/auth/login` | Create an account, get an access and a refresh token  |
| `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout` | Rotate or revoke a refresh token                      |
| `GET /api/v1/me`                                        | Current user                                          |
| `GET /api/v1/monitors`, `POST /api/v1/monitors`         | List (paginated) and create monitors, max 20 per user |
| `GET`, `PATCH`, `DELETE /api/v1/monitors/:id`           | Read, update, delete one monitor                      |
| `POST /api/v1/monitors/:id/pause`, `/resume`            | Stop and restart checks                               |
| `GET /health/live`, `GET /health/ready`                 | Liveness and readiness probes                         |

Monitor URLs are checked against SSRF: only http and https on ports 80, 443 and 8080,
and the host must not resolve to a private, loopback, link-local or reserved address.

## How checks and alerts work

1. The **scheduler** picks due monitors every 5 s with `FOR UPDATE SKIP LOCKED` and queues one
   job per monitor in BullMQ. Job ids are deterministic, so a check is never queued twice.
2. The **worker** calls the URL (timeout, expected status, optional keyword, up to 3 redirects,
   SSRF checks on every hop and every socket) and stores the result.
3. **3 failures in a row open an incident, 2 successes in a row resolve it.** Each change queues
   an alert job; the worker sends it to Telegram with up to 5 retries and exponential backoff.

4. Every 5 minutes a BullMQ job scheduler rolls raw checks up into `check_stats_hourly`
   (counts, failures, p50 and p95 latency with `percentile_cont`). Raw checks are deleted after
   7 days; hourly stats keep 30 days of history at a fraction of the size.

Telegram alerts need `TELEGRAM_BOT_TOKEN` (create a bot with @BotFather). Without it incidents are
still recorded, only the messages are skipped.

## Observability

`docker compose up` also starts Prometheus (http://localhost:9090) and Grafana
(http://localhost:3001, user `admin`, password from `GRAFANA_ADMIN_PASSWORD`) with the
PingWatch dashboard already provisioned.

- Each process (api, worker, scheduler) serves `/metrics` on port 9100 inside the compose
  network only; the public API port does not expose it.
- Main metrics: `http_request_duration_seconds` (by route pattern), `pingwatch_checks_total`,
  `pingwatch_check_latency_seconds`, `pingwatch_queue_jobs`, `pingwatch_scheduler_lag_seconds`,
  `pingwatch_open_incidents`, `pingwatch_alerts_total`.
- Alert rules in `ops/prometheus/alerts.yml`: a process stops exposing metrics, the scheduler
  runs more than 60 s late, the check queue backs up, failed jobs pile up, Telegram delivery fails.

## CI/CD

Every push and pull request runs `.github/workflows/ci.yml`:

| Job                      | What it checks                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Lint and typecheck       | ESLint, Prettier, `tsc --noEmit`                                                                                   |
| Tests and coverage       | Unit and integration tests on real Postgres and Redis (Testcontainers), coverage thresholds, report as an artifact |
| Secrets and dependencies | gitleaks over the full git history, `npm audit` on production dependencies                                         |
| Build and scan image     | Docker build, Trivy fails the run on fixable HIGH or CRITICAL issues                                               |
| Publish                  | Only on `main`: pushes `ghcr.io/armansarsenbayev/pingwatch:<sha>` and `:latest`                                    |

A tag like `v1.2.3` runs `release.yml`: versioned image tags (`1.2.3`, `1.2`, `1`) and a GitHub
Release with generated notes. Actions are pinned to commit SHAs; Dependabot updates npm, Docker
and Actions weekly.

## Development

```bash
npm ci
npm run dev          # API with reload, needs Postgres and Redis (see .env.example)
npm test             # Vitest: unit tests and integration tests (Testcontainers)
npm run lint         # ESLint
npm run typecheck    # tsc --noEmit
```
