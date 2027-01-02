# Bare-domain entry allowlist, per-IP limiter, and certificate-expiry exporter (deploy/app-domains-entry/README.md).
# Go 1.27.3 Alpine pinned by digest; pure standard library with zero external Go modules.
FROM docker.io/library/golang:1.27.3-alpine@sha256:fa3d596898d9f126af7c01d14ee7597bab3f39cccf392ef36b69fe77cd681f18 AS build
WORKDIR /src
COPY go.mod ./
COPY . .
ARG ORBIT_SOURCE_SHA
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${ORBIT_SOURCE_SHA:-dev}" -o /entry-allowlist .

# Nothing but the binary and the CA bundle used to verify Orbit's HTTPS endpoint.
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /entry-allowlist /entry-allowlist
EXPOSE 8081 9103
ENTRYPOINT ["/entry-allowlist"]
