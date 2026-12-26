#!/bin/bash
# Proves the finished guest, as orbit through `tart exec`: bash -s < guest-check.sh NAME=VALUE… with image.lock's facts.
# It prints each check, then the toolchain as one line of JSON, and exits 1 if any check failed.
set -uo pipefail
failed=0
is() { # what, wanted, found
  if [[ $2 == "$3" ]]; then echo "ok    $1: $3"; else echo "FAIL  $1: $3, not $2"; failed=1; fi
}
no() { local what=$1; shift; if "$@" >/dev/null 2>&1; then echo "FAIL  $what"; failed=1; else echo "ok    no $what"; fi; }
login() { env -i HOME="$HOME" USER="$USER" /bin/bash -lc "$1" 2>&1; } # as bg_run starts a command

json=
for fact in "$@"; do
  name=${fact%%=*}
  case $name in
    macos) found=$(sw_vers -productVersion) ;;
    clt) found=$(pkgutil --pkg-info com.apple.pkg.CLTools_Executables | sed -n 's/^version: //p') ;;
    xcode) found=$(login 'xcodebuild -version' | awk '{print $NF}' | paste -sd- -) ;;
    homebrew) found=$(login 'brew --version' | sed -n '1s/^Homebrew //p') ;;
    go) found=$(login 'go version' | cut -d' ' -f3) ;;
    node) found=$(login 'node --version') ;;
    python) found=$(login 'python3 --version' | cut -d' ' -f2) ;;
    tart-guest-agent) found=$(/opt/homebrew/bin/tart-guest-agent --version | sed -n '1s/.* //p') ;;
    *) found="an unknown fact" ;;
  esac
  is "$name" "${fact#*=}" "$found"
  json+=",\"$name\":\"$found\""
done
is "Swift and Git run" 0 "$(login '(swift --version && git --version && npm --version) >/dev/null 2>&1; echo $?')"
is "Xcode's licence and first launch" 0 "$(login 'xcodebuild -checkFirstLaunchStatus && xcrun --find xctest >/dev/null; echo $?')"
is "swift test runs an XCTest" "Executed 1 test, with 0 failures" "$(login '
  set -e; d=$(mktemp -d); trap "rm -rf $d" EXIT; cd "$d"; mkdir -p Tests/ProbeTests
  echo "// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: \"Probe\", targets: [.testTarget(name: \"ProbeTests\")])" > Package.swift
  echo "import XCTest
final class ProbeTests: XCTestCase { func testOne() { XCTAssertEqual(1 + 1, 2) } }" > Tests/ProbeTests/ProbeTests.swift
  swift test' | grep -oE 'Executed 1 test, with 0 failures|error: .*' | head -1)"
is "Python's HTTPS" 200 "$(login "python3 -c 'import urllib.request as u; print(u.urlopen(\"https://www.apple.com/\").status)'")"

is "user" orbit "$(id -un)"
is "console" orbit "$(stat -f %Su /dev/console)"
is "automatic login" orbit "$(defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser)"
is "accounts" orbit "$(dscl . -list /Users UniqueID | awk '$2 > 500 {print $1}' | xargs)"
is "homes" "Shared orbit" "$(find /Users -mindepth 1 -maxdepth 1 ! -name '.*' -exec basename {} \; | sort | xargs)"
is "administrators" "root _mbsetupuser" "$(dscl . -read /Groups/admin GroupMembership | cut -d' ' -f2-)"
no "way to read the login password" cat /etc/kcpassword
no "sudo" sudo -n true
no "sudo for other verbs of the agent" sudo -n -l /usr/local/bin/orbit-mac-agent serve
is "sudo for __set-clock" 0 "$(sudo -n -l /usr/local/bin/orbit-mac-agent __set-clock x >/dev/null 2>&1; echo $?)"
no "SSH server" nc -z -w 3 127.0.0.1 22
no "Screen Sharing" nc -z -w 3 127.0.0.1 5900
is "work directory" orbit "$(stat -f %Su /Users/orbit/work)"
is "Spotlight, on the volume of /Users/orbit/work" "Indexing disabled." "$(mdutil -s /System/Volumes/Data | sed -n '2s/^[[:space:]]*//p')"
no "software update service" launchctl print system/com.apple.softwareupdated
is "automatic updates" "0 0 0 0" "$(for k in AutomaticDownload AutomaticallyInstallMacOSUpdates ConfigDataInstall CriticalUpdateInstall; do
  defaults read /Library/Preferences/com.apple.SoftwareUpdate $k; done | xargs)"
for _ in $(seq 60); do [[ ! -e /var/run/orbit-session ]] || break; sleep 1; done
is "the settings of this boot" 0 "$(test -e /var/run/orbit-session; echo $?)"
is "display, system and disk sleep" "0 0 0" "$(pmset -g custom | awk '$1 ~ /^(displaysleep|sleep|disksleep)$/ {v[$1] = $2} END {print v["displaysleep"], v["sleep"], v["disksleep"]}')"
is "screen saver" 0 "$(defaults -currentHost read com.apple.screensaver idleTime)"
is "screen lock" "screenLock is off" "$(sysadminctl -screenLock status 2>&1 | sed 's/.*\] //')"

status=$(/usr/local/bin/orbit-mac-agent ctl status)
is "the agent's profile" macos26-dev "$(python3 -c 'import json, sys; print(json.load(sys.stdin)["profile"])' <<< "$status")"
is "the agent's user" orbit "$(ps -axo user=,args= | awk '/orbit-mac-agent serv[e]/ {print $1}')"
# Every create has the agent try addresses like these two, and macOS would ask on the screen whether it may.
/usr/local/bin/orbit-mac-agent ctl check-network <<< '{"blocked":["192.168.64.1:9","169.254.169.254:80"],"timeoutMs":1000}' >/dev/null
sleep 2
no "Local Network prompt" pgrep -f UserNotificationCenter.app
is "a screenshot" 89504e47 "$(/usr/local/bin/orbit-mac-agent ctl screenshot | head -c 4 | xxd -p)"

echo "{${json#,}}"
exit $failed
