# Alchymine production deployment guide

Use this guide for a new DigitalOcean installation. For an existing server, start with the [release and recovery checklist](../operations/purpose-release.md).

**Architecture**

```
User → Cloudflare (CDN + DDoS + SSL edge) → DigitalOcean Droplet → Docker Stack
         ↑                                          ↑
    DNS + caching                          Nginx → FastAPI / Next.js
    Free tier                              PostgreSQL / Redis / Celery
```

Confirm current hosting and domain rates with your providers. Include backup storage, mail and per-use model costs in the [owner budget](../operations/growth.md#test-whether-the-offer-can-pay-for-itself).

---

## Table of Contents

1. [Purchase Domain (Namecheap)](#step-1-purchase-domain-namecheap)
2. [Create DigitalOcean Account + Droplet](#step-2-create-digitalocean-account--droplet)
3. [Set Up Cloudflare (DNS + CDN + Security)](#step-3-set-up-cloudflare-dns--cdn--security)
4. [Point Domain to Cloudflare](#step-4-point-domain-to-cloudflare)
5. [Configure Cloudflare DNS Records](#step-5-configure-cloudflare-dns-records)
6. [SSH Into Your Droplet](#step-6-ssh-into-your-droplet)
7. [Run the Deployment Script](#step-7-run-the-deployment-script)
8. [Configure Cloudflare Security Settings](#step-8-configure-cloudflare-security-settings)
9. [Verify Everything Works](#step-9-verify-everything-works)
10. [Post-Launch Checklist](#step-10-post-launch-checklist)
11. [Ongoing Maintenance](#ongoing-maintenance)
12. [Troubleshooting](#troubleshooting)
13. [Scaling Guide](#scaling-guide)

---

## Step 1: Purchase Domain (Namecheap)

**Time: 5 minutes**

1. Go to [namecheap.com](https://www.namecheap.com/)
2. Search for your domain (e.g., `alchymine.com`)
3. Add to cart and purchase
   - Enable **WhoisGuard** (free privacy protection)
   - Skip any upsells (SSL, hosting, email) — we handle all of this ourselves
4. After purchase, go to **Dashboard → Domain List**
5. Note your domain name — you'll need it in every step below

> **Why Namecheap?** Cheapest registrar with free WHOIS privacy. We don't use their
> DNS, SSL, or hosting — just the domain registration.

---

## Step 2: Create DigitalOcean Account + Droplet

**Time: 10 minutes**

### Create Account

1. Go to [digitalocean.com](https://www.digitalocean.com/)
2. Sign up (GitHub sign-in works)
3. Add a payment method

### Create SSH Key (if you don't have one)

On your **local machine** (not the server), open a terminal:

```bash
# Generate SSH key pair
ssh-keygen -t ed25519 -C "your-email@example.com"

# When prompted for file location, press Enter for default (~/.ssh/id_ed25519)
# Set a passphrase (recommended) or press Enter for none

# Copy your public key to clipboard
cat ~/.ssh/id_ed25519.pub
```

Copy the output — you'll paste it into DigitalOcean.

### Create Droplet

1. Go to **Create → Droplets**
2. Configure:

| Setting            | Value                                                     |
| ------------------ | --------------------------------------------------------- |
| **Region**         | Choose closest to your users (e.g., NYC1, SFO3, LON1)     |
| **Image**          | Ubuntu 22.04 (LTS) x64                                    |
| **Size**           | **Basic → Regular** (shared CPU)                          |
| **Plan**           | **$24/mo** (4 GB RAM / 2 vCPUs / 80 GB SSD) — recommended |
|                    | Or $12/mo (2 GB / 1 vCPU / 50 GB) to start, upgrade later |
| **Authentication** | SSH keys → paste your public key from above               |
| **Hostname**       | `alchymine`                                               |

3. Click **Create Droplet**
4. **Copy the IP address** shown after creation (e.g., `164.92.xxx.xxx`)

> The rollout briefly runs two copies of the API and web server. Check available RAM, swap and disk before each release.

### Enable Backups (Recommended)

1. Go to your droplet → **Backups** tab
2. Enable weekly backups ($4.80/mo for the $24 droplet)
3. This gives you full server snapshots in case anything goes wrong

---

## Step 3: Set Up Cloudflare (DNS + CDN + Security)

**Time: 5 minutes**

### Create Account

1. Go to [cloudflare.com](https://www.cloudflare.com/)
2. Sign up for a free account
3. Click **Add a Site**
4. Enter your domain name (e.g., `alchymine.com`)
5. Select the **Free** plan → Continue

### Why Cloudflare?

Cloudflare sits between your users and your server. For free, you get:

- **CDN**: Static assets (CSS, JS, images) served from 300+ edge locations worldwide
- **DDoS protection**: Absorbs attack traffic before it reaches your server
- **SSL edge**: HTTPS termination at the edge (faster for users)
- **Bot protection**: Blocks scrapers and credential stuffers
- **Analytics**: See real traffic data without any tracking code
- **Caching**: Reduces server load by 60-80% for static content

---

## Step 4: Point Domain to Cloudflare

**Time: 5 minutes (+ up to 24h for propagation, usually under 1h)**

After adding your site to Cloudflare, it will show you two nameservers like:

```
aria.ns.cloudflare.com
duke.ns.cloudflare.com
```

### Update Namecheap Nameservers

1. Log in to [Namecheap](https://www.namecheap.com/) → **Domain List**
2. Click **Manage** next to your domain
3. Under **Nameservers**, change from "Namecheap BasicDNS" to **Custom DNS**
4. Enter the two Cloudflare nameservers:
   - `aria.ns.cloudflare.com`
   - `duke.ns.cloudflare.com`
5. Click the green checkmark to save

> **Note:** Your actual nameserver names will be different — use the ones
> Cloudflare gives you, not the examples above.

### Verify in Cloudflare

1. Back in Cloudflare, click **Check Nameservers**
2. Wait for confirmation email (usually 5-30 minutes, can take up to 24h)
3. Cloudflare dashboard will show your site as **Active**

---

## Step 5: Configure Cloudflare DNS Records

**Time: 3 minutes**

In Cloudflare, go to **DNS → Records** and add these records.

Replace `164.92.xxx.xxx` with your actual DigitalOcean droplet IP.

| Type | Name  | Content          | Proxy                  | TTL  |
| ---- | ----- | ---------------- | ---------------------- | ---- |
| A    | `@`   | `164.92.xxx.xxx` | Proxied (orange cloud) | Auto |
| A    | `www` | `164.92.xxx.xxx` | Proxied (orange cloud) | Auto |

### What "Proxied" means

- **Proxied (orange cloud ON)**: Traffic goes through Cloudflare → CDN, DDoS
  protection, caching, and your server's real IP is hidden
- **DNS only (grey cloud)**: Traffic goes direct to your server — no Cloudflare
  benefits

This hosted setup uses the orange cloud. Before release, compare every `set_real_ip_from` entry in [nginx.conf](../../infrastructure/nginx/nginx.conf) with [Cloudflare’s current IPv4 and IPv6 ranges](https://www.cloudflare.com/ips/). Update both address families together and test the resulting configuration. Only these peer networks can supply the visitor address for rate limiting. Direct visitors keep their connection address. nginx passes one address to the API and omits addresses and raw paths from its normal access log. See [nginx real IP handling](https://nginx.org/en/docs/http/ngx_http_realip_module.html).

Restrict public origin traffic on 80 and 443 to the reviewed proxy ranges at the provider firewall after testing certificate renewal and health checks. Preserve a separate route for authorized SSH access. The proxy networks are shared. A visitor header cannot authenticate requests to your zone. Review [Cloudflare’s origin protection guidance](https://developers.cloudflare.com/support/troubleshooting/restoring-visitor-ips/restoring-original-visitor-ips/) and consider a dedicated zone or hostname client certificate. Check that two independent visitors can use the app and a direct request cannot choose its own rate-limit key.

### Important: SSL Mode

1. Go to **SSL/TLS → Overview**
2. Set SSL mode to **Full (strict)**
   - This means: User ↔ Cloudflare (encrypted) ↔ Your Server (encrypted with valid cert)
   - Our deployment script installs a real Let's Encrypt certificate, so strict mode works

> **Do NOT use "Flexible" mode** — it sends traffic unencrypted between Cloudflare
> and your server, which defeats the purpose for personal data.

---

## Step 6: SSH Into Your Droplet

**Time: 2 minutes**

First read the server host fingerprint from the provider’s trusted console as described in [the deployment secrets section](#deployment-secrets). From your local terminal, connect using the address assigned to this server. Accept a new key only if the algorithm and SHA256 fingerprint match. Investigate a mismatch from the provider console before connecting.

```bash
ssh root@YOUR_SERVER_ADDRESS
```

### First-time connection checklist

Once you're in:

```bash
# Verify you're on the right machine
hostname
uname -a

# Check available resources
free -h
df -h
```

You should see Ubuntu 22.04 with the RAM/disk you selected.

---

## Step 7: Run the Deployment Script

**Fresh Ubuntu host only.** On an existing installation, use the [release and recovery checklist](../operations/purpose-release.md). Replacing encryption keys would make stored records unreadable. This installer updates packages and firewall rules, installs Docker and grants Docker access to the deploy user. [Docker documents the resulting host privileges](https://docs.docker.com/engine/install/linux-postinstall/). Keep that account and its keys private.

Use a console you trust. Confirm the host is dedicated to this installation, SSH uses port 22, both DNS names resolve here and ports 80 and 443 can reach the host. Keep a working key-based login open. Start from a separate source directory as root on the fresh host. Set `REVIEWED_COMMIT` to the full 40-character commit ID of a published, reviewed revision with green CI.

```bash
(
  set -eu
  [[ ${REVIEWED_COMMIT:?Set the reviewed commit ID} =~ ^[a-f0-9]{40}$ ]]
  git clone https://github.com/realsammyt/Alchymine.git /root/alchymine-installer
  cd /root/alchymine-installer
  git switch --detach "$REVIEWED_COMMIT"
  test "$(git rev-parse HEAD)" = "$REVIEWED_COMMIT"
  less infrastructure/scripts/deploy-digitalocean.sh
  bash infrastructure/scripts/deploy-digitalocean.sh
)
```

Supply the bare domain, certificate and feedback contact, verified Resend sender and Resend key. A model-provider key is optional. Check the revision printed before confirming. The script installs a Git archive into a new `/home/alchymine/Alchymine`, generates distinct credentials, obtains the certificate, builds the services, starts the stores, runs migrations, checks service health and configures daily backups. It refuses to replace an existing installation. If setup stops after creating files, preserve them and investigate the failing step. Never rerun it against existing data.

Store the encryption key separately from the backups. Check the saved `.env.production` file permissions without printing it. Use the matching [backup and restore drill](../operations/report-backups.md) before onboarding anyone.

### First administrator

After the services are healthy, use an interactive shell as the deploy user. This command is for a database with no accounts.

```bash
su - alchymine
cd ~/Alchymine
docker compose --env-file .env.production \
  -f infrastructure/docker-compose.yml \
  -f infrastructure/docker-compose.prod.yml \
  exec api python -m alchymine.cli.bootstrap_admin --initialize
```

Follow the private prompts. Sign in over HTTPS and verify access to `/admin/growth`. Use the admin tools for invitations. Never seed a public setup code or pass a password as a command argument. On an existing installation, verify account ownership independently before using the separate operator promotion workflow. The `ADMIN_EMAIL` setting alone does not grant access.

---

## Step 8: Configure Cloudflare Security Settings

**Time: 10 minutes**

Now that your server is running, configure Cloudflare for optimal security and
performance. All of these settings are in the free tier.

### SSL/TLS Settings

1. **SSL/TLS → Overview**: Set to **Full (strict)** (you should have done this in Step 5)
2. **SSL/TLS → Edge Certificates**:
   - Always Use HTTPS: **ON**
   - HTTP Strict Transport Security (HSTS): **Enable**
     - Max Age: 6 months
     - Include subdomains: ON
     - Preload: ON
   - Minimum TLS Version: **1.2**
   - Automatic HTTPS Rewrites: **ON**

### Firewall / Security Settings

1. **Security → Settings**:
   - Security Level: **Medium**
   - Challenge Passage: **30 minutes**
   - Browser Integrity Check: **ON**

2. **Security → WAF** (Web Application Firewall):
   - Managed Rules: **ON** (free tier includes basic rules)

3. **Security → Bots**:
   - Bot Fight Mode: **ON** (blocks known bad bots)

### Speed / Performance Settings

1. **Speed → Optimization → Content Optimization**:
   - Auto Minify: **ON** for JavaScript, CSS, HTML
   - Brotli: **ON** (better compression than gzip)
   - Early Hints: **ON**
   - Rocket Loader: **OFF** (can conflict with Next.js)

2. **Caching → Configuration**:
   - Caching Level: **Standard**
   - Browser Cache TTL: **Respect Existing Headers** (our Nginx already sets good cache headers)

3. **Caching → Cache Rules** (create a rule):
   - Name: "Cache static assets aggressively"
   - When: URI Path contains `/_next/static/`
   - Then: Cache eligible, Edge TTL = 1 month, Browser TTL = 1 year

### Page Rules (Optional but recommended)

Create these rules in **Rules → Page Rules**:

1. **Force HTTPS:**
   - URL: `http://*alchymine.com/*`
   - Setting: Always Use HTTPS

2. **Cache everything for static assets:**
   - URL: `*alchymine.com/_next/static/*`
   - Setting: Cache Level = Cache Everything, Edge Cache TTL = 1 month

---

## Step 9: Verify Everything Works

Replace `yourdomain.com` with the installed origin. Verify the browser shows the expected certificate and that an anonymous visitor can make a free plan. Do not use real personal material in a test.

```bash
curl -fsSI https://yourdomain.com/
curl -fsS https://yourdomain.com/api/v1/auth/refresh/session
curl -fsS https://yourdomain.com/sitemap.xml
curl -sSI http://yourdomain.com/
```

The session response without credentials is JSON `null`. Check the HTTP redirect ends at the intended HTTPS host. Inspect the caching rules at the edge. Keep API responses, authentication, admin pages, dynamic pages, private downloads and session-bearing requests out of shared caches. Limit long-lived caching to content-addressed assets under `/_next/static/`. See [Cloudflare cache settings](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/).

From the host check both upstreams. These commands need no public database or API port.

```bash
docker ps --filter name=alchymine- --format '{{.Names}} {{.Status}}'
docker exec alchymine-api python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=5).status)"
docker exec alchymine-web node -e "require('http').get('http://127.0.0.1:3000/api/health', r => console.log(r.statusCode))"
docker exec alchymine-nginx nginx -t
```

## Step 10: Post-Launch Checklist

- [ ] Review firewall rules, DNS, certificate renewal and SSH key access from a second session. Check `.env.production` has mode 0600.
- [ ] Verify owner access and the invitation and recovery paths using approved test addresses. Check the feedback inbox and `/admin/feedback`.
- [ ] Verify `crontab -l` as the deploy user and restore a backup into a fresh isolated database. Keep off-host copies encrypted and separate from the key.
- [ ] Run the [release smoke checks](../operations/purpose-release.md#verification-and-queue-checks) and the [owner playbook](../operations/growth.md). Check load, disk, queue age and costs before adding users.

---

## Ongoing Maintenance

### Releases and recovery

The [release checklist](../operations/purpose-release.md) covers the preflight, migration order, queue checks and recovery commands. Read it before approving a stable release. The old worker cannot run the new ID-only messages. After a switch to a new writer, roll forward with compatible images.

A change on `main` can produce a draft. Review the exact revision, CI and release notes before publishing. The Release workflow builds the API, worker and web images, verifies their commit labels and runs a fresh PostgreSQL and Redis test with encrypted report delivery before production. The optional legacy PDF service no longer ships as a release image. A prerelease rehearses those checks without touching the droplet.

### Deployment secrets

Configure the `production` environment, restrict deployment refs and choose reviewers where available. See [GitHub deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Store the connection details as environment secrets.

| Setting | Use |
| --- | --- |
| `DEPLOY_HOST` | Trusted server address |
| `DEPLOY_USER` | The `alchymine` deploy account |
| `DEPLOY_SSH_KEY` | Dedicated private key matching that account’s authorized public key |
| `DEPLOY_SSH_PASSPHRASE` | The key passphrase if used |
| `DEPLOY_HOST_FINGERPRINT` | The server host key fingerprint, including the `SHA256:` prefix |
| `RELEASE_BACKUP_PROBE` | A sealed test phrase for the [restore rehearsal](../operations/purpose-release.md#run-the-hosted-preflight). Never upload the database encryption key. |

Read the **server** fingerprints on the provider’s trusted console. The [SSH action](https://github.com/appleboy/ssh-action/blob/0ff4204d59e8e51228ff73bce53f80d53301dee2/README.md) and your local SSH client can select different host keys. For example, the hosted action selected ECDSA while OpenSSH used Ed25519 on the same server.

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub -E sha256
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256
```

Pin only the independently verified `SHA256:` field for the host key selected by the action. Never use the deploy account’s login key fingerprint. Investigate a mismatch through the provider console before changing the pin. Run Diagnose after confirming the server identity.

Set the repository variable `NEXT_PUBLIC_SITE_URL` to the release’s lowercase HTTPS origin with no trailing slash. It defaults to `https://alchymine.com`. Match the host settings and [public downloads](../marketing/assets.md). Check the server can pull the tagged GHCR images. A separate domain also needs its own reviewed certificate and links.

### Read-only diagnosis

Run **Actions → Diagnose** on the default branch to read service health, the current upstream, memory and disk. It does not deploy code. Check the private release logs on the server if a rollout stalls. Never paste service logs, invite codes, request bodies, environment files or complete inspection output into Actions or an issue.

### Backups and certificates

Follow [Report backups and restore drills](../operations/report-backups.md) for both backup and recovery checks. The old one-argument restore command is retired. On a setup using the default database name, first run `bash infrastructure/scripts/restore-db.sh --check "$ARCHIVE"`. A restore drill requires a separate, new `restore_` database and an isolated PostgreSQL instance.

Check certificate expiry at the origin as well as at the edge. Certbot checks renewals in its own container. After renewal, verify the new certificate files, test nginx and reload it to serve the new certificate. See [Certbot renewal guidance](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates). Outside a release or recovery window, use the following from the host.

```bash
docker exec alchymine-nginx nginx -t && docker exec alchymine-nginx nginx -s reload
```

## Troubleshooting

### HTTP 502 or an upstream that keeps restarting

Check the route marker and the status of both temporary and permanent containers. Preserve the serving pair and any `nginx.conf.deploy-bak`. Use [the recovery steps](../operations/purpose-release.md#recovery) if a release is in flight. On a fresh installation, check the original build and migration, the required mail key, available memory and data-service health. Rebuilding over an unknown version can strand work.

### Origin certificate errors

Confirm DNS points to the right host, the certificate covers both names and the chain is current. Keep [Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/) enabled. The initial certificate script needs port 80 free. On an existing stack use the running Certbot service and its shared challenge directory.

### Disk pressure or a stalled queue

Check `df -h`, `docker system df` and the [queue counts](../operations/purpose-release.md#verification-and-queue-checks). Verify off-host restore capability before changing retention. Never prune volumes or clear the broker as a troubleshooting step. Investigate stopped containers before removal. They may still belong to a release.

## Scaling Guide

Measure memory pressure, storage growth, queue age, worker concurrency and actual per-account delivery costs. Test a representative batch of reports and PDFs on an isolated copy. A host can serve ordinary visits and still run out of memory when Chromium renders a report or the temporary services start.

Keep at least the rollout headroom in the [release preflight](../operations/purpose-release.md#before-approving-a-release). If growth requires a managed database or broker, plan and test a separate migration. Compose constructs its connection URLs from service names and credentials. Changing a single URL in the environment file does not move the stores. Rehearse key recovery, job draining, access controls and failure recovery before cutover.
