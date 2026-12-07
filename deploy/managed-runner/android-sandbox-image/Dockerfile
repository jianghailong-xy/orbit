# Build with publish-android-sandbox-images.sh. Only registered build contexts
# supply the verified SDK and the public, unpacked snapshot.
ARG SDK_IMAGE=scratch
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOARCH=amd64 GOOS=linux
WORKDIR /src
COPY src/emu-init/ ./
RUN go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o /out/orbit-emu-init . \
 && go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o /out/guest-probe ./cmd/guest-probe

FROM ${SDK_IMAGE} AS baker
COPY --from=build /out/guest-probe /.orbit/guest-probe
COPY deploy/managed-runner/android-sandbox-image/bake.sh /.orbit/bake
ENTRYPOINT ["/.orbit/bake"]

FROM ${SDK_IMAGE} AS device
COPY --from=build /out/orbit-emu-init /.orbit/orbit-emu-init
COPY --from=snapshot / /opt/orbit/base/
COPY deploy/managed-runner/android-sandbox-image/sdk.lock /opt/orbit/sdk.lock
RUN sha256sum /.orbit/orbit-emu-init /opt/orbit/base/seed/avd/orbit.avd/config.ini > /opt/orbit/build.sha256 \
 && dpkg-query -W > /opt/orbit/packages.tsv
USER 10001:10001
WORKDIR /scratch
RUN test -x /.orbit/launch && test -r /opt/orbit/base/seed/avd/orbit.avd/config.ini \
 && test -r "$ANDROID_SDK_ROOT/system-images/android-36/google_apis_playstore/x86_64/system.img"
ENTRYPOINT ["/.orbit/orbit-emu-init"]
CMD ["serve"]
