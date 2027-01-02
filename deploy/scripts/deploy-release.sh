#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Atomic Release-Based Deployment Script with Health Check & Automatic Rollback
#
# Expected VPS directory layout (owned by dedicated non-root deploy user):
#   ${APP_ROOT}/
#     ├── current -> releases/<active_release>
#     ├── releases/
#     │   ├── <release_id>/
#     └── shared/
#         ├── .env              (chmod 600, never stored in Git)
#         ├── logs/
#         └── uploads/          (optional persistent temp/media dir)
#
# Usage:
#   APP_ROOT=/var/www/reatmos-api \
#   RELEASE_ARCHIVE=/tmp/release.tar.gz \
#   RELEASE_ID=<git_sha_or_tag> \
#   ./deploy-release.sh
# =============================================================================

APP_ROOT="${APP_ROOT:-/srv/reatmos}"
RELEASE_ARCHIVE="${RELEASE_ARCHIVE:?RELEASE_ARCHIVE is required}"
RELEASE_ID="${RELEASE_ID:?RELEASE_ID is required}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
# change once testing done with reatmos
PM2_APP_NAME="${PM2_APP_NAME:-reatmos-testing}"
HEALTH_HOST="${HEALTH_HOST:-127.0.0.1}"
HEALTH_PORT="${HEALTH_PORT:-3001}"
HEALTH_RETRIES="${HEALTH_RETRIES:-15}"
HEALTH_INTERVAL_SEC="${HEALTH_INTERVAL_SEC:-2}"
ENV_FILE="${ENV_FILE:-testing.env}"

RELEASES_DIR="${APP_ROOT}/releases"
SHARED_DIR="${APP_ROOT}/shared"
CURRENT_LINK="${APP_ROOT}/current"
TARGET_DIR="${RELEASES_DIR}/${RELEASE_ID}"
DEPLOY_LOG="${SHARED_DIR}/logs/deploy.log"

mkdir -p "${RELEASES_DIR}" "${SHARED_DIR}/logs" "${SHARED_DIR}/uploads"

log() {
  local msg="[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] [${RELEASE_ID}] $1"
  echo "${msg}" | tee -a "${DEPLOY_LOG}"
}

check_health() {
  local endpoint="$1"
  local url="http://${HEALTH_HOST}:${HEALTH_PORT}${endpoint}"
  for ((i = 1; i <= HEALTH_RETRIES; i++)); do
    if curl --fail --silent --show-error --max-time 5 "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep "${HEALTH_INTERVAL_SEC}"
  done
  return 1
}

# Validate release ID (prevent path traversal)
if [[ ! "${RELEASE_ID}" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "Invalid RELEASE_ID format" >&2
  exit 1
fi

if [[ ! -f "${RELEASE_ARCHIVE}" ]]; then
  echo "Release archive not found: ${RELEASE_ARCHIVE}" >&2
  exit 1
fi

if [[ ! -f "${SHARED_DIR}/${ENV_FILE}" ]]; then
  echo "Missing shared environment file: ${SHARED_DIR}/${ENV_FILE}" >&2
  exit 1
fi

PREVIOUS_TARGET=""
if [[ -L "${CURRENT_LINK}" ]]; then
  PREVIOUS_TARGET="$(readlink -f "${CURRENT_LINK}")"
fi

log "Starting deployment (previous=${PREVIOUS_TARGET:-none})"

# Never overwrite an existing active release directory
if [[ -d "${TARGET_DIR}" ]]; then
  log "ERROR: Release directory already exists: ${TARGET_DIR}"
  exit 1
fi

mkdir -p "${TARGET_DIR}"
tar -xzf "${RELEASE_ARCHIVE}" -C "${TARGET_DIR}"

# Link shared runtime assets (never print .env contents)
ln -sfn "${SHARED_DIR}/${ENV_FILE}" "${TARGET_DIR}/.env"
ln -sfn "${SHARED_DIR}/logs" "${TARGET_DIR}/logs"
mkdir -p "${TARGET_DIR}/reward_app"
ln -sfn "${SHARED_DIR}/uploads" "${TARGET_DIR}/reward_app/uploads"

# Install production dependencies strictly from lockfile
log "Installing production dependencies with npm ci --omit=dev"
(
  cd "${TARGET_DIR}"
  npm ci --omit=dev --no-audit --no-fund
)

# Verify syntax before activating release
log "Running syntax check on release"
(
  cd "${TARGET_DIR}"
  node --check server.js
  node --check app.js
)

# Atomic symlink switch (temp link + mv -Tf prevents partial state)
switch_release() {
  local dest="$1"
  local tmp_link="${APP_ROOT}/.current.tmp.$$"
  ln -s "${dest}" "${tmp_link}"
  mv -Tf "${tmp_link}" "${CURRENT_LINK}"
}

reload_pm2() {
  if pm2 describe "${PM2_APP_NAME}" >/dev/null 2>&1; then
    log "Stopping existing PM2 process: ${PM2_APP_NAME}"
    pm2 delete "${PM2_APP_NAME}"
  fi

  log "Starting PM2 from ${CURRENT_LINK}"
  pm2 start "${CURRENT_LINK}/ecosystem.config.cjs" --update-env
  pm2 save >/dev/null

  local expected_dir
  local pid
  local actual_dir

  expected_dir="$(readlink -f "${CURRENT_LINK}")"
  pid="$(pm2 pid "${PM2_APP_NAME}")"

  if [[ -z "${pid}" || ! "${pid}" =~ ^[0-9]+$ || ! -d "/proc/${pid}" ]]; then
    log "ERROR: PM2 process is not running. PID=${pid}"
    return 1
  fi

  actual_dir="$(readlink -f "/proc/${pid}/cwd")"

  if [[ "${actual_dir}" != "${expected_dir}" ]]; then
    log "ERROR: PM2 directory mismatch"
    log "Expected: ${expected_dir}"
    log "Actual: ${actual_dir}"
    return 1
  fi

  log "PM2 release directory verified: ${actual_dir}"
}


rollback() {
  if [[ -n "${PREVIOUS_TARGET}" && -d "${PREVIOUS_TARGET}" ]]; then
    log "ROLLBACK: Reverting current symlink to ${PREVIOUS_TARGET}"

    switch_release "${PREVIOUS_TARGET}"

    if reload_pm2 && check_health "/health/live" && check_health "/health/ready"; then
      log "ROLLBACK: Previous release is healthy"
    else
      log "ROLLBACK WARNING: Previous release health check failed — manual intervention required"
    fi
  else
    log "ROLLBACK: No previous release available"
  fi
}

log "Activating release ${RELEASE_ID}"
switch_release "${TARGET_DIR}"

if ! reload_pm2; then
  log "ERROR: PM2 failed to start or release directory verification failed"
  rollback
  exit 1
fi

log "Verifying /health/live"
if ! check_health "/health/live"; then
  log "ERROR: /health/live failed after deployment"
  rollback
  exit 1
fi

log "Verifying /health/ready"
if ! check_health "/health/ready"; then
  log "ERROR: /health/ready failed after deployment"
  rollback
  exit 1
fi

log "Deployment succeeded and passed readiness checks"

# Clean up old releases (keep newest KEEP_RELEASES; never remove active target)
ACTIVE_DIR="$(readlink -f "${CURRENT_LINK}")"
mapfile -t ALL_RELEASES < <(ls -1dt "${RELEASES_DIR}"/* 2>/dev/null || true)
COUNT=0
for dir in "${ALL_RELEASES[@]}"; do
  COUNT=$((COUNT + 1))
  if (( COUNT > KEEP_RELEASES )) && [[ "$(readlink -f "${dir}")" != "${ACTIVE_DIR}" ]]; then
    log "Removing old release: ${dir}"
    rm -rf "${dir}"
  fi
done

log "Release retention complete (keeping up to ${KEEP_RELEASES})"
