# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The VM runner Pod image (build-vm-image.sh): Cloud Hypervisor, passt, the guest kernel and the
# guest's erofs root, every input pinned in pins.env. The production launcher lands in this image
# from its own task; the Pod's containers name their commands, so this image sets no entrypoint.
# The root is its own early layer: rebuilding anything else leaves its layer as it was.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG DEBIAN_SNAPSHOT
ARG PASST_VERSION
# passt, the guest's network backend over vhost-user, at the version the spike ran, from the
# pinned Debian snapshot.
RUN rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf '%s\n' \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}/ trixie-security main" \
      > /etc/apt/sources.list \
 && apt-get -qq update \
 && apt-get -qq install -y --no-install-recommends "passt=${PASST_VERSION}" \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0444 stage/rootfs.erofs /opt/vm/rootfs.erofs
COPY --chmod=0444 stage/vmlinux /opt/vm/vmlinux
COPY --chmod=0555 stage/cloud-hypervisor stage/ch-remote /opt/vm/
# COPY --chmod gives the directory it creates the same mode (0444), which uid 10001 cannot search.
RUN chmod 0755 /opt/vm
USER 10001:10001
