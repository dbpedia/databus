#!/usr/bin/env bash
set -euo pipefail
umask 077

# Automated cold backup script for DBpedia Databus (Issue #115).
# Automates the cold-backup procedure in docs/operations/backup-and-restore.md
# with archive/checksum verification and rolling retention (daily/weekly/monthly/yearly).

BACKUP_ROOT="${BACKUP_ROOT:-../databus-backups}"
DATA_DIR="${DATA_DIR:-data}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
ENV_FILE="${ENV_FILE:-.env}"
STOP_TIMEOUT="${STOP_TIMEOUT:-120}"
DAILY_KEEP="${DAILY_KEEP:-7}"
WEEKLY_KEEP="${WEEKLY_KEEP:-4}"
MONTHLY_KEEP="${MONTHLY_KEEP:-12}"
YEARLY_KEEP="${YEARLY_KEEP:-2}"
REMOTE_TARGET="${REMOTE_TARGET:-}"
NO_STOP=0
DRY_RUN=0
OVERRIDE_DATE=""

STOPPED_SERVICES=0
SHA_CMD=""

usage() {
  cat <<'EOF'
Usage: backup.sh [options]

Automated cold backup for a Docker Compose Databus deployment.

Options:
  --backup-dir <dir>     Root directory for backups (default: ../databus-backups)
  --data-dir <dir>       Persistent data directory to archive (default: data)
  --compose-file <file>  Docker Compose file (default: docker-compose.yml)
  --env-file <file>      Environment file to include (default: .env)
  --stop-timeout <sec>   Timeout for docker compose stop (default: 120)
  --daily-keep <n>       Daily backups to retain, 0=unlimited (default: 7)
  --weekly-keep <n>      Monday backups to retain, 0=unlimited (default: 4)
  --monthly-keep <n>     1st-of-month backups to retain, 0=unlimited (default: 12)
  --yearly-keep <n>      Jan-1 backups to retain, 0=unlimited (default: 2)
  --remote <target>      Optional remote scp/rsync destination for verified backup
  --no-stop              Skip stopping/starting Docker Compose services
  --dry-run              Print planned actions without modifying files or containers
  --date <YYYY-MM-DD>    Override UTC date (used for retention tier testing)
  -h, --help             Show this help message
EOF
}

log() {
  printf '%s [backup] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  printf '%s [backup] ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
  exit 1
}

require_non_negative_int() {
  local name="$1"
  local val="$2"
  [[ "$val" =~ ^[0-9]+$ ]] || die "$name must be a non-negative integer (got '$val')"
}

detect_sha_cmd() {
  if command -v sha256sum >/dev/null 2>&1; then
    SHA_CMD="sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    SHA_CMD="shasum -a 256"
  else
    die "Neither sha256sum nor shasum is installed."
  fi
}

cleanup() {
  local exit_code=$?
  if [[ "$STOPPED_SERVICES" -eq 1 ]]; then
    log "Restarting Docker Compose services after interruption/failure..."
    docker compose -f "$COMPOSE_FILE" start || log "WARNING: Failed to restart services; check 'docker compose ps'."
  fi
  exit "$exit_code"
}
trap cleanup EXIT INT TERM

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup-dir) BACKUP_ROOT="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --compose-file) COMPOSE_FILE="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --stop-timeout) STOP_TIMEOUT="$2"; shift 2 ;;
    --daily-keep) DAILY_KEEP="$2"; shift 2 ;;
    --weekly-keep) WEEKLY_KEEP="$2"; shift 2 ;;
    --monthly-keep) MONTHLY_KEEP="$2"; shift 2 ;;
    --yearly-keep) YEARLY_KEEP="$2"; shift 2 ;;
    --remote) REMOTE_TARGET="$2"; shift 2 ;;
    --no-stop) NO_STOP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --date) OVERRIDE_DATE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1 (use --help for usage)" ;;
  esac
done

require_non_negative_int "STOP_TIMEOUT" "$STOP_TIMEOUT"
require_non_negative_int "DAILY_KEEP" "$DAILY_KEEP"
require_non_negative_int "WEEKLY_KEEP" "$WEEKLY_KEEP"
require_non_negative_int "MONTHLY_KEEP" "$MONTHLY_KEEP"
require_non_negative_int "YEARLY_KEEP" "$YEARLY_KEEP"

detect_sha_cmd
command -v tar >/dev/null 2>&1 || die "tar is required."
[[ -d "$DATA_DIR" ]] || die "Data directory not found: $DATA_DIR"

if [[ "$NO_STOP" -eq 0 ]]; then
  command -v docker >/dev/null 2>&1 || die "docker is required (or pass --no-stop)."
  [[ -f "$COMPOSE_FILE" ]] || die "Compose file not found: $COMPOSE_FILE"
fi

if [[ -n "$OVERRIDE_DATE" ]]; then
  [[ "$OVERRIDE_DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "--date must be YYYY-MM-DD"
  DAY_OF_WEEK="$(date -u -d "$OVERRIDE_DATE" +%u 2>/dev/null || python3 -c "import datetime; print(datetime.date.fromisoformat('$OVERRIDE_DATE').isoweekday())")"
  DAY_OF_MONTH="${OVERRIDE_DATE:8:2}"
  MONTH_DAY="${OVERRIDE_DATE:5:5}"
  BACKUP_STAMP="${OVERRIDE_DATE//-/}T$(date -u +%H%M%SZ)"
else
  DAY_OF_WEEK="$(date -u +%u)"
  DAY_OF_MONTH="$(date -u +%d)"
  MONTH_DAY="$(date -u +%m-%d)"
  BACKUP_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
fi

DAILY_DIR="$BACKUP_ROOT/daily"
WEEKLY_DIR="$BACKUP_ROOT/weekly"
MONTHLY_DIR="$BACKUP_ROOT/monthly"
YEARLY_DIR="$BACKUP_ROOT/yearly"
BACKUP_NAME="databus-${BACKUP_STAMP}"
BACKUP_DIR="$DAILY_DIR/$BACKUP_NAME"

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "DRY RUN: would create backup at $BACKUP_DIR"
  log "DRY RUN: data_dir=$DATA_DIR compose_file=$COMPOSE_FILE env_file=$ENV_FILE no_stop=$NO_STOP"
  log "DRY RUN: retention daily=$DAILY_KEEP weekly=$WEEKLY_KEEP monthly=$MONTHLY_KEEP yearly=$YEARLY_KEEP"
  [[ "$DAY_OF_WEEK" -eq 1 ]] && log "DRY RUN: Monday detected -> would promote to $WEEKLY_DIR/$BACKUP_NAME"
  [[ "$DAY_OF_MONTH" == "01" ]] && log "DRY RUN: 1st of month detected -> would promote to $MONTHLY_DIR/$BACKUP_NAME"
  [[ "$MONTH_DAY" == "01-01" ]] && log "DRY RUN: Jan 1 detected -> would promote to $YEARLY_DIR/$BACKUP_NAME"
  exit 0
fi

mkdir -p "$DAILY_DIR" "$WEEKLY_DIR" "$MONTHLY_DIR" "$YEARLY_DIR"
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
log "Backup directory: $BACKUP_DIR"

# 1. Preserve configuration and software metadata
CONFIG_ITEMS=()
[[ -f "$ENV_FILE" ]] && CONFIG_ITEMS+=("$ENV_FILE")
[[ -f "$COMPOSE_FILE" ]] && CONFIG_ITEMS+=("$COMPOSE_FILE")
if [[ ${#CONFIG_ITEMS[@]} -gt 0 ]]; then
  tar -czf "$BACKUP_DIR/databus-config.tar.gz" "${CONFIG_ITEMS[@]}"
  tar -tzf "$BACKUP_DIR/databus-config.tar.gz" >/dev/null
  log "Archived configuration files (${CONFIG_ITEMS[*]})."
fi

if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git rev-parse HEAD > "$BACKUP_DIR/git-commit.txt" || true
  git status --short > "$BACKUP_DIR/git-status.txt" || true
fi

if [[ "$NO_STOP" -eq 0 ]]; then
  docker compose -f "$COMPOSE_FILE" config > "$BACKUP_DIR/compose-effective.yml" 2>/dev/null || true
  docker compose version > "$BACKUP_DIR/compose-version.txt" 2>/dev/null || true
  docker compose -f "$COMPOSE_FILE" images > "$BACKUP_DIR/images.txt" 2>/dev/null || true
  PS_IDS="$(docker compose -f "$COMPOSE_FILE" ps -aq 2>/dev/null || true)"
  if [[ -n "$PS_IDS" ]]; then
    # shellcheck disable=SC2086
    docker inspect --format '{{.Name}} {{.Config.Image}} {{.Image}}' $PS_IDS > "$BACKUP_DIR/container-images.txt" 2>/dev/null || true
  fi
  IMG_IDS="$(docker compose -f "$COMPOSE_FILE" images -q 2>/dev/null | sort -u || true)"
  if [[ -n "$IMG_IDS" ]]; then
    # shellcheck disable=SC2086
    docker image inspect --format '{{.Id}} {{json .RepoDigests}} {{.Os}}/{{.Architecture}}' $IMG_IDS > "$BACKUP_DIR/image-details.txt" 2>/dev/null || true
  fi

  # 2. Stop services cleanly before archiving persistent data
  log "Stopping Docker Compose services (timeout=${STOP_TIMEOUT}s)..."
  docker compose -f "$COMPOSE_FILE" stop --timeout "$STOP_TIMEOUT"
  STOPPED_SERVICES=1
fi

# 3. Optional SQLite integrity check before archiving
if command -v sqlite3 >/dev/null 2>&1 && [[ -f "$DATA_DIR/sqlite/users.db" ]]; then
  SQLITE_CHECK="$(sqlite3 "$DATA_DIR/sqlite/users.db" "PRAGMA integrity_check;")"
  [[ "$SQLITE_CHECK" == "ok" ]] || die "SQLite integrity check failed: $SQLITE_CHECK"
  log "Verified SQLite user database integrity."
fi

# 4. Archive persistent data and verify archive readability
log "Archiving persistent data from $DATA_DIR..."
tar -czf "$BACKUP_DIR/databus-data.tar.gz" "$DATA_DIR"
tar -tzf "$BACKUP_DIR/databus-data.tar.gz" >/dev/null
log "Verified databus-data.tar.gz archive."

# 5. Restart services as soon as archiving is complete
if [[ "$STOPPED_SERVICES" -eq 1 ]]; then
  log "Restarting Docker Compose services..."
  docker compose -f "$COMPOSE_FILE" start
  STOPPED_SERVICES=0
fi

# 6. Generate and verify SHA-256 checksums
(
  cd "$BACKUP_DIR"
  find . -maxdepth 1 -type f ! -name 'SHA256SUMS*' -printf '%f\n' 2>/dev/null \
    | sort | xargs -r $SHA_CMD > SHA256SUMS.tmp || {
      # Fallback for BSD/macOS find without -printf
      for f in ./*; do
        [[ -f "$f" && "$(basename "$f")" != SHA256SUMS* ]] && $SHA_CMD "$(basename "$f")"
      done > SHA256SUMS.tmp
    }
  mv SHA256SUMS.tmp SHA256SUMS
  $SHA_CMD -c SHA256SUMS >/dev/null
)
log "Generated and verified SHA256SUMS."

# 7. Rolling backup promotion & pruning
promote_tier() {
  local tier_dir="$1"
  local dst="$tier_dir/$BACKUP_NAME"
  cp -al "$BACKUP_DIR" "$dst" 2>/dev/null || cp -a "$BACKUP_DIR" "$dst"
  log "Promoted backup to $dst"
}

prune_tier() {
  local tier_dir="$1"
  local keep="$2"
  [[ "$keep" -eq 0 ]] && return 0

  local entries=()
  while IFS= read -r entry; do
    entries+=("$entry")
  done < <(find "$tier_dir" -mindepth 1 -maxdepth 1 -type d -name 'databus-*' | sort)

  local total=${#entries[@]}
  if [[ "$total" -gt "$keep" ]]; then
    local remove_count=$((total - keep))
    for ((i = 0; i < remove_count; i++)); do
      rm -rf "${entries[$i]}"
      log "Pruned old backup: ${entries[$i]}"
    done
  fi
}

[[ "$DAY_OF_WEEK" -eq 1 ]] && promote_tier "$WEEKLY_DIR"
[[ "$DAY_OF_MONTH" == "01" ]] && promote_tier "$MONTHLY_DIR"
[[ "$MONTH_DAY" == "01-01" ]] && promote_tier "$YEARLY_DIR"

prune_tier "$DAILY_DIR" "$DAILY_KEEP"
prune_tier "$WEEKLY_DIR" "$WEEKLY_KEEP"
prune_tier "$MONTHLY_DIR" "$MONTHLY_KEEP"
prune_tier "$YEARLY_DIR" "$YEARLY_KEEP"

# 8. Optional off-host transfer
if [[ -n "$REMOTE_TARGET" ]]; then
  if command -v rsync >/dev/null 2>&1; then
    rsync -az "$BACKUP_DIR" "$REMOTE_TARGET"
  elif command -v scp >/dev/null 2>&1; then
    scp -r "$BACKUP_DIR" "$REMOTE_TARGET"
  else
    die "Neither rsync nor scp is available for --remote transfer."
  fi
  log "Transferred backup to $REMOTE_TARGET."
fi

log "Backup completed successfully: $BACKUP_DIR"
