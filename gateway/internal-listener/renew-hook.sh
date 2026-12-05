#!/bin/sh
# certbot's deploy hook for the internal TLS listener's certificate (README.md, "The certificate"). certbot runs it
# after each issuance and each renewal, with RENEWED_LINEAGE naming the certificate's directory. It
#
#   1. copies the chain and the key to <deploy dir>/data/gateway-internal-tls/, which the gateway mounts: each written
#      beside its place and renamed into it, so nginx never reads half a file;
#   2. checks the gateway's configuration and reloads it. A reload starts new workers on the new certificate and lets
#      the old ones finish what they serve; a gateway that does not mount the listener reloads to no effect;
#   3. writes when the certificate ends as orbit_gateway_internal_tls_not_after_seconds, in the textfile directory
#      node-exporter serves, which the "Internal gateway certificate expires within 14 days" alert reads. Last, so that
#      the figure is the certificate the gateway serves: after a failed copy or reload it stays the old one's.
#
# To run it by hand, as after the first issuance:
#   RENEWED_LINEAGE=/etc/letsencrypt/live/<name> gateway/internal-listener/renew-hook.sh
set -eu
: "${RENEWED_LINEAGE:?certbot sets it; by hand, RENEWED_LINEAGE=/etc/letsencrypt/live/<name>}"
deploy_dir="$(cd "$(dirname "$0")/../.." && pwd)"
tls_dir="$deploy_dir/data/gateway-internal-tls"
metrics_dir="$deploy_dir/data/pg-archive/metrics"

mkdir -p "$tls_dir"
install -m 644 "$RENEWED_LINEAGE/fullchain.pem" "$tls_dir/fullchain.pem.new"
install -m 600 "$RENEWED_LINEAGE/privkey.pem" "$tls_dir/privkey.pem.new"
mv "$tls_dir/fullchain.pem.new" "$tls_dir/fullchain.pem"
mv "$tls_dir/privkey.pem.new" "$tls_dir/privkey.pem"

docker exec orbit-gateway nginx -t
docker exec orbit-gateway nginx -s reload

not_after="$(date -d "$(openssl x509 -in "$tls_dir/fullchain.pem" -noout -enddate | cut -d= -f2)" +%s)"
if [ -d "$metrics_dir" ]; then
  {
    echo '# HELP orbit_gateway_internal_tls_not_after_seconds When the internal listener'"'"'s certificate ends, in seconds since the epoch.'
    echo '# TYPE orbit_gateway_internal_tls_not_after_seconds gauge'
    echo "orbit_gateway_internal_tls_not_after_seconds $not_after"
  } > "$metrics_dir/gateway-internal-tls.prom.new"
  chmod 644 "$metrics_dir/gateway-internal-tls.prom.new"
  mv "$metrics_dir/gateway-internal-tls.prom.new" "$metrics_dir/gateway-internal-tls.prom"
else
  echo "renew-hook: $metrics_dir is not there, so no expiry metric was written" >&2
fi
echo "renew-hook: the gateway serves the certificate that ends $(date -u -d "@$not_after" +%Y-%m-%dT%H:%M:%SZ)"
