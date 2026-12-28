# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# orbit-sandbox-base: the run Pod's image (docs/sandbox-design.md §4.3). The supervisor, orbit-sandbox-init, is at
# /.orbit/init, beside what only a hosted service's backup Pod uses (docs/cloud-services-design.md §9.8): restic, and the
# public CA certificates to reach the storage with. A run Pod runs the supervisor with a read-only root, and every command it runs is chrooted
# into the sandbox's volume at /.orbit/vol/rootfs. The unpack Pod's init container copies the same binary into its
# emptyDir. Build from the repository root:
#   docker build -f deploy/managed-runner/sandbox-base/Dockerfile .
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src/sandbox-init
COPY src/sandbox-init/ ./
# SUP-LAB tests the kernel's fallback with true. The release default serves ACCESS from the mode.
ARG MOUNT_ACCESS_ENOSYS=false
RUN case "$MOUNT_ACCESS_ENOSYS" in true|false) ;; *) exit 1 ;; esac \
 && test "$(go env GOVERSION)" = go1.27.1 \
 && go build -buildvcs=false -trimpath -ldflags="-s -w -X main.mountAccessEnosys=${MOUNT_ACCESS_ENOSYS}" -o /out/init .

# The Go checksum database vouches for the module, and the version pins it.
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS restic
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
RUN go install -trimpath -ldflags="-s -w" github.com/restic/restic/cmd/restic@v0.20.0

FROM scratch
COPY --from=build /out/init /.orbit/init
COPY --from=restic /go/bin/restic /.orbit/restic
COPY --from=restic /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
LABEL org.opencontainers.image.title="orbit-sandbox-base" \
      org.opencontainers.image.description="Supervisor base image for Orbit Cloud sandboxes" \
      org.orbit.sandbox-init.features="mount-direct,ingress-v1,service-v1,service-v2,service-v3,service-v4,service-backup-v1,service-wal-v1,preview-app-v1"
ENTRYPOINT ["/.orbit/init"]
