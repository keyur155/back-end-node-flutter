# Production Readiness & Security Verification Checklist

> Mark an item `[x]` **only after** running the verification command and confirming the result in staging/production. Items marked **Pending** have not yet been verified against live infrastructure.

---

## 1. Application Security

- [x] `x-powered-by` disabled; security headers & HSTS (prod) enabled — verified in `tests/security-hardening.test.js`
- [x] Explicit `CORS_ORIGINS` allowlist (no wildcard `*`) — verified in `tests/env.test.js` & `tests/health-and-app.test.js`
- [x] Request body size limit (`100kb`) & malformed JSON handling — verified in `tests/security-hardening.test.js`
- [x] General + auth/OTP/admin rate limiting (`/health/*` exempt) — verified in `tests/security-hardening.test.js`
- [x] NoSQL operator injection (`$`, `.`) & prototype-pollution rejection + HPP collapse — verified in `tests/security-hardening.test.js`
- [x] Multer upload limits (5 MB, MIME/ext allowlist, UUID filename, cleanup) — verified in `tests/security-hardening.test.js`
- [x] `trust proxy` configured via env (`1` behind single Nginx hop) — verified in `config/env.js`
- [x] HTTP server timeouts configured (`requestTimeout=30s`, `headersTimeout=35s`, `keepAliveTimeout=5s`) — verified in `server.js`
- [ ] **Verify live headers against HTTPS endpoint:**
  ```bash
  curl -sI https://api.YOUR_DOMAIN/health/live
  ```

## 2. Authentication & Authorization

- [x] `Bearer` + `HS256` + `24`-hex `userId` enforced; zero token/secret logging — verified in `tests/auth-security.test.js`
- [x] Admin RBAC: `POST /admin/login` (bcrypt) + `requireAdmin` on all 15 admin routes + token-type separation — verified in `tests/admin-rbac.test.js`
- [x] IDOR closed across `home`, `coin`, `order`, and `voucher` controllers — verified in `tests/idor-financial.test.js`
- [x] OTP: 4-digit CSPRNG, dedicated `OTP_HMAC_SECRET`, Redis-first Lua store with MongoDB fallback, 5-min expiry, 5-attempt cap, 60s cooldown — verified in `tests/otp-store.test.js`
- [x] Google Play reviewer login disabled unless explicitly enabled & configured — verified in `tests/auth-security.test.js`
- [ ] **Pending:** Rotate previously exposed credentials externally (Cloudinary API secret, Razorpay test keys, Gmail app password, `JWT_SECRET`).
- [ ] **Pending:** Migrate existing MongoDB `admins` passwords to `bcrypt` hashes (cost ≥ 10).
- [ ] **Pending:** Add server-side recycling-machine authenticity verification for `redeemQr`.
- [ ] **Pending:** Smoke-test real Redis Lua `EVAL` OTP issuance/verification in staging.

## 3. Database Security & Reliability

- [x] Mongoose pooling, timeouts, duplicate guard, lifecycle events, redacted errors, graceful disconnect — verified in `tests/database.test.js`
- [x] Server-side pricing & MongoDB transactions in `orderGenerated`, `checkOutVoucher`, `redeemQr` — verified in `tests/idor-financial.test.js`
- [ ] **Pending (Atlas):** Remove `0.0.0.0/0` from Atlas Network Access; allowlist only VPS IP.
- [ ] **Pending (Atlas):** Verify `ordercounters` `{ date: 1 }` unique index & run live concurrent upsert test:
  ```js
  db.ordercounters.getIndexes()
  ```
- [ ] **Pending (Atlas):** Check `ordergenerateds` `product_id` `$type` and approve `Number` → `String`/`ObjectId` migration (`PROD-*` / ObjectId currently cast-fail on `Number`).
- [ ] **Pending (Atlas):** Check `user_datas` for duplicate `transaction_id` before adding a unique index.
- [ ] **Pending (Atlas):** Check `ordergenerateds` for non-numeric `product_price` strings.

## 4. Network & VPS Hardening (Ubuntu 24.04)

- [ ] Dedicated non-root `deploy` user created; SSH root login & password auth disabled:
  ```bash
  sudo sshd -T | grep -E 'permitrootlogin|passwordauthentication|allowusers'
  ```
- [ ] UFW active; only `22`, `80`, `443` open (`3000` NOT exposed):
  ```bash
  sudo ufw status verbose
  ```
- [ ] Node.js bound exclusively to `127.0.0.1:3000`:
  ```bash
  ss -tlnp | grep 3000
  ```
- [ ] Fail2ban active and monitoring SSH:
  ```bash
  sudo fail2ban-client status sshd
  ```
- [ ] Automatic security updates active:
  ```bash
  sudo systemctl status unattended-upgrades --no-pager
  ```

## 5. TLS & Reverse Proxy (Nginx + Certbot)

- [ ] Nginx config valid & `server_tokens off`:
  ```bash
  sudo nginx -t
  ```
- [ ] HTTPS certificate valid & renewal dry-run passes:
  ```bash
  sudo certbot renew --dry-run
  echo | openssl s_client -servername api.YOUR_DOMAIN -connect api.YOUR_DOMAIN:443 2>/dev/null | openssl x509 -noout -dates
  ```
- [ ] HTTP redirects to HTTPS (`301`):
  ```bash
  curl -sI http://api.YOUR_DOMAIN/health/live | head -n 5
  ```

## 6. Dependencies & CI/CD Security

- [x] Unused packages removed (`radis`, `ioredis`, `msg91`, `mongoose-aggregate-paginate-v2`); native Node 22 `fetch` replaces undeclared `node-fetch`/`axios`.
- [x] `.github/workflows/ci.yml`, `codeql.yml`, and `deploy.yml` created with least-privilege permissions.
- [ ] **Pending:** Run online `npm audit --omit=dev` (unavailable in offline sandbox).
- [ ] **Pending:** Evaluate `multer@2.x` upgrade separately.
- [ ] **Pending:** Pin third-party GitHub Actions to full reviewed commit SHAs.
- [ ] **Pending:** Configure GitHub Environment `production` secrets (`VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`).
- [ ] **Pending:** Run full `ci.yml` + `codeql.yml` on GitHub and confirm green before enabling deploys.

## 7. Monitoring, Logging & Health Checks

- [x] Structured JSON logger (`LOG_FORMAT=json`) with secret/URI/query redaction and `X-Request-Id` correlation IDs — verified in `tests/logging.test.js`
- [x] `/health/live` and `/health/ready` endpoints implemented — verified in `tests/health-and-app.test.js`
- [ ] **Pending:** Install and configure `pm2-logrotate` on VPS (`pm2 conf pm2-logrotate`).
- [ ] **Pending:** Set up external uptime monitor polling `https://api.YOUR_DOMAIN/health/ready` every 1–5 min with email/alert notification.
- [ ] **Verify health endpoints on VPS:**
  ```bash
  curl -sf http://127.0.0.1:3000/health/live
  curl -sf http://127.0.0.1:3000/health/ready
  ```

## 8. Backups, Rollback & Graceful Shutdown

- [x] Atomic release script (`deploy/scripts/deploy-release.sh`) with automatic rollback and 5-release retention.
- [x] Manual rollback script (`deploy/scripts/rollback.sh`).
- [x] Graceful `SIGTERM`/`SIGINT` shutdown (`HTTP → Redis → MongoDB`) — verified in `tests/shutdown.test.js`.
- [ ] **Pending:** Configure encrypted offsite MongoDB backups + `.env` vault copy.
- [ ] **Pending:** Complete **one full restore test** into an isolated DB and document results.
- [ ] **Pending:** Perform one live rollback drill on staging/VPS (`rollback.sh`).

## 9. Performance & Smoke Testing (Staging/Pre-Launch)

- [ ] Measure baseline latency and error rate under light concurrent load (do not run against production blindly):
  ```bash
  npx autocannon -c 20 -d 15 http://127.0.0.1:3000/health/live
  ```
- [ ] Confirm PM2 memory remains well below `512M` restart threshold (`pm2 status` / `pm2 monit`).
- [ ] Verify zero uncaught exceptions or leaked secrets in `shared/logs/error.log` and `shared/logs/out.log`.
