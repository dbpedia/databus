# Databus Backup and Restore

This guide describes how to back up and restore a Databus instance deployed using Docker Compose. It covers persistent data, deployment configuration, software and container image versions, and post-recovery verification.

The procedure uses a **manual cold backup**: all Databus services and other processes that can modify the backed-up data must be stopped while the data is archived. Plan for service downtime.

The guide applies to deployments based on the repository's root [`docker-compose.yml`](../../docker-compose.yml). For deployments with different Compose files, volumes, or external services, adapt the procedure to the actual deployment configuration.

> **Validation status:** The core cold backup and restore procedure has been successfully tested and independently reproduced by a second tester using the original instructions. Production recovery, recovery on a fresh host, online backups, and recovery across software versions have not yet been confirmed. See [Validation history](#validation-history).

## 1. Prerequisites

- Access to the Databus deployment and its configuration, including credentials and secrets.
- Git, Docker Engine, Docker Compose v2, Bash, `tar`, and a SHA-256 checksum utility (`sha256sum` or `shasum`).
- Sufficient disk space for the backup, restored data, and a fallback copy of any existing data.
- A secure backup location outside the Databus repository and its persistent-data directories.
- An approved maintenance window for instances used by other users.
- A known existing artifact, account, and other representative data for post-restore checks.

Run the commands from the Databus repository root on the deployment host, using the same Docker context, Compose project, configuration files, environment files, and profiles as the running instance. The examples assume the root Compose file and `.env` are used without additional options. Adapt every Compose command consistently if your deployment differs.

Use an account that can read all persistent files and restore their ownership and permissions. Run each step in order and check its result before proceeding. If a command fails, stop and investigate rather than continuing with a partial backup or restore.

## 2. What to back up

### Persistent data

Back up the **entire `data/` directory**, including all data required by the Databus services.

| Directory | Contents |
| --- | --- |
| `data/sqlite/` | Databus SQLite database and associated files |
| `data/keypair/` | Cryptographic key material |
| `data/virtuoso/` | Virtuoso database |
| `data/gstore/repo/` | GStore Git-backed storage |
| `data/gstore/logs/` | GStore logs |
| `data/index/` | Lookup search index |
| `data/dav/` | Locally stored WebDAV files, if used |
| `data/tls/` | TLS certificates and Caddy state, if used |

Review the effective Compose configuration to identify any additional bind mounts, named volumes, or persistent storage. The archive commands below cover the standard `data/` bind mounts only. Additional storage, nested mounts, and targets of symbolic links outside `data/` require explicit backup arrangements.

### Configuration and software

Preserve the following together with the persistent data:

- `.env`, `docker-compose.yml`, `search/servlet-config.yml`, and any deployment-specific Compose overrides or configuration files.
- The deployed Git revision, any local modifications needed to reproduce the deployment, and the effective Compose configuration.
- The actual container image references, image IDs, registry digests where available, and platform information. A Git commit or mutable image tag alone does not identify the running software.
- External secrets, certificates, and other deployment dependencies not already included in the backup.

### External dependencies

A Databus backup does not automatically include datasets hosted on external servers or the external OpenID Connect (OIDC) identity provider. Back up these systems separately where you are responsible for them, and ensure the identity provider and other required dependencies can be made available during recovery.

> **Security:** Backups contain sensitive data, potentially including user information, database credentials, private keys, and OIDC secrets. Restrict access, encrypt backups at rest and in transit, and never commit backup files or real credentials to Git.

## 3. Create a backup

### 3.1 Prepare and verify the instance

Check the state of the instance:

```bash
docker compose ps -a
docker compose config --quiet
```

Verify that the expected services are running and that the Databus UI and essential operations work. Record the URL of an existing artifact and any additional data to verify after recovery.

Create a unique backup directory. Use a protected parent directory appropriate for your deployment; `../databus-backups` is an example.

```bash
umask 077
mkdir -p ../databus-backups
BACKUP_DIR="$(mktemp -d ../databus-backups/databus-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX)"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
printf '%s\n' "$BACKUP_DIR"
```

Keep this shell session open for the remaining backup steps so that `BACKUP_DIR` remains set.

### 3.2 Preserve configuration and software information

Do not change the deployment configuration or update container images during the backup.

```bash
tar -czf "$BACKUP_DIR/databus-config.tar.gz" \
  .env docker-compose.yml search/servlet-config.yml

git rev-parse HEAD > "$BACKUP_DIR/git-commit.txt"
git status --short > "$BACKUP_DIR/git-status.txt"
docker compose config > "$BACKUP_DIR/compose-effective.yml"
docker compose version > "$BACKUP_DIR/compose-version.txt"
docker compose images > "$BACKUP_DIR/images.txt"

docker inspect --format '{{.Name}} {{.Config.Image}} {{.Image}}' \
  $(docker compose ps -aq) > "$BACKUP_DIR/container-images.txt"

docker image inspect \
  --format '{{.Id}} {{json .RepoDigests}} {{.Os}}/{{.Architecture}}' \
  $(docker compose images -q | sort -u) > "$BACKUP_DIR/image-details.txt"
```

Include any additional configuration files and local changes required to recreate the instance. The effective Compose configuration is a reference for recovery; it may contain resolved secrets and host-specific paths and should not be used on another host without review.

Ensure the recorded images remain available for recovery, preferably by using immutable image references in deployments or retaining copies of the actual images with `docker image save` in protected storage. Preserve the mapping between image references and image IDs when saving images. Do not rely on mutable tags such as `:dev` or `:latest` to recover the same software.

### 3.3 Stop the services

Prevent external jobs or processes from writing to the instance's persistent data during the backup.

```bash
docker compose stop --timeout 120
docker compose ps -a
```

Confirm that all Databus services, including `databus`, `gstore`, `virtuoso`, and `lookup`, have stopped and shut down cleanly. The timeout is an example; allow sufficient time for a clean database shutdown. Investigate forced termination or shutdown errors before archiving data.

**Do not archive active database files.**

### 3.4 Archive persistent data and verify the backup

```bash
tar -czf "$BACKUP_DIR/databus-data.tar.gz" data/

tar -tzf "$BACKUP_DIR/databus-data.tar.gz" > /dev/null
tar -tzf "$BACKUP_DIR/databus-config.tar.gz" > /dev/null
```

Ensure that the archive contains the expected directories and files. Include and verify any additional persistent storage required by the deployment before restarting its writers.

Generate SHA-256 checksums for the backup files (including any additional regular files placed directly in the backup directory):

```bash
(
  cd "$BACKUP_DIR" || exit 1
  set -- ./*
  sha256sum "$@" > SHA256SUMS.tmp &&
    mv SHA256SUMS.tmp SHA256SUMS
)
```

The command above is for a newly created backup directory containing only non-hidden regular backup files. On systems without `sha256sum`, use `shasum -a 256` instead. For additional backup directories or independently stored image archives, create and retain separate checksums.

Verify the checksums immediately:

```bash
(cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS)
```

On systems using `shasum`, run `shasum -a 256 -c SHA256SUMS` from the backup directory instead.

Archive and checksum verification detect corruption but do not prove that the application can be restored. Only a successful restore and functional verification establish recoverability.

### 3.5 Restart and verify the original instance

```bash
docker compose start
docker compose ps
```

Verify that the expected services are running and that the instance works again. Review logs if necessary:

```bash
docker compose logs --tail=100
```

If the backup fails after services have been stopped, safely restart the original instance and verify its operation before troubleshooting the backup. Do not mark an incomplete backup as successful.

Store a protected, encrypted copy of the complete verified backup off-host. Verify the checksums again after transfer and record the backup date, instance, location, and result.

## 4. Restore a backup

> **Warning:** Restoration replaces the active persistent data with the state captured at backup time. Changes made after the backup will not be present. Never overwrite or delete the current data or configuration without retaining a fallback copy.

Whenever possible, validate the backup on an isolated recovery instance first. Ensure that the recovery instance cannot interfere with the live instance through shared storage, ports, identity-provider settings, or other external systems.

### 4.1 Select and verify the backup

The following steps expect a complete backup created using section 3. Older backups with a different layout must be reviewed and the commands adapted; do not assume that missing configuration or checksums can be reconstructed.

Set `BACKUP_DIR` to the absolute path of the backup to restore:

```bash
BACKUP_DIR=/absolute/path/to/databus-backup

(cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS)
tar -tzf "$BACKUP_DIR/databus-data.tar.gz" > /dev/null
tar -tzf "$BACKUP_DIR/databus-config.tar.gz" > /dev/null
```

Use `shasum -a 256 -c SHA256SUMS` instead if appropriate. Verify all additional backup components. Do not proceed if a checksum or archive check fails, or if any required backup component is missing.

### 4.2 Prepare the recovery environment

- Use the Git revision recorded in `git-commit.txt` and the actual container images recorded in `container-images.txt` and `image-details.txt`. Restore the same software versions before attempting an upgrade.
- On a fresh host, obtain the repository, check out the recorded revision, and make the required images and external dependencies available. On an existing target, do not change the checked-out revision or configuration until its current state has been preserved in step 4.3.
- Review the Databus resource base URL (`DATABUS_RESOURCE_BASE_URL`), OIDC settings, database credentials, network configuration, and storage paths. Preserve the original resource base URL for recovery of the same instance so that existing resource identifiers remain valid.
- Keep the recovery environment isolated when testing with production identifiers or credentials. A change of domain or resource base URL is a separate migration and is not covered by this procedure.

### 4.3 Stop the target instance and preserve its current state

For an existing target instance, use its current Compose configuration to stop and remove its containers before modifying any data or configuration:

```bash
docker compose stop --timeout 120
docker compose ps -a
```

Confirm a clean shutdown and stop any other writers. Then run:

```bash
docker compose down
```

Do **not** use `docker compose down -v`, which can remove named volumes.

Retain the target's current configuration, exact software/image information, and any additional persistent storage for rollback. For the standard deployment, move the current `data/` directory out of the way if it exists:

```bash
umask 077
ROLLBACK_DIR="$(mktemp -d ../databus-pre-restore-XXXXXXXX)"
ROLLBACK_DIR="$(cd "$ROLLBACK_DIR" && pwd)"

if [ -e data ] || [ -L data ]; then
  mv data "$ROLLBACK_DIR/data"
fi
```

Record the rollback directory. If `data/` is a mount point or cannot be moved safely, use a verified snapshot or backup of the current data instead and prepare an empty restoration location. Never extract the archive over existing data. On a fresh host with no previous deployment, there is no previous data to preserve.

### 4.4 Restore configuration and persistent data

Extract the configuration into a separate directory for review:

```bash
CONFIG_DIR="$(mktemp -d ../databus-restore-config-XXXXXXXX)"
tar -xzf "$BACKUP_DIR/databus-config.tar.gz" -C "$CONFIG_DIR"
```

After preserving the target configuration, check out the recorded Git revision if necessary, restore any required local modifications, and review the backed-up settings. Then install the required configuration files. For an unchanged standard deployment:

```bash
cp "$CONFIG_DIR/.env" .env
cp "$CONFIG_DIR/docker-compose.yml" docker-compose.yml
mkdir -p search
cp "$CONFIG_DIR/search/servlet-config.yml" search/servlet-config.yml
chmod 600 .env
```

Restore any additional configuration and secrets. Validate the effective configuration with `docker compose config --quiet` and check its storage mappings before continuing. Ensure that the active `data/` path is absent, or that the designated restoration location is empty when using a separate mount.

Restore the data archive:

```bash
tar --numeric-owner -xzpf "$BACKUP_DIR/databus-data.tar.gz" -C .
du -sh data/
```

Restore ownership and permissions required by the container processes, using appropriate privileges where needed. Verify the expected files and directories, including additional persistent storage. Do not recursively change file ownership or permissions without understanding the requirements of each service.

### 4.5 Start the restored instance

Before starting, verify that each configured image reference resolves locally to the image ID recorded in the backup. If necessary, load retained images or retrieve the recorded immutable registry digests and update the Compose image references accordingly. Do not silently substitute newer images.

```bash
docker compose config --images
docker compose up -d --pull never --no-build
docker compose ps
docker compose logs --tail=100
```

Confirm that all expected services start successfully, and compare `docker compose images` and the actual container image IDs with the backup records. Keep public traffic and external writers disabled until recovery has been validated.

## 5. Validate the restored instance

A successful container start is not sufficient. Perform functional checks using data known to exist at the time of backup:

- [ ] All expected services are running and the Databus UI is accessible.
- [ ] An existing user can log in and access the correct account and resources.
- [ ] Previously published groups, artifacts, versions, and file distribution metadata are available and correct.
- [ ] Existing metadata can be retrieved through the Databus API and SPARQL endpoint.
- [ ] Previously published resources can be found through Databus search.
- [ ] Publishing a new test artifact or version succeeds, and the published metadata can be retrieved.
- [ ] Locally hosted WebDAV files, collections, API keys, download statistics, and other relevant features work, where enabled and applicable.
- [ ] Container logs contain no errors that affect normal operation.

Use a designated test account and resources for write checks. Clean up temporary test data when safe to do so. Record the backup identifier, recovery environment, restored software versions, checks performed, results, errors, and recovery duration.

Only return a recovered production instance to service after the required checks pass. Retain the previous data and configuration until recovery has been accepted and the applicable retention period has elapsed.

### Recovery failure and rollback

If recovery or validation fails, keep the target isolated and retain the failed state and logs for investigation. Stop the restored services, move the restored data out of the active location, and reinstate the preserved data, configuration, and matching images before restarting the original target. Verify its functionality again. If no usable previous state exists, recover from another verified backup or investigate the failure in isolation.

## 6. Operational recommendations

For regularly operated Databus instances, establish an operational backup policy that covers:

- **Frequency:** Schedule backups according to the acceptable amount of data loss (recovery point objective, RPO), and create a backup before software upgrades or significant configuration changes.
- **Retention and storage:** Define retention periods and keep encrypted, access-controlled off-host copies. Avoid relying on backups stored only on the Databus host.
- **Monitoring:** Record backup success or failure, verify checksums, and alert the responsible operators when backups fail or become overdue.
- **Restore testing:** Test recovery regularly, including on an independent host, and after significant changes to the deployment or backup procedure.
- **Recovery objectives:** Define the acceptable recovery time (recovery time objective, RTO), document responsibilities, and measure recovery duration during tests.
- **Automation:** Automate backup and verification when a safe, tested implementation is available. The repository's existing [`backup.sh`](../../backup.sh) must be reviewed before operational use; it references `/devenv/data` and a placeholder destination and was not used in the verified recovery test.

Online backups, automated production backup and restore, and cross-version recovery require separate implementation and validation. This guide does not establish a production backup schedule or certify a production disaster-recovery solution.

## Validation history

### Initial recovery test

| Item | Result |
| --- | --- |
| Test date | 11 November 2026 |
| Environment | Localhost, root Docker Compose configuration |
| Repository revision | [`bfb63951bc2f884c83f15117d93e3754489070fb`](https://github.com/dbpedia/databus/commit/bfb63951bc2f884c83f15117d93e3754489070fb) (`main` at the time of testing) |
| Recovery scenario | Same-host cold backup and restore with the same application configuration |
| Verified functionality | Service startup, existing artifact access, account login, search, SPARQL retrieval, and publishing new data |
| Result | PASS |

The restored test artifact was `http://localhost:3000/tester_one/backup-test/restore-check/2026.11.11`.

The deployed images included mutable tags, so the recorded Git revision alone is not sufficient to reproduce the exact container environment.

### Independent reproduction

A second tester followed the original documented manual cold backup and restore instructions and confirmed that the procedure works.

**Result:** PASS (reported by the second tester). The test date, environment, software revision, and detailed verification results have not been recorded here.

### Remaining validation

Both successful tests establish evidence for the original core procedure. The additional safeguards introduced in this guide, including checksum manifests, exact image recovery, and expanded configuration backup, still require end-to-end validation. Recovery on a fresh host, production recovery, online backups, and cross-version recovery have not been confirmed.

## Related files

- [`docker-compose.yml`](../../docker-compose.yml) — service definitions and storage mappings.
- [`search/servlet-config.yml`](../../search/servlet-config.yml) — Lookup configuration.
- [`backup.sh`](../../backup.sh) — existing backup script, pending operational review.
