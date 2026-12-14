#!/usr/bin/env bash
# ============================================================================
# Alchymine — DigitalOcean One-Click Deployment Script
#
# Provisions a fresh Ubuntu 22.04 droplet with the full Alchymine production
# stack: Docker, Nginx, Let's Encrypt SSL, PostgreSQL, Redis, FastAPI, Next.js,
# Celery, and automated backups.
#
# Usage (run ON the droplet after SSH'ing in):
#   Review a checked-out revision before running as root.
#   git clone https://github.com/realsammyt/Alchymine.git
#   cd Alchymine
#   bash infrastructure/scripts/deploy-digitalocean.sh
#
# Prerequisites:
#   - DigitalOcean Droplet (Ubuntu 22.04, 4GB+ RAM recommended)
#   - Domain DNS already pointing to droplet IP (A records for domain + www)
#   - SSH access to the droplet as root or sudo user
#
# What this script does:
#   1. Updates system packages and installs dependencies
#   2. Installs Docker Engine + Docker Compose
#   3. Configures UFW firewall (review existing rules)
#   4. Creates non-root deploy user
#   5. Installs the reviewed Git revision
#   6. Generates secure secrets (.env.production)
#   7. Obtains SSL certificate via Let's Encrypt
#   8. Starts the full production stack
#   9. Configures automated daily backups via cron
#  10. Configures unattended security updates
#
# ============================================================================
set +x
set -euo pipefail

# ── Color output helpers ─────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

info()  { echo -e "${BLUE}[INFO]${NC}  $*"; }
ok()    { echo -e "${GREEN}[OK]${NC}    $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }
step()  { echo -e "\n${GREEN}═══════════════════════════════════════════════════════${NC}"; echo -e "${GREEN}  STEP $1: $2${NC}"; echo -e "${GREEN}═══════════════════════════════════════════════════════${NC}\n"; }

# ── Pre-flight checks ────────────────────────────────────────────────────────
if [[ $EUID -ne 0 ]]; then
    error "This script must be run as root. Use: sudo bash $0"
    exit 1
fi

echo ""
echo "============================================"
echo "  Alchymine — DigitalOcean Deployment"
echo "============================================"
echo ""

DEPLOY_USER="alchymine"
DEPLOY_HOME="/home/${DEPLOY_USER}"
APP_DIR="${DEPLOY_HOME}/Alchymine"
ENV_FILE="${APP_DIR}/.env.production"
if [[ -e "${ENV_FILE}" || -L "${ENV_FILE}" ]]; then
    error "Existing production settings found. Preserve the encryption key and use the release upgrade procedure."
    exit 1
fi
if command -v docker >/dev/null && docker volume inspect alchymine-db-data >/dev/null 2>&1; then
    error "Existing database volume found. Restore the matching settings before upgrading."
    exit 1
fi

SOURCE_DIR=$(cd "$(dirname "$0")/../.." && pwd -P)
SOURCE_COMMIT=$(git -C "$SOURCE_DIR" rev-parse --verify HEAD)
if [[ -e "$APP_DIR" || -L "$APP_DIR" ]]; then
    error "The installation directory is occupied. Inspect it before installing. Use a separate source checkout."
    exit 1
fi
if ! git -C "$SOURCE_DIR" diff --quiet HEAD -- infrastructure/scripts/deploy-digitalocean.sh; then
    error "Run the installer from the reviewed commit without local script edits."
    exit 1
fi

# ── Collect required information ─────────────────────────────────────────────
read -rp "Enter your domain name (e.g., alchymine.com): " DOMAIN
DOMAIN="${DOMAIN,,}"
if [[ ${#DOMAIN} -gt 249 || ! "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then
    error "Enter a DNS name without a scheme, port or path."
    exit 1
fi
read -rp "Enter your email for SSL certificates and alerts: " SSL_EMAIL
read -rp "Enter your verified Resend sender email: " EMAIL_FROM
for address in "$SSL_EMAIL" "$EMAIL_FROM"; do
    if [[ ! "$address" =~ ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ ]]; then
        error "Use a plain contact address and sender address."
        exit 1
    fi
done
read -rsp "Enter your Resend API key: " RESEND_API_KEY
echo
read -rsp "Enter your Anthropic API key (optional): " ANTHROPIC_API_KEY
echo
if [[ ! "$RESEND_API_KEY" =~ ^re_[a-zA-Z0-9_-]+$ ]] ||
   [[ -n "$ANTHROPIC_API_KEY" && ! "$ANTHROPIC_API_KEY" =~ ^sk-ant-[a-zA-Z0-9_-]+$ ]]; then
    error "Check the format of your API keys."
    exit 1
fi

# Confirm before proceeding
echo ""
info "Deployment configuration:"
info "  Revision:   ${SOURCE_COMMIT}"
info "  Domain:     ${DOMAIN}"
info "  Email:      ${SSL_EMAIL}"
info "  Mail sender: ${EMAIL_FROM}"
echo ""
read -rp "Proceed with deployment? (y/N): " CONFIRM
if [[ "${CONFIRM,,}" != "y" ]]; then
    info "Deployment cancelled."
    exit 0
fi

DEPLOY_START=$(date +%s)

# ══════════════════════════════════════════════════════════════════════════════
step "1/10" "Updating system packages"
# ══════════════════════════════════════════════════════════════════════════════
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get upgrade -y -qq
apt-get install -y -qq \
    apt-transport-https \
    ca-certificates \
    curl \
    gnupg \
    lsb-release \
    git \
    cron \
    python3 \
    ufw \
    fail2ban \
    unattended-upgrades \
    logrotate \
    htop \
    jq
ok "System packages updated."

# ══════════════════════════════════════════════════════════════════════════════
step "2/10" "Installing Docker Engine + Compose"
# ══════════════════════════════════════════════════════════════════════════════
if command -v docker &>/dev/null; then
    ok "Docker already installed: $(docker --version)"
else
    # Add Docker's official GPG key
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc

    # Read the codename from the Ubuntu host, outside the repository.
    # shellcheck source=/dev/null
    . /etc/os-release
    echo \
      "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
      ${VERSION_CODENAME:?Missing Ubuntu codename} stable" | \
      tee /etc/apt/sources.list.d/docker.list > /dev/null

    apt-get update -qq
    apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    ok "Docker installed: $(docker --version)"
fi

# Ensure Docker starts on boot
systemctl enable docker
systemctl start docker

# ══════════════════════════════════════════════════════════════════════════════
step "3/10" "Configuring firewall (UFW)"
# ══════════════════════════════════════════════════════════════════════════════
# Preserve existing rules. This installer targets a fresh host with SSH on port 22.
ufw default deny incoming
ufw default allow outgoing

# SSH — rate limit to slow brute force
ufw limit 22/tcp

# HTTP + HTTPS — required for web traffic and Let's Encrypt
ufw allow 80/tcp
ufw allow 443/tcp

# Enable firewall
ufw --force enable
ok "Allowed SSH (rate-limited), HTTP and HTTPS. Check any existing rules."

# ══════════════════════════════════════════════════════════════════════════════
step "4/10" "Configuring fail2ban + SSH hardening"
# ══════════════════════════════════════════════════════════════════════════════
# Configure fail2ban for SSH brute force protection
cat > /etc/fail2ban/jail.local << 'EOF'
[DEFAULT]
bantime  = 3600
findtime = 600
maxretry = 5
backend  = systemd

[sshd]
enabled = true
port    = ssh
filter  = sshd
maxretry = 3
bantime = 86400
EOF

systemctl enable fail2ban
systemctl restart fail2ban
ok "fail2ban configured: 3 failed SSH attempts = 24h ban."

# A server option alone cannot tell us whether the operator has a working key.
info "Verify a second SSH session with a key before disabling password access."

# ══════════════════════════════════════════════════════════════════════════════
step "5/10" "Creating deploy user + project directory"
# ══════════════════════════════════════════════════════════════════════════════


if id "${DEPLOY_USER}" &>/dev/null; then
    ok "User '${DEPLOY_USER}' already exists."
else
    useradd -m -s /bin/bash -G docker "${DEPLOY_USER}"
    ok "Created user '${DEPLOY_USER}' with Docker access."
fi

# Ensure user is in docker group
usermod -aG docker "${DEPLOY_USER}"

# An archive of the reviewed commit excludes local settings and stays
# at the selected revision if the default branch moves during setup.
sudo -u "$DEPLOY_USER" mkdir -m 0750 "$APP_DIR"
git -C "$SOURCE_DIR" archive "$SOURCE_COMMIT" |
    sudo -u "$DEPLOY_USER" tar -xf - --no-same-owner -C "$APP_DIR"

cd "${APP_DIR}"

# ══════════════════════════════════════════════════════════════════════════════
step "6/10" "Generating secure production secrets"
# ══════════════════════════════════════════════════════════════════════════════
# Check again after cloning. A copied file must never be overwritten.
if [[ -e "$ENV_FILE" || -L "$ENV_FILE" ]] || docker volume inspect alchymine-db-data >/dev/null 2>&1; then
    error "Settings or data already exist. Use the upgrade procedure."
    exit 1
fi

JWT_SECRET=$(openssl rand -hex 32)
DB_PASSWORD=$(openssl rand -hex 24)
REDIS_PASSWORD=$(openssl rand -hex 24)
ENCRYPTION_KEY=$(python3 -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())")

(
umask 077
set -o noclobber
cat > "${ENV_FILE}" << ENVEOF
# ============================================================================
# Alchymine — Production Environment (auto-generated $(date -u +%Y-%m-%dT%H:%M:%SZ))
# IMPORTANT: Never commit this file to version control.
# ============================================================================

# ── Domain & SSL ─────────────────────────────────────────────────────────────
DOMAIN=${DOMAIN}
SSL_EMAIL=${SSL_EMAIL}

# ── Application ──────────────────────────────────────────────────────────────
ENVIRONMENT=production
LOG_LEVEL=WARNING
ALLOWED_ORIGINS=https://${DOMAIN},https://www.${DOMAIN}

# ── API Security ─────────────────────────────────────────────────────────────
JWT_SECRET_KEY=${JWT_SECRET}
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=30
REFRESH_TOKEN_EXPIRE_DAYS=7

# ── Data Encryption ──────────────────────────────────────────────────────────
# Fernet-compatible key for column-level encryption of PII and sensitive data.
ALCHYMINE_ENCRYPTION_KEY=${ENCRYPTION_KEY}

# ── PostgreSQL ───────────────────────────────────────────────────────────────
POSTGRES_HOST=db
POSTGRES_PORT=5432
POSTGRES_DB=alchymine
POSTGRES_USER=alchymine
POSTGRES_PASSWORD=${DB_PASSWORD}
DATABASE_URL=postgresql+asyncpg://alchymine:${DB_PASSWORD}@db:5432/alchymine

# ── Redis ────────────────────────────────────────────────────────────────────
REDIS_PASSWORD=${REDIS_PASSWORD}
REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379/0
REDIS_CACHE_URL=redis://:${REDIS_PASSWORD}@redis:6379/1
CELERY_BROKER_URL=redis://:${REDIS_PASSWORD}@redis:6379/0
CELERY_RESULT_BACKEND=redis://:${REDIS_PASSWORD}@redis:6379/1

# ── Celery ───────────────────────────────────────────────────────────────────

# ── Next.js Frontend ─────────────────────────────────────────────────────────
NEXT_PUBLIC_API_URL=
NEXT_PUBLIC_SITE_URL=https://${DOMAIN}
FRONTEND_URL=https://${DOMAIN}
EMAIL_FROM=${EMAIL_FROM}
FEEDBACK_NOTIFY_EMAIL=${SSL_EMAIL}
RESEND_API_KEY=${RESEND_API_KEY}
BLUEPRINT_SANDBOX_ENABLED=false
NEXT_PUBLIC_APP_NAME=Alchymine
NEXT_PUBLIC_APP_URL=https://${DOMAIN}
WEB_PORT=3000
API_PORT=8000

# ── Claude API ───────────────────────────────────────────────────────────────
ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}

# ── Backup ───────────────────────────────────────────────────────────────────
BACKUP_RETENTION=30
ENVEOF
)

# Secure the env file
chmod 600 "${ENV_FILE}"
chown "${DEPLOY_USER}:${DEPLOY_USER}" "${ENV_FILE}"
ok "Production secrets generated and saved to .env.production"
ok "File permissions set to 600 (owner read/write only)."

# ══════════════════════════════════════════════════════════════════════════════
step "7/10" "Obtaining SSL certificate (Let's Encrypt)"
# ══════════════════════════════════════════════════════════════════════════════
info "Requesting SSL certificate for ${DOMAIN} and www.${DOMAIN}..."
info "Make sure your DNS A records point to this server's IP address."
echo ""

# Use the existing init-ssl.sh script
cd "${APP_DIR}/infrastructure/scripts"
# Domain was restricted to DNS labels before use as a literal replacement.
sudo -u "$DEPLOY_USER" sed -i "s/alchymine\\.com/${DOMAIN}/g" ../nginx/nginx.conf ../nginx/ssl-params.conf
bash init-ssl.sh

cd "${APP_DIR}"
ok "SSL certificate obtained."

# ══════════════════════════════════════════════════════════════════════════════
step "8/10" "Building and starting production stack"
# ══════════════════════════════════════════════════════════════════════════════
cd "${APP_DIR}/infrastructure"

info "Building Docker images (this may take 5-10 minutes on first run)..."
compose=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.prod.yml)
"${compose[@]}" config --quiet
"${compose[@]}" build --pull
info "Starting data services and creating the schema..."
"${compose[@]}" up -d --wait --wait-timeout 120 db redis
"${compose[@]}" run --rm --no-deps api alembic upgrade head
"${compose[@]}" up -d --wait --wait-timeout 240
"${compose[@]}" ps
ok "Production services passed their startup checks."

cd "${APP_DIR}"

# ══════════════════════════════════════════════════════════════════════════════
step "9/10" "Setting up automated backups"
# ══════════════════════════════════════════════════════════════════════════════
BACKUP_DIR="${APP_DIR}/backups"
install -d -m 0700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$BACKUP_DIR"

# Make backup script executable
chmod +x "${APP_DIR}/infrastructure/scripts/backup-db.sh"

# Add daily backup cron job (runs at 3:00 AM server time)
CRON_LINE="0 3 * * * umask 077 && cd ${APP_DIR} && bash infrastructure/scripts/backup-db.sh ${BACKUP_DIR} >> ${BACKUP_DIR}/backup.log 2>&1"

# Install cron job for deploy user (avoid duplicates)
if ! existing=$(LC_ALL=C crontab -u "$DEPLOY_USER" -l 2>&1); then
    [[ "$existing" == "no crontab for $DEPLOY_USER" ]] || { error "Cannot read deploy user's crontab."; exit 1; }
    existing=""
fi
if [[ "$existing" != *"infrastructure/scripts/backup-db.sh"* ]]; then
    printf '%s\n%s\n' "$existing" "$CRON_LINE" | crontab -u "$DEPLOY_USER" -
fi
ok "Daily database backup scheduled at 3:00 AM → ${BACKUP_DIR}"

# ══════════════════════════════════════════════════════════════════════════════
step "10/10" "Enabling unattended security updates"
# ══════════════════════════════════════════════════════════════════════════════
cat > /etc/apt/apt.conf.d/50unattended-upgrades << 'EOF'
Unattended-Upgrade::Allowed-Origins {
    "${distro_id}:${distro_codename}";
    "${distro_id}:${distro_codename}-security";
    "${distro_id}ESMApps:${distro_codename}-apps-security";
    "${distro_id}ESM:${distro_codename}-infra-security";
};
Unattended-Upgrade::AutoFixInterruptedDpkg "true";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "false";
EOF

cat > /etc/apt/apt.conf.d/20auto-upgrades << 'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF

systemctl enable unattended-upgrades
systemctl restart unattended-upgrades
ok "Unattended security updates enabled."

# ══════════════════════════════════════════════════════════════════════════════
# Final Summary
# ══════════════════════════════════════════════════════════════════════════════
DEPLOY_END=$(date +%s)
DEPLOY_DURATION=$(( DEPLOY_END - DEPLOY_START ))

echo ""
echo "============================================"
echo "  Alchymine Deployment Complete!"
echo "============================================"
echo ""
echo "  Domain:       https://${DOMAIN}"
echo "  Time:         ${DEPLOY_DURATION} seconds"
echo "  Deploy user:  ${DEPLOY_USER}"
echo "  App dir:      ${APP_DIR}"
echo "  Backups:      ${BACKUP_DIR} (daily at 3 AM)"
echo ""
echo "  Services running:"
echo "    - Nginx      (reverse proxy + SSL)"
echo "    - FastAPI    (2 workers)"
echo "    - Next.js    (production build)"
echo "    - Celery     (1 worker process)"
echo "    - PostgreSQL (tuned for production)"
echo "    - Redis      (AOF + RDB persistence)"
echo "    - Certbot    (auto-renewal every 12h)"
echo "    - Reports    (offline PDF rendering inside the worker)"
echo ""
echo "  Security:"
echo "    - UFW firewall (SSH, HTTP, HTTPS only)"
echo "    - fail2ban (SSH brute force protection)"
echo "    - SSL/TLS 1.2+ (Let's Encrypt)"
echo "    - Non-root deploy user"
echo "    - Unattended security updates"
echo "    - .env.production: chmod 600"
echo ""
echo "  Useful commands (run as ${DEPLOY_USER}):"
echo "    su - ${DEPLOY_USER}"
echo "    cd ${APP_DIR}/infrastructure"
echo ""
echo "    # View logs"
echo "    docker compose --env-file ../.env.production -f docker-compose.yml -f docker-compose.prod.yml logs -f"
echo ""
echo "    # Before upgrading, read ../docs/operations/purpose-release.md"
echo ""
echo "    # Check service health"
echo "    docker compose --env-file ../.env.production -f docker-compose.yml -f docker-compose.prod.yml ps"
echo ""
echo "    # Manual backup"
echo "    bash ../infrastructure/scripts/backup-db.sh ../backups"
echo ""
echo "  Next steps:"
echo "    1. Verify: curl -I https://${DOMAIN}"
echo "    2. Set up Cloudflare (see docs/guides/deployment-guide.md)"
echo "    3. Follow the deployment guide to initialize the first admin on an empty database."
echo ""
echo "============================================"
