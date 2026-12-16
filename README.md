# LedgerFlow Procurement — Sharded Playwright E2E Regression

[![Playwright Sharded Regression](https://github.com/tainguyen6909/playwright-e2e-regression-sharded/actions/workflows/playwright.yml/badge.svg)](https://github.com/tainguyen6909/playwright-e2e-regression-sharded/actions/workflows/playwright.yml)

## Why This Project Exists

- **Problem:** Full E2E regression suites stall pull requests as test count grows, corrupt shared database state under parallel workers, and frequently expose services on host ports or bypass real RBAC boundaries.
- **Solution:** Implements a Tier 2 sharded regression architecture on a `node:sqlite` WAL (`BEGIN IMMEDIATE` atomic transactions) procurement portal (`127.0.0.1:4175`) with 3-role RBAC `storageState` (`admin`, `manager`, `viewer`) and 18 regression flows across 5 specs. Runs inside a hardened `internal: true` Docker Compose network (`read_only: true`, `0` host-published ports, `cap_drop: ALL`, `no-new-privileges:true`) and scales across a 3-shard CI matrix with per-shard SQLite isolation (`retries: 0`, `--trace=on`) and automated report merging.
- **Proof:** Local 2-phase Docker verification passes `27/27` across 3 shards in `70s`; GitHub Actions Run [`49890692584`](https://github.com/tainguyen6909/playwright-e2e-regression-sharded/actions/runs/49890692584) passed `5/5` jobs green in `1m48s`, uploading `7` artifacts including the merged HTML report and `27` trace archives.

### Engineering Guarantees

- **Zero Flake Masking (`retries: 0`):** `playwright.config.js` configures `retries: 0` and is verified statically before any shard launches.
- **Static Anti-Pattern & Safe DOM Gates:** Both `scripts/run-in-docker.sh` and `static-and-compose-gate` reject `waitForTimeout`, `force: true`, `networkidle`, `page.$`, `test.only`, `test.skip` under `tests/`, and reject `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval(`, `new Function` under `app/`.
- **Supply-Chain Hardening (`--ignore-scripts`):** Docker Phase A and all CI jobs install via `npm ci --ignore-scripts --no-audit --no-fund` with `permissions: contents: read` and `persist-credentials: false`.
- **Network & Container Isolation:** Docker Compose binds `app` to an internal-only bridge (`e2e_internal`, `internal: true`, `0` host-published ports) with `read_only: true`, `tmpfs: /tmp`, `cap_drop: ALL`, `no-new-privileges:true`, and persistent `app_data` volume (`/data/app.db`).
- **Strict CSP & Atomic SQLite:** Enforces `default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `node:sqlite` WAL (`BEGIN IMMEDIATE`), parameterized `?` SQL, and CSV formula injection neutralization.
- **Unified Report & Trace Archives:** Every shard executes with `--trace=on --reporter=list,blob`; `playwright merge-reports --reporter=html` combines all 3 shard blobs into a single HTML report alongside `27` `trace.zip` files.

## Sharded CI & Merge Architecture

```mermaid
flowchart LR
  Gate["Static & Compose Gate (retries: 0, safe DOM, compose config -q)"] --> Shard1["Shard 1/3 (setup 3-role storageState + tests)"]
  Gate --> Shard2["Shard 2/3 (setup 3-role storageState + tests)"]
  Gate --> Shard3["Shard 3/3 (setup 3-role storageState + tests)"]
  Shard1 --> Blob1["blob-report-1 + 9 traces"]
  Shard2 --> Blob2["blob-report-2 + 9 traces"]
  Shard3 --> Blob3["blob-report-3 + 9 traces"]
  Blob1 --> Merge["merge-reports (--reporter=html)"]
  Blob2 --> Merge
  Blob3 --> Merge
  Merge --> Output["Unified playwright-report + 27 trace.zip archives"]
```

See [docs/REGRESSION-ARCHITECTURE.md](docs/REGRESSION-ARCHITECTURE.md) for the full SQLite transaction model, security boundaries, and sharding topology.

## Stack

- **Backend:** Native Node.js HTTP (`node:http`, `node:crypto`, `node:fs`, `node:path`) + `node:sqlite` (`DatabaseSync`, WAL mode, `BEGIN IMMEDIATE` transactions, parameterized SQL `?` queries).
- **Frontend:** Vanilla HTML/CSS/ES modules (`app/public/`) using pure DOM APIs (`createElement`, `textContent`, `replaceChildren`) under strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`).
- **E2E Regression:** `@playwright/test` `1.66.0` (`setup` + `chromium` projects, `workers: 2`, `fullyParallel: true`, `retries: 0`, `trace: 'retain-on-failure'`).

## Seed Accounts & Roles

| Role | Email | Password | Permissions |
|---|---|---|---|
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

# Run full isolated 2-phase Docker Compose verification (3 shards + merge)
sh scripts/run-in-docker.sh

# Inspect an extracted shard trace locally with Playwright Trace Viewer
npx playwright show-trace test-results/shard-1/auth-session-Authenticatio-3de33-sists-session-across-reload-chromium/trace.zip
```

## Docker Compose 2-Phase Isolation (`scripts/run-in-docker.sh`)

- **Phase A (Read-Only Dependency Install):** Mounts repo read-only (`:ro`) into an isolated Docker volume (`pw-reg-work-$$`) and runs `npm ci --ignore-scripts --no-audit --no-fund` inside `mcr.microsoft.com/playwright:v1.66.0-noble` with `--cap-drop=ALL` and `--security-opt=no-new-privileges:true`.
- **Phase B (Isolated Test Execution & Merge):** Boots `app` on an internal-only Docker bridge (`e2e_internal`, `internal: true`, `0` host-published ports) with `read_only: true`, `tmpfs: /tmp`, `cap_drop: ALL`, `no-new-privileges:true`, persistent `app_data` volume (`/data/app.db`), and `ledgerflow` network alias (`BASE_URL=http://ledgerflow:4175`). Runs static anti-pattern/DOM gates, executes 3 shards (`--shard={1,2,3}/3 --workers=2 --retries=0 --trace=on`), merges blobs into `playwright-report/`, verifies `/data/app.db` persistence, and extracts artifacts.

## GitHub Actions CI 3-Shard Matrix (`.github/workflows/playwright.yml`)

1. **`static-and-compose-gate`:** Runs Playwright anti-pattern and safe-DOM `grep` checks, verifies `retries: 0` in `playwright.config.js`, and runs `docker compose -f docker-compose.yml config -q`.
2. **`e2e-shards` (matrix `[1, 2, 3]`, `fail-fast: false`):** Installs dependencies via `npm ci --ignore-scripts --no-audit --no-fund`, runs each shard against its isolated `/tmp/ledgerflow-shard-${{ matrix.shard }}.db`, and uploads `blob-report-${{ matrix.shard }}` and `playwright-traces-shard-${{ matrix.shard }}`.
3. **`merge-reports` (`if: ${{ !cancelled() }}`):** Downloads all `blob-report-*` artifacts and runs `CI=1 PLAYWRIGHT_HTML_OPEN=never npx playwright merge-reports --reporter=html ./all-blob-reports`, uploading the unified `playwright-report` artifact.

## Regression Coverage (18 E2E Flows)

- `tests/auth-session.spec.js` (3 flows): unauthenticated `401` + invalid login alert, valid login + reload persistence, sign-out isolation without revoking sibling sessions.
- `tests/rbac-permissions.spec.js` (4 flows): `viewer` read-only UI/`403`, `manager` vendor + `> $10,000` `403`, `manager` `<= $10,000` lifecycle, `admin` `> $10,000` approval + `draft` delete.
- `tests/procurement-lifecycle.spec.js` (4 flows): draft creation + `CREATE` audit + reload, `422` validation recovery, edit/submit + `409` guards, blank-reason `422` + valid rejection + `REJECT` audit.
- `tests/vendors-and-audit.spec.js` (3 flows): vendor creation + PR dropdown, vendor archive `409` guard with FK retention, full ordered `CREATE -> EDIT -> SUBMIT -> APPROVE` audit chain.
- `tests/search-pagination-export.spec.js` (4 flows): search + status filtering, server-side pagination (`pageSize=2`), filtered CSV export + formula injection neutralization, SQLi/XSS/CSP/`413` + non-object JSON `'null'` `400` resilience.

## Verified Execution Metrics

### Local Docker Compose (`sh scripts/run-in-docker.sh`)

Executed on a clean working tree (`mcr.microsoft.com/playwright:v1.66.0-noble`, `workers: 2`, `retries: 0`, `--trace=on`, `BASE_URL=http://ledgerflow:4175`):

- **Total end-to-end duration:** `70s` (exit `0`)
- **Shard 1/3:** `9 passed (5.5s)` (`3` setup + `6` regression)
- **Shard 2/3:** `9 passed (5.5s)` (`3` setup + `6` regression)
- **Shard 3/3:** `9 passed (6.0s)` (`3` setup + `6` regression)
- **Combined pass rate:** `27/27` (`18/18` regression flows + `9/9` setup runs)
- **SQLite volume (`/data/app.db`):** `4.0K` persisted in isolated `app_data` volume
- **Merged HTML report (`playwright-report/index.html`):** `554,500` bytes
- **Blob reports (`blob-report/`):** `3` shard blobs (`report-shard-1.zip`, `report-shard-2.zip`, `report-shard-3.zip`)
- **Trace archives (`test-results/**/trace.zip`):** `27` non-empty `trace.zip` files

### GitHub Actions CI ([Run `49890692584`](https://github.com/tainguyen6909/playwright-e2e-regression-sharded/actions/runs/49890692584))

- **Status:** `5/5` jobs green in `1m48s` (`Static & Compose Gate`, `E2E Shard 1/3` `4.8s`, `E2E Shard 2/3` `4.3s`, `E2E Shard 3/3` `4.5s`, `Merge Shard Reports` `39s`)
- **Uploaded artifacts (`7` total):** `blob-report-1`, `blob-report-2`, `blob-report-3`, `playwright-traces-shard-1`, `playwright-traces-shard-2`, `playwright-traces-shard-3`, `playwright-report`

## Playwright CI Portfolio Series

| Tier | Repository | Architecture & Scope | Verified Proof |
|---|---|---|---|
| **Gate 0 — Smoke Baseline** | [playwright-smoke-ci-gate0](https://github.com/tainguyen6909/playwright-smoke-ci-gate0) | Zero-dep strict-CSP SPA (`127.0.0.1:4173`), 2-phase `--network=none` Docker isolation, 5 deterministic smoke tests (`retries: 0`, `--trace=on`) | GitHub Actions Run `49771682612` green in `40s` |
| **Tier 1 — Flaky CI Rescue** | [playwright-flaky-ci-rescue](https://github.com/tainguyen6909/playwright-flaky-ci-rescue) | `before-flaky-ci` -> `after-rescue` fix for 5 CI flakiness modes (`AbortController`/sequence/`aria-busy`, worker isolation, web-first locators, modal gating, static gate + 10x soak) | Baseline `4 failed, 1 passed` (`10.8s`) -> Rescued `5/5` + `50/50` soak (`54s` local Docker; Actions Run `49883128938` green in `71s`) |
| **Tier 2 — Sharded Regression** | [playwright-e2e-regression-sharded](https://github.com/tainguyen6909/playwright-e2e-regression-sharded) *(this repo)* | `node:sqlite` WAL (`BEGIN IMMEDIATE`) portal (`127.0.0.1:4175`), 3-role RBAC `storageState`, `internal: true` `read_only` Compose (`0` host ports), 18 flows across 5 specs | `27/27` across 3 shards (`70s` local Docker); Actions Run `49890692584` `5/5` jobs green in `1m48s` (`7` artifacts incl. merged HTML + `27` traces) |
