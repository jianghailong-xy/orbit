#!/usr/bin/env bash
# Runs in the offline KVM builder. Only /opt/orbit/base becomes image content.
set -euo pipefail
umask 077
profile=${1:?profile required}
case "$profile" in
  api36-phone) width=1080; height=2400; density=420 ;;
  api36-tablet) width=2560; height=1600; density=320 ;;
  *) echo "Unsupported Android profile" >&2; exit 2 ;;
esac
base=/opt/orbit/base
avd=$ANDROID_AVD_HOME/orbit.avd
key=/run/orbit/build-key
mkdir -p "$avd" "$HOME/.android" "$TMPDIR" "$XDG_RUNTIME_DIR" "$base"/{disks,static,seed/avd}
ln -s "$key/adbkey" "$HOME/.android/adbkey"
cp "$key/adbkey.pub" "$HOME/.android/adbkey.pub"
openssl rand -hex 32 > "$HOME/.emulator_console_auth_token"
export ADB_SERVER_SOCKET=localfilesystem:$XDG_RUNTIME_DIR/adb.sock
cat > "$ANDROID_AVD_HOME/orbit.ini" <<INI
avd.ini.encoding=UTF-8
path=$avd
target=android-36
INI
cat > "$avd/config.ini" <<INI
AvdId=orbit
avd.ini.displayname=Orbit
abi.type=x86_64
tag.id=google_apis_playstore
tag.display=Google Play
PlayStore.enabled=true
image.sysdir.1=system-images/android-36/google_apis_playstore/x86_64/
hw.cpu.arch=x86_64
hw.cpu.ncore=4
hw.ramSize=3072
hw.lcd.width=$width
hw.lcd.height=$height
hw.lcd.density=$density
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
hw.keyboard=yes
hw.sdCard=no
hw.camera.back=none
hw.camera.front=none
disk.dataPartition.size=6G
fastboot.forceColdBoot=no
showDeviceFrame=no
skin.name=${width}x${height}
skin.path=_no_skin
INI

serial=127.0.0.1:5555
guest() { adb -s "$serial" shell "$@"; }
pid=
stop_emu() {
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
    pid=
  fi
}
trap 'stop_emu; adb kill-server >/dev/null 2>&1 || true' EXIT
boot() {
  /.orbit/launch -no-snapshot-load > /scratch/emulator.log 2>&1 &
  pid=$!
  adb start-server
  for ((i=0; i<240; i++)); do
    kill -0 "$pid" || { echo "Emulator exited during bake" >&2; return 1; }
    if [[ $(adb -s "$serial" get-state 2>/dev/null || true) != device ]]; then
      timeout 3 adb connect "$serial" >/dev/null 2>&1 || true
    elif [[ $(timeout 3 adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null || true) == 1 ]] &&
         [[ $(guest pm path android) == package:* ]]; then
      return 0
    fi
    sleep 1
  done
  echo "Timed out waiting for authenticated Android boot" >&2
  return 1
}

boot
[[ $(guest getprop ro.adb.secure) == 1 && $(guest getprop ro.build.type) == user ]]
[[ $(guest pm path com.android.vending) == package:* ]]
guest settings put global device_provisioned 1
guest settings put secure user_setup_complete 1
guest settings put secure stylus_handwriting_enabled 0
guest settings put secure show_ime_with_hard_keyboard 1
for setting in window_animation_scale transition_animation_scale animator_duration_scale; do
  guest settings put global "$setting" 0
done
guest am force-stop com.google.android.setupwizard
guest input keyevent KEYCODE_WAKEUP
guest wm dismiss-keyguard
ime=com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME
guest ime enable "$ime"
guest ime set "$ime"
guest am start -a android.intent.action.MAIN -c android.intent.category.HOME
adb -s "$serial" push /.orbit/guest-probe /data/local/tmp/orbit-guest-probe >/dev/null
guest chmod 0755 /data/local/tmp/orbit-guest-probe
guest sync
stop_emu

# Checkpoint small writable tops *with their internal snapshot tables and VM
# state*. Creating a new empty overlay above an already saved qcow2 loses its
# named snapshots. Preparing backing files BEFORE the final save avoids that.
shopt -s nullglob
qimg=$ANDROID_SDK_ROOT/emulator/qemu-img
disks=("$avd"/*.qcow2)
(("${#disks[@]}" > 0))
for disk in "${disks[@]}"; do
  frozen="$base/disks/${disk##*/}"
  "$qimg" convert -f qcow2 -O qcow2 "$disk" "$frozen"
  rm -- "$disk"
  "$qimg" create -q -f qcow2 -F qcow2 -b "$frozen" "$disk"
done
boot
[[ $(guest settings get secure user_setup_complete) == 1 ]]
[[ $(guest settings get secure default_input_method) == "$ime" ]]
[[ $(guest settings get secure stylus_handwriting_enabled) == 0 ]]
guest svc wifi enable
# The guest must have its virtual network before taking the snapshot. The
# isolated baker needs only the emulator's own console for this check.
for ((i=0; i<90; i++)); do
  if guest "echo quit | toybox nc -w 2 10.0.2.2 5554 2>/dev/null" | grep -i 'authentication required' >/dev/null; then break; fi
  sleep 1
done
((i<90)) || { echo "Guest network was unavailable during snapshot bake" >&2; exit 1; }
guest input keyevent KEYCODE_HOME
guest wm dismiss-keyguard
guest sync

# The console saves VM memory and the current state of every writable drive.
# Discard any build-time host ADB connection before taking the checkpoint.
adb disconnect "$serial" >/dev/null
adb kill-server
python3 - <<'PY'
import os, pathlib, socket
with socket.create_connection(("127.0.0.1", 5554), timeout=120) as conn:
    f = conn.makefile("rb")
    def reply():
        while True:
            line = f.readline(4096)
            if line.strip() == b"OK":
                return
            if not line or line.startswith(b"KO:"):
                raise RuntimeError("Emulator rejected the snapshot bake command")
    reply()
    token = (pathlib.Path(os.environ["HOME"]) / ".emulator_console_auth_token").read_bytes().strip()
    conn.sendall(b"auth " + token + b"\n")
    reply()
    conn.sendall(b"avd snapshot save clean\n")
    reply()
PY
test -s "$avd/snapshots/clean/snapshot.pb"
stop_emu

# Bulk immutable raw inputs and snapshot RAM are mapped from the image. The
# seed contains symlinks, writable metadata and the preformatted thin tops.
for file in "$avd"/*.img "$avd"/snapshots/clean/{ram.bin,ram.img,textures.bin}; do
  [[ -f "$file" ]] || continue
  rel=${file#"$avd/"}
  mkdir -p "$base/static/$(dirname "$rel")"
  mv "$file" "$base/static/$rel"
  ln -s "$base/static/$rel" "$file"
done
# Only copy the AVD, never its neighbouring host home, keys or discovery files.
cp -a --sparse=always "$avd" "$ANDROID_AVD_HOME/orbit.ini" "$base/seed/avd/"
for disk in "$base"/seed/avd/orbit.avd/*.qcow2; do
  "$qimg" info --output=json "$disk" | python3 -c '
import json, sys
d = json.load(sys.stdin)
assert d["backing-filename"].startswith("/opt/orbit/base/disks/")
assert any(s["name"] == "clean" for s in d.get("snapshots", [])), "Missing clean disk checkpoint"'
done
cp "$key/adbkey.pub" "$base/adbkey.pub"
openssl pkey -in "$key/adbkey" -pubout -outform DER | sha256sum | cut -d' ' -f1 > "$base/key.sha256"
sha256sum /.orbit/guest-probe | cut -d' ' -f1 > "$base/probe.sha256"
printf '%s\n' "$profile" > "$base/profile"
chmod -R a+rX "$base"
du -sh "$base/seed" "$base/disks" "$base/static"
