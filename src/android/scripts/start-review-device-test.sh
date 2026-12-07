#!/usr/bin/env bash
# The start review (docs/design/start-card-system.md) on emulator-5554: the conversation's preview and the full-screen review
# (StartReviewDeviceTest), drawn by the production composables from server-shaped reads — not a deployment. In one hold of the
# device lock it runs on a phone display (Pixel 10 Pro, 1280x2856@480: 427 dp wide, the compact layout) and a tablet in landscape
# (2560x1600@320: 1280 dp wide, the wide layout), in each theme of START_REVIEW_THEMES (default "light dark"), and puts the
# display and the night mode back. Screenshots land in EVIDENCE_DIR/start-review/{phone,tablet}-{light,dark}.
set -euo pipefail

if (( $# != 3 )); then
  echo "Usage: $0 APP_APK TEST_APK EVIDENCE_DIR" >&2
  exit 2
fi
apk="$(realpath "$1")"
tests="$(realpath "$2")"
output="$(realpath -m "$3")"
[[ -f "$apk" && -f "$tests" ]] || { echo 'Both APKs are required' >&2; exit 2; }
mkdir -p "$output"
[[ -z "$(ls -A "$output")" ]] || { echo 'Use a new evidence directory' >&2; exit 2; }
export ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
adb_bin="$ANDROID_HOME/platform-tools/adb"
serial=emulator-5554
package='io.orbitd.android.debug'
runner='io.orbitd.android.debug.test/androidx.test.runner.AndroidJUnitRunner'
# The adb server starts before the lock is taken, and every adb call closes the lock's fd: a daemon forked while the
# lock is held would keep it after this script exits.
"$adb_bin" start-server
exec 9>"${ANDROID_DEVICE_LOCK:-/var/lib/orbit/android/ui.lock}"
flock -w "${ANDROID_DEVICE_LOCK_WAIT:-900}" 9
adb() { "$adb_bin" -s "$serial" "$@" 9>&-; }
old_handwriting=''
old_night=''
old_size=''
old_density=''
display_set=''
cleanup() {
  local result=$?
  if [[ -n "$display_set" ]]; then
    adb shell wm size "${old_size:-reset}" >/dev/null || true
    adb shell wm density "${old_density:-reset}" >/dev/null || true
  fi
  if [[ -n "$old_handwriting" ]]; then
    if [[ "$old_handwriting" == null ]]; then
      adb shell settings delete secure stylus_handwriting_enabled >/dev/null || true
    else
      adb shell settings put secure stylus_handwriting_enabled "$old_handwriting" >/dev/null || true
    fi
  fi
  if [[ -n "$old_night" ]]; then
    adb shell cmd uimode night "$old_night" >/dev/null || true
    printf 'night=%s expected=%s\n' "$(adb shell cmd uimode night | awk '{print $NF}' | tr -d '\r')" "$old_night" > "$output/restored-settings.txt" || true
  fi
  printf 'exit_code=%s\nfinished_utc=%s\n' "$result" "$(date -u +%FT%TZ)" >> "$output/result.txt"
  exit "$result"
}
trap cleanup EXIT
printf 'scope=start review, phone and tablet landscape; server-shaped reads in the test; not a deployment\nstarted_utc=%s\n' \
  "$(date -u +%FT%TZ)" > "$output/result.txt"
[[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" == 1 ]] || { echo "$serial is not booted" >&2; exit 1; }
{
  printf 'serial=%s\n' "$serial"
  for property in ro.product.model ro.build.version.release ro.build.version.sdk ro.build.fingerprint; do
    printf '%s=%s\n' "$property" "$(adb shell getprop "$property" | tr -d '\r')"
  done
  adb shell wm size
  adb shell wm density
  adb shell settings get system font_scale
} > "$output/device.txt"
sha256sum "$apk" "$tests" > "$output/apks.sha256"
"$ANDROID_HOME/build-tools/36.0.0/aapt" dump badging "$apk" > "$output/apk-badging.txt"
grep -F "package: name='$package'" "$output/apk-badging.txt" >/dev/null
adb install -r "$apk" > "$output/install-app.txt"
adb install -r "$tests" > "$output/install-tests.txt"
# API 34+ opens "Try out your stylus" over a focused field, which would cover the screenshots.
old_handwriting="$(adb shell settings get secure stylus_handwriting_enabled | tr -d '\r')"
adb shell settings put secure stylus_handwriting_enabled 0
old_night="$(adb shell cmd uimode night | awk '{print $NF}' | tr -d '\r')"
old_size="$(adb shell wm size | sed -n 's/Override size: //p' | tr -d '\r')"
old_density="$(adb shell wm density | sed -n 's/Override density: //p' | tr -d '\r')"
display_set=yes
failed=0
for form in phone tablet; do
  if [[ $form == phone ]]; then adb shell wm size 1280x2856; adb shell wm density 480
  else adb shell wm size 2560x1600; adb shell wm density 320; fi
  sleep 2
  { printf 'form=%s\n' "$form"; adb shell wm size; adb shell wm density; } >> "$output/device.txt"
  for theme in ${START_REVIEW_THEMES:-light dark}; do
    adb shell cmd uimode night "$([[ $theme == dark ]] && echo yes || echo no)"
    adb shell pm clear "$package" > "$output/pm-clear-$form-$theme.txt"
    adb shell input keyevent KEYCODE_WAKEUP
    adb shell wm dismiss-keyguard
    adb shell am force-stop "$package"
    start="$(adb shell date +%s | tr -d '\r').000"
    adb shell am instrument -w -r -e class io.orbitd.android.projects.StartReviewDeviceTest -e start_review_theme "$theme" \
      -e start_review_form "$form" "$runner" > "$output/instrumentation-$form-$theme.txt" 2>&1 || true
    pid="$(sed -n 's/.*start_review_pid=\([0-9]*\).*/\1/p' "$output/instrumentation-$form-$theme.txt" | head -1)"
    if [[ -n "$pid" ]]; then adb logcat -d -v threadtime --pid="$pid" -T "$start" > "$output/logcat-$form-$theme.txt" || true; fi
    # A pass that failed before its first capture has nothing to pull; the next pass still runs.
    adb shell run-as "$package" tar -cf files/start-review.tar -C files start-review > "$output/capture-create-$form-$theme.txt" 2>&1 || true
    adb exec-out run-as "$package" cat files/start-review.tar > "$output/captures-$form-$theme.tar" || true
    tar --no-same-owner -xf "$output/captures-$form-$theme.tar" -C "$output" || true
    if grep -E 'FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed' "$output/instrumentation-$form-$theme.txt" || \
       ! grep -F 'OK (1 test)' "$output/instrumentation-$form-$theme.txt" >/dev/null; then failed=1; fi
  done
done
chmod -R a+rX "$output/start-review"
exit "$failed"
