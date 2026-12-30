# Backup & Disaster Recovery Runbook

---

## 1. Recovery Objectives (Target)

| Metric | Target | Notes |
|---|---|---|
| **RPO** (Recovery Point Objective) | **24 hours** (daily snapshot) / **≤ 1 hour** if Atlas Continuous Backup/PITR is enabled | Match to business tolerance and Atlas cluster tier. |
| **RTO** (Recovery Time Objective) | **< 45 minutes** for API/VPS rebuild; **< 15 minutes** for release rollback | Assumes encrypted offsite backups and DNS access are ready. |

---

## 2. Backup Scope & Strategy

| Asset | Primary Storage | Backup Method | Offsite Encryption | Retention |
|---|---|---|---|---|
| **MongoDB Atlas database** | Atlas cluster | 1. Atlas automated snapshots (enable Continuous Cloud Backup on M10+).<br>2. Scheduled encrypted `mongodump --archive --gzip` from VPS/runner to offsite object storage (S3/B2/R2). | Encrypt dump with `age` or `gpg --symmetric --cipher-algo AES256` **before** upload; store decryption key in password manager (separate from backup bucket). | 7 daily, 4 weekly, 6 monthly |
| **Application `.env` & secrets** | VPS `/var/www/reatmos-api/shared/.env` (`chmod 600`) | Encrypted copy stored in password manager (e.g. Bitwarden/1Password) + encrypted archive offsite. **Never** commit to Git. | Vault / `age` encryption | Versioned on every secret change |
| **Deployment configs** | GitHub repo (`ecosystem.config.cjs`, `deploy/`, `.github/workflows/`) | Git source control + encrypted snapshot of live `/etc/nginx/sites-available/` & `/etc/ssh/sshd_config.d/`. | Git + encrypted archive | 90 days / full Git history |
| **Media uploads** | Cloudinary (source of truth) | Enable Cloudinary auto-backup or periodic asset manifest export. Local `reward_app/uploads/` holds only temporary files cleaned after upload. | Provider-managed / encrypted | Matches business retention |
| **Redis** | Redis Cloud / local Redis | Ephemeral cache + short-lived 5-min OTP sessions only — **not** a source of truth for financial data. Rebuildable from empty state. | N/A | N/A |

---

## 3. Encrypted Offsite MongoDB Backup Example (Run via Cron / Timer)

Install `mongodb-database-tools` and `age` on the backup host/VPS, store URI in a root-only `chmod 600` file, never inline on the command line (avoids `ps` leaks):

```bash
#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/var/backups/reatmos-mongo"
DATE="$(date -u +%Y-%m-%d_%H%M%S)"
ARCHIVE="${BACKUP_DIR}/reatmos-${DATE}.archive.gz"
ENCRYPTED="${ARCHIVE}.age"
AGE_RECIPIENT_FILE="/etc/reatmos/backup.age.pub"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

# --config reads uri: "mongodb+srv://..." from a chmod 600 YAML file (safe from ps output)
mongodump --config=/etc/reatmos/mongodump.conf --archive="${ARCHIVE}" --gzip
age -r "$(cat "${AGE_RECIPIENT_FILE}")" -o "${ENCRYPTED}" "${ARCHIVE}"
shred -u "${ARCHIVE}"

# Upload ${ENCRYPTED} to offsite S3/B2/R2 bucket with versioning enabled, then prune old local copies:
find "${BACKUP_DIR}" -name '*.age' -mtime +7 -delete
```

---

## 4. Backup Verification (Mandatory — Never Assume Untested Backups Work)

Schedule a **monthly restore test** into a **temporary isolated database** (never overwrite production):

1. Download the latest encrypted `.archive.gz.age` backup from offsite storage.
2. Decrypt locally or on an isolated host:
   ```bash
   age -d -i /path/to/private.agekey -o /tmp/test-restore.archive.gz backup.archive.gz.age
   ```
3. Restore into an isolated test database:
   ```bash
   mongorestore --uri="mongodb://127.0.0.1:27017" \
     --nsFrom="PROD_DB.*" --nsTo="restore_verify.*" \
     --archive=/tmp/test-restore.archive.gz --gzip --drop
   ```
4. Verify key collections and document counts match expectations (`users`, `ordergenerateds`, `vouchercrediteds`, `user_datas`, `userpurchases`, `ordercounters`, `admins`).
5. Delete `/tmp/test-restore.archive.gz` immediately after verification and record the test date + result.

---

## 5. Disaster Recovery Procedure

### Scenario A — Bad Application Release
1. Run `/var/www/reatmos-api/current/deploy/scripts/rollback.sh` (or trigger `deploy.yml` with the last known good SHA).
2. Verify `/health/live` and `/health/ready` return `200`.

### Scenario B — Full VPS Loss / Compromise
1. Provision a new Ubuntu 24.04 VPS and follow [VPS_HARDENING_AND_DEPLOYMENT.md](VPS_HARDENING_AND_DEPLOYMENT.md).
2. **If compromise is suspected:** Immediately rotate **all** secrets (`JWT_SECRET`, `OTP_HMAC_SECRET`, MongoDB DB user password, Redis password, Cloudinary API secret, MSG91 key, Gmail app password, SSH deploy key) before starting the new server.
3. Restore `/var/www/reatmos-api/shared/.env` (`chmod 600`) from the password vault.
4. Update MongoDB Atlas IP allowlist to the new VPS egress IP (remove the old IP).
5. Trigger `Deploy Production VPS` workflow in GitHub Actions with the latest verified `main` commit SHA.
6. Update DNS `A` record for `api.YOUR_DOMAIN` to the new VPS IP and run `certbot --nginx`.
7. Verify `/health/live`, `/health/ready`, auth flow, and admin login.

### Scenario C — Database Corruption / Accidental Deletion
1. Immediately stop write traffic (`pm2 stop reatmos-api` or Nginx maintenance response).
2. Restore Atlas Point-in-Time Recovery (preferred) or decrypt and `mongorestore` the latest verified offsite backup into a **new** cluster/database first.
3. Reconcile document counts and recent orders/payments before pointing `MONGODB_URI` to the restored database.
4. Restart PM2 and confirm `/health/ready` returns `200`.
5. Run a post-incident review and document root cause + preventive action.
