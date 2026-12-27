#!/bin/bash
# Runs as root in the base image, from Packer: the toolchain, the agent, and the user `orbit` in place of the base's `admin`.
# Packer is logged in as admin, so guest-finish.sh removes that account at the next boot, once orbit is on the screen.
set -euo pipefail
cd "$(dirname "$0")"
log() { echo "== $*"; }

log toolchain
while read -r kind file sha url; do
  [[ $kind == guest ]] || continue
  curl -fsSL --retry 5 -o "$file" "$url"
  echo "$sha  $file" | shasum -a 256 -c -
done < image.lock
tar -C /usr/local -xzf go.tar.gz
mkdir -p /usr/local/bin /usr/local/node
tar -C /usr/local/node --strip-components 1 -xzf node.tar.gz
installer -pkg python.pkg -target /
ln -sf ../go/bin/{go,gofmt} ../node/bin/{node,npm,npx} /usr/local/bin/
# python.org's Python has no CA certificates until its own installer script fetches some; macOS has them.
ln -sfn /etc/ssl/cert.pem "$(/usr/local/bin/python3 -c 'import ssl; print(ssl.get_default_verify_paths().openssl_cafile)')"
echo /usr/local/node/bin > /etc/paths.d/orbit-node # npm's global commands; the base names Homebrew's

log Xcode
mkdir xcode
mount_virtiofs orbit-xcode xcode # bake.sh's archive of the Mac's own
aa extract -i xcode/Xcode.aar -d /Applications -afsc lzfse
umount xcode
chown -R root:wheel /Applications/Xcode.app
cdhash=$(awk '$1 == "xcode" {print $3}' image.lock)
codesign --verify --strict -R="cdhash H\"$cdhash\" and anchor apple generic" /Applications/Xcode.app
xcode-select -s /Applications/Xcode.app
xcodebuild -license accept
xcodebuild -runFirstLaunch

log "Homebrew without the base's CI agents and second toolchains"
brew() { sudo -u admin -H env HOMEBREW_NO_AUTO_UPDATE=1 /opt/homebrew/bin/brew "$@"; }
remove=$(comm -12 <(tr ' ' '\n' <<< "$BREW_REMOVE" | sort) <(brew list --formula -1 | sort))
# shellcheck disable=SC2086
[[ -z $remove ]] || brew uninstall --formula --ignore-dependencies $remove
brew autoremove
brew cleanup --prune=all -s
mkdir -p /opt/homebrew/etc/homebrew
printf 'HOMEBREW_NO_AUTO_UPDATE=1\nHOMEBREW_NO_ANALYTICS=1\nHOMEBREW_NO_ENV_HINTS=1\n' > /opt/homebrew/etc/homebrew/brew.env

log "the user orbit"
password=$(openssl rand -hex 16)
sysadminctl -addUser orbit -fullName Orbit -home /Users/orbit -shell /bin/zsh -password "$password"
createhomedir -c -u orbit
mkdir -p /Users/orbit/work /Users/orbit/Library/Preferences
touch /Users/orbit/work/.metadata_never_index
cp /Users/admin/Library/Preferences/com.apple.SetupAssistant.plist /Users/orbit/Library/Preferences/ # it has seen every pane
chown -R orbit:staff /Users/orbit /opt/homebrew /usr/local/node
/usr/local/bin/python3 - "$password" <<'PY'
import os, sys
key, word = bytes.fromhex("7d895223d2bcddeaa3b91f"), sys.argv[1].encode() + b"\0"
word += bytes(-len(word) % 12)
fd = os.open("/etc/kcpassword", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.fchmod(fd, 0o600) # the base's is there already, and anyone may read it
os.write(fd, bytes(c ^ key[i % len(key)] for i, c in enumerate(word)))
PY
defaults write /Library/Preferences/com.apple.loginwindow autoLoginUser orbit

log "the agent"
install -o root -g wheel -m 755 orbit-mac-agent /usr/local/bin/orbit-mac-agent
install -o root -g wheel -m 644 org.orbit.mac-agent.plist /Library/LaunchAgents/
echo 'orbit ALL=(root) NOPASSWD: /usr/local/bin/orbit-mac-agent __set-clock *' > sudoers
visudo -cf sudoers
install -o root -g wheel -m 440 sudoers /etc/sudoers.d/orbit-mac-agent
plutil -replace WorkingDirectory -string /Users/orbit /Library/LaunchAgents/org.cirruslabs.tart-guest-agent.plist
# It starts the processes of every status that the Mac asks for. Without this they run below a build of orbit-mac-agent's, which is
# Interactive, and a heavy one starves them (docs/macos-sandbox-research.md).
plutil -replace ProcessType -string Interactive /Library/LaunchAgents/org.cirruslabs.tart-guest-agent.plist

log "no Local Network prompt"
# macOS asks before a program reaches the network it is on, and the agent's network check tries both of these at every create:
# the gateway's, and link-local 169.254.0.0/16, where cloud metadata is. With them allowed macOS does not ask (TN3179). What
# keeps the guest from them is orbit-mac-netfilter, on the Mac.
defaults write /var/root/Library/Preferences/com.apple.network.local-network AllowedEthernetLocalNetworkAddresses \
  -array 192.168.64.0/24 169.254.0.0/16

log "software update and Spotlight off"
# macOS 26 ignores `softwareupdate --schedule off` and drops AutomaticCheckEnabled, so the service that checks goes too.
launchctl disable system/com.apple.softwareupdated
for key in AutomaticDownload AutomaticallyInstallMacOSUpdates ConfigDataInstall CriticalUpdateInstall; do
  defaults write /Library/Preferences/com.apple.SoftwareUpdate "$key" -bool false
done
defaults write /Library/Preferences/com.apple.commerce AutoUpdate -bool false
# Once in the builds so far, mdutil found the Data volume in an "unknown indexing state" (-405) here and changed nothing.
for i in $(seq 30); do
  mdutil -a -i off && break
  [[ $i -lt 30 ]]
  sleep 2
done

log "the next boot's half, and every boot's"
daemon() { # NAME SCRIPT LOG
  cat > "/Library/LaunchDaemons/$1.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
	<key>Label</key><string>$1</string>
	<key>ProgramArguments</key><array><string>/bin/bash</string><string>$2</string></array>
	<key>RunAtLoad</key><true/>
	<key>StandardOutPath</key><string>$3</string>
	<key>StandardErrorPath</key><string>$3</string>
</dict></plist>
PLIST
}
mkdir -p /var/db/orbit-image /usr/local/libexec
install -o root -g wheel -m 755 guest-finish.sh /var/db/orbit-image/finish.sh
install -o root -g wheel -m 755 guest-session.sh /usr/local/libexec/orbit-session
daemon org.orbit.image-finish /var/db/orbit-image/finish.sh /var/db/orbit-image/finish.log
daemon org.orbit.session /usr/local/libexec/orbit-session /var/log/orbit-session.log
cd / && rm -rf /private/tmp/orbit-image
sync
