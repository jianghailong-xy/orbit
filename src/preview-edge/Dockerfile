# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# orbit-preview-edge: stateless Go HTTP/SSE/WebSocket relay for Orbit Cloud previews
# (docs/cloud-services-design.md §2.3, §8.3). Build from this directory:
#   docker build -t orbit-preview-edge:local src/preview-edge
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
WORKDIR /src/preview-edge
COPY go.mod ./
COPY *.go ./
ARG ORBIT_SOURCE_SHA=dev
RUN test "$(go env GOVERSION)" = go1.27.1 \
 && go build -buildvcs=false -trimpath -ldflags="-s -w -X main.version=${ORBIT_SOURCE_SHA}" -o /out/orbit-preview-edge .

# Nothing but the static relay binary: no shell, no CA bundle, no Kubernetes credentials.
FROM scratch
COPY --from=build /out/orbit-preview-edge /orbit-preview-edge
USER 10001:10001
EXPOSE 8080 8081
ENTRYPOINT ["/orbit-preview-edge"]
