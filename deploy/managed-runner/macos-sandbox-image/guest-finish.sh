#!/bin/bash
# Runs once as root, at the first boot that logs orbit in: what needs orbit's session, and the end of `admin`.
# bake.sh waits for /var/db/orbit-image/finished or failed, and reads finish.log beside them.
set -euxo pipefail
dir=/var/db/orbit-image
trap 'touch $dir/failed' ERR
until [[ $(stat -f %Su /dev/console) == orbit ]] && pgrep -qu orbit -x Dock; do sleep 1; done
uid=$(id -u orbit)
as_orbit() { launchctl asuser "$uid" sudo -u orbit -H "$@"; }

# Nothing may dim, sleep or lock the screen: a clean state is restored days later, with the clock moved on.
{ set +x; } 2>/dev/null
# Early in the first login this changes nothing and still exits 0, so its own status has the word.
for _ in $(seq 60); do
  as_orbit sysadminctl -screenLock off -password "$(cat $dir/password)"
  sleep 1
  [[ $(as_orbit sysadminctl -screenLock status 2>&1) != *"screenLock is off"* ]] || break
done
set -x
as_orbit defaults -currentHost write com.apple.screensaver idleTime -int 0
defaults write /Library/Preferences/com.apple.screensaver loginWindowIdleTime -int 0
pmset -a displaysleep 0 sleep 0 disksleep 0

# Remote Login and Screen Sharing, which the base has on.
for service in com.openssh.sshd com.apple.screensharing; do
  launchctl disable "system/$service"
  launchctl bootout "system/$service" || true # it may not be loaded
done
rm -f /etc/ssh/ssh_host_*

rm -f /etc/sudoers.d/admin-nopasswd
# dscl and sysadminctl refuse to delete the last administrator and secure token user, so its record goes as a file. Nothing here
# needs either: the disk is not encrypted, and no one administers a sandbox.
rm -f /var/db/dslocal/nodes/Default/users/admin.plist
killall opendirectoryd
until id orbit >/dev/null 2>&1; do sleep 1; done
for group in $(dscl . -list /Groups GroupMembership | awk '{for (i = 2; i <= NF; i++) if ($i == "admin") print $1}'); do
  dscl . -delete "/Groups/$group" GroupMembership admin
done
rm -rf /Users/admin /Users/runner

rm -f /Library/LaunchDaemons/org.orbit.image-finish.plist $dir/password $dir/finish.sh
sync
touch $dir/finished
chmod 644 $dir/finish.log
