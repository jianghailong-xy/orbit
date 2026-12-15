#!/bin/bash
# Antigravity's Auto mode, as far as it goes without a signed-in agy: agy 1.5 checks its terminal sandbox (a user
# namespace it re-executes itself in) before it asks for sign-in, and warns "--mode auto is not available: ..." when
# it cannot make one, as in today's runner Pods. No sign-in exists here, so the run stops at the sign-in prompt; the
# prompt's URL is left out of the output. Run as the gate 8 probe is: in the guest as root (it drops to 10001), or in
# the runc baseline as 10001.
BODY=$(cat <<'EOS'
mkdir -p /home/orbit/spike-agy && cd /home/orbit/spike-agy || exit 1
echo "id: $(id -u), agy $(agy --version 2>&1 | head -1)"
out=$(timeout 30 agy --mode auto --print-timeout 20s -p "say hi" </dev/null 2>&1)
echo "$out" | grep -v -E 'https://|^\s*$' | head -4 | sed 's/^/  /'
if grep -q 'mode auto is not available' <<<"$out"; then echo "AUTO_SANDBOX unavailable"; else echo "AUTO_SANDBOX made (no warning; stopped at sign-in)"; fi
EOS
)
if [ "$(id -u)" = 0 ]; then
  exec setpriv --reuid=10001 --regid=10001 --clear-groups --inh-caps=-all \
    env -i $(cat /etc/orbit-spike/runner.env) HOME=/home/orbit bash -c "$BODY"
fi
exec bash -c "$BODY"
