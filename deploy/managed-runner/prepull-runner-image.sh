#!/usr/bin/env bash
# Pull a release's Orbit Cloud runner image onto this k3s node before any runner needs it.
#
#   deploy/managed-runner/prepull-runner-image.sh [--check] 10.66.0.3:30500/orbit-cloud-runner@sha256:<64 hex>
#
# The two-stage deploy runs it on the k3s node (deploy/two-stage/release.sh, which is that node) for each runner
# image it is about to write into the hosted runners' profile, before the profile changes. Give it the reference by
# digest that publish-managed-runner.sh prints and that a deploy writes into the profile's runner.image. A runner's
# Pod pulls with IfNotPresent: the first Pod on a new image waited for its 1.5 GB pull before any container started,
# 116 s on 2026-11-25, while the ones after it started in about 9 s. Pulled here, that first start is as quick as
# the rest.
#
# --check asks and answers only: it says the image is on the node, or that a deploy would pull it, and changes
# nothing. A deploy's plan uses it.
#
# An image the node has already is left as it is. Nothing else on the node is changed: no Pod, no other image.
set -euo pipefail

CHECK=0
if [ "${1:-}" = --check ]; then
  CHECK=1
  shift
fi
REF="${1:-}"
if ! [[ "$REF" =~ ^[^@[:space:]]+/orbit-cloud-runner@sha256:[0-9a-f]{64}$ ]]; then
  echo "error: give the runner image by digest, <registry>/orbit-cloud-runner@sha256:<64 hex> (got \"$REF\")" >&2
  exit 2
fi
if [ "$#" -ne 1 ]; then
  echo "error: one image at a time" >&2
  exit 2
fi

# k3s ships crictl as a subcommand; a node with crictl of its own on PATH uses that.
if command -v k3s >/dev/null 2>&1; then
  crictl() { k3s crictl "$@"; }
elif ! command -v crictl >/dev/null 2>&1; then
  echo "error: neither k3s nor crictl is on PATH: this is not a k3s node" >&2
  exit 1
fi

if crictl inspecti "$REF" >/dev/null 2>&1; then
  echo "✓ $REF is on this node already; nothing was pulled"
  exit 0
fi

if [ "$CHECK" = 1 ]; then
  echo "$REF is not on this node; a deploy would pull it before the profile names it"
  exit 0
fi

echo "==> Pulling $REF"
started=$SECONDS
if ! crictl pull "$REF"; then
  echo "error: the pull of $REF failed. Is the registry listed in /etc/rancher/k3s/registries.yaml" >&2
  echo "       (docs/managed-runner-k3s-xfs-deployment.md, \"From the registry, with each release\")?" >&2
  exit 1
fi
if ! crictl inspecti "$REF" >/dev/null 2>&1; then
  echo "error: $REF was pulled, yet the node does not find it by that reference" >&2
  exit 1
fi
echo "✓ $REF is on this node (pulled in $((SECONDS - started)) s); the first runner to start on it does not wait for it"
