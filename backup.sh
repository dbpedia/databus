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
SSH_KNOWN_HOSTS="${SSH_KNOWN_HOSTS:-}"
NO_STOP=0
DRY_RUN=0
OVERRIDE_DATE=""

STOPPED_SERVICES=0
STAGING_DIR=""
LOCK_DIR=""
LOCK_FD=""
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
  --remote <target>      Optional SSH/scp/rsync-over-SSH destination for verified backup
  --known-hosts <file>   SSH known_hosts file for --remote verification (default: ~/.ssh/known_hosts)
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

normalize_non_negative_int() {
  local var_name="$1"
  local val="$2"
  [[ "$val" =~ ^[0-9]+$ ]] || die "$var_name must be a non-negative integer (got '$val')"
  printf -v "$var_name" '%d' "$((10#$val))"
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

validate_remote_target() {
  local target="$1"
  [[ -z "$target" ]] && return 0
  if [[ "$target" == rsync://* || "$target" == *"::"* ]]; then
    die "Unencrypted rsync daemon destinations are not supported for --remote; use an SSH target (e.g. user@host:/path)."
  fi
}

acquire_compose_lock() {
  local compose_abs
  compose_abs="$(cd "$(dirname "$COMPOSE_FILE")" && pwd)/$(basename "$COMPOSE_FILE")"
  local lock_key
  lock_key="$(printf '%s' "$compose_abs" | $SHA_CMD | awk '{print $1}')"
  local lock_base="${TMPDIR:-/tmp}/databus-backup-${lock_key}"

  if command -v flock >/dev/null 2>&1; then
    exec 9>"${lock_base}.flock"
    flock -n 9 || die "Another cold backup is already running for $compose_abs"
    LOCK_FD=9
  else
    LOCK_DIR="${lock_base}.lock"
    mkdir "$LOCK_DIR" 2>/dev/null || die "Another cold backup is already running for $compose_abs"
  fi
}

release_compose_lock() {
  if [[ -n "$LOCK_FD" ]]; then
    flock -u "$LOCK_FD" 2>/dev/null || true
    eval "exec ${LOCK_FD}>&-" 2>/dev/null || true
    LOCK_FD=""
  fi
  if [[ -n "$LOCK_DIR" && -d "$LOCK_DIR" ]]; then
    rmdir "$LOCK_DIR" 2>/dev/null || true
    LOCK_DIR=""
  fi
}

cleanup() {
  local exit_code=$?
  if [[ "$STOPPED_SERVICES" -eq 1 ]]; then
    log "Restarting Docker Compose services after interruption/failure..."
    docker compose -f "$COMPOSE_FILE" start || log "WARNING: Failed to restart services; check 'docker compose ps'."
    STOPPED_SERVICES=0
  fi
  if [[ -n "$STAGING_DIR" && -d "$STAGING_DIR" ]]; then
    rm -rf "$STAGING_DIR"
  fi
  release_compose_lock
  exit "$exit_code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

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
    --known-hosts) SSH_KNOWN_HOSTS="$2"; shift 2 ;;
    --no-stop) NO_STOP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --date) OVERRIDE_DATE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1 (use --help for usage)" ;;
  esac
done

normalize_non_negative_int STOP_TIMEOUT "$STOP_TIMEOUT"
normalize_non_negative_int DAILY_KEEP "$DAILY_KEEP"
normalize_non_negative_int WEEKLY_KEEP "$WEEKLY_KEEP"
normalize_non_negative_int MONTHLY_KEEP "$MONTHLY_KEEP"
normalize_non_negative_int YEARLY_KEEP "$YEARLY_KEEP"

detect_sha_cmd
command -v tar >/dev/null 2>&1 || die "tar is required."
validate_remote_target "$REMOTE_TARGET"
if [[ -n "$REMOTE_TARGET" ]]; then
  if [[ -z "$SSH_KNOWN_HOSTS" ]]; then
    SSH_KNOWN_HOSTS="${HOME}/.ssh/known_hosts"
  fi
  [[ -f "$SSH_KNOWN_HOSTS" ]] || die "SSH known_hosts file not found for --remote: $SSH_KNOWN_HOSTS"
fi

[[ ! -L "$DATA_DIR" ]] || die "DATA_DIR must not be a symlink: $DATA_DIR"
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
  NOW_EPOCH="$(date -u +%s)"
  DAY_OF_WEEK="$(date -u -d "@$NOW_EPOCH" +%u 2>/dev/null || date -u -r "$NOW_EPOCH" +%u)"
  DAY_OF_MONTH="$(date -u -d "@$NOW_EPOCH" +%d 2>/dev/null || date -u -r "$NOW_EPOCH" +%d)"
  MONTH_DAY="$(date -u -d "@$NOW_EPOCH" +%m-%d 2>/dev/null || date -u -r "$NOW_EPOCH" +%m-%d)"
  BACKUP_STAMP="$(date -u -d "@$NOW_EPOCH" +%Y%m%dT%H%M%SZ 2>/dev/null || date -u -r "$NOW_EPOCH" +%Y%m%dT%H%M%SZ)"
fi

DAILY_DIR="$BACKUP_ROOT/daily"
WEEKLY_DIR="$BACKUP_ROOT/weekly"
MONTHLY_DIR="$BACKUP_ROOT/monthly"
YEARLY_DIR="$BACKUP_ROOT/yearly"

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "DRY RUN: would create backup under $DAILY_DIR/databus-${BACKUP_STAMP}-<id>"
  log "DRY RUN: data_dir=$DATA_DIR compose_file=$COMPOSE_FILE env_file=$ENV_FILE no_stop=$NO_STOP"
  log "DRY RUN: retention daily=$DAILY_KEEP weekly=$WEEKLY_KEEP monthly=$MONTHLY_KEEP yearly=$YEARLY_KEEP"
  [[ "$DAY_OF_WEEK" -eq 1 ]] && log "DRY RUN: Monday detected -> would promote to $WEEKLY_DIR"
  [[ "$DAY_OF_MONTH" == "01" ]] && log "DRY RUN: 1st of month detected -> would promote to $MONTHLY_DIR"
  [[ "$MONTH_DAY" == "01-01" ]] && log "DRY RUN: Jan 1 detected -> would promote to $YEARLY_DIR"
  exit 0
fi

mkdir -p "$DAILY_DIR" "$WEEKLY_DIR" "$MONTHLY_DIR" "$YEARLY_DIR"
STAGING_DIR="$(mktemp -d "$DAILY_DIR/.staging-${BACKUP_STAMP}-XXXXXXXX")"
STAGING_DIR="$(cd "$STAGING_DIR" && pwd)"
UNIQUE_SUFFIX="${STAGING_DIR##*-}"
BACKUP_NAME="databus-${BACKUP_STAMP}-${UNIQUE_SUFFIX}"
BACKUP_DIR="$(cd "$DAILY_DIR" && pwd)/$BACKUP_NAME"
log "Staging backup in $STAGING_DIR"

# 1. Preserve configuration using documented archive member names (.env, docker-compose.yml)
if [[ -f "$ENV_FILE" || -f "$COMPOSE_FILE" ]]; then
  CFG_STAGE="$STAGING_DIR/.cfg-stage"
  mkdir -p "$CFG_STAGE"
  CFG_MEMBERS=()
  if [[ -f "$ENV_FILE" ]]; then
    cp "$ENV_FILE" "$CFG_STAGE/.env"
    CFG_MEMBERS+=(".env")
  fi
  if [[ -f "$COMPOSE_FILE" ]]; then
    cp "$COMPOSE_FILE" "$CFG_STAGE/docker-compose.yml"
    CFG_MEMBERS+=("docker-compose.yml")
  fi
  tar -czf "$STAGING_DIR/databus-config.tar.gz" -C "$CFG_STAGE" "${CFG_MEMBERS[@]}"
  rm -rf "$CFG_STAGE"
  tar -tzf "$STAGING_DIR/databus-config.tar.gz" >/dev/null
  log "Archived configuration files (${CFG_MEMBERS[*]})."
fi

if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git rev-parse HEAD > "$STAGING_DIR/git-commit.txt" || true
  git status --short > "$STAGING_DIR/git-status.txt" || true
fi

if [[ "$NO_STOP" -eq 0 ]]; then
  acquire_compose_lock

  docker compose -f "$COMPOSE_FILE" config > "$STAGING_DIR/compose-effective.yml" 2>/dev/null || true
  docker compose version > "$STAGING_DIR/compose-version.txt" 2>/dev/null || true
  docker compose -f "$COMPOSE_FILE" images > "$STAGING_DIR/images.txt" 2>/dev/null || true
  PS_IDS="$(docker compose -f "$COMPOSE_FILE" ps -aq 2>/dev/null || true)"
  if [[ -n "$PS_IDS" ]]; then
    # shellcheck disable=SC2086
    docker inspect --format '{{.Name}} {{.Config.Image}} {{.Image}}' $PS_IDS > "$STAGING_DIR/container-images.txt" 2>/dev/null || true
  fi
  IMG_IDS="$(docker compose -f "$COMPOSE_FILE" images -q 2>/dev/null | sort -u || true)"
  if [[ -n "$IMG_IDS" ]]; then
    # shellcheck disable=SC2086
    docker image inspect --format '{{.Id}} {{json .RepoDigests}} {{.Os}}/{{.Architecture}}' $IMG_IDS > "$STAGING_DIR/image-details.txt" 2>/dev/null || true
  fi

  # 2. Arm restart recovery before stopping services cleanly
  log "Stopping Docker Compose services (timeout=${STOP_TIMEOUT}s)..."
  STOPPED_SERVICES=1
  docker compose -f "$COMPOSE_FILE" stop --timeout "$STOP_TIMEOUT"

  PS_AFTER_STOP="$(docker compose -f "$COMPOSE_FILE" ps -aq 2>/dev/null || true)"
  if [[ -n "$PS_AFTER_STOP" ]]; then
    while IFS=' ' read -r cname c_oom c_exit; do
      if [[ "$c_oom" == "true" || "$c_exit" == "137" ]]; then
        die "Container $cname did not stop cleanly (OOMKilled=$c_oom, ExitCode=$c_exit); aborting cold backup."
      fi
    done < <(docker inspect --format '{{.Name}} {{.State.OOMKilled}} {{.State.ExitCode}}' $PS_AFTER_STOP 2>/dev/null || true)
  fi
fi

# 3. Optional SQLite integrity check before archiving
if command -v sqlite3 >/dev/null 2>&1 && [[ -f "$DATA_DIR/sqlite/users.db" ]]; then
  SQLITE_CHECK="$(sqlite3 "$DATA_DIR/sqlite/users.db" "PRAGMA integrity_check;")"
  [[ "$SQLITE_CHECK" == "ok" ]] || die "SQLite integrity check failed: $SQLITE_CHECK"
  log "Verified SQLite user database integrity."
fi

# 4. Archive persistent data under data/ member prefix and verify archive readability
log "Archiving persistent data from $DATA_DIR..."
DATA_PARENT="$(cd "$(dirname "$DATA_DIR")" && pwd)"
DATA_BASE="$(basename "$DATA_DIR")"
if [[ "$DATA_BASE" == "data" ]]; then
  tar -czf "$STAGING_DIR/databus-data.tar.gz" -C "$DATA_PARENT" "data"
elif tar --version 2>/dev/null | grep -q "GNU tar"; then
  tar -czf "$STAGING_DIR/databus-data.tar.gz" -C "$DATA_PARENT" --transform="s|^${DATA_BASE}|data|" "$DATA_BASE"
else
  tar -czf "$STAGING_DIR/databus-data.tar.gz" -C "$DATA_PARENT" "$DATA_BASE"
fi
tar -tzf "$STAGING_DIR/databus-data.tar.gz" >/dev/null
log "Verified databus-data.tar.gz archive."

# 5. Restart services and release Compose lock before checksums/promotion
if [[ "$STOPPED_SERVICES" -eq 1 ]]; then
  log "Restarting Docker Compose services..."
  docker compose -f "$COMPOSE_FILE" start
  STOPPED_SERVICES=0
fi
release_compose_lock

# 6. Generate and verify SHA-256 checksums
(
  cd "$STAGING_DIR"
  for f in ./*; do
    [[ -f "$f" && "$(basename "$f")" != SHA256SUMS* ]] && $SHA_CMD "$(basename "$f")"
  done > SHA256SUMS.tmp
  mv SHA256SUMS.tmp SHA256SUMS
  $SHA_CMD -c SHA256SUMS >/dev/null
)
log "Generated and verified SHA256SUMS."

# 7. Atomically publish verified backup so failed runs never consume retention slots
mv "$STAGING_DIR" "$BACKUP_DIR"
STAGING_DIR=""
log "Published verified backup: $BACKUP_DIR"

# 8. Optional encrypted off-host transfer with strict SSH host-key verification
if [[ -n "$REMOTE_TARGET" ]]; then
  SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=${SSH_KNOWN_HOSTS}")
  if command -v rsync >/dev/null 2>&1; then
    rsync -az -e "ssh ${SSH_OPTS[*]}" "$BACKUP_DIR" "$REMOTE_TARGET"
  elif command -v scp >/dev/null 2>&1; then
    scp -r "${SSH_OPTS[@]}" "$BACKUP_DIR" "$REMOTE_TARGET"
  else
    die "Neither rsync nor scp is available for --remote transfer."
  fi
  log "Transferred backup to $REMOTE_TARGET."
fi

# 9. Rolling backup promotion & pruning
promote_tier() {
  local tier_dir="$1"
  local dst="$tier_dir/$BACKUP_NAME"
  local tmp_dst="$tier_dir/.tmp-$BACKUP_NAME"
  rm -rf "$tmp_dst"
  if ! cp -al "$BACKUP_DIR" "$tmp_dst" 2>/dev/null; then
    rm -rf "$tmp_dst"
    cp -a "$BACKUP_DIR" "$tmp_dst"
  fi
  mv "$tmp_dst" "$dst"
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

log "Backup completed successfully: $BACKUP_DIR"
