# LedgerFlow Procurement — Sharded Playwright E2E Regression

Zero-runtime-dependency Node.js + SQLite (`node:sqlite`) procurement portal and an 18-flow Playwright end-to-end regression suite configured for parallel workers and 3-shard CI execution.

## Stack

- **Backend:** Native Node.js HTTP (`node:http`, `node:crypto`, `node:fs`, `node:path`) + `node:sqlite` (`DatabaseSync`, WAL mode, `BEGIN IMMEDIATE` transactions, parameterized SQL `?` queries).
- **Frontend:** Vanilla HTML/CSS/ES modules (`app/public/`) using pure DOM APIs (`createElement`, `textContent`, `replaceChildren`) under strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`).
- **E2E Regression:** `@playwright/test` `1.66.0` (`setup` + `chromium` projects, `workers: 2`, `fullyParallel: true`, `retries: 0`, `trace: 'retain-on-failure'`).

## Seed Accounts & Roles

| Role | Email | Password | Permissions |
| --- | --- | --- | --- |
| `admin` | `admin@ledgerflow.local` | `AdminFlow-2026!` | Full access, approvals `> $10,000`, delete `draft` PRs, vendor create/archive |
| `manager` | `manager@ledgerflow.local` | `ManagerFlow-2026!` | Create/edit/submit `draft`, approve/reject `pending_approval` up to `$10,000` |
| `viewer` | `viewer@ledgerflow.local` | `ViewerFlow-2026!` | Read-only access (GET + audit view; mutations return `403`) |

## Scripts & Trace Viewer

```bash
npm start             # Start app/server.mjs on HOST:PORT (default 127.0.0.1:4175)
npm test              # Run full Playwright regression suite
npm run test:trace    # Run suite with trace enabled
npm run test:shard1   # Run shard 1/3
npm run merge-reports # Merge blob reports into HTML report

# Inspect an extracted shard trace locally with Playwright Trace Viewer
npx playwright show-trace test-results/shard-1/auth-session-Authenticatio-3de33-sists-session-across-reload-chromium/trace.zip
```

## Docker Compose 2-Phase Isolation (`scripts/run-in-docker.sh`)

- **Phase A (Read-Only Dependency Install):** Mounts repo read-only (`:ro`) into an isolated Docker volume and runs `npm ci --ignore-scripts --no-audit --no-fund` inside `mcr.microsoft.com/playwright:v1.66.0-noble` with `--cap-drop=ALL` and `--security-opt=no-new-privileges:true`.
- **Phase B (Isolated Test Execution & Merge):** Boots `app` on an internal-only Docker bridge (`e2e_internal`, `internal: true`, `0` host-published ports) with `read_only: true`, `tmpfs: /tmp`, `cap_drop: ALL`, `no-new-privileges:true`, persistent `app_data` volume (`/data/app.db`), and `ledgerflow` network alias (`BASE_URL=http://ledgerflow:4175`). Runs static anti-pattern/DOM gates, executes 3 shards (`--shard={1,2,3}/3 --workers=2 --retries=0 --trace=on`), merges blobs into `playwright-report/`, verifies `/data/app.db` persistence, and extracts artifacts.

## GitHub Actions CI 3-Shard Matrix (`.github/workflows/playwright.yml`)

1. **`static-and-compose-gate`:** Runs Playwright anti-pattern and safe-DOM `grep` checks, verifies `retries: 0` in `playwright.config.js`, and runs `docker compose -f docker-compose.yml config -q`.
2. **`e2e-shards` (matrix `[1, 2, 3]`, `fail-fast: false`):** Installs dependencies with `npm ci --ignore-scripts`, runs each shard against its isolated `/tmp/ledgerflow-shard-${{ matrix.shard }}.db`, and uploads `blob-report-${{ matrix.shard }}` and `playwright-traces-shard-${{ matrix.shard }}`.
3. **`merge-reports` (`if: ${{ !cancelled() }}`):** Downloads all `blob-report-*` artifacts and runs `npx playwright merge-reports --reporter=html ./all-blob-reports`, uploading the unified `playwright-report` artifact.

## Regression Coverage (18 E2E Flows)

- `tests/auth-session.spec.js` (3 flows): unauthenticated `401` + invalid login alert, valid login + reload persistence, sign-out isolation without revoking sibling sessions.
- `tests/rbac-permissions.spec.js` (4 flows): `viewer` read-only UI/`403`, `manager` vendor + `> $10,000` `403`, `manager` `<= $10,000` lifecycle, `admin` `> $10,000` approval + `draft` delete.
- `tests/procurement-lifecycle.spec.js` (4 flows): draft creation + `CREATE` audit + reload, `422` validation recovery, edit/submit + `409` guards, blank-reason `422` + valid rejection + `REJECT` audit.
- `tests/vendors-and-audit.spec.js` (3 flows): vendor creation + PR dropdown, vendor archive `409` guard with FK retention, full ordered `CREATE -> EDIT -> SUBMIT -> APPROVE` audit chain.
- `tests/search-pagination-export.spec.js` (4 flows): search + status filtering, server-side pagination (`pageSize=2`), filtered CSV export + formula injection neutralization, SQLi/XSS/CSP/`413` + non-object JSON `'null'` `400` resilience.

## Verified Docker Execution Metrics

Run command: `sh scripts/run-in-docker.sh` (`mcr.microsoft.com/playwright:v1.66.0-noble`, `workers: 2`, `retries: 0`, `--trace=on`, `BASE_URL=http://ledgerflow:4175`):

- **Total end-to-end duration:** `1m15s` (exit `0`, including `npm ci --ignore-scripts` in `842ms` and compose healthcheck in `2.5s`)
- **Shard 1/3:** `9 passed (5.5s)` (`3` setup + `6` regression)
- **Shard 2/3:** `9 passed (5.7s)` (`3` setup + `6` regression)
- **Shard 3/3:** `9 passed (5.7s)` (`3` setup + `6` regression)
- **Combined pass rate:** `27/27` (`18/18` regression flows + `9/9` setup runs)
- **SQLite volume (`/data/app.db`):** `4.0K` persisted in isolated `app_data` volume
- **Merged HTML report (`playwright-report/index.html`):** `554,456` bytes
- **Blob reports (`blob-report/`):**
  - `report-shard-1.zip`: `2,014,920` bytes
  - `report-shard-2.zip`: `2,947,881` bytes
  - `report-shard-3.zip`: `3,410,863` bytes
- **Trace archives (`test-results/**/trace.zip`):** `27` non-empty files (`8,464,329` bytes total)
