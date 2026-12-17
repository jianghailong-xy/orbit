#!/usr/bin/env bash
set -euo pipefail
apk=src/android/app/build/outputs/apk
adb install "$apk/debug/app-debug.apk"
adb install "$apk/androidTest/debug/app-debug-androidTest.apk"
adb shell am instrument -w -r -e class io.orbitd.android.directory.SandboxQueueShotDeviceTest io.orbitd.android.debug.test/androidx.test.runner.AndroidJUnitRunner | tee /tmp/sandbox-shot-result
grep -F 'OK (1 test)' /tmp/sandbox-shot-result
adb exec-out run-as io.orbitd.android.debug cat files/sandbox-queued.png > sandbox-queued.png
adb exec-out run-as io.orbitd.android.debug cat files/sandbox-queued-device.png > sandbox-queued-device.png
test -s sandbox-queued.png
test -s sandbox-queued-device.png
