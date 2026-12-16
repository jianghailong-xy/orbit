# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The base of the disk probes' guest root, in place of the runner image (docs/cloud-runner-microvm-flush.md):
#   docker build -f flush-root.Dockerfile -t orbit-microvm-flush-base:local scripts/microvm-spike
#   build-rootfs.sh orbit-microvm-flush-base:local      (rootfs.Dockerfile adds the spike's init over it)
# Debian with Python and the runner's user, and guest/orbit-stub as /usr/local/bin/orbit. Its erofs root is about
# 300 MB, where the runner image's is 8 GB, and nothing in the guest writes to the volume but the probe.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 tini util-linux procps \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 orbit && useradd -u 10001 -g 10001 -d /home/orbit -M -s /bin/bash orbit \
 && install -d -m 0755 /home/orbit
COPY --chmod=0755 guest/orbit-stub /usr/local/bin/orbit
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER 10001:10001
