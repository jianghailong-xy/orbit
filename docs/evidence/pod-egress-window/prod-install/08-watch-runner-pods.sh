#!/bin/bash
# Usage: 08-watch-runner-pods.sh <since ISO time> <hours>
# Watch .3 after the install: every runner Pod (orbit-cloud mr-*) and sandbox Pod created since <since>,
# once each: seconds from creation to Ready and (runner) to its first "runner link: connection" log
# line, i.e. connected to Orbit. Also prints any new gate journal line that is not the normal
# "programmed Pod IPs" sync line, and the unit's state if it ever stops being active. Read only.
# It runs on .3 itself as a transient systemd unit (an ssh session from here was killed twice when
# another job ended); read it with: ssh -p 1522 root@10.66.0.3 journalctl -u orbit-gate-watch -o cat
set -u
since=$1; hours=${2:-3}
here=$(cd "$(dirname "$0")" && pwd)
scp -q -P 1522 "$here/08-watch-remote.sh" root@10.66.0.3:/root/orbit-gate-watch.sh
ssh -o BatchMode=yes -p 1522 root@10.66.0.3 "systemd-run --unit=orbit-gate-watch --collect -p RuntimeMaxSec=$(( hours * 3600 + 300 )) /bin/bash /root/orbit-gate-watch.sh $since $hours && sleep 3 && journalctl -u orbit-gate-watch -o cat --no-pager"
