# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# The blk.orbit.dev node plugin (src/blk-csi). Build from the repository root:
#   docker build -f deploy/managed-runner/blk-csi/Dockerfile -t <registry>/orbit-blk-csi:<source sha> .
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src/blk-csi
COPY src/blk-csi/go.mod src/blk-csi/go.sum ./
RUN go mod download
COPY src/blk-csi/ ./
RUN go build -buildvcs=false -trimpath -ldflags="-s -w" -o /out/orbit-blk-csi .

# Ceph's own image, v20.2.5: rbd and ceph that read the cluster's key format, and systemctl and systemd-run for the
# node's systemd. Keep its version the one node/node-setup.sh gives the storage daemons.
FROM quay.io/ceph/ceph@sha256:4337ac8ac81d40df136e5eac92ca53bb52360a5e039f3d1f7935e729eb5ef42c
COPY --from=build /out/orbit-blk-csi /usr/bin/orbit-blk-csi
# systemd-run looks for the program in its own file system before it asks the node's systemd to start it there. This
# only has to exist: the program that runs is the node's.
RUN printf '#!/bin/sh\necho "a placeholder: the node runs its own" >&2\nexit 1\n' >/usr/bin/qemu-storage-daemon && chmod 0555 /usr/bin/qemu-storage-daemon
ENTRYPOINT ["/usr/bin/orbit-blk-csi"]
