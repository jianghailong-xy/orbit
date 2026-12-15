# The registry prune's image (deploy/registry/prune.yaml): alpine/k8s 1.37.3 (kubectl, jq, curl, bash) with the
# OpenSSH client the profile-pin read needs. Installing the client at run time made every run depend on reaching
# Alpine's package mirror. Built on the registry's host and pushed beside the images it prunes:
#   docker build -t 10.66.0.3:30500/orbit-registry-prune:1.37.3-openssh deploy/registry/prune-image
#   docker push 10.66.0.3:30500/orbit-registry-prune:1.37.3-openssh
# then pin the pushed digest in prune.yaml.
FROM docker.io/alpine/k8s@sha256:13dc944ef9f90986517337e9145e0f25457a825ff2b5c285e06252542326e5aa
RUN apk add --no-cache openssh-client-default && ssh -V
