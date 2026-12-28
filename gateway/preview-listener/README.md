# The web gateway's preview URLs listener

An optional virtual server for `*.PREVIEW_DOMAIN` (`docs/cloud-services-design.md` §2.3, Milestone P5). It routes
`/.orbit/*` control-plane endpoints directly to the apiserver and gates every other request through `auth_request`
`/api/preview/authorize` before proxying to the `orbit-preview-edge` NodePort on the k3s node.

Nothing uses it by itself. A deployment that does not mount this directory is unchanged: `gateway/nginx.conf` includes
it via one glob (`include /etc/nginx/preview-listener/http/*.conf;`), which matches nothing where nothing is mounted.

| File | What it is |
| --- | --- |
| `http/preview.conf.example` | The `limit_req_zone`s, WebSocket upgrade map, and `*.PREVIEW_DOMAIN` server blocks. Render to `http/preview.conf`. |
| `trusted-proxies/cloudflare.conf.example` | Optional Cloudflare ranges and `real_ip_header`, also the source for the apiserver's `TRUSTED_PROXIES`. Copy to `trusted-proxies/cloudflare.conf` only behind Cloudflare. |
| `server/listen.conf.example` | Optional TLS listener (`listen 443 ssl;`) included inside the preview server block. Render to `server/listen.conf` if terminating TLS for `*.PREVIEW_DOMAIN` on the gateway. |

## Switching it on

Render `http/preview.conf` with your preview domain and edge NodePort address:

```sh
sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
    -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
    gateway/preview-listener/http/preview.conf.example > gateway/preview-listener/http/preview.conf
```

Behind Cloudflare, refresh and enable the one trusted-range list, then put the printed `TRUSTED_PROXIES` value in the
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
