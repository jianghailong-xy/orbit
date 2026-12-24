#!/bin/bash
# Runs once as root, at the first boot that logs orbit in: the end of `admin` and of the ways in that it had.
# bake.sh waits for /var/db/orbit-image/finished or failed, and reads finish.log beside them.
set -euxo pipefail
dir=/var/db/orbit-image
trap 'touch $dir/failed' ERR
until [[ $(stat -f %Su /dev/console) == orbit ]] && pgrep -qu orbit -x Dock; do sleep 1; done
defaults write /Library/Preferences/com.apple.screensaver loginWindowIdleTime -int 0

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

rm -f /Library/LaunchDaemons/org.orbit.image-finish.plist $dir/finish.sh
sync
touch $dir/finished
chmod 644 $dir/finish.log
