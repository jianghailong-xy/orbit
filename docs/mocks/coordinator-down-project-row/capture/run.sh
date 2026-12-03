#!/bin/bash
# Shoots the web frames inside a private network namespace (docker veths coming and going abort chunk
# loads with ERR_NETWORK_CHANGED on this host).
#   TREE=<tree built with dist-today/dist-proto> BUILDS=<dir> FONTS=<fonts.conf> bash run.sh <outDir>
set -euo pipefail
KIT="$(cd "$(dirname "$0")" && pwd)"
FONTCONFIG_FILE="$FONTS" unshare -n bash -c "ip link set lo up && cd '$KIT' && node capture.mjs '$1'"
