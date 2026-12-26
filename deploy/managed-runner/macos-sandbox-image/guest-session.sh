#!/bin/bash
# /usr/local/libexec/orbit-session: as root at every boot, once orbit is logged in, it keeps the screen from sleeping and locking.
# macOS files these settings under the machine's UUID, and a bake gives its VM a new one, so an image cannot carry them.
set -euo pipefail
until [[ $(stat -f %Su /dev/console) == orbit ]] && pgrep -qu orbit -x Dock; do sleep 0.5; done
uid=$(id -u orbit)
as_orbit() { launchctl asuser "$uid" sudo -u orbit -H "$@"; }
password=$(/usr/local/bin/python3 -I -c '
key, word = bytes.fromhex("7d895223d2bcddeaa3b91f"), open("/etc/kcpassword", "rb").read()
print(bytes(c ^ key[i % len(key)] for i, c in enumerate(word)).split(b"\0")[0].decode())')
as_orbit defaults -currentHost write com.apple.screensaver idleTime -int 0
pmset -a displaysleep 0 sleep 0 disksleep 0
# Early in a login, turning the lock off changes nothing and still exits 0, so its own status has the word.
for try in $(seq 120); do
  as_orbit sysadminctl -screenLock off -password "$password" 2>/dev/null || true
  if [[ $(as_orbit sysadminctl -screenLock status 2>&1) == *"screenLock is off"* ]]; then
    echo "$(date -u '+%FT%TZ') the screen stays on and unlocked, after $try tries, $(sysctl -n kern.boottime)"
    touch /var/run/orbit-session
    exit 0
  fi
  sleep 0.5
done
echo "$(date -u '+%FT%TZ') the screen lock did not go off"
exit 1
