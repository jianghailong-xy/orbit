#!/bin/bash
# macrun.sh <new|old> <light|dark> <route-args...> -- <steps>
pass=$1; look=$2; shift 2
args=(); while [ "$1" != "--" ]; do args+=("$1"); shift; done; shift; steps="$1"
app=~/t10-apple/dd-$pass-mac/Build/Products/Debug/AutoOffMacProbe.app/Contents/MacOS/AutoOffMacProbe
mkdir -p ~/t10-apple/out/mac-$pass
dark=(); [ $look = dark ] && dark=(-probe.dark)
pkill -f AutoOffMacProbe.app/Contents/MacOS 2>/dev/null; sleep 5
"$app" -orbit.instance http://127.0.0.1:27610 -probe.email owner@a11.test -probe.password <test-password> \
  -probe.agent 359dWTespwkFyN32lM767 -probe.log ~/t10-apple/logs/mac-$pass-run-$(date +%s).log -ApplePersistenceIgnoreState YES \
  -shell.sidebarVisible NO -probe.shots ~/t10-apple/out/mac-$pass "${dark[@]}" "${args[@]}" -probe.steps "$steps" >>~/t10-apple/logs/mac-stdout.log 2>&1 &
pid=$!; rc=124
for i in $(seq 1 ${MAXWAIT:-170}); do if ! kill -0 $pid 2>/dev/null; then wait $pid; rc=$?; break; fi; sleep 1; done
kill $pid 2>/dev/null
echo "CMD: macrun.sh $pass $look ${args[*]} -- $steps -> exit=$rc" | tee -a ~/t10-apple/logs/commands.txt
