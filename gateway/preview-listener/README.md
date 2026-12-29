# The web gateway's preview URLs listener

An optional virtual server for `*.PREVIEW_DOMAIN` (`docs/cloud-services-design.md` §2.3, Milestone P5). It routes
`/.orbit/*` control-plane endpoints directly to the apiserver and gates every other request through `auth_request`
`/api/preview/authorize` before proxying to the `orbit-preview-edge` NodePort on the k3s node.

Nothing uses it by itself. A deployment that does not mount this directory is unchanged: `gateway/nginx.conf` includes
it via one glob (`include /etc/nginx/preview-listener/http/*.conf;`), which matches nothing where nothing is mounted.

| File | What it is |
| --- | --- |
| `http/preview.conf.example` | The `limit_req_zone`s, WebSocket upgrade map, and `*.PREVIEW_DOMAIN` server blocks. Render to `http/preview.conf`. |
| `trusted-proxies/cloudflare.conf.example` | Optional Cloudflare ranges and `real_ip_header`, also the source for the apiserver's `TRUSTED_PROXIES`. Copy to `trusted-proxies/cloudflare.conf` only where Cloudflare connects to the gateway's published port. |
| `trusted-proxies/tunnel.conf.example` | The same for a Cloudflare tunnel: trusts cloudflared's one fixed address. Copy to the same `trusted-proxies/cloudflare.conf` instead ([Behind a Cloudflare tunnel](#behind-a-cloudflare-tunnel)). |
| `tunnel.compose.yml` | The Compose file that fixes that address, on a network only cloudflared and the gateway share. |
| `server/listen.conf.example` | Optional TLS listener (`listen 443 ssl;`) included inside the preview server block. Render to `server/listen.conf` if terminating TLS for `*.PREVIEW_DOMAIN` on the gateway. |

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

1. Configure wildcard DNS and TLS for `*.orbitd.cn` at ESA. Route to the preview gateway, preserving the
   original Host, cookies, query strings, redirects and WebSocket upgrades. Bypass caching for all paths,
   including `/.orbit/`. Configure origin TLS for the name ESA uses and restrict access to trusted proxies.
2. Render the listener **instead of** the single-domain example above. Substitute the actual edge address.
   The two names share a listener, and parent-domain cookies are confined to the requested tenant host.

   ```sh
   sed -e 's/server_name \*\.__PREVIEW_DOMAIN__;/server_name *.orbitd.app *.orbitd.cn;/' \
       -e '/proxy_cookie_domain __PREVIEW_DOMAIN__/a\        proxy_cookie_domain orbitd.cn $host;' \
       -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
       -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
       gateway/preview-listener/http/preview.conf.example > gateway/preview-listener/http/preview.conf
   ```

3. Validate with `nginx -t` and reload the gateway. Set `ORBIT_CN_PREVIEW_ENABLED=true` on every API
   replica and recreate them. This makes **all** existing Orbit routes available on both hosts under
   the same visibility policy. Only `orbitd.work` accounts receive the alias by default.
4. Check an owner-only preview on both domains. The alias should challenge through `https://orbitd.work`,
   and each hostname must require its own grant. Verify a public service and WebSocket upgrades as well.
   To roll back, disable the flag and recreate the APIs. Existing `.app` links keep working.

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
next deploy recreates it once more.

```sh
mv gateway/preview-listener/trusted-proxies/cloudflare.conf.before-tunnel \
   gateway/preview-listener/trusted-proxies/cloudflare.conf
docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload
# take :gateway/preview-listener/tunnel.compose.yml out of COMPOSE_FILE in .env again
docker compose config -q
docker compose up -d --no-deps cloudflared
docker network disconnect orbit_tunnel orbit-gateway
docker network rm orbit_tunnel
```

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
- **Access-log redaction:** `gateway/nginx.conf`'s `$logged_request` map strips the query string on `/.orbit/auth`
  requests carrying `code=`, so one-time authorization codes never appear in `access.log`.
- **Rate and stream limiting:** Before authorization, each host has a 200-request-a-second ceiling with a burst of
  400, and each visitor has 50 with a burst of 200, so refused floods can also return `429` at the gateway. The visitor
  zone is checked first, so an over-limit visitor spends none of the shared host budget; many addresses together can
  still fill it, as intended. After authorization, a loopback-only listener
  on port 18081 applies the selected budgets and `limit_conn`. Timed Apps and previews keep 30 requests a second per
  host with a burst of 60, and 20 per visitor with a burst of 40. An App public until turned off gets 200 a second per
  host with a burst of 400, and 50 per visitor with a burst of 200, so one visitor cannot use the whole App budget.
  Every App keeps its 64-open-stream cap at the edge. A timed request refused at this second hop has already cost one
  apiserver authorization and one timed counter hit. An apiserver that does not send `X-Orbit-Preview-Permanent`
  selects the old limits; an old gateway ignores the new header.
- **Request bodies:** Both preview hops set `client_max_body_size 100m`, the usual Cloudflare limit. The original
  one-hop listener used nginx's 1 MiB default and returned 413 for a tested 2 MiB upload; both hops now pass all 2 MiB.
