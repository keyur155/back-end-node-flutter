#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Manual Instant Rollback Script
#
# Usage:
#   APP_ROOT=/var/www/reatmos-api ./rollback.sh                # rolls back to previous release
#   APP_ROOT=/var/www/reatmos-api ./rollback.sh <release_id>   # rolls back to specific release
# =============================================================================

APP_ROOT="${APP_ROOT:-/var/www/reatmos-api}"
PM2_APP_NAME="${PM2_APP_NAME:-reatmos-api}"
HEALTH_HOST="${HEALTH_HOST:-127.0.0.1}"
HEALTH_PORT="${HEALTH_PORT:-3000}"
HEALTH_RETRIES="${HEALTH_RETRIES:-15}"
HEALTH_INTERVAL_SEC="${HEALTH_INTERVAL_SEC:-2}"

RELEASES_DIR="${APP_ROOT}/releases"
CURRENT_LINK="${APP_ROOT}/current"
DEPLOY_LOG="${APP_ROOT}/shared/logs/deploy.log"

REQUESTED_ID="${1:-}"
ACTIVE_DIR=""
if [[ -L "${CURRENT_LINK}" ]]; then
  ACTIVE_DIR="$(readlink -f "${CURRENT_LINK}")"
fi

if [[ -n "${REQUESTED_ID}" ]]; then
  if [[ ! "${REQUESTED_ID}" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "Invalid release ID format" >&2
    exit 1
  fi
  TARGET_DIR="${RELEASES_DIR}/${REQUESTED_ID}"
else
  # Pick the newest release that is not currently active
  TARGET_DIR=""
  mapfile -t CANDIDATES < <(ls -1dt "${RELEASES_DIR}"/* 2>/dev/null || true)
  for dir in "${CANDIDATES[@]}"; do
    if [[ "$(readlink -f "${dir}")" != "${ACTIVE_DIR}" ]]; then
      TARGET_DIR="${dir}"
      break
    fi
  done
fi

if [[ -z "${TARGET_DIR}" || ! -d "${TARGET_DIR}" ]]; then
  echo "No valid rollback target found in ${RELEASES_DIR}" >&2
  exit 1
fi

log() {
  local msg="[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] [ROLLBACK] $1"
  echo "${msg}" | tee -a "${DEPLOY_LOG}"
}

log "Switching from ${ACTIVE_DIR:-none} to ${TARGET_DIR}"
TMP_LINK="${APP_ROOT}/.current.tmp.$$"
ln -s "${TARGET_DIR}" "${TMP_LINK}"
mv -Tf "${TMP_LINK}" "${CURRENT_LINK}"

pm2 reload "${CURRENT_LINK}/ecosystem.config.cjs" --update-env
pm2 save >/dev/null

for endpoint in "/health/live" "/health/ready"; do
  URL="http://${HEALTH_HOST}:${HEALTH_PORT}${endpoint}"
  OK=0
  for ((i = 1; i <= HEALTH_RETRIES; i++)); do
    if curl --fail --silent --show-error --max-time 5 "${URL}" >/dev/null 2>&1; then
      OK=1
      break
    fi
    sleep "${HEALTH_INTERVAL_SEC}"
  done
  if (( OK == 0 )); then
    log "ERROR: ${endpoint} failed after rollback"
    exit 1
  fi
done

log "Rollback complete and healthy: ${TARGET_DIR}"
