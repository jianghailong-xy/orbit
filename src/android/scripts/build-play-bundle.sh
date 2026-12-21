#!/usr/bin/env bash
# The Google Play bundle: the release AAB without the self-updater (-PorbitDistribution=play), signed with the
# release key, which Play accepts as the upload key (Play re-signs installs with its own app signing key). Same environment
# as build-release.sh; credentials stay in the environment and an external keystore.
set -euo pipefail
[[ $# == 1 ]] || { echo "Usage: $0 <new-output-directory>" >&2; exit 2; }
android_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
repo_dir=$(cd "$android_dir/../.." && pwd)
for name in VERSION_NAME VERSION_CODE APPLICATION_ID KEYSTORE_PATH STORE_PASSWORD KEY_ALIAS KEY_PASSWORD CERT_SHA256; do
  variable="ORBIT_ANDROID_$name"
  [[ -n ${!variable:-} ]] || { echo "Missing $variable" >&2; exit 2; }
done
[[ ${ORBIT_ANDROID_SIGNING_PURPOSE:-release} == release && $ORBIT_ANDROID_APPLICATION_ID != *.upgradetest ]] || {
  echo 'Only the release identity goes to Google Play' >&2; exit 2;
}
[[ -z ${ORBIT_ANDROID_UPDATE_API:-} ]] || { echo 'A Play bundle has no updater to rehearse' >&2; exit 2; }
[[ -z $(git -C "$repo_dir" status --porcelain) ]] || {
  echo 'Commit the source before building an identified release artifact' >&2; exit 2;
}
source_sha=$(git -C "$repo_dir" rev-parse HEAD)
: "${JAVA_HOME:?Set JAVA_HOME to Java 21}"
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
mkdir -p "$1"
output=$(cd "$1" && pwd)
[[ -z $(find "$output" -mindepth 1 -maxdepth 1 -print -quit) ]] || { echo 'Output directory must be empty' >&2; exit 2; }
printf '%s\n' "$source_sha" > "$output/source-sha.txt"
# No --info/--debug, command-line passwords, Gradle build scan or credential capture.
bash "$android_dir/gradlew" -p "$android_dir" --no-daemon --max-workers=2 \
  -PorbitSourceSha="$source_sha" -PorbitSourceDirty=false -PorbitDistribution=play :app:bundleRelease \
  2>&1 | tee "$output/build.log"
cp "$android_dir/app/build/outputs/bundle/release/app-release.aab" "$output/app-release.aab"
cp "$android_dir/app/build/generated/source/buildConfig/release/io/orbitd/android/BuildConfig.java" "$output/BuildConfig.java"
"$JAVA_HOME/bin/keytool" -printcert -jarfile "$output/app-release.aab" > "$output/signing.txt"
python3 - "$output" <<'PY'
import hashlib, json, os, pathlib, re, sys, zipfile
p = pathlib.Path(sys.argv[1])
env = os.environ
source = (p / 'source-sha.txt').read_text().strip()
config = (p / 'BuildConfig.java').read_text()
assert f'APPLICATION_ID = "{env["ORBIT_ANDROID_APPLICATION_ID"]}"' in config, 'BuildConfig.APPLICATION_ID differs'
assert f'VERSION_NAME = "{env["ORBIT_ANDROID_VERSION_NAME"]}"' in config, 'BuildConfig.VERSION_NAME differs'
assert f'VERSION_CODE = {env["ORBIT_ANDROID_VERSION_CODE"]};' in config, 'BuildConfig.VERSION_CODE differs'
assert f'SOURCE_SHA = "{source}"' in config and 'SOURCE_DIRTY = false' in config
assert 'SELF_UPDATE = false' in config, 'A Play bundle must not update itself'
assert 'DEBUG = false' in config, 'A Play bundle must not be debuggable'
for name in ('APP_ID', 'API_KEY', 'PROJECT_ID', 'SENDER_ID', 'ANDROID_PACKAGE'):
    assert f'FIREBASE_{name} = "{env.get(f"ORBIT_ANDROID_FIREBASE_{name}", "")}"' in config, f'BuildConfig.FIREBASE_{name} differs'
with zipfile.ZipFile(p / 'app-release.aab') as aab:
    manifest = aab.read('base/manifest/AndroidManifest.xml')  # protobuf: its strings are plain UTF-8
    assert env['ORBIT_ANDROID_APPLICATION_ID'].encode() in manifest, 'Bundle manifest lacks the application ID'
    assert b'REQUEST_INSTALL_PACKAGES' not in manifest, 'Play forbids self-installing apps: REQUEST_INSTALL_PACKAGES must be absent'
    assert b'UpdateInstallReceiver' not in manifest, 'The install receiver must be absent from a Play bundle'
    assert any(source.encode() in aab.read(n) for n in aab.namelist() if re.fullmatch(r'base/dex/classes\d*\.dex', n)), \
        'Source SHA absent from packaged DEX'
certs = re.findall(r'^\s*SHA256: ([0-9A-F:]+)$', (p / 'signing.txt').read_text(), re.M)
expected_cert = env['ORBIT_ANDROID_CERT_SHA256'].replace(':', '').lower()
assert re.fullmatch('[0-9a-f]{64}', expected_cert), 'Expected certificate must be a SHA-256 fingerprint'
assert [c.replace(':', '').lower() for c in certs] == [expected_cert], 'Bundle signer does not match the configured fingerprint'
identity = dict(applicationId=env['ORBIT_ANDROID_APPLICATION_ID'], versionName=env['ORBIT_ANDROID_VERSION_NAME'],
                versionCode=int(env['ORBIT_ANDROID_VERSION_CODE']), distribution='play', sourceSha=source, sourceDirty=False,
                aabSha256=hashlib.sha256((p / 'app-release.aab').read_bytes()).hexdigest(), certificateSha256=expected_cert)
(p / 'identity.json').write_text(json.dumps(identity, indent=2) + '\n')
print(json.dumps(identity, indent=2))
PY
