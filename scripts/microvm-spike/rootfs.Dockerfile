# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The spike guest's root: today's runner image plus what the spike adds (built by build-rootfs.sh, which flattens it into
# an erofs image). Added: xfsprogs for the trusted init's mkfs.xfs, fio for the fsync test, bubblewrap for Codex's
# sandbox, socat for the vsock control agent, iproute2 for the guest link, fuse3 for the FUSE check, util-linux-extra
# for fincore (what the guest's page cache holds).
ARG RUNNER_IMAGE
FROM ${RUNNER_IMAGE}
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends xfsprogs fio bubblewrap socat iproute2 fuse3 util-linux-extra \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0755 guest/orbit-spike-init /sbin/orbit-spike-init
COPY --chmod=0755 guest/orbit-spike-agent /usr/local/sbin/orbit-spike-agent
COPY --chmod=0755 guest/orbit-spike-shutdown /usr/local/sbin/orbit-spike-shutdown
