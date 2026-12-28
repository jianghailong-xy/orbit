# syntax=docker/dockerfile:1
# Build context is the repo root. A Git checkout identifies its own source commit; build
# from a tree without Git metadata and the commit must be named explicitly:
# docker build --build-arg ORBIT_SOURCE_SHA="$(git rev-parse HEAD)" -f src/web/Dockerfile .

# The web image this build replaces, whose runner release stays downloadable at /dl/previous/
# (see the runtime stage). upgrade.sh names the image now serving; a build that names none keeps no
# previous release, and runners can then be neither held at one nor rolled back to one.
ARG PREVIOUS_RELEASE_IMAGE=scratch

# ───────────────────────────────── build ─────────────────────────────────
FROM node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY src/shared/package.json ./src/shared/
COPY src/apiserver/package.json ./src/apiserver/
COPY src/web/package.json ./src/web/
# NOTE: plain `npm ci` (no --omit=optional) — Vite/rollup need their platform-native
# optional package (e.g. @rollup/rollup-linux-*-musl), which --omit=optional would drop.
RUN npm ci

COPY src/web ./src/web
COPY src/shared ./src/shared
RUN npm run build -w @orbit/shared
# Public origin baked into the web bundle (the "Add a machine" install commands). Declared
# here, after npm ci and the shared build, so changing it only rebuilds the web bundle.
ARG PUBLIC_ORIGIN
ENV PUBLIC_ORIGIN=$PUBLIC_ORIGIN
# Google Analytics 4 measurement ID (src/web/src/lib/analytics.ts); empty sends nothing to Google.
ARG GA_MEASUREMENT_ID
ENV GA_MEASUREMENT_ID=$GA_MEASUREMENT_ID
RUN npm run build -w @orbit/web

# ───────────────────────── runner binaries (Go, static) ─────────────────────────
# Standalone `orbit` executables (gzip-compressed, ~2.4 MB each) served at /dl,
# consumed by /install.sh and the runner's self-update — both decompress with
# stdlib gzip. Go cross-compiles trivially with no external deps.
FROM golang:1.27 AS binbuild
WORKDIR /app
# Set by a deployment that signs its macOS runner binaries with a Developer ID
# (deploy/macos-runner-signing.yml): the path of its .p12 on the host, which only says that this
# build signs. The .p12 and its password reach the build step below as BuildKit secrets, never as
# an argument or in a layer. Declared ahead of every RUN, so switching signing on or off rebuilds
# the binaries rather than reusing ones built the other way.
ARG ORBIT_MACOS_SIGNING
# rcodesign (apple-codesign) signs Mach-O binaries on Linux. Only a build that signs fetches it,
# pinned by the sha256 of its release archive.
RUN if [ -n "$ORBIT_MACOS_SIGNING" ]; then \
      case "$(uname -m)" in \
        x86_64) arch=x86_64 sum=dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002 ;; \
        aarch64) arch=aarch64 sum=4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f ;; \
        *) echo "no rcodesign release for $(uname -m)" >&2; exit 1 ;; \
      esac && \
      curl -fsSL --connect-timeout 30 --speed-limit 4096 --speed-time 60 --retry 5 --retry-delay 10 --retry-all-errors \
        -o /tmp/rcodesign.tar.gz \
        "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/0.29.0/apple-codesign-0.29.0-$arch-unknown-linux-musl.tar.gz" && \
      echo "$sum  /tmp/rcodesign.tar.gz" | sha256sum -c - && \
      tar -xzf /tmp/rcodesign.tar.gz -C /usr/local/bin --strip-components=1 \
        "apple-codesign-0.29.0-$arch-unknown-linux-musl/rcodesign" && \
      rm /tmp/rcodesign.tar.gz; \
    fi
# The tree the runner is built from: the build context itself, or, from the upgrade skill, the newest release
# tag's tree it unpacks at .runner-release/ (ORBIT_RUNNER_SOURCE), whose commit ORBIT_RUNNER_SOURCE_SHA names.
ARG ORBIT_RUNNER_SOURCE=.
COPY ${ORBIT_RUNNER_SOURCE}/src/runner-go ./src/runner-go
COPY ${ORBIT_RUNNER_SOURCE}/package.json ./package.json
COPY ${ORBIT_RUNNER_SOURCE}/scripts ./scripts
COPY ${ORBIT_RUNNER_SOURCE}/contracts/runner-write-protocol.json ./contracts/runner-write-protocol.json
# The commit this build stamps into the binaries, when ORBIT_SOURCE_SHA was not passed:
# .git/HEAD plus the refs, which is all the .dockerignore lets through. Bracketed so a
# source tree without Git metadata still builds (it must then pass ORBIT_SOURCE_SHA).
COPY .gi[t] ./.git/
# Bake this deployment's public origin into the runner binary's defaultServer (see
# build-binaries.sh) so a self-hosted runner's `orbit register` needs no --server.
ARG PUBLIC_ORIGIN
ARG ORBIT_SOURCE_SHA
ARG ORBIT_RUNNER_SOURCE_SHA
ENV PUBLIC_ORIGIN=$PUBLIC_ORIGIN
RUN --mount=type=cache,target=/root/.cache/go-build \
    --mount=type=secret,id=orbit_macos_signing_p12 \
    --mount=type=secret,id=orbit_macos_signing_password \
    if [ -n "$ORBIT_MACOS_SIGNING" ]; then \
      export ORBIT_MACOS_SIGNING_P12=/run/secrets/orbit_macos_signing_p12 \
        ORBIT_MACOS_SIGNING_PASSWORD_FILE=/run/secrets/orbit_macos_signing_password; \
    fi; \
    ORBIT_SOURCE_SHA="${ORBIT_RUNNER_SOURCE_SHA:-$ORBIT_SOURCE_SHA}" bash scripts/build-binaries.sh dist-bin

# The image PREVIOUS_RELEASE_IMAGE names, whose /dl the runtime stage reads (empty: scratch).
FROM ${PREVIOUS_RELEASE_IMAGE} AS previous-release

# ──────────────────────────────── runtime ────────────────────────────────
FROM nginx:alpine AS runtime
ARG PUBLIC_ORIGIN
ARG GA_MEASUREMENT_ID
COPY src/web/nginx.conf /etc/nginx/conf.d/default.conf
# With a measurement ID the bundle loads gtag.js, so the pages' Content-Security-Policy lets Google's tag
# script and its collection hosts in. Without one the policy stays 'self'-only, as nginx.conf writes it.
RUN if [ -n "$GA_MEASUREMENT_ID" ]; then \
      sed -i \
        -e "s|script-src 'self';|script-src 'self' https://www.googletagmanager.com;|g" \
        -e "s|connect-src 'self' blob:;|connect-src 'self' blob: https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com;|g" \
        /etc/nginx/conf.d/default.conf; \
    fi
COPY --from=build /app/src/web/dist /usr/share/nginx/html
# The public homepage is off unless the container's ORBIT_HOMEPAGE is true: homepage.sh, which the image's entrypoint
# runs before nginx, puts the prerendered page and its robots.txt back in the web root then.
COPY src/web/homepage.sh /docker-entrypoint.d/40-homepage.sh
RUN mkdir -p /usr/share/orbit && mv /usr/share/nginx/html/home.html /usr/share/nginx/html/home-cny.html /usr/share/nginx/html/robots.txt /usr/share/orbit/
# The App Link and Associated Domains files (nginx.conf `/.well-known/`), copied as they are.
COPY src/web/well-known /usr/share/nginx/html/.well-known
COPY --from=binbuild /app/dist-bin /usr/share/nginx/html/dl
# The release the replaced image published, kept at /dl/previous/ beside this one's: the release the
# control plane holds runners at during a staged rollout and rolls them back to
# (src/apiserver/src/runner-api/runner-release.ts).
RUN --mount=type=bind,from=previous-release,target=/previous-release \
    --mount=type=bind,source=scripts/retain-runner-release.sh,target=/tmp/retain-runner-release.sh \
    sh /tmp/retain-runner-release.sh /previous-release/usr/share/nginx/html/dl /usr/share/nginx/html/dl
# install.sh and install.ps1 are static assets (Vite copies them verbatim, no substitution), so
# rewrite their baked-in default BASE_URL to this deployment's origin — then `curl .../install.sh | bash`
# and `irm .../install.ps1 | iex` pull the runner from here with no ORBIT_BASE_URL override.
# runner-setup.md, feishu-setup.md and dingtalk-setup.md, the runbooks setup prompts send agents to, name the same origin and
# are rewritten with it.
RUN if [ -n "$PUBLIC_ORIGIN" ]; then \
      sed -i "s|https://orbitd.io|$PUBLIC_ORIGIN|g" /usr/share/nginx/html/install.sh /usr/share/nginx/html/install.ps1 /usr/share/nginx/html/runner-setup.md /usr/share/nginx/html/feishu-setup.md /usr/share/nginx/html/dingtalk-setup.md; \
    fi
EXPOSE 80
