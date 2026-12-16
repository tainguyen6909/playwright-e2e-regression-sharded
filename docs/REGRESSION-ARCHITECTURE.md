# Regression Architecture

## System Overview

`LedgerFlow` models an internal procurement approval portal backed by SQLite in WAL mode (`app/db.mjs`) and a single-process Node HTTP server (`app/server.mjs`).

### Database & Concurrency Design

- **Tables:** `users`, `sessions`, `vendors`, `purchase_requests`, `audit_logs`.
- **SQLite PRAGMAs:** `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`.
- **Atomic Transactions:** `withTransaction(db, fn)` runs `BEGIN IMMEDIATE` -> `COMMIT` (or `ROLLBACK` on error), ensuring concurrent parallel Playwright workers serialize write locks cleanly.
- **PR Numbering:** `allocateNextPrNumber(db)` computes the next sequential `PR-XXXX` identifier inside `BEGIN IMMEDIATE`, preventing collisions under parallel creation.
- **Session Isolation:** Cookies store a 48-hex-char random session ID; SQLite `sessions.token_hash` stores `sha256(sid)`. Logout deletes only the current request's `token_hash`, leaving parallel sessions intact.

### Security & Validation Boundaries

- **Headers on all responses:** strict CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
- **Payload cap:** `MAX_BODY_BYTES = 16384` returns `413` with `Connection: close` and destroys oversized request streams.
- **SQL & XSS Safety:** 100% parameterized `?` SQL statements (`LIKE` wildcards escaped); frontend renders dynamic values solely via `textContent` and `createElement`.
- **CSV Export Safety:** Leading `=`, `+`, `-`, `@`, `\t`, and `\r` characters are prefixed with `'` before CSV quoting.

## Sharded Test Architecture

- **Setup Project (`tests/auth.setup.js`):** Authenticates `admin`, `manager`, and `viewer` in isolated browser contexts and persists Playwright `storageState` JSON files under `playwright/.auth/`.
- **Worker & Shard Isolation:** Tests derive unique tags via `uniqueTag(testInfo)` and filter/assert exclusively on tagged records without mutating the 3 seed PRs (`PR-SEED-001..003`) or 3 seed vendors (`VEND-CLOUD`, `VEND-SEC`, `VEND-DATA`).
- **Dual-Mode Configuration (`playwright.config.js`):** Uses `process.env.BASE_URL` without `webServer` in containerized runs, or boots `node app/server.mjs` locally on `127.0.0.1:4175`.
- **Compose Network Alias:** `docker-compose.yml` aliases service `app` as `ledgerflow` (`BASE_URL=http://ledgerflow:4175`) on the internal bridge network so Chromium does not trigger static HSTS preload redirects on the `.app` hostname.
- **Report Merging:** Each shard writes a binary Playwright blob (`blob-report/report-shard-{1,2,3}.zip`), merged via `playwright merge-reports --reporter=html`.

## Verified Results

Measured from isolated Docker Compose execution (`sh scripts/run-in-docker.sh`, exit `0`, total wall-clock `36s`):

| Metric | Observed Value |
| --- | --- |
| Static & Compose gates | Passed (0 forbidden Playwright/DOM patterns, `retries: 0`) |
| Shard 1/3 | `9 passed (5.8s)` (`3` setup + `6` regression) |
| Shard 2/3 | `9 passed (5.7s)` (`3` setup + `6` regression) |
| Shard 3/3 | `9 passed (5.6s)` (`3` setup + `6` regression) |
| Total runs across shards | `27/27 passed` (`18/18` regression + `9/9` setup) |
| Persisted SQLite DB (`/data/app.db`) | `4.0K` |
| Merged HTML report (`playwright-report/index.html`) | `554,136` bytes |
| `blob-report/report-shard-1.zip` | `2,308,155` bytes |
| `blob-report/report-shard-2.zip` | `3,071,737` bytes |
| `blob-report/report-shard-3.zip` | `3,524,779` bytes |
| Trace archives (`test-results/**/trace.zip`) | `27` non-empty files (`8,989,108` bytes total) |
