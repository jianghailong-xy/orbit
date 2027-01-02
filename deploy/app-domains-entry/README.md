# Bare-domain entry for DNS outside Cloudflare

Orbit's standalone TLS entry (`docs/app-domains-design.md` §4.8, §6.5) for bare domains (`example.com`) whose DNS is
hosted outside Cloudflare and therefore cannot use Cloudflare for SaaS.

```text
example.com ─A→ entry (Caddy:80/443 + allowlist helper) ─HTTPS→ apps-entry.orbitd.app
  ─→ Cloudflare ─→ tunnel ─→ gateway (http/entry.conf → 127.0.0.1:18083) ─→ /api/preview/authorize ─→ edge ─→ app
```

## The address must not change

**Treat this host's public IPv4 address as a long-term promise.** Every owner of a bare domain outside Cloudflare writes
this IPv4 address directly into their own DNS (`A @ <entry-ip>`). Orbit holds no DNS credentials and cannot update
owners' records for them. Moving the entry to a different IP address forces every affected domain owner to edit their
DNS manually and breaks their sites until they do. Keep the same IPv4 address across upgrades and disaster rebuilds.

## Architecture and security properties

| Component | Role |
| --- | --- |
| `caddy` | Pinned by digest (`docker.io/library/caddy@sha256:003a9780…36f0`, v2.11.9-alpine). Runs non-root (`65532:65532`), read-only rootfs, all capabilities dropped (`net.ipv4.ip_unprivileged_port_start=80`), `admin off`. Listens on ports 80 (HTTP-01 challenges + 301 redirect to HTTPS) and 443 (`strict_sni_host on`, on-demand Let's Encrypt certificates stored on disk in `./data/caddy`). Strips visitors' `X-Orbit-*`, `CF-*`, `Forwarded`, and `X-Forwarded-*` headers before setting `X-Orbit-Original-Host`, `X-Orbit-Client-IP`, and `X-Orbit-Entry-Key`. Exposes Prometheus metrics only on `${ENTRY_METRICS_BIND}:9102`. |
| `allowlist` | Pure-Go helper (`allowlist/`, zero external modules, `FROM scratch`, non-root `65532:65532`, read-only rootfs). Polls Orbit's `GET /api/app-domains/entry/allowed` every 10 seconds using `Authorization: Bearer <secret>` (`docs/api-reference.md`), atomically saves the last good list to `./data/allowlist/hosts.json`, and answers Caddy's `/ask` strictly from memory. Caddy never calls Orbit directly, so restarting both containers while Orbit is unreachable leaves every site open and lets renewals proceed, and invented-name floods cause zero requests to Orbit. Also enforces per-address HTTP rate limits (`/limit`) and exports allowlist sync and certificate-expiry metrics on `${ENTRY_METRICS_BIND}:9103`. |

## Install

### 1. Host prerequisites

Run on the entry host (a separate host from Orbit production with a fixed public IPv4 address):

1. Confirm Docker Engine and Docker Compose v2 are installed and enabled at boot (`systemctl enable docker`).
2. Confirm ports 80 and 443 are free on the public address and there is disk room for certificates and logs:
   ```sh
   ss -tulpn | grep -E ':(80|443)\b' || echo "ports 80 and 443 are free"
   df -h /
   ```
3. Copy `deploy/app-domains-entry/` to the entry host (for example `/opt/orbit-app-domains-entry`).

### 2. Configure environment and secrets

Create the data directories owned by UID/GID `65532` (the non-root user shared by both containers) and write the two
independent 64-character hex secrets without echoing them:

```bash
cd /opt/orbit-app-domains-entry
cp .env.example .env
# Edit .env: set ACME_EMAIL, ORBIT_ALLOWED_URL, and ENTRY_METRICS_BIND (private/WireGuard IP or 127.0.0.1).

mkdir -p data/caddy data/allowlist secrets
chown 65532:65532 data/caddy data/allowlist
chmod 700 data/caddy data/allowlist secrets

(
  set -eu
  set +x
  umask 077
  read -rsp 'Gateway entry key (matches gateway/preview-listener/entry-key.inc): ' entry_key
  echo
  [[ $entry_key =~ ^[0-9a-fA-F]{64}$ ]] || { echo "expected 64 hex chars" >&2; exit 1; }
  printf '%s\n' "$entry_key" > secrets/entry-key

  read -rsp 'Orbit allowlist secret (matches ORBIT_SERVICE_DOMAIN_ENTRY_SECRET): ' allowlist_secret
  echo
  [[ -n $allowlist_secret ]] || { echo "empty allowlist secret" >&2; exit 1; }
  printf '%s\n' "$allowlist_secret" > secrets/allowlist-secret

  chown 65532:65532 secrets/entry-key secrets/allowlist-secret
  chmod 400 secrets/entry-key secrets/allowlist-secret
)
```

### 3. Start the entry

```sh
cd /opt/orbit-app-domains-entry
docker compose config -q
docker compose up -d --build --wait
docker compose ps
```

Both containers use `restart: unless-stopped` with explicit CPU and memory caps (`ENTRY_CADDY_*`, `ENTRY_ALLOWLIST_*`),
so they come back automatically after a reboot.

Verify locally:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9102/healthz   # 200
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9103/healthz   # 200
curl -sS -i -H 'Host: probe.invalid' http://127.0.0.1/.orbit-entry-probe  # 301 -> https://probe.invalid/.orbit-entry-probe
```

### 4. Wire the production gateway and tunnel

Follow [Bare-domain entry](../../gateway/preview-listener/README.md#bare-domain-entry) on the Orbit production host:

1. Route `apps-entry.orbitd.app` through `cloudflared` to `http://gateway:80`, with caching bypassed and no bot
   challenge at Cloudflare.
2. Install `gateway/preview-listener/entry-key.inc`, `http/entry.conf`, and `server/entry.conf`, then test and reload
   nginx (`docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload`).
3. Configure the apiserver's entry public IPv4 address and `ORBIT_SERVICE_DOMAIN_ENTRY_SECRET`.

### 5. Wire watching and alerts

On the Orbit monitoring host (outside the entry host):

1. Point Prometheus at Caddy (`:9102`) and the allowlist helper (`:9103`) over a private network (for example
   WireGuard) by writing `data/monitoring/targets/app-domains-entry/entry.yml` (`chmod 644`):
   ```yaml
   - targets:
       - <ENTRY_PRIVATE_IP>:9102
     labels:
       component: caddy
       host: app-domains-entry
   - targets:
       - <ENTRY_PRIVATE_IP>:9103
     labels:
       component: allowlist
       host: app-domains-entry
   ```
2. Install the outside probe (`monitoring/orbit-app-domains-entry-probe` + `.service` + `.timer`) on the monitoring
   host so it probes the entry's **public** IPv4 address on ports 80 and 443 every minute and writes
   `<ORBIT_DEPLOY_DIR>/data/pg-archive/metrics/app-domains-entry-probe.prom`:
   ```sh
   install -m 755 monitoring/orbit-app-domains-entry-probe /usr/local/sbin/orbit-app-domains-entry-probe
   cp monitoring/orbit-app-domains-entry-probe.service monitoring/orbit-app-domains-entry-probe.timer /etc/systemd/system/
   # Edit /etc/systemd/system/orbit-app-domains-entry-probe.service to set <ENTRY_PUBLIC_IP> and <ORBIT_DEPLOY_DIR>.
   systemctl daemon-reload
   systemctl enable --now orbit-app-domains-entry-probe.timer
   ```
3. Grafana automatically provisions the alert rules in `deploy/monitoring/grafana/provisioning/alerting/rules.yml`:
   - `orbit-app-domains-entry-down`: outside probe failing on port 80 or 443 for 2 minutes.
   - `orbit-app-domains-entry-probe-stale`: outside probe timer stopped for more than 5 minutes.
   - `orbit-app-domains-entry-target-down`: Prometheus cannot scrape Caddy or allowlist metrics for 5 minutes.
   - `orbit-app-domains-entry-cert-expiring`: any currently allowed domain's certificate expires within 14 days.
   - `orbit-app-domains-entry-allowlist-stale`: allowlist sync from Orbit failed or stale for more than 5 minutes.
   - `orbit-app-domains-entry-5xx`: more than 5% of proxied requests returning 5xx for 5 minutes.
   - `orbit-app-domains-entry-traffic-high`: sustained request rate above 100 req/s for 5 minutes.

## Upgrade

Certificates in `./data/caddy` and the cached allowlist in `./data/allowlist/hosts.json` live on the host outside the
containers, so upgrades preserve both.

```sh
cd /opt/orbit-app-domains-entry
# Sync updated deploy/app-domains-entry files (Caddyfile, docker-compose.yml, allowlist/).
docker compose config -q
docker compose pull caddy
docker compose build allowlist
docker compose up -d --wait
docker compose ps
```

Check that metrics and allowlist sync are healthy after recreating:

```sh
curl -sS http://${ENTRY_METRICS_BIND:-127.0.0.1}:9103/metrics | grep -E 'allowlist_(hosts|sync_up)|certs_total'
```

## Rebuild from nothing

Use this after disk loss or when moving to a fresh server **that keeps the exact same public IPv4 address**.

> Let's Encrypt enforces a rate limit of **5 duplicate certificates per exact domain per week**. Routine backups of
> `./data/caddy` avoid spending that budget; rebuilding from an empty disk is for emergencies.

1. Ensure the host holds the same fixed public IPv4 address and ports 80/443 are free.
2. Follow [Install](#install) steps 1–3 from scratch with empty `./data/caddy` and `./data/allowlist` directories and
   the existing shared secrets (`entry-key` and `allowlist-secret`).
3. On cold start with no cache file, `allowlist` fetches the full allowed list from Orbit before opening `:8081`.
4. As visitors (or Orbit's hourly domain checks) open each bare domain, Caddy requests a fresh Let's Encrypt
   certificate automatically on the first visit (typically 7–11 seconds) and serves the site immediately thereafter.

## Switch off

Switching off the entry takes down every bare domain routed through `via = entry`. Names with a prefix, bare domains
whose DNS is at Cloudflare, and `*.orbitd.app` addresses keep working unaffected.

1. On the entry host, stop and remove the containers:
   ```sh
   cd /opt/orbit-app-domains-entry
   docker compose down
   ```
   (Keep `./data/caddy` if you plan to turn the entry back on soon so you do not re-issue certificates.)
2. On the Orbit production host, remove the gateway's entry listener and reload nginx
   ([gateway README](../../gateway/preview-listener/README.md#switching-it-off-1)):
   ```sh
   rm -f gateway/preview-listener/http/entry.conf gateway/preview-listener/server/entry.conf
   docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
   ```
3. On the monitoring host, silence the entry alerts cleanly:
   ```sh
   systemctl disable --now orbit-app-domains-entry-probe.timer
   rm -f <ORBIT_DEPLOY_DIR>/data/pg-archive/metrics/app-domains-entry-probe.prom
   rm -f <ORBIT_DEPLOY_DIR>/data/monitoring/targets/app-domains-entry/*.yml
   ```

## Local rehearsal

Run `scripts/runner-link/app-domains-entry-check.sh` on an isolated Linux host with Docker, `curl`, `node`, `openssl`,
and `python3`. It exercises the real `Caddyfile`, real `allowlist` image, real `gateway/nginx.conf` +
`gateway/preview-listener` configs, and a local Pebble test ACME CA across tests 10–15 of `docs/app-domains-design.md`
§8.1.
