#!/usr/bin/env sh
set -eu

case "$0" in
  */*) SCRIPT_PATH="$0" ;;
  *) SCRIPT_PATH=$(command -v -- "$0" || printf '%s' "$0") ;;
esac
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$SCRIPT_PATH")" && pwd -P)
SCRIPT_ABS="$SCRIPT_DIR/$(basename -- "$SCRIPT_PATH")"
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)

usage() {
  echo "Usage: $0" >&2
}

if [ "${1:-}" = "--inner" ]; then
  if [ "$#" -ne 1 ]; then
    usage
    exit 1
  fi

  [ "$(id -u)" -eq 0 ] || {
    echo "Error: --inner requires root" >&2
    exit 1
  }

  command -v docker >/dev/null 2>&1 || {
    echo "Error: docker CLI not found" >&2
    exit 1
  }

  docker compose version >/dev/null 2>&1 || {
    echo "Error: docker compose plugin not found" >&2
    exit 1
  }

  [ -n "$REPO_ROOT" ] && [ "$REPO_ROOT" != "/" ] || {
    echo "Error: invalid REPO_ROOT: $REPO_ROOT" >&2
    exit 1
  }

  [ -f "$REPO_ROOT/docker-compose.yml" ] || {
    echo "Error: missing $REPO_ROOT/docker-compose.yml" >&2
    exit 1
  }

  CALLER_UID="${PKEXEC_UID:-1000}"
  CALLER_GID="$(id -g "$CALLER_UID")"
  IMAGE="mcr.microsoft.com/playwright:v1.66.0-noble"
  COMPOSE_PROJECT_NAME="pw-reg-$$"
  PW_WORK_VOL="pw-reg-work-$$"
  PW_CONTAINER="pw-reg-pw-$$"
  export PW_WORK_VOL

  cleanup() {
    docker rm -f "$PW_CONTAINER" >/dev/null 2>&1 || true
    docker compose -p "$COMPOSE_PROJECT_NAME" -f "$REPO_ROOT/docker-compose.yml" down -v --remove-orphans >/dev/null 2>&1 || true
    docker volume rm -f "$PW_WORK_VOL" >/dev/null 2>&1 || true
  }
  on_int() {
    trap - EXIT INT TERM
    cleanup
    exit 130
  }
  on_term() {
    trap - EXIT INT TERM
    cleanup
    exit 143
  }
  trap cleanup EXIT
  trap on_int INT
  trap on_term TERM

  echo "==> Checking container image $IMAGE"
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo "==> Pulling $IMAGE"
    docker pull "$IMAGE"
  fi

  echo "==> Creating isolated Docker volume $PW_WORK_VOL"
  docker volume create "$PW_WORK_VOL" >/dev/null

  echo "==> Phase A: Installing dependencies cleanly (--ignore-scripts, source :ro)"
  docker run --rm \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -v "$REPO_ROOT:/src:ro" \
    -v "$PW_WORK_VOL:/work" \
    -w /work \
    "$IMAGE" \
    sh -eu -c 'cp /src/package.json /src/package-lock.json /work/ && npm ci --ignore-scripts --no-audit --no-fund'

  FORBIDDEN_TESTS_RE='waitForTimeout|force:[[:space:]]*true|networkidle|page\.\$|test\.only|test\.skip'
  RETRIES_RE='retries:[[:space:]]*0([^0-9]|$)'
  FORBIDDEN_DOM_RE='innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function'

  echo "==> Phase B.1: Validating Compose configuration"
  docker compose -p "$COMPOSE_PROJECT_NAME" -f "$REPO_ROOT/docker-compose.yml" config -q

  echo "==> Phase B.2: Starting isolated app service and waiting for healthcheck"
  if ! docker compose -p "$COMPOSE_PROJECT_NAME" -f "$REPO_ROOT/docker-compose.yml" up -d --wait app; then
    echo "Error: app service failed to become healthy" >&2
    docker compose -p "$COMPOSE_PROJECT_NAME" -f "$REPO_ROOT/docker-compose.yml" logs app >&2 || true
    exit 1
  fi

  echo "==> Phase B.3: Running static gates + 3 sharded E2E runs + report merge"
  PHASE_B_RC=0
  docker compose -p "$COMPOSE_PROJECT_NAME" -f "$REPO_ROOT/docker-compose.yml" run -T \
    --name "$PW_CONTAINER" \
    --no-deps \
    playwright \
    sh -eu -c '
      forbidden_tests_re="$1"
      retries_re="$2"
      forbidden_dom_re="$3"

      cp -R /src/tests /src/playwright.config.js /work/

      echo "==> Running static anti-pattern & safe DOM gates"
      grep_rc=0
      grep -rnE -- "$forbidden_tests_re" /work/tests || grep_rc=$?
      if [ "$grep_rc" -eq 0 ]; then
        echo "Error: forbidden Playwright anti-pattern found in /work/tests" >&2
        exit 1
      elif [ "$grep_rc" -ne 1 ]; then
        echo "Error: static anti-pattern grep failed with exit $grep_rc" >&2
        exit "$grep_rc"
      fi

      if ! grep -Eq -- "$retries_re" /work/playwright.config.js; then
        echo "Error: /work/playwright.config.js must configure retries: 0" >&2
        exit 1
      fi

      dom_rc=0
      grep -rnE -- "$forbidden_dom_re" /src/app || dom_rc=$?
      if [ "$dom_rc" -eq 0 ]; then
        echo "Error: forbidden unsafe DOM/eval pattern found in /src/app" >&2
        exit 1
      elif [ "$dom_rc" -ne 1 ]; then
        echo "Error: safe DOM grep failed with exit $dom_rc" >&2
        exit "$dom_rc"
      fi
      echo "==> Static gates passed"

      SHARD_RC=0
      for s in 1 2 3; do
        echo "==> Running shard $s/3"
        mkdir -p "/work/blob-shards/shard-$s"
        if ! PLAYWRIGHT_BLOB_OUTPUT_FILE="/work/blob-shards/shard-$s/report-shard-$s.zip" \
          npx playwright test --workers=2 --retries=0 --trace=on --reporter=list,blob --shard="$s/3" --output="/work/test-results/shard-$s"; then
          SHARD_RC=1
        fi
      done
      mkdir -p /work/blob-report
      cp /work/blob-shards/shard-*/report-shard-*.zip /work/blob-report/ 2>/dev/null || true
      if ls /work/blob-report/report-shard-*.zip >/dev/null 2>&1; then
        CI=1 PLAYWRIGHT_HTML_OPEN=never npx playwright merge-reports --reporter=html /work/blob-report || SHARD_RC=1
      fi
      exit "$SHARD_RC"
    ' sh "$FORBIDDEN_TESTS_RE" "$RETRIES_RE" "$FORBIDDEN_DOM_RE" || PHASE_B_RC=$?

  echo "==> Phase B.4: Verifying SQLite volume persistence in running app container"
  DB_CHECK_RC=0
  docker compose -p "$COMPOSE_PROJECT_NAME" -f "$REPO_ROOT/docker-compose.yml" exec -T app sh -c 'test -s /data/app.db && ls -lh /data/app.db' || DB_CHECK_RC=$?

  echo "==> Phase B.5: Extracting Playwright artifacts and setting owner $CALLER_UID:$CALLER_GID"
  rm -rf "$REPO_ROOT/playwright-report" "$REPO_ROOT/test-results" "$REPO_ROOT/blob-report"
  for artifact_dir in playwright-report test-results blob-report; do
    docker cp "$PW_CONTAINER:/work/$artifact_dir" "$REPO_ROOT/" 2>/dev/null || true
    if [ -e "$REPO_ROOT/$artifact_dir" ]; then
      chown -R "$CALLER_UID:$CALLER_GID" "$REPO_ROOT/$artifact_dir"
    fi
  done

  if [ "$PHASE_B_RC" -ne 0 ]; then
    echo "Error: Phase B exited with code $PHASE_B_RC" >&2
    exit "$PHASE_B_RC"
  fi

  if [ "$DB_CHECK_RC" -ne 0 ]; then
    echo "Error: SQLite persistence check (/data/app.db) failed with code $DB_CHECK_RC" >&2
    exit "$DB_CHECK_RC"
  fi

  if [ ! -s "$REPO_ROOT/playwright-report/index.html" ]; then
    echo "Error: missing or empty $REPO_ROOT/playwright-report/index.html" >&2
    exit 1
  fi

  if [ ! -d "$REPO_ROOT/blob-report" ]; then
    echo "Error: missing $REPO_ROOT/blob-report" >&2
    exit 1
  fi
  blob_count=$(find "$REPO_ROOT/blob-report" -maxdepth 1 -type f -name 'report-shard-*.zip' -size +0c | wc -l | tr -d '[:space:]')
  if [ "$blob_count" -ne 3 ]; then
    echo "Error: expected exactly 3 non-empty report-shard-*.zip files in $REPO_ROOT/blob-report, found $blob_count" >&2
    exit 1
  fi

  if [ ! -d "$REPO_ROOT/test-results" ]; then
    echo "Error: missing $REPO_ROOT/test-results" >&2
    exit 1
  fi
  trace_count=$(find "$REPO_ROOT/test-results" -type f -name 'trace.zip' -size +0c | wc -l | tr -d '[:space:]')
  if [ "$trace_count" -lt 18 ]; then
    echo "Error: expected >= 18 non-empty trace.zip files under $REPO_ROOT/test-results, found $trace_count" >&2
    exit 1
  fi

  echo "==> Verified $REPO_ROOT/playwright-report/index.html, $blob_count shard blobs, and $trace_count non-empty trace.zip files"
  exit 0
fi

if [ "$#" -ne 0 ]; then
  usage
  exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
  command -v pkexec >/dev/null 2>&1 || {
    echo "Error: pkexec not found" >&2
    exit 1
  }
  if command -v omarchy-shell >/dev/null 2>&1; then
    omarchy-shell -q omarchy.polkit expect "$SCRIPT_ABS --inner" "Run Playwright Sharded Regression in isolated Docker Compose" || true
  fi
  exec pkexec "$SCRIPT_ABS" --inner
fi

echo "Error: root invocation requires --inner (or run as non-root user)" >&2
exit 1
