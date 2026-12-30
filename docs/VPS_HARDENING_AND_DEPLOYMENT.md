# VPS Hardening & Deployment Guide (Ubuntu 24.04 — Hostinger KVM 1, No Docker)

Architecture:

```text
Internet (HTTPS :443 / HTTP :80 redirect)
   │
   ▼
UFW Firewall (allow 22/tcp restricted, 80/tcp, 443/tcp only; port 3000 BLOCKED)
   │
   ▼
Nginx + Let's Encrypt TLS (api.YOUR_DOMAIN)
   │  proxy_pass http://127.0.0.1:3000
   ▼
PM2 (reatmos-api, fork mode, non-root user `deploy`)
   │
   ▼
Node.js 22 LTS + Express API (bound to 127.0.0.1:3000)
   │
   ├── MongoDB Atlas (TLS, IP-allowlisted to VPS egress IP)
   └── Redis (TLS/password auth, optional cache + primary OTP store)
```

> Replace all placeholders (`YOUR_DOMAIN`, `YOUR_VPS_IP`, `YOUR_ADMIN_IP`, `deploy`) with real values. Never commit real credentials or server IPs to Git.

---

## 1. Initial OS Updates & Automatic Security Patching

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades apt-listchanges curl ca-certificates gnupg ufw fail2ban nginx certbot python3-certbot-nginx
sudo dpkg-reconfigure -plow unattended-upgrades
```

Verify unattended upgrades are active:
```bash
sudo systemctl status unattended-upgrades --no-pager
```

---

## 2. Dedicated Non-Root Deploy User

Never run Node.js, PM2, or GitHub Actions deployments as `root`.

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo mkdir -p /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh
# Paste your local admin public key AND GitHub Actions deploy public key:
sudo nano /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys
sudo chown -R deploy:deploy /home/deploy/.ssh
```

Create application directories owned by `deploy`:
```bash
sudo mkdir -p /var/www/reatmos-api/{releases,shared/logs,shared/uploads}
sudo chown -R deploy:deploy /var/www/reatmos-api
sudo chmod 750 /var/www/reatmos-api/shared
```

---

## 3. SSH Hardening

> **Important:** Keep a second root/admin SSH session open until you verify key-based login as `deploy` works!

Create `/etc/ssh/sshd_config.d/99-hardening.conf`:
```conf
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowTcpForwarding no
AllowUsers deploy
```

Validate and reload:
```bash
sudo sshd -t && sudo systemctl reload ssh
```

Test from a new terminal:
```bash
ssh -i ~/.ssh/your_key deploy@YOUR_VPS_IP
```

---

## 4. UFW Firewall & Fail2ban

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing

# Restrict SSH (optionally replace with: sudo ufw allow from YOUR_ADMIN_IP to any port 22 proto tcp)
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow 80/tcp comment 'HTTP (ACME + redirect)'
sudo ufw allow 443/tcp comment 'HTTPS API'

# Port 3000 is intentionally NOT allowed (Nginx proxies via 127.0.0.1:3000)
sudo ufw enable
sudo ufw status verbose
```

Configure Fail2ban (`/etc/fail2ban/jail.local`):
```ini
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
port    = ssh
mode    = aggressive
```

Enable Fail2ban:
```bash
sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

---

## 5. Install Node.js 22 LTS & PM2

```bash
# Install Node.js 22 LTS (NodeSource official repo)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # confirm v22.x
npm -v

# Install PM2 globally
sudo npm install -g pm2
```

As the `deploy` user:
```bash
sudo -iu deploy
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 20M
pm2 set pm2-logrotate:retain 14
pm2 set pm2-logrotate:compress true
pm2 set pm2-logrotate:rotateInterval '0 0 * * *'

# Configure PM2 to start on VPS reboot (follow the sudo command printed by pm2 startup)
pm2 startup systemd -u deploy --hp /home/deploy
```

---

## 6. Configure Production `.env` (VPS Only)

As `deploy`:
```bash
nano /var/www/reatmos-api/shared/.env
chmod 600 /var/www/reatmos-api/shared/.env
```

Use [.env.example](../.env.example) as the checklist. Confirm:
- `NODE_ENV=production`
- `HOST=127.0.0.1`
- `PORT=3000`
- `TRUST_PROXY=1`
- `CORS_ORIGINS=https://admin.YOUR_DOMAIN` (comma-separated, no `*`)
- `JWT_SECRET` (new random secret ≥ 32 chars)
- `OTP_HMAC_SECRET` (separate new random secret ≥ 32 chars, **different from `JWT_SECRET`**)
- `MONGODB_URI`, `REDIS_*`, `CLOUDINARY_*`, `MSG91_*`, `EMAIL_*`, `PHP_API_BASE_URL`
- `GOOGLE_PLAY_REVIEW_LOGIN_ENABLED=false` (unless actively under store review)

---

## 7. DNS, Nginx Reverse Proxy & Let's Encrypt HTTPS

1. **DNS:** Create an `A` record for `api.YOUR_DOMAIN` pointing to `YOUR_VPS_IP` (and `AAAA` only if IPv6 is configured).
2. **Nginx:** Copy [deploy/nginx/api.example.conf](../deploy/nginx/api.example.conf) to `/etc/nginx/sites-available/api.YOUR_DOMAIN.conf`, replace `api.YOUR_DOMAIN`, and enable:
   ```bash
   sudo ln -s /etc/nginx/sites-available/api.YOUR_DOMAIN.conf /etc/nginx/sites-enabled/
   sudo rm -f /etc/nginx/sites-enabled/default
   ```
   *(For the very first certificate issue before `/etc/letsencrypt/live/...` exists, temporarily comment the `ssl_*` lines, run `certbot --nginx -d api.YOUR_DOMAIN`, then re-apply the hardened config and reload.)*
3. **Validate & reload:**
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```
4. **Verify automatic certificate renewal:**
   ```bash
   sudo certbot renew --dry-run
   ```

---

## 8. MongoDB Atlas Network Security

1. In MongoDB Atlas → **Network Access**, remove `0.0.0.0/0`.
2. Add **only** your VPS static egress IP (`/32`) and your developer IP (for temporary admin maintenance).
3. Use a dedicated Atlas database user with least-privilege `readWrite` access to the application database only (never an org/project admin user).

---

## 9. Required GitHub Repository Secrets (for CI/CD)

Under **GitHub → Settings → Environments → `production`** (and/or Repository Secrets):

| Secret | Value |
|---|---|
| `VPS_HOST` | VPS hostname or IP |
| `VPS_PORT` | SSH port (e.g. `22`) |
| `VPS_USER` | `deploy` |
| `VPS_SSH_KEY` | Private Ed25519 key for GitHub Actions deploy user |
| `VPS_KNOWN_HOSTS` | Output of `ssh-keyscan -p 22 YOUR_VPS_IP` verified out-of-band |
| `VPS_APP_ROOT` | `/var/www/reatmos-api` (optional; defaults to this) |

---

## 10. Manual Rollback Procedure

```bash
ssh deploy@YOUR_VPS_IP
# Roll back to previous release:
/var/www/reatmos-api/current/deploy/scripts/rollback.sh
# Or roll back to a specific release folder:
/var/www/reatmos-api/current/deploy/scripts/rollback.sh <release_id>
```
