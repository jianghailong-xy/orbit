#!/usr/bin/env bash
# Refresh the one Cloudflare range list used by the gateway and TRUSTED_PROXIES.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$repo/gateway/preview-listener/trusted-proxies/cloudflare.conf.example"
work="$(mktemp)"
trap 'rm -f "$work"' EXIT

node --input-type=module > "$work" <<'NODE'
import { isIP } from 'node:net';

const urls = ['https://www.cloudflare.com/ips-v4/', 'https://www.cloudflare.com/ips-v6/'];
const ranges = [];
for (const url of urls) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const text = await response.text();
  for (const range of text.split(/\s+/).filter(Boolean)) {
    const [address, prefix, ...rest] = range.split('/');
    const family = isIP(address);
    const bits = Number(prefix);
    if (!family || rest.length || !Number.isInteger(bits) || bits < 0 || bits > (family === 4 ? 32 : 128)) {
      throw new Error(`${url}: invalid CIDR ${JSON.stringify(range)}`);
    }
    ranges.push(range);
  }
}
if (ranges.length < 2) throw new Error('Cloudflare returned no usable ranges');
console.log('# Render to cloudflare.conf beside this file only when Cloudflare connects to the gateway\'s published port;');
console.log('# behind a Cloudflare tunnel, tunnel.conf.example takes its place.');
console.log('# The single source for both nginx and TRUSTED_PROXIES; scripts/update-cloudflare-ranges.sh refreshes it from');
console.log('# https://www.cloudflare.com/ips-v4/ and https://www.cloudflare.com/ips-v6/ (retrieved %s).', new Date().toISOString().slice(0, 10));
console.log('real_ip_header CF-Connecting-IP;');
for (const range of ranges) console.log(`set_real_ip_from ${range};`);
NODE
chmod 0644 "$work"
mv "$work" "$out"
trap - EXIT
printf 'Updated %s\n' "${out#$repo/}" >&2
awk '$1 == "set_real_ip_from" { sub(/;$/, "", $2); printf "%s%s", separator, $2; separator="," } END { print "" }' "$out" \
  | sed 's/^/TRUSTED_PROXIES=/'
