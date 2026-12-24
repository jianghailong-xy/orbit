#!/bin/bash
# Runs once as root, at the first boot that logs orbit in: what needs orbit's session, and the end of `admin`.
# bake.sh waits for /var/db/orbit-image/finished and reads finish.log beside it.
set -euxo pipefail
dir=/var/db/orbit-image
until [[ $(stat -f %Su /dev/console) == orbit ]] && pgrep -qu orbit -x Dock; do sleep 1; done
uid=$(id -u orbit)
as_orbit() { launchctl asuser "$uid" sudo -u orbit -H "$@"; }

# Nothing may dim, sleep or lock the screen: a clean state is restored days later, with the clock moved on.
{ set +x; } 2>/dev/null
as_orbit sysadminctl -screenLock off -password "$(cat $dir/password)"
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
dscl . -delete /Users/admin
for group in admin _appserveradm _appserverusr _lpadmin staff; do
  dseditgroup -o edit -d admin -t user "$group" 2>/dev/null || true
done
rm -rf /Users/admin /Users/runner

rm -f /Library/LaunchDaemons/org.orbit.image-finish.plist $dir/password $dir/finish.sh
sync
touch $dir/finished
chmod 644 $dir/finish.log
