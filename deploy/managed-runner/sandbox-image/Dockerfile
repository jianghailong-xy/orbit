# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# orbit-sandbox: the default image of an Orbit Cloud sandbox (docs/sandbox-design.md §4.5): Debian stable with a
# compiler, git, Python 3, Node LTS, Go, and the PostgreSQL and Redis servers, so the usual test services run in the
# sandbox without nested Docker. Nothing starts at boot: the supervisor (orbit-sandbox-init) is the sandbox's PID 1
# and an agent starts the services it needs. Build from the repository root (the build reads no context):
#   docker build -f deploy/managed-runner/sandbox-image/Dockerfile deploy/managed-runner/sandbox-image
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS go
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS node

# gVisor returns ENOSYS for mmap on FUSE files (docs/sandbox-worktree-mount-plan.md §3.4, §6.8.5), and stock git maps
# .git/index, packfiles and working-tree files. Build Debian's git with NO_MMAP=YesPlease so git reads over
# /mnt/worktree without mmap.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS git-build
ENV DEBIAN_FRONTEND=noninteractive
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential dpkg-dev gettext libcurl4-openssl-dev libexpat1-dev libpcre2-dev zlib1g-dev \
 && mkdir -p /tmp/git-build \
 && cd /tmp/git-build \
 && apt-get source git \
 && cd git-* \
 && make -j"$(nproc)" CFLAGS="-O2" prefix=/usr/local NO_MMAP=YesPlease NO_TCLTK=YesPlease USE_LIBPCRE2=YesPlease install DESTDIR=/out \
 && (strip /out/usr/local/bin/git /out/usr/local/libexec/git-core/git-* 2>/dev/null || true) \
 && rm -rf /tmp/git-build /var/lib/apt/lists/*

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl git openssh-client poppler-utils procps python3 python3-pip python3-venv \
      postgresql postgresql-client redis-server redis-tools \
 && rm -rf /var/lib/apt/lists/*
COPY --from=git-build /out/usr/local /usr/local
RUN ln -sf /usr/local/bin/git /usr/bin/git
COPY --from=go /usr/local/go /usr/local/go
# A login shell (`bash -lc`) takes Debian's PATH from /etc/profile, not this image's ENV.
RUN ln -s ../go/bin/go ../go/bin/gofmt /usr/local/bin/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack
# The PostgreSQL server's binaries are not on PATH on Debian: initdb, pg_ctl and postgres live under the versioned
# directory. Link them, so `initdb` and `postgres` work as they do in the postgres image.
RUN for bin in /usr/lib/postgresql/*/bin/*; do ln -sf "$bin" "/usr/local/bin/$(basename "$bin")"; done
ENV PATH=/usr/local/go/bin:$PATH \
    GOTOOLCHAIN=local
LABEL org.opencontainers.image.title="orbit-sandbox" \
      org.opencontainers.image.description="Default image of an Orbit Cloud sandbox"
CMD ["bash"]
