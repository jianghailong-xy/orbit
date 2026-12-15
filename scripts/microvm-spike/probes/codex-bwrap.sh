#!/bin/bash
# Gate 8: does Codex's Linux sandbox (bubblewrap) run as the runner's uid 10001? Run inside a runner: the guest as root
# through `spike.sh guest NAME < this` (it drops to 10001 with the runner image's environment), or the runc baseline
# through `spike.sh runc < this` (already 10001).
BODY=$(cat <<'EOS'
cd /home/orbit || exit 1
echo "id: $(id)"
echo "codex: $(codex --version 2>&1 | head -1)   bwrap: $(bwrap --version 2>&1 | head -1)"
echo "user.max_user_namespaces=$(cat /proc/sys/user/max_user_namespaces)"
echo "outside: user=$(readlink /proc/self/ns/user) mnt=$(readlink /proc/self/ns/mnt) net=$(readlink /proc/self/ns/net)"

echo "== plain bwrap, every namespace unshared"
bwrap --unshare-all --die-with-parent --ro-bind / / --dev /dev --proc /proc -- /bin/true 2>&1
echo "bwrap exit $?"

mkdir -p /home/orbit/spike-sbx && cd /home/orbit/spike-sbx && rm -f inside.txt ro.txt
CHECK='echo "inside: uid=$(id -u) user=$(readlink /proc/self/ns/user) mnt=$(readlink /proc/self/ns/mnt) net=$(readlink /proc/self/ns/net)"
echo "uid_map: $(tr -s " " < /proc/self/uid_map)"
(echo ok > inside.txt) 2>/dev/null && echo "cwd write: allowed" || echo "cwd write: refused"
(echo x > /home/orbit/spike-outside.txt) 2>/dev/null && echo "write outside the workspace: ALLOWED" || echo "write outside the workspace: refused"
(exec 3<>/dev/tcp/1.1.1.1/443) 2>/dev/null && echo "network: ALLOWED" || echo "network: refused"'

echo "== codex sandbox -P :workspace"
codex sandbox -P :workspace -C /home/orbit/spike-sbx -- bash -c "$CHECK" 2>&1
echo "codex sandbox :workspace exit $?"

echo "== codex sandbox -P :read-only"
codex sandbox -P :read-only -C /home/orbit/spike-sbx -- bash -c '(echo x > ro.txt) 2>/dev/null && echo "cwd write: ALLOWED" || echo "cwd write: refused"' 2>&1
echo "codex sandbox :read-only exit $?"
rm -f /home/orbit/spike-outside.txt
EOS
)
if [ "$(id -u)" = 0 ]; then
  # As the guest's init starts the runner: uid/gid 10001, no capabilities, the runner image's own environment.
  exec setpriv --reuid=10001 --regid=10001 --clear-groups --inh-caps=-all \
    env -i $(cat /etc/orbit-spike/runner.env) HOME=/home/orbit bash -c "$BODY"
fi
exec bash -c "$BODY"
