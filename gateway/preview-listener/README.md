# The web gateway's preview URLs listener

An optional virtual server for `*.PREVIEW_DOMAIN` (`docs/cloud-services-design.md` §2.3, Milestone P5). It routes
`/.orbit/*` control-plane endpoints directly to the apiserver and gates every other request through `auth_request`
`/api/preview/authorize` before proxying to the `orbit-preview-edge` NodePort on the k3s node.

Nothing uses it by itself. A deployment that does not mount this directory is unchanged: `gateway/nginx.conf` includes
it via two globs (`include /etc/nginx/preview-listener/main-server/*.conf;` and `include /etc/nginx/preview-listener/http/*.conf;`), which match nothing where nothing is mounted.

| File | What it is |
| --- | --- |
| `http/preview.conf.example` | The `limit_req_zone`s, WebSocket upgrade map, and `*.PREVIEW_DOMAIN` server blocks. Render to `http/preview.conf`. |
| `http/esa.conf.example` | Fixed `cn-origin.orbitd.app` ingress over the tunnel network for `orbitd.work` and `*.orbitd.cn`. Copy to `http/esa.conf`. |
| `server/esa.conf.example` | Loopback listener (`127.0.0.1:18082`) on the preview server for `*.orbitd.cn`. Copy to `server/esa.conf`. |
| `main-server/esa.conf.example` | Loopback listener (`127.0.0.1:18084`) on the main Orbit server for `orbitd.work`. Copy to `main-server/esa.conf`. |
| `trusted-proxies/cloudflare.conf.example` | Optional Cloudflare ranges and `real_ip_header`, also the source for the apiserver's `TRUSTED_PROXIES`. Copy to `trusted-proxies/cloudflare.conf` only where Cloudflare connects to the gateway's published port. |
| `trusted-proxies/tunnel.conf.example` | The same for a Cloudflare tunnel: trusts cloudflared's one fixed address. Copy to the same `trusted-proxies/cloudflare.conf` instead ([Behind a Cloudflare tunnel](#behind-a-cloudflare-tunnel)). |
| `tunnel.compose.yml` | The Compose file that fixes that address, on a network only cloudflared and the gateway share. |
| `server/listen.conf.example` | Optional TLS listener (`listen 443 ssl;`) included inside the preview server block. Render to `server/listen.conf` if terminating TLS for `*.PREVIEW_DOMAIN` on the gateway. |
| `server/custom-domains.conf.example` | Optional listener (`listen 10.251.7.2:8082 default_server;`) for owners' custom domains via the Cloudflare tunnel's catch-all ([Custom domains](#custom-domains)). Copy to `server/custom-domains.conf`. |
| `http/entry.conf.example`, `server/entry.conf.example` | Optional fixed origin (`apps-entry.orbitd.app`) and loopback re-entry (`127.0.0.1:18083`) for bare domains whose DNS is outside Cloudflare ([Bare-domain entry](#bare-domain-entry)). |

## Switching it on

Render `http/preview.conf` with your preview domain and edge NodePort address:

```sh
sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
    -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
    gateway/preview-listener/http/preview.conf.example > gateway/preview-listener/http/preview.conf
```

Where Cloudflare connects to the gateway's published port, refresh and enable the one trusted-range list, then put the printed `TRUSTED_PROXIES` value in the
apiserver's `.env` and recreate the apiserver:

```sh
scripts/update-cloudflare-ranges.sh
cp gateway/preview-listener/trusted-proxies/cloudflare.conf.example \
   gateway/preview-listener/trusted-proxies/cloudflare.conf
```

The updater fetches Cloudflare's official `ips-v4` and `ips-v6` files, validates every CIDR, and rewrites the example.
Run it again to pick up a Cloudflare change, then copy the file and update `.env` again. If `cloudflare.conf` is absent,
nginx ignores visitor address headers as before; if `TRUSTED_PROXIES` is empty, the apiserver does the same.

Mount the directory into the `gateway` service in `docker-compose.override.yml`:

```yaml
services:
  gateway:
    volumes:
      - ./gateway/preview-listener:/etc/nginx/preview-listener:ro
```

Then validate and recreate the gateway:

```sh
docker exec orbit-gateway nginx -t && docker compose up -d --wait --no-deps gateway
```

## China preview alias

For Orbit's dual-domain deployment, keep `sandbox.preview.domain` set to `orbitd.app`.
After migration 2484 the API records the first successful sign-in on `orbitd.work` or `orbitd.io` for each account,
including existing accounts on their next sign-in. Both main sites must preserve the browser's Host
through to the API. For Google and Apple, the ticket exchange host determines the site. Check that the
configured OAuth callback returns the browser to the intended site. Unknown hosts and token refreshes leave the field unchanged.

### Fixed origin through ESA and Cloudflare Tunnel

Keep the ordinary `*.orbitd.app` listener from [Switching it on](#switching-it-on). Use the current
`http/preview.conf.example` when rendering it, including the HTTPS scheme map for the private hop.
Do not add `*.orbitd.cn` to the public listener. This setup assumes the [private tunnel network](#behind-a-cloudflare-tunnel)
and its `trusted-proxies/cloudflare.conf` are already installed. If the tunnel IP differs from
`10.251.7.3`, update both references in `http/esa.conf` and the trust file to the same fixed IP.

1. Route `cn-origin.orbitd.app` through cloudflared to `http://gateway:80`, keeping that Host.
   Set ESA's HTTPS origin address, SNI and Host to `cn-origin.orbitd.app` for both `*.orbitd.cn`
   and `orbitd.work`. Serve both domains over HTTPS. Cloudflare must bypass caching on
   `cn-origin.orbitd.app`; ESA must bypass caching on `*.orbitd.cn` and respect origin
   `Cache-Control` (or bypass caching on `/` and `/api/*`) on `orbitd.work`. Both providers must
   preserve cookies, query strings, Origin and WebSocket upgrades, and pass redirects back to the
   browser. Disable origin redirect following.
2. Configure ESA to **overwrite** the following request headers on every origin request for both
   `*.orbitd.cn` (including `/.orbit/*`) and `orbitd.work`. Never append to client input. Restrict
   the secret to this origin.

   | Header | Value |
   | --- | --- |
   | `X-Orbit-Original-Host` | Original lowercase hostname without a port: `orbitd.work`, `www.orbitd.work`, or one label under `orbitd.cn` |
   | `X-Orbit-Client-IP` | Single visitor IPv4 or IPv6 address from ESA's connection metadata |
   | `X-Orbit-ESA-Key` | Independent random 64-character hex secret shared with the gateway |

3. Save the secret in the mounted listener directory. Use a password manager to generate and retain it.
   The following Bash commands read it without echoing it. Keep `nginx -T` output private because it
   includes the key. Run from the deployment root after rendering the current preview listener (note:
   because `gateway/nginx.conf` is a single-file bind mount, recreate `gateway` first when upgrading
   from a release before `main-server/*.conf` was included).

   ```bash
   (
     set -eu
     set +x
     cd gateway/preview-listener
     umask 077
     read -rsp 'ESA origin key (64 hex characters): ' key
     echo
     [[ $key =~ ^[0-9a-fA-F]{64}$ ]] || exit 1
     printf 'set $orbit_esa_key %s;\n' "$key" > esa-key.inc
     chmod 600 esa-key.inc
     mkdir -p main-server
     cp main-server/esa.conf.example main-server/esa.conf
     cp server/esa.conf.example server/esa.conf
     cp http/esa.conf.example http/esa.conf
     docker exec orbit-gateway nginx -t
     docker exec orbit-gateway nginx -s reload
   )
   ```

The exact origin listener checks the tunnel peer and secret before forwarding `*.orbitd.cn` to
`127.0.0.1:18082` (the preview listener) and `orbitd.work` to `127.0.0.1:18084` (the main Orbit
server). Leave both ports unpublished. Preview traffic reuses the normal preview authorization,
rate limits and edge target; `orbitd.work` traffic reaches `orbit-web` and `apiserver` with
`Host: orbitd.work` and the restored visitor IP, so `GET /` serves the Simplified Chinese
prerendered `/home-cny.html` directly without an English flash and first sign-ins record
`signupSite = 'orbitd.work'`. The three ESA headers are stripped before forwarding.
The API returns `.cn` links for `orbitd.work` accounts automatically. Existing `.app` links keep working.

**Verification.** Run `python3 scripts/runner-link/gateway-esa-check.py` with nginx on PATH on an
isolated Linux host (loopback ports 18080–18084). This uses stand-in web, API and edge servers.
On the live path, verify that direct access to the fixed origin without a key returns 403, that
`curl -sS https://orbitd.work/` returns `<html lang="zh-Hans"` and `canonical` `https://orbitd.work/`
without running JavaScript while `https://orbitd.io/` still returns `<html lang="en"`, and open
the same private preview through `*.orbitd.app` and `*.orbitd.cn`. The alias should challenge through
`https://orbitd.work` and each hostname must require its own grant. Check a public service,
a WebSocket upgrade to 101, and distinct visitor IPs from two networks. A 403 from the ingress
indicates a peer or key mismatch. A 400 indicates a missing or invalid original host or visitor IP.

**Rollback.** Point `orbitd.work` in ESA back to `orbitd.io`, move `http/esa.conf`, `server/esa.conf`
and `main-server/esa.conf` out of the `*.conf` globs, then test and reload nginx. This disables the
fixed origin. The API will continue returning `.cn` links for work accounts, so keep the existing
`.app` addresses available during recovery.

## Custom domains

Owners' custom domains (`docs/app-domains-design.md` §6.1) arrive through the Cloudflare tunnel's
catch-all on a listener of their own (`10.251.7.2:8082`), bound to the gateway's fixed address on
the private tunnel network. Port 80 keeps Orbit's web client as its default server, so sending
unknown hosts there would serve Orbit on someone else's domain; `10.251.7.2:8082` serves only the
preview routes (`/.orbit/*` and `/`) for every Host, and never Orbit's web client.

- **Tunnel peer only.** The listener refuses any TCP peer other than `10.251.7.3` (checked via
  `$realip_remote_addr` before `realip` rewrites `$remote_addr`) with `403`, and is bound only to
  `10.251.7.2`, so neither the published port nor other containers on the default network can reach
  it.
- **HTTPS and `X-Forwarded-Proto`.** `preview.conf` believes `X-Forwarded-Proto` only from
  `10.251.7.3` (accepting only `https`; anything else falls back to `$scheme`). Apps behind the
  tunnel — on custom domains and on `*.orbitd.app` — receive `X-Forwarded-Proto: https` when the
  visitor used HTTPS. On `10.251.7.2:8082`, plain HTTP requests receive a `301` redirect to
  `https://$host$request_uri` with `Cache-Control: no-store`. The loopback re-entry on
  `127.0.0.1:18082` stays pinned to `https` so ESA traffic cannot redirect in a loop.
- **Path identity and header hygiene.** Requests arriving on `10.251.7.2:8082` send
  `X-Orbit-Preview-Via: cloudflare` to `/api/preview/authorize` and `/.orbit/*`; all other listeners
  (`*.orbitd.app` on 80/443, ESA on `127.0.0.1:18082`) send a blank header. Visitor-supplied
  `X-Orbit-*` and `X-Forwarded-*` headers are overwritten or stripped before forwarding.

### Switching it on

Prerequisites: the [private tunnel network](#behind-a-cloudflare-tunnel) (`tunnel.compose.yml`,
gateway at `10.251.7.2`, `cloudflared` at `10.251.7.3`) and `trusted-proxies/tunnel.conf.example`
installed as `trusted-proxies/cloudflare.conf`. If the tunnel addresses differ from `10.251.7.2` and
`10.251.7.3`, update them in `http/preview.conf`, `server/custom-domains.conf`,
`trusted-proxies/cloudflare.conf`, `http/esa.conf` (if used) and `tunnel.compose.yml`.

1. Re-render `http/preview.conf` from the current `http/preview.conf.example` (if not already up to
   date) and enable `server/custom-domains.conf`:

   ```sh
   sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
       -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
       gateway/preview-listener/http/preview.conf.example > gateway/preview-listener/http/preview.conf
   cp gateway/preview-listener/server/custom-domains.conf.example \
      gateway/preview-listener/server/custom-domains.conf
   docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
   ```

   Because `gateway/preview-listener` is mounted as a directory, `nginx -s reload` picks up both
   files without recreating the gateway container. (If `gateway/nginx.conf` itself changed, recreate
   the gateway instead.)

2. Point the Cloudflare tunnel's catch-all rule to `http://10.251.7.2:8082` (or `http://gateway:8082`,
   which `tunnel.compose.yml` maps to `10.251.7.2` via `extra_hosts`), leaving existing named routes
   (`*.orbitd.app`, `cn-origin.orbitd.app`, etc.) unchanged.

**Verification.** Run `scripts/runner-link/gateway-custom-domains-check.sh` on an isolated Linux host
with Docker, `curl` and `node`. It runs `nginx -t` on both `nginx:alpine` and `nginx:1.25-alpine`,
boots the real `gateway/nginx.conf` + `gateway/preview-listener` + `tunnel.compose.yml` against
stand-ins for `orbit-web`, `apiserver`, `preview-edge` and `cloudflared`, and checks custom-domain
routing, peer enforcement, HTTP→HTTPS redirects, `X-Forwarded-Proto: https`, header stripping, shared
per-route request and open-stream budgets, access logs, existing `orbitd.app`/`orbitd.cn` paths, and
switching the listener back off.

### Switching it off

Point the tunnel's catch-all away from port 8082 (or restore its previous catch-all), remove
`server/custom-domains.conf`, test, and reload:

```sh
rm -f gateway/preview-listener/server/custom-domains.conf
docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
```

If you are also undoing `tunnel.compose.yml`, remove `server/custom-domains.conf` and reload **before**
disconnecting `orbit_tunnel` from `orbit-gateway`; otherwise `10.251.7.2` is no longer present on the
container and `nginx -t` will fail to bind `10.251.7.2:8082`.

## Bare-domain entry

Bare domains whose DNS is not at Cloudflare (`docs/app-domains-design.md` §4.8, §6.5) point their `A` record to Orbit's
standalone entry (`deploy/app-domains-entry/`), which terminates TLS and forwards traffic over HTTPS to the fixed origin
`apps-entry.orbitd.app` through the Cloudflare tunnel.

- **Peer and secret.** `http/entry.conf` listens on `apps-entry.orbitd.app` and accepts requests only from the fixed
  tunnel peer (`10.251.7.3`) carrying `X-Orbit-Entry-Key` matching `entry-key.inc`; missing or wrong values return `403`.
- **Host and visitor address.** `X-Orbit-Original-Host` must be a valid DNS hostname and is refused with `400` for every
  Orbit domain (`orbitd.app`, `orbitd.cn`, `orbitd.io`, `orbitd.work` and all subdomains). `X-Orbit-Client-IP` must parse
  as a visitor IP address (otherwise `400`). The listener replaces `CF-Connecting-IP` (which held the entry's address)
  with the visitor's address and strips `X-Orbit-*` and forwarded headers before re-entering on `127.0.0.1:18083`.
- **Path identity and HTTPS.** Loopback re-entry on `127.0.0.1:18083` sets `X-Orbit-Preview-Via: entry` on
  `/api/preview/authorize` and `/.orbit/*` and pins `X-Forwarded-Proto` to `https`.

### Switching it on

Prerequisites: the [private tunnel network](#behind-a-cloudflare-tunnel), `trusted-proxies/tunnel.conf.example`
installed as `trusted-proxies/cloudflare.conf`, and `http/preview.conf` rendered from the current
`http/preview.conf.example`.

1. Route `apps-entry.orbitd.app` through `cloudflared` to `http://gateway:80`, keeping that Host. At Cloudflare, ensure
   caching is bypassed and no bot challenge applies to `apps-entry.orbitd.app`.
2. Save the shared 64-character hex secret (matching `deploy/app-domains-entry/secrets/entry-key`) without echoing it,
   enable `server/entry.conf` and `http/entry.conf`, test, and reload:

   ```bash
   (
     set -eu
     set +x
     cd gateway/preview-listener
     umask 077
     read -rsp 'Bare-domain entry key (64 hex characters): ' key
     echo
     [[ $key =~ ^[0-9a-fA-F]{64}$ ]] || exit 1
     printf 'set $orbit_entry_key %s;\n' "$key" > entry-key.inc
     chmod 600 entry-key.inc
     cp server/entry.conf.example server/entry.conf
     cp http/entry.conf.example http/entry.conf
     docker exec orbit-gateway nginx -t
     docker exec orbit-gateway nginx -s reload
   )
   ```

**Verification.** Run `scripts/runner-link/app-domains-entry-check.sh` on an isolated Linux host with Docker, `curl`,
`node`, `openssl`, and `python3`.

### Switching it off

Remove `http/entry.conf` and `server/entry.conf`, test, and reload nginx (and remove the `apps-entry.orbitd.app` route
from `cloudflared` if retiring the entry):

```sh
rm -f gateway/preview-listener/http/entry.conf gateway/preview-listener/server/entry.conf
docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
```

## Behind a Cloudflare tunnel

Where `*.PREVIEW_DOMAIN` reaches the gateway through a tunnel (`http://gateway:80` in the tunnel's configuration), the
address that connects is the cloudflared container's, which no published range covers. Every visitor is then that one
address, and shares one visitor's budget. `tunnel.compose.yml` and `trusted-proxies/tunnel.conf.example` fix it:

- A second network, `tunnel` (10.251.7.0/29), has two members: the gateway at 10.251.7.2 and cloudflared at 10.251.7.3.
  The preview listener takes `CF-Connecting-IP` from 10.251.7.3 and from nothing else.
- Both stay on the default network too. The new one is `internal`, so cloudflared still reaches the internet and Grafana,
  and the gateway's published port still arrives, over the default one.
- `gateway` is a name on both networks. `extra_hosts` gives cloudflared the fixed address for it, so the tunnel's
  configuration at Cloudflare does not change.

Why not something simpler:

- **The default network's range** (such as 172.18.0.0/16) also covers its bridge's own address, from which Docker relays
  IPv6 connections to the published port. A direct visitor could then write `CF-Connecting-IP`; the rehearsal shows it.
  It would trust every other container as well.
- **A fixed address on the default network**: some Docker versions refuse it where the network has no configured subnet,
  and giving it one means recreating the network, with everything on it. Where Docker does accept it, another container
  can be given that address while cloudflared is away.
- **A gateway port of the tunnel's own** needs a change at Cloudflare, and any container on the network could use it.

`trusted-proxies/cloudflare.conf` is one file, for one of the two arrangements. Copying the ranges over it again returns
every visitor to one address; it opens nothing.

`TRUSTED_PROXIES` does not change, and must not list 10.251.7.3 or any other private address
([why](../internal-listener/README.md#what-it-changes-for-the-apiserver)). The gateway already sends the visitor's own
address as `X-Real-IP`, and the apiserver takes it as it is.

`scripts/runner-link/gateway-tunnel-check.sh` rehearses this section on stand-ins, the steps below included.

### Switching it on for a running deployment

What it interrupts:

| | Interruption |
| --- | --- |
| The main Orbit host | None in the steps: the gateway is reloaded, not recreated. |
| Apps, previews and whatever else uses the tunnel (Grafana) | While cloudflared is recreated in step 5: allow 20 seconds. Docker waits up to 10 for open requests, then the tunnel reconnects. The real one was not timed. The rehearsal's stand-in answered 1 to 6 seconds after the command, and once after 66, on a host whose Docker was busy with other work: do not run it during a build or a deploy. |
| Later, once | The next deploy recreates the gateway, whose Compose configuration changed (its plan says `recreate`): about 18 seconds for everything behind it, as at any gateway recreation. |

In the deployment's directory, with the project named `orbit`. The two new files have to be there first: they arrive with
the first release that has them, which changes nothing by itself.

1. Check that nothing uses the range, and that Compose knows the tunnel's service:

   ```sh
   ls gateway/preview-listener/tunnel.compose.yml gateway/preview-listener/trusted-proxies/tunnel.conf.example
   ip route get 10.251.7.3                      # the default route, no other interface
   docker compose config --services | grep -x cloudflared
   grep '^COMPOSE_FILE=' .env
   ```

   If `cloudflared` is not listed, its own Compose file is not in `COMPOSE_FILE`: stop, and add that file first. If the
   range is taken, choose another in both files.

2. Append `:gateway/preview-listener/tunnel.compose.yml` to `COMPOSE_FILE` in `.env`, after the file with cloudflared.
   Where `.env` has no `COMPOSE_FILE`, write it out: `docker-compose.yml:docker-compose.override.yml:` and then this.

   ```sh
   cp -p .env .env.before-tunnel
   # edit .env
   docker compose config -q
   ```

3. Create the network and put the running gateway on it. Neither container is recreated:

   ```sh
   docker compose create --no-recreate cloudflared
   docker network connect --ip 10.251.7.2 orbit_tunnel orbit-gateway
   ```

4. Trust the tunnel's address in place of Cloudflare's ranges, and reload. Apps keep answering, counted as before:

   ```sh
   cd gateway/preview-listener/trusted-proxies
   mv cloudflare.conf cloudflare.conf.before-tunnel
   cp tunnel.conf.example cloudflare.conf
   cd -
   docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
   ```

   If `nginx -t` fails, put `cloudflare.conf.before-tunnel` back before anything else: a gateway that is recreated with a
   configuration nginx refuses does not start.

5. Recreate cloudflared alone. This is the interruption:

   ```sh
   docker compose up -d --no-deps cloudflared
   ```

### Checking it

```sh
docker inspect -f '{{json .NetworkSettings.Networks}}' orbit-cloudflared-1   # 10.251.7.3 on orbit_tunnel
curl -sS -o /dev/null -w '%{http_code}\n' https://<main host>/api/health       # 200
curl -sS -o /dev/null -w '%{http_code}\n' "https://<an App's host>/?tunnel-check"
docker logs --since 1m orbit-gateway 2>&1 | grep tunnel-check                 # starts with your own public address
```

Then the control: from another machine, straight to the published port. The logged address must be that machine's own (or
the default network's bridge address, over IPv6), never 203.0.113.66:

```sh
curl -sS -o /dev/null -H "Host: <an App's host>" -H 'CF-Connecting-IP: 203.0.113.66' "http://<server address>:2086/?forged-check"
docker logs --since 1m orbit-gateway 2>&1 | grep forged-check
```

### Undoing it

The same interruption as step 5, and the main Orbit host is not interrupted. If the gateway has been recreated since, the
next deploy recreates it once more. If [Custom domains](#custom-domains) is enabled, remove
`server/custom-domains.conf` before disconnecting `orbit_tunnel`.

```sh
rm -f gateway/preview-listener/server/custom-domains.conf
mv gateway/preview-listener/trusted-proxies/cloudflare.conf.before-tunnel \
   gateway/preview-listener/trusted-proxies/cloudflare.conf
docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
# take :gateway/preview-listener/tunnel.compose.yml out of COMPOSE_FILE in .env again
docker compose config -q
docker compose up -d --no-deps cloudflared
docker network disconnect orbit_tunnel orbit-gateway
docker network rm orbit_tunnel
```

## Caching

A cache in front of the gateway answers without asking it, and the gateway is where Orbit checks who may open a preview.
So the listener itself says who may keep a copy, whatever Cloudflare is set to. It is the one place that sees every answer
on a preview host: the edge never sees nginx's own refusals or Orbit's pages under `/.orbit/`.

| Answer | `Cache-Control` a visitor gets |
| --- | --- |
| Owner-only, app sends none | `private, no-cache`: the browser asks again before it reuses the file. With an `Expires`, `private` and that `Expires`. |
| Owner-only, app sends one | `private` and what it told the browser: `max-age`, `no-cache`, `must-revalidate`, `immutable`, `stale-while-revalidate`, `no-transform`. `public`, `s-maxage` and the rest are left out. With no lifetime left, `no-cache` is added. |
| Owner-only, app sends `no-store` | `no-store` |
| Public | The app's own headers, unchanged, or none |
| The gateway's own refusals and errors, and everything under `/.orbit/` | `no-store` |

Previews and hosted services share these rules. An owner-only answer also loses `CDN-Cache-Control`,
`Cloudflare-CDN-Cache-Control` and `Surrogate-Control`: Cloudflare decides by them and ignores `Cache-Control` where one is
present. The apiserver marks a public app with `X-Orbit-Preview-Public: 1`; without it the app is treated as owner-only.

What Cloudflare documents (read on 2026-12-31):

- It does not store an answer whose `Cache-Control` has `private`, `no-store`, `no-cache` or `max-age=0`; with none, it stores
  200, 206 and 301 for 120 minutes, 302 and 303 for 20, and 404 and 410 for 3, by file extension
  ([default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)).
- `private` "must not be stored by a shared cache like Cloudflare"
  ([Cache-Control](https://developers.cloudflare.com/cache/concepts/cache-control/)), and the three headers above come first
  ([CDN-Cache-Control](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/)).
- **Browser Cache TTL** keeps `private`, but replaces a missing or shorter browser lifetime with its own
  ([Browser Cache TTL](https://developers.cloudflare.com/cache/how-to/edge-browser-cache-ttl/)). At 4 hours, Vite's `no-cache`
  files arrived as valid for 4 hours. No header from here is documented to prevent that: keep it at **Respect Existing
  Headers**, or browsers show old files again.
- A cache rule that ignores the origin's `Cache-Control` (Edge TTL, "Ignore cache-control header and use this TTL") would
  store owner-only files whatever this listener says
  ([cache rules](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/#edge-ttl)). Never add one for the
  preview domain.

`scripts/runner-link/gateway-cache-check.py` reads all of this from real nginx, in a few seconds.

## Security & log hygiene

- **`auth_request` + credential stripping:** Every non-`/.orbit/*` request calls `/api/preview/authorize` first. On `200`,
  nginx forwards `X-Orbit-Preview-Target` and the apiserver-sanitized `Cookie` header (with `__Host-orbit_preview`
  removed) to `orbit-preview-edge`. `401`/`403` answers are handled via `error_page` (`302` challenge redirect with
  `__Host-orbit_preview_nonce`, `/.orbit/stopped`, `/.orbit/public-warning`, `404`, `429`, `503`).
- **`Set-Cookie` isolation:** `proxy_cookie_domain` rewrites `Domain=<PREVIEW_DOMAIN>` and `Domain=.<PREVIEW_DOMAIN>`
  on upstream `Set-Cookie` headers to `$host`, preventing sibling preview subdomains from sharing cookies.
- **Crawler suppression:** `X-Robots-Tag: noindex, nofollow, noarchive` is enforced on every response, except those of an app
  its owner made public until they turn it off. The apiserver marks these with `X-Orbit-Preview-Indexable: 1`, and they
  carry the app's own `X-Robots-Tag`, or none. Orbit's own pages under `/.orbit/` are never indexed.
- **Access-log redaction and Host:** The preview listener logs in `orbit_preview` format, which
  matches `gateway/nginx.conf`'s `orbit` format, strips the query string on `/.orbit/auth` requests
  carrying `code=` so one-time authorization codes never appear in `access.log`, and writes `"$host"`
  right before the trailing `$request_id` (preserving Alloy's trailing `$request_id` match).
- **Rate and stream limiting:** Before authorization, each host has a 200-request-a-second ceiling with a burst of
  400, and each visitor has 50 with a burst of 200, so refused floods can also return `429` at the gateway. The visitor
  zone is checked first, so an over-limit visitor spends none of the shared host budget; many addresses together can
  still fill it, as intended. After authorization, a loopback-only listener
  on port 18081 applies the selected budgets and `limit_conn`, keyed by the apiserver's
  `X-Orbit-Preview-Route` response header (falling back to `$host` when an older apiserver omits it)
  so a second name on the same app shares one budget rather than doubling it. Timed Apps and previews
  keep 30 requests a second per route with a burst of 60, and 20 per visitor with a burst of 40. An
  App public until turned off gets 200 a second per route with a burst of 400, and 50 per visitor
  with a burst of 200, so one visitor cannot use the whole App budget.
  Every App keeps its 64-open-stream cap per route at the edge, and `X-Orbit-Preview-Route` is
  stripped before proxying to `orbit-preview-edge`. A timed request refused at this second hop has
  already cost one apiserver authorization and one timed counter hit. An apiserver that does not send
  `X-Orbit-Preview-Permanent` selects the old limits; an old gateway ignores the new headers.
- **Request bodies:** Both preview hops set `client_max_body_size 100m`, the usual Cloudflare limit. The original
  one-hop listener used nginx's 1 MiB default and returned 413 for a tested 2 MiB upload; both hops now pass all 2 MiB.
