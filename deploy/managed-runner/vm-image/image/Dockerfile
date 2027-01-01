# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The VM runner Pod image (build-vm-image.sh): the launcher (src/vm-launcher), Cloud Hypervisor,
# passt, the guest kernel and the guest's erofs root, every input pinned in pins.env. The entrypoint
# is the launcher, the vmm container's; the net container names passt as its command.
# The root is its own early layer: rebuilding anything else leaves its layer as it was.
ARG RUNNER_IMAGE
# The launcher is built with the runner image's own Go, as the guest init is, with nothing to download.
FROM ${RUNNER_IMAGE} AS launcher
USER root
COPY --from=vm-launcher-source . /src
RUN cd /src && CGO_ENABLED=0 GOFLAGS=-buildvcs=false GOPROXY=off \
      go build -trimpath -ldflags='-s -w' -o /orbit-vm-launcher .

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG DEBIAN_SNAPSHOT
ARG PASST_VERSION
# passt, the guest's network backend over vhost-user, at the version the spike ran, and what the
# launcher makes the config disk with, all from the pinned Debian snapshot.
RUN rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf '%s\n' \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}/ trixie-security main" \
      > /etc/apt/sources.list \
 && apt-get -qq update \
 && apt-get -qq install -y --no-install-recommends "passt=${PASST_VERSION}" dosfstools mtools \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0444 stage/rootfs.erofs /opt/vm/rootfs.erofs
COPY --chmod=0444 stage/vmlinux /opt/vm/vmlinux
COPY --chmod=0555 stage/cloud-hypervisor stage/ch-remote /opt/vm/
# COPY --chmod gives the directory it creates the same mode (0444), which uid 10001 cannot search.
RUN chmod 0755 /opt/vm
COPY --from=launcher --chmod=0555 /orbit-vm-launcher /usr/local/bin/orbit-vm-launcher
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/orbit-vm-launcher"]
