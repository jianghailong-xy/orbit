# Build with deploy/two-stage/publish-windows-sandbox-images.sh. The build context is a git archive of one commit; the
# device target also takes the named context "orbit-windows-base", the profile's bake (bake.sh). The rewrap target takes
# PUBLISHED, an earlier device image by digest, and puts this commit's PID 1 over it.
ARG PUBLISHED=scratch
FROM golang:1.27.1-trixie@sha256:3b77fc618ec235a1ab412de7737f120dd507c57e8d87de4cbb7994fb94275ed5 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOARCH=amd64
ARG REVISION=unknown
WORKDIR /src
COPY src/vm-init/ ./
RUN GOOS=linux go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o /out/orbit-win-init ./cmd/orbit-win-init \
 && GOOS=windows go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w -H=windowsgui -X main.version=${REVISION}" \
    -o /out/orbit-win-agent.exe ./cmd/orbit-win-agent

# QEMU, OVMF, passt and swtpm from the dated snapshot, each file checked against image.lock before it is installed.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY deploy/managed-runner/windows-sandbox-image/image.lock /opt/orbit/image.lock
COPY deploy/managed-runner/windows-sandbox-image/install-debs.sh /usr/local/sbin/install-debs
RUN install-debs deb \
 && awk '$1 == "ovmf" { print $3 "  /usr/share/OVMF/" $2 }' /opt/orbit/image.lock | sha256sum --check --strict --quiet \
 && mkdir /scratch && chown 10001:10001 /scratch
# Temporary files go to the Pod's /scratch, its only writable place. /tmp stays an empty directory of the read-only
# root: passt mounts its sandbox's tmpfs on it, the one path the node's orbit-win-passt profile allows, and AppArmor
# checks the path a link resolves to, so /tmp cannot be a link.
ENV HOME=/scratch TMPDIR=/scratch/run

FROM runtime AS baker
RUN install-debs baker-deb
COPY --from=build /out/orbit-win-init /out/orbit-win-agent.exe /.orbit/
USER 10001:10001
WORKDIR /scratch

# An earlier device image with this commit's PID 1: its checkpoint layers are reused as they are, so the node pulls
# only the small layers above them.
FROM ${PUBLISHED} AS rewrap
USER 0:0
COPY --from=build /out/orbit-win-init /.orbit/orbit-win-init
RUN cd /opt/orbit && sha256sum /.orbit/orbit-win-init /usr/bin/qemu-system-x86_64 /usr/bin/qemu-img /usr/bin/passt \
    /usr/bin/swtpm /usr/share/OVMF/OVMF_CODE_4M.fd /usr/share/OVMF/OVMF_CODE_4M.secboot.fd \
    $(find base -type f ! -path '*/tpm/*' | sort) > build.sha256
USER 10001:10001
WORKDIR /scratch
ENTRYPOINT ["/.orbit/orbit-win-init"]
CMD ["serve"]

# PUBLISHED, an image with the 2-core machine alone, and the 4-core one captured over it (bake.sh ... 4), which the named
# context "orbit-windows-size" holds. Its disk is backed by /opt/orbit/base/disk.qcow2.
FROM ${PUBLISHED} AS sized
USER 0:0
COPY --from=orbit-windows-size / /opt/orbit/base/4/
RUN cd /opt/orbit && (cd base/4 && sha256sum clean.state disk.qcow2 vars.fd vm.json) | sed 's#  #  base/4/#' >> build.sha256
USER 10001:10001
WORKDIR /scratch
ENTRYPOINT ["/.orbit/orbit-win-init"]
CMD ["serve"]

# The checkpoint first, then PID 1: a new orbit-win-init rebuilds only the small layers above the 20 GB one.
FROM runtime AS device
COPY --from=orbit-windows-base / /opt/orbit/base/
COPY --from=build /out/orbit-win-init /.orbit/orbit-win-init
RUN cd /opt/orbit && sha256sum /.orbit/orbit-win-init /usr/bin/qemu-system-x86_64 /usr/bin/qemu-img /usr/bin/passt \
    /usr/bin/swtpm /usr/share/OVMF/OVMF_CODE_4M.fd /usr/share/OVMF/OVMF_CODE_4M.secboot.fd base/disk.qcow2 \
    base/clean.state base/vars.fd base/vm.json base/toolchain.json > build.sha256 \
 && dpkg-query -W > packages.tsv
USER 10001:10001
WORKDIR /scratch
ENTRYPOINT ["/.orbit/orbit-win-init"]
CMD ["serve"]
