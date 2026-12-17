# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The spike Pod's image (build-pod-image.sh): Cloud Hypervisor, passt, the guest kernel and the guest's erofs root.
# The launcher and guest-exec come from a ConfigMap (k8s/), so changing them does not ship this image again.
# The root is its own early layer: rebuilding anything else leaves its 4 GiB layer as it was.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update \
 && apt-get install -y --no-install-recommends passt=0.0~git20250503.587980c-2+deb13u1 socat python3-minimal procps \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0444 stage/rootfs.erofs /opt/spike/rootfs.erofs
COPY --chmod=0444 stage/vmlinux /opt/spike/vmlinux
COPY --chmod=0555 stage/cloud-hypervisor stage/ch-remote /opt/spike/
# COPY --chmod gives the directory it creates the same mode (0444), which uid 10001 cannot search.
RUN chmod 0755 /opt/spike
USER 10001:10001
