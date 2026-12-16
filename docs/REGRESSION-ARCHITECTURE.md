# Regression Architecture

## System Overview

`LedgerFlow` models an internal procurement approval portal backed by SQLite in WAL mode (`app/db.mjs`) and a single-process Node HTTP server (`app/server.mjs`).

### Database & Concurrency Design

- **Tables:** `users`, `sessions`, `vendors`, `purchase_requests`, `audit_logs`.
- **SQLite PRAGMAs:** `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`.
- **Atomic Transactions:** `withTransaction(db, fn)` runs `BEGIN IMMEDIATE` -> `COMMIT` (or `ROLLBACK` on error), wrapping every mutation's read, RBAC/state/vendor checks, guarded `WHERE ... AND status = ?` write (`Number(info.changes) === 1`), and `audit_logs` insert in a single atomic write transaction.
- **PR Numbering:** `allocateNextPrNumber(db)` computes the next sequential `PR-XXXX` identifier inside `BEGIN IMMEDIATE`, preventing collisions under parallel creation.
- **Session Isolation:** Cookies store a 48-hex-char random session ID; SQLite `sessions.token_hash` stores `sha256(sid)`. Logout deletes only the current request's `token_hash`, leaving parallel sessions intact.

### Security & Validation Boundaries

- **Headers on all responses:** strict CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
- **Payload & JSON guards:** `MAX_BODY_BYTES = 16384` returns `413` with `Connection: close` and destroys oversized request streams; `readJsonBody` rejects `null`, arrays, and primitives with HTTP `400`.
- **SQL & XSS Safety:** 100% parameterized `?` SQL statements (`LIKE` wildcards escaped); frontend renders dynamic values solely via `textContent` and `createElement`, loading vendors and PRs before revealing the portal and preserving archived vendor options when editing legacy drafts.
- **CSV Export Safety:** Leading `=`, `+`, `-`, `@`, `\t`, and `\r` characters are prefixed with `'` before CSV quoting.

## Sharded Test & CI Architecture

- **Setup Project (`tests/auth.setup.js`):** Authenticates `admin`, `manager`, and `viewer` in isolated browser contexts and persists Playwright `storageState` JSON files under `playwright/.auth/`.
- **Worker & Shard Isolation:** Tests derive unique tags via `uniqueTag(testInfo)` and filter/assert exclusively on tagged records without mutating the 3 seed PRs (`PR-SEED-001..003`) or 3 seed vendors (`VEND-CLOUD`, `VEND-SEC`, `VEND-DATA`).
- **Dual-Mode Configuration (`playwright.config.js`):** Uses `process.env.BASE_URL` without `webServer` in containerized runs, or boots `node app/server.mjs` locally on `127.0.0.1:4175`.
- **Docker Compose 2-Phase Isolation (`scripts/run-in-docker.sh`):**
  - *Phase A:* Mounts source `:ro` into a scratch Docker volume and runs `npm ci --ignore-scripts` with `cap_drop: ALL` and `no-new-privileges:true`.
  - *Phase B:* Runs `app` on an `internal: true` bridge network (`e2e_internal`, `0` host ports), `read_only: true` rootfs, `tmpfs: /tmp`, `app_data:/data/app.db` volume, and `ledgerflow` alias (`BASE_URL=http://ledgerflow:4175`) so Chromium does not trigger static HSTS preload redirects on `.app`. Executes static anti-pattern/DOM gates, runs shards `1/3`..`3/3`, merges blob reports into HTML, and verifies `/data/app.db`.
- **GitHub Actions 3-Shard Matrix (`.github/workflows/playwright.yml`):** `static-and-compose-gate` -> `e2e-shards` (`matrix.shard: [1, 2, 3]`, `fail-fast: false`) -> `merge-reports` (`if: ${{ !cancelled() }}`, downloading `blob-report-*` and running `npx playwright merge-reports --reporter=html ./all-blob-reports`).
- **Trace Inspection:** Open any extracted trace archive locally via `npx playwright show-trace test-results/shard-1/auth-session-Authenticatio-3de33-sists-session-across-reload-chromium/trace.zip`.

## Verified Results

Measured from isolated Docker Compose execution (`sh scripts/run-in-docker.sh`, exit `0`, total wall-clock `1m15s`):

| Metric | Observed Value |
| --- | --- |
| Static & Compose gates | Passed (0 forbidden Playwright/DOM patterns, `retries: 0`) |
| Shard 1/3 | `9 passed (5.5s)` (`3` setup + `6` regression) |
| Shard 2/3 | `9 passed (5.7s)` (`3` setup + `6` regression) |
| Shard 3/3 | `9 passed (5.7s)` (`3` setup + `6` regression) |
| Total runs across shards | `27/27 passed` (`18/18` regression + `9/9` setup) |
| Persisted SQLite DB (`/data/app.db`) | `4.0K` |
| Merged HTML report (`playwright-report/index.html`) | `554,456` bytes |
| `blob-report/report-shard-1.zip` | `2,014,920` bytes |
| `blob-report/report-shard-2.zip` | `2,947,881` bytes |
| `blob-report/report-shard-3.zip` | `3,410,863` bytes |
| Trace archives (`test-results/**/trace.zip`) | `27` non-empty files (`8,464,329` bytes total) |
