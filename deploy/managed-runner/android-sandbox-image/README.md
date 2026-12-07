# API 36 Android sandbox images

Run the publisher on a Linux amd64 Docker host with KVM compatible with the target pool. It needs BuildKit, curl, unzip, OpenSSL, Python 3 and space for the SDK, image layers and two AVDs. The checkout revision and SDK lock select the build inputs.

```sh
export ORBIT_REGISTRY=10.66.0.3:30500
export ORBIT_REGISTRY_INSECURE=true   # for the documented private HTTP registry
export ORBIT_ANDROID_KEY_DIR=/var/lib/orbit/android-image-keys
deploy/two-stage/publish-android-sandbox-images.sh "$(git rev-parse HEAD)"
```

The publisher prints a profile map with registry-verified image digests and matching Secret names. It saves a separate keypair for each source revision and profile under the publisher-owned 0700 key directory. Before enabling a pin, put its private key in an immutable Secret in the sandbox namespace. Supply the commit, profile and Secret name from that publication.

```sh
kubectl -n "$namespace" create secret generic "$secret" \
  --from-file="adbkey=$ORBIT_ANDROID_KEY_DIR/$commit/$profile/adbkey" \
  --dry-run=client -o json |
  python3 -c 'import json,sys; s=json.load(sys.stdin); s["immutable"]=True; json.dump(s,sys.stdout)' |
  kubectl create -f -
```

The first cold boot provisions the official Play Store user build and Gboard. Before the second boot the baker flattens each writable disk into an immutable qcow2 backing file. It saves `clean` into small writable tops, verifies each disk has the named checkpoint, and keeps snapshot RAM and textures in the image. A Pod copies the tops and writable metadata into `/scratch`. Paths in the checkpoint are the same at bake and restore time.

The image records its public-key fingerprint, SDK checksums, hardware configuration, supervisor checksum and installed package versions under `/opt/orbit`. Each new key and running VM capture has its own identity and timestamps. Deploy and roll back by registry digest and matching Secret. Retain old pairs while any queued or running device references them.

The run Pod, canary, control protocol and expected termination reasons are specified in [the Android sandbox design](../../../docs/android-sandbox-design.md).
