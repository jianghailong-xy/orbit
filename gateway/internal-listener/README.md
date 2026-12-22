# The web gateway's internal TLS listener

An optional second listener for the web gateway: port 443 with TLS, for the deployment's **public** host name, published
on a **private** address. It is for a deployment whose managed runners on Kubernetes share a private network with it
while the public route goes through a CDN: the runners can then resolve the public name to the private address and
reach the same server, with the same routes and a certificate their system roots trust, over that network.

Nothing uses it by itself. A deployment that does not mount this directory is unchanged: `gateway/nginx.conf` includes
it by two globs, which match nothing where nothing is mounted.

| File | What it is |
| --- | --- |
| `server/listen.conf` | The listener. nginx includes it inside its one server, so every route is the same on both listeners. |
| `http/link.conf.example` | A second server on the same port, for the runner link's own host name ([The runner link](#the-runner-link)). An example: rendered to `http/link.conf` by the deployment. |
| `renew-hook.sh` | certbot's deploy hook: copies the certificate to where the gateway reads it, reloads the gateway, and writes the expiry metric. |
| `firewall.sh` | Limits who may reach the listener. |
| `orbit-gateway-internal-firewall.service` | Runs `firewall.sh` again when the host starts. |

## Switching it on

Do these in order. The gateway does not start without the certificate files, so they come first.

### 1. The certificate

A publicly trusted certificate for the public host name, on the host that runs the gateway. Where the name's DNS is on
Cloudflare, certbot's DNS-01 challenge needs no inbound port:

```sh
apt-get install -y certbot python3-certbot-dns-cloudflare
# /root/.secrets/cloudflare-dns.ini, mode 600, one line: dns_cloudflare_api_token = <a token limited to Zone / DNS / Edit on the one zone>
certbot certonly --dns-cloudflare --dns-cloudflare-credentials /root/.secrets/cloudflare-dns.ini \
  -d <public host name> --deploy-hook <deploy dir>/gateway/internal-listener/renew-hook.sh \
  --non-interactive --agree-tos -m <contact address>
certbot renew --dry-run
```

certbot runs the hook once now and after every renewal, which its package's timer tries twice a day and does 30 days
before the certificate ends. The hook writes `<deploy dir>/data/gateway-internal-tls/fullchain.pem` and `privkey.pem`,
reloads the gateway (a reload does not drop open connections), and writes
`orbit_gateway_internal_tls_not_after_seconds` to `data/pg-archive/metrics/gateway-internal-tls.prom`, which
node-exporter serves where the monitoring profile runs. The alert "Internal gateway certificate expires within 14 days"
reads it (docs/self-hosting.md, "Alerts"): 14 days left means two weeks of failed renewals.

### 2. Port 443 on the private address

Docker cannot publish the port while another container holds it on every address. A link gateway with a host name of
its own does (`RUNNER_LINK_PORT=443`, `RUNNER_LINK_BIND` unset): set `RUNNER_LINK_BIND` in `.env` to the host's public
address and recreate `link-gateway` (every runner reconnects once) before the next step.

### 3. The deployment's own Compose file

The default `docker-compose.yml` publishes no such port, since most deployments have no certificate for it. Add this to
the host's `docker-compose.override.yml`, with the host's private address in place of `10.66.0.4`:

```yaml
services:
  gateway:
    ports:
      - "10.66.0.4:443:443"
    volumes:
      - ./gateway/internal-listener:/etc/nginx/internal-listener:ro
      - ./data/gateway-internal-tls:/etc/nginx/internal-tls:ro
```

Where `.env` sets `COMPOSE_FILE`, Compose reads only the files it lists: append `docker-compose.override.yml` to it.
Then:

```sh
docker compose config -q && docker compose up -d --wait --no-deps gateway
```

The gateway is recreated: a moment's break. Later releases render the same file and leave the gateway `unchanged`.

### 4. Who may reach it

Docker's published ports bypass the host's `INPUT` rules. `firewall.sh` refuses, with a TCP reset, every connection
that arrives on one interface for the listener from a source it was not given:

```sh
install -m 755 gateway/internal-listener/firewall.sh /usr/local/sbin/orbit-gateway-internal-firewall
install -m 644 gateway/internal-listener/orbit-gateway-internal-firewall.service /etc/systemd/system/
# Edit the unit's ExecStart: the private interface, the host's address on it, and each source allowed in.
systemctl daemon-reload && systemctl enable --now orbit-gateway-internal-firewall.service
```

Name every k3s node that may run a managed runner: on a node left out, a runner's volume mount and its own connection are
refused, and it never comes online. When the cluster gains a node, add its address to `ExecStart`, then
`systemctl daemon-reload && systemctl restart orbit-gateway-internal-firewall.service`: the chain is replaced in one
transaction, so the nodes already allowed in see no gap.

Connections from the host itself and from its own containers do not arrive on that interface and are not limited.

### 5. Check

From an allowed host:

```sh
curl -sS --resolve <public host name>:443:10.66.0.4 -o /dev/null -w '%{http_code} %{ssl_verify_result}\n' https://<public host name>/api/health
# 200 0
```

From any other host on that network the same command ends with `Connection refused`.

## The runner link

Where the runner link has [a host name of its own](../../docs/self-hosting.md#a-link-gateway-of-its-own), on port 443
of the host's public address, the runners that use this listener can take the link over it too. A second server on
the listener answers that name and passes each connection to the link gateway over the project's network, as TLS
with the link's name, so the link gateway's own certificate, routes and limits are the ones every runner meets.

1. The certificate names both hosts: `certbot certonly … -d <public host name> -d <link host name> --expand`, with
   the same hook.
2. Render the server: `sed 's/__LINK_HOST__/<link host name>/g' http/link.conf.example > http/link.conf`.
3. `docker exec orbit-gateway nginx -t && docker exec orbit-gateway nginx -s reload`. A reload drops no connection.
4. Add the link's host name to the profile's `runner.hostAliases` entry; runners take it at their next start.

The web server is this port's `default_server` (`server/listen.conf`), so only the link's name reaches the second
server. A link connection here arrives at the link gateway from this gateway's address, one address for every runner
on the route, as every runner of one cluster already shares its node's public address on the public route; the link
gateway's limit of new connections per address counts them together. Check from a runner Pod started after step 4:
`getent hosts <link host name>` prints the private address, and
`curl -sS -o /dev/null -w '%{remote_ip} %{ssl_verify_result} %{http_code}\n' https://<link host name>/` prints it,
`0` and `426`, the link gateway's answer to a request that is not a WebSocket.

To switch it off, take the name out of the profile first, then remove `http/link.conf` and reload.

## What it changes for the apiserver

A request on this listener reaches the apiserver with the caller's private address as `X-Real-IP`. `TRUSTED_PROXIES`
must list no private address: if it covered the caller's, code on that host could write its own `X-Forwarded-For` and
`CF-IPCountry` and be believed.

## Switching it off

Remove the snippet from the override and `docker compose up -d --wait --no-deps gateway`; then
`/usr/local/sbin/orbit-gateway-internal-firewall --remove` and `systemctl disable --now
orbit-gateway-internal-firewall.service`. To stop renewing: `certbot delete --cert-name <public host name>`, remove the
token file, revoke the token, and remove `data/pg-archive/metrics/gateway-internal-tls.prom` so that the alert has
no data and stays quiet.
