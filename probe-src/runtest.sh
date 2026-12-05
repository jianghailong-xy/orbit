#!/bin/bash
# runtest.sh <new|old> <ios|mac> <TestClass/testName> [build]
pass=$1; plat=$2; t=$3; act=${4:-test-without-building}
cd ~/t10-apple/build-$pass || exit 9
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
mkdir -p ../out/$plat-$pass ../logs ../results
if [ $plat = ios ]; then scheme=AutoOffProbe; dest=id=5DC6920A-2A6D-45BA-84E4-EAAD1A637CD6; tgt=AutoOffProbeUITests; else scheme=AutoOffMacProbe; dest=platform=macOS; tgt=AutoOffMacProbeUITests; fi
only=(); [ -n "$t" ] && only=(-only-testing:$tgt/$t)
stamp=$(date +%s)
TEST_RUNNER_SHOTS_DIR=$HOME/t10-apple/out/$plat-$pass TEST_RUNNER_PROBE_LOG=$HOME/t10-apple/logs/$plat-$pass.log TEST_RUNNER_PROBE_EMAIL=owner@a11.test TEST_RUNNER_PROBE_PASSWORD=<test-password> \
 timeout 595 xcodebuild $act -project AutoOffProbe.xcodeproj -scheme $scheme -destination $dest -derivedDataPath ../dd-$pass-$plat "${only[@]}" -resultBundlePath ../results/$plat-$pass-$stamp.xcresult CODE_SIGN_IDENTITY=- > ../logs/xc-$plat-$pass-$stamp.log 2>&1
rc=$?
echo "CMD: xcodebuild $act -scheme $scheme -destination $dest ${only[*]} -> exit=$rc (log logs/xc-$plat-$pass-$stamp.log)" | tee -a ../logs/commands.txt
grep -E "error:|Test Case .*(passed|failed)|\*\* (TEST|BUILD)" ../logs/xc-$plat-$pass-$stamp.log | sort -u | head -30
