# The web gateway's preview URLs listener

An optional virtual server for `*.PREVIEW_DOMAIN` (`docs/cloud-services-design.md` §2.3, Milestone P5). It routes
`/.orbit/*` control-plane endpoints directly to the apiserver and gates every other request through `auth_request`
`/api/preview/authorize` before proxying to the `orbit-preview-edge` NodePort on the k3s node.

Nothing uses it by itself. A deployment that does not mount this directory is unchanged: `gateway/nginx.conf` includes
it via one glob (`include /etc/nginx/preview-listener/http/*.conf;`), which matches nothing where nothing is mounted.

| File | What it is |
| --- | --- |
| `http/preview.conf.example` | The `limit_req_zone`s, WebSocket upgrade map, and `*.PREVIEW_DOMAIN` server block. Render to `http/preview.conf`. |
| `server/listen.conf.example` | Optional TLS listener (`listen 443 ssl;`) included inside the preview server block. Render to `server/listen.conf` if terminating TLS for `*.PREVIEW_DOMAIN` on the gateway. |

## Switching it on

Render `http/preview.conf` with your preview domain and edge NodePort address:

```sh
sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' \
    -e 's/__PREVIEW_EDGE_UPSTREAM__/10.66.0.3:30742/g' \
    gateway/preview-listener/http/preview.conf.example > gateway/preview-listener/http/preview.conf
```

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
- **Rate limiting:** `limit_req` is enforced per preview host (`orbit_preview_per_host`) and per client IP
  (`orbit_preview_per_addr`), returning `429`.
