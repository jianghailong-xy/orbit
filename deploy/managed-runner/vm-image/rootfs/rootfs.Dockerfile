# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The production guest's root: the released runner image plus what the VM shape adds
# (build-rootfs.sh flattens it into an erofs image). Added, each with its reason:
# - xfsprogs: trusted guest init formats and grows the volume (mkfs.xfs, xfs_growfs; the
#   contract §5, §7; the volume is never formatted on the host, owner rule 1);
# - bubblewrap: Codex's sandbox needs a system bwrap (finding 6);
# - iproute2: the guest link's address comes from the kernel command line (ip=);
# - fuse3: the Drive client runs in the guest (finding 7, the contract §8).
# - orbit-vm-init: the guest's PID 1, built from src/vm-runner-init with the runner image's own Go.
# - orbit-drive-mount: the Drive's parent and daemon, which init runs as root (the contract §8),
#   built from src/drive-mount with the same Go; its modules are checked against go.sum. And
#   /var/lib/orbit-drive, where init mounts the scratch disk on the read-only root.
# apt is pinned to the snapshot date of pins.env.
ARG RUNNER_IMAGE
FROM ${RUNNER_IMAGE} AS vm-runner-init
USER root
COPY --from=vm-runner-init-source . /src
RUN cd /src && CGO_ENABLED=0 GOFLAGS=-buildvcs=false GOPROXY=off \
      go build -trimpath -ldflags='-s -w' -o /orbit-vm-init .

FROM ${RUNNER_IMAGE} AS drive-mount
USER root
COPY --from=drive-mount-source go.mod go.sum /src/
RUN cd /src && GOFLAGS=-mod=readonly go mod download
COPY --from=drive-mount-source . /src
RUN cd /src && CGO_ENABLED=0 GOFLAGS='-buildvcs=false -mod=readonly' \
      go build -trimpath -ldflags='-s -w' -o /orbit-drive-mount .

FROM ${RUNNER_IMAGE}
ARG DEBIAN_SNAPSHOT
USER root
RUN rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf '%s\n' \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ trixie main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/ trixie-updates main" \
      "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}/ trixie-security main" \
      > /etc/apt/sources.list \
 && apt-get -qq update \
 && apt-get -qq install -y --no-install-recommends xfsprogs bubblewrap iproute2 fuse3 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=vm-runner-init --chmod=0755 /orbit-vm-init /usr/sbin/orbit-vm-init
COPY --from=drive-mount --chmod=0755 /orbit-drive-mount /usr/local/bin/orbit-drive-mount
RUN install -d -m 0755 /var/lib/orbit-drive
