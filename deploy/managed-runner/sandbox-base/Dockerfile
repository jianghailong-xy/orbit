# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# orbit-sandbox-base: the run Pod's image (docs/sandbox-design.md §4.3). Nothing but the supervisor,
# orbit-sandbox-init, at /.orbit/init: the Pod runs it with a read-only root, and every command it runs is chrooted
# into the sandbox's volume at /.orbit/vol/rootfs. The unpack Pod's init container copies the same binary into its
# emptyDir. Build from the repository root:
#   docker build -f deploy/managed-runner/sandbox-base/Dockerfile .
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src/sandbox-init
COPY src/sandbox-init/ ./
RUN test "$(go env GOVERSION)" = go1.27.1 \
 && go build -buildvcs=false -trimpath -ldflags="-s -w" -o /out/init .

FROM scratch
COPY --from=build /out/init /.orbit/init
ENTRYPOINT ["/.orbit/init"]
