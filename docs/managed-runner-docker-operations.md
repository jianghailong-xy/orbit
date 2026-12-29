# Managed runners on Docker: backup, restore and failure handling

This runbook is for a deployment whose managed runners run on its own Docker: a new deployment that
`scripts/install-server.sh --managed-runners` installed, or one an administrator switched on with `--enable-managed-runners`
([Self-hosting](self-hosting.md#managed-runners)). Every account has a runner of its own: a container
`mr-<runner uuid>` and a data volume `mr-data-<runner uuid>` on this host's disk. The volume holds the account's
checkouts, sessions, uploads and engine sign-ins, and nothing else keeps a copy of it.

Run the commands as root, from the deployment's checkout (the directory with `docker-compose.yml` and `.env`). The
paths are those the install writes. Every procedure and number here was checked on 2026-10-17 on a default
deployment in an isolated Docker host, and on the HPC host's own Docker
([evidence](evidence/managed-runner-docker-security/2026-10-17/README.md)). The container cap, volume removal, the
disk the storage budget measures and the executable `/tmp` were checked later the same day, in an isolated Docker host
whose checkout and Docker data root are on different filesystems
([evidence](evidence/managed-runner-docker-hardening/2026-10-17/README.md)). The managed runners' host firewall was
checked on 2026-10-19 in an isolated Docker host
([evidence](evidence/managed-runner-docker-firewall/2026-10-19/README.md)). What the runners' volume syncs cost the
host's disk was measured on 2026-10-20 in an isolated Docker host on one spinning disk
([evidence](evidence/managed-runner-docker-volume-sync/2026-10-20/README.md)).

## On a channel host

Where the runners live on another machine ([Managed runners on another host](self-hosting.md#managed-runners-on-another-host)),
the commands below that touch Docker run on that channel host, as root, from the checkout its kit was installed from;
the ones that read the database or the apiserver run on the server. What changes:

| Here | On a channel host |
| --- | --- |
| The deployment's checkout | The kit's checkout on the channel host |
| `data/managed-runners`: the token, `channel.json`, `state/`, `firewall/` | `data/channel-host` (or `ORBIT_CHANNEL_HOST_DIR`); `profile.json` and a copy of each host's token stay on the server, in its `data/managed-runners` |
| `docker compose … docker-channel`, `docker compose … managed-runner-firewall` | `docker compose -f deploy/managed-runner/remote-host/compose.yml --env-file data/channel-host/compose.env …`, the same service names (below, `ch`) |
| `docker ps`, `docker volume …`, `docker inspect`, `scripts/managed-runner/volume-backup.sh`, `fuser`, `iptables`, the firewall's `probe`, a fencing receipt | The channel host |
| The `psql` queries, `docker compose logs apiserver`, recreating the apiserver, `profile.json` | The server |
| The channel's API (`curl --unix-socket …`) | The server: the channel answers only the addresses its `allowPeers` names, so not the channel host itself |

```bash
ch() { docker compose -f deploy/managed-runner/remote-host/compose.yml --env-file data/channel-host/compose.env "$@"; }
deploy/managed-runner/remote-host/remote-host.sh status   # instance, listener, image, services, firewall, runners, volumes
ch logs --tail 50 docker-channel
ch ps managed-runner-firewall
ch run --rm --no-deps managed-runner-firewall check
```

From the server, the channel's view and each host's image (the apiserver container has the profile, the tokens and the
route):

```bash
docker compose exec -T apiserver node - < deploy/managed-runner/docker-channel/info.js        # one line per host: its image
printf 'header = "Authorization: Bearer %s"\n' "$(cat data/managed-runners/<instance>.token)" |
  curl -s --config - http://10.66.0.3:7300/v1/resources                                       # from the server host itself
```

The procedures carry over with those substitutions:

- **Back up, check, restore a volume:** `volume-backup.sh` on the channel host, and the backup copied off it with
  `data/channel-host`. Disabling the account and the query that shows it `SLEEPING` are the server's.
- **Delete a volume:** `allowVolumeRemoval` in `data/channel-host/channel.json`, then
  `ch run --rm docker-channel check-config --config /var/lib/orbit-cloud-runners/channel.json` and
  `ch up -d --force-recreate docker-channel` on the channel host; the `DELETE` from the server, as above.
- **The channel is down:** `ch logs` and `ch up -d docker-channel` on the channel host. Only that host's runners wait
  (`CHANNEL_UNREACHABLE`).
- **Rotate the token:** a new `data/channel-host/token` (mode 0600) and `ch up -d --force-recreate docker-channel` on
  the channel host, the same token as `<instance>.token` on the server, then `docker compose up -d --force-recreate
  apiserver` there.
- **A fencing receipt:** `data/channel-host/state/fencing/<runner uuid>.json` on the channel host.
- **The firewall:** every command of [The managed runners' firewall](#the-managed-runners-firewall) with `ch` for
  `docker compose` and `data/channel-host/firewall` for `data/managed-runners/firewall`. Nothing of Orbit listens on
  the gateway's port 2086 at the channel host's address on the runners' network, the one port the rules leave a runner
  there; keep it that way. A channel host always runs its firewall: the kit has no way to turn it off.
- **Settings:** the `channel.json` and `firewall/config.json` rows of [Where each setting lives](#where-each-setting-lives)
  are the channel host's, applied with `ch`; the `profile.json` rows are the server's.

## Names from before orbit-cloud (2026-11-20)

Until 2026-11-20 these names said `orbit-managed`; they now say `orbit-cloud`. A host installed before then keeps working
without changes:

- Compose mounts the managed runners' directory at `/var/lib/orbit-cloud-runners`, and also at
  `/var/lib/orbit-managed-runners`, the path that `channel.json` and `profile.json` from an earlier install name.
  The remote-host kit's `compose.yml` does the same.
- The runners' network is whatever `channel.json` names. A host installed earlier keeps `orbit-managed-runners`, and
  `--enable-managed-runner-firewall` firewalls that network. A new install makes `orbit-cloud-runners`.
- The firewall's image and container are `orbit-cloud-runner-firewall`, and its rules carry the comment
  `orbit-cloud-runners`. It finds its own rules by the chain they jump to, not by that comment. So when it is next
  recreated (a remote host's `upgrade`, or `--enable-managed-runner-firewall`), it replaces the rules the earlier
  container made, and Compose replaces that container. `/upgrade` still leaves the firewall as it is.
- The runner image is tagged `orbit-cloud-runner:local`. `channel.json` and `profile.json` name it by its image ID, so
  the tag's name changes nothing that runs.
- A runner container made from an image built before the rename sends `X-Orbit-Managed-Runner-*` headers. The apiserver
  reads them as well as `X-Orbit-Cloud-Runner-*`.

## What there is to keep

| What | Where | Kept by |
| --- | --- | --- |
| Each account's runner data: checkouts, sessions, uploads, engine sign-ins, the runner's own configuration and credential | Docker volume `mr-data-<runner uuid>` | Only this runbook's backups. The Postgres backups do not include it. |
| Which account has which runner, volume and generation, and in which state | Postgres table `managed_runner` | The [Postgres backups](postgres-backup-restore.md) |
| The Docker channel's token, `channel.json`, the apiserver's `profile.json`, and the channel's state directory (a credential until its container starts, the disk-limit records, fencing receipts) | `data/managed-runners` (mode 0700) | Copy it with the Postgres backups. It holds a secret: the channel's token. |
| A generation's bootstrap volume `mr-boot-<runner uuid>-g<generation>` | Docker volume | Nothing to keep: each generation gets a new one, removed with its container. |
| The channel's disk probe: an empty anonymous volume, mounted read-only in `docker-channel` at `/var/lib/orbit-docker-volumes` | Docker volume | Nothing to keep: Compose makes it with the channel's container and keeps it when it recreates the channel. Once the channel has been recreated, `docker compose down -v` leaves it behind, empty: `docker volume rm` it. |
| The managed runner image | Local image, named by its ID in `channel.json` and `profile.json` | Rebuild it from the commit (`docker build -f deploy/managed-runner/image/Dockerfile …`), or keep a `docker save` of it. |
| The managed runners' firewall: its `config.json` and the `status.json` its service keeps | `data/managed-runners/firewall` | `config.json` goes with the rest of `data/managed-runners`. `status.json` is nothing to keep: the service writes it every 10 seconds. |

A data volume backup holds what the account signed in with (engine credentials) and the runner's credential. Treat
it like the Postgres backups: private, and off this host.

## Find an account's runner

```bash
docker compose exec -T postgres psql -U orbit -d orbit -c "
  select u.email, m.id, m.management_state, m.desired_state, m.generation, m.attempt, m.pvc_name as volume,
         m.pvc_uid as volume_uid, m.pod_name as container, m.last_error->>'code' as reason, m.last_error->>'detail' as detail
    from managed_runner m join \"user\" u on u.id = m.owner_id order by u.email"
docker ps -a --filter label=orbit.managed-runner.kind=runner \
  --format '{{.Names}}\t{{.Status}}\tgeneration {{.Label "orbit.managed-runner.generation"}}'
docker volume ls --filter label=orbit.managed-runner.kind=data
```

`detail` is the operator's half of a reason: for example `container <uid> is exited (exit 137; OOM-killed)`.
Accounts see the reason's sentence, never the detail. Running out of memory has reasons of its own
(`POD_RESTARTING_OUT_OF_MEMORY`, `POD_OUT_OF_MEMORY`), so its owner sees that too.

The apiserver logs every stop of a runner's container, one warning each, with its exit code, whether it ran out of
memory, and what the manager does next:

```bash
docker compose logs apiserver | grep -E 'POD_TERMINATED|VOLUME_IN_USE|CONTAINER_LIMIT|PVC_MISSING|PVC_RESTORED'
```

```text
WARN [ManagedRunnerManager] managed runner <mapping id>: POD_TERMINATED: container <instance uid> of generation 2 stopped in READY with exit code 255, not out of memory; starting generation 3 on the same volume in 8 s (attempt 1 of 5)
```

(the power cut drill's line). `<mapping id>` is the query's `id`, and `attempt` counts the stops and failed starts in a
row.

The channel's own view, sizes included, without putting the token on a command line:

```bash
printf 'header = "Authorization: Bearer %s"\n' "$(cat data/managed-runners/token)" |
  curl -s --config - --unix-socket data/managed-runners/channel.sock http://channel/v1/resources
```

## Back up a runner's volume

Back up a volume while its runner sleeps. Then no container refers to it and nothing writes to it. A runner sleeps on
its own after an hour with nothing to do (`lifecycle.idleSeconds` in `profile.json`), and its owner can put an idle
one to sleep (`POST /api/managed-runner/sleep`). Never stop a runner's container with `docker stop` to back it up:
the manager takes the stop for a crash and starts the runner again at once, on the same volume.

```bash
V=mr-data-<runner uuid>
B=/var/backups/orbit-cloud-runners/$(date -u +%Y%m%dT%H%M%SZ)
scripts/managed-runner/volume-backup.sh backup "$V" "$B"
```

The script refuses a volume that any container refers to. It writes into `$B`:

- `$V.tar.gz`: the volume, with numeric owners and modes;
- `$V.sha256`: every file's checksum;
- `$V.labels` and `$V.volume.json`: the volume's labels. A restore needs them exactly, because the manager accepts
  a volume only with the UID, owner and runner it recorded.

It reads the volume from a throwaway container of the managed runner image, with no network and the volume
mounted read-only.

While that container runs, the runner cannot start. A message or task that wakes it in that window waits: the
manager starts no container while another one refers to the volume. Its owner sees "Something else is using this
runner's data volume, such as a backup", the apiserver logs `VOLUME_IN_USE` once, and the runner starts by itself once
the backup's container is gone. No attempt is spent and its startup deadline does not run meanwhile. To keep a long
backup from delaying a wake, back up when the account is quiet.

Copy `$B` off this host, together with `data/managed-runners` and the Postgres backups.

## Check a backup

```bash
scripts/managed-runner/volume-backup.sh check "$V" "$B"
```

This unpacks the archive into a scratch volume and compares every file's checksum with `$V.sha256`. Then it
inspects the copy: `PRAGMA integrity_check` on every SQLite file and `git fsck` on every repository, as the runner's
own user (10001). Finally it removes the scratch volume. It touches nothing of the runner's, and it fails on a
checksum that differs or anything that is not `ok`.

The inspection runs on the unpacked copy, which the checksums prove identical to the volume at the backup. A SQLite
database in WAL mode cannot be opened on the read-only volume the backup reads.

## Restore a runner's volume

Restore only while the runner sleeps, and keep it asleep until the restore is done: a runner woken while its volume
is missing fails with `PVC_MISSING` (if that has happened already, see [After `PVC_MISSING`](#after-pvc_missing)). So:

1. **Hold the runner asleep.** Disable the account (**Admin → Users → Disable**): a disabled account's runner is
   never woken, and a running one is put to sleep. This also signs the account out. An administrator's own account
   cannot be disabled while it is the last administrator.
2. **Check that it sleeps.** Use the query above: `SLEEPING`, and no container refers to the volume
   (`docker ps -a --filter volume=$V` prints nothing).
3. **Restore.**

   On a host using filesystem mode, follow the [filesystem restore steps](#move-existing-volumes-to-filesystem-limits).
   For an ordinary local volume, use:

   ```bash
   docker volume rm "$V"     # only to roll an existing volume back: the restore never writes into a volume that exists
   scripts/managed-runner/volume-backup.sh restore "$V" "$B"
   ```

   The script recreates the volume with its labels, unpacks the archive into it, compares every checksum, and
   inspects it as `check` does. The inspection runs as the runner's user, so what SQLite creates beside a database
   is the runner's to write.
4. **Enable the account again.** The runner starts on the restored volume at its next message, task or wakeup, or
   its owner wakes it. It keeps its identity: the same runner, the same volume UID, the next generation.

In the drill, a sleeping runner's volume was backed up (163 files), checked, deleted and restored this way. The
runner then woke on it as its next generation. Every file had the checksum it had before the backup, the six SQLite
files and two repositories were `ok`, the rows and the dump digest were the same, and so were the repository's HEAD
and the runner's identity.

### After `PVC_MISSING`

A runner whose volume was lost (a `docker volume prune`, say) and that something woke anyway fails with `PVC_MISSING`:
"This runner's recorded data volume is gone". It cannot be retried while the volume is missing, and nothing is ever
created in its place. It has no container, and nothing starts one while it is failed, so restore the volume as in
step 3 above.

The manager looks for the recorded volume on each of its passes. Once it is back with its labels, so with the UID,
owner and runner the manager recorded, and the restore's own containers have gone, the reason becomes `PVC_RESTORED`
("This runner's data volume is back as it was recorded. A retry starts the runner on it.") within a few seconds, and
the apiserver logs `PVC_RESTORED`. Its owner's **Retry** then starts the runner on the restored volume, with the same
identity. While the restore's containers still hold the volume, the runner stays `PVC_MISSING` and the `detail` says
the volume is back and still held. Between the script's unpacking and its inspection there is a moment with no
container, and the manager may already say `PVC_RESTORED` then: the data is complete and its checksums compared by that
point, and a Retry that comes while the inspection runs waits for it (`VOLUME_IN_USE`). To keep the owner's Retry
for after the script's last check, disable the account for the restore, as in step 1 above, and enable it again
afterwards. A volume restored without its labels, or any other volume under that name, is not the recorded one: the
runner stays `PVC_MISSING`, and the `detail` says what is wrong with the volume there.

## Delete a runner's volume

Deleting a data volume deletes the account's checkouts, sessions, uploads and engine sign-ins for good, unless a
backup holds them. Orbit does it itself only for a closed account or a deleted team, when the purge erases it after 7
days, and the channel refuses that too (`403 REMOVAL_REFUSED`) unless an operator turned removal on: **keep
`"allowVolumeRemoval": true` on a host whose closed accounts are to be erased.** While it is off, the purge logs
`ACCOUNT_MACHINES_LEFT` every hour and keeps the account. To delete one by hand, only for an account that will not use
its runner again, in this order:

1. **Hold the runner asleep.** Disable the account (**Admin → Users → Disable**), as for a restore.
2. **Check that it sleeps** and that nothing refers to the volume: the query above shows `SLEEPING`, and
   `docker ps -a --filter volume=$V` prints nothing. Note its `volume_uid`.
3. **Back it up** (above), unless the data is meant to go.
4. **Turn removal on.** Add `"allowVolumeRemoval": true` to `data/managed-runners/channel.json`, check the file, and
   start the channel on it:

   ```bash
   docker compose run --rm docker-channel check-config --config /var/lib/orbit-cloud-runners/channel.json
   docker compose up -d --force-recreate docker-channel
   ```

5. **Remove the volume through the channel, by its UID.** The channel removes only this instance's data volume of
   that name and that UID, and only while no container refers to it.

   ```bash
   printf 'header = "Authorization: Bearer %s"\n' "$(cat data/managed-runners/token)" |
     curl -s -X DELETE -w 'HTTP %{http_code}\n' --config - --unix-socket data/managed-runners/channel.sock \
       "http://channel/v1/volumes/$V?uid=<volume_uid>"
   ```

   `HTTP 204` is done. `VOLUME_IN_USE`, `UID_MISMATCH` or `NOT_FOUND` mean that this is not the volume, or not yet:
   look again before anything else.
6. **Put `allowVolumeRemoval` back** as it was, check the file and recreate `docker-channel` as in step 4.

The account stays disabled. Its runner's record still names the volume, so a wake would fail it with `PVC_MISSING`,
and only a restore of that volume from a backup makes it retryable again (After `PVC_MISSING`, above).
`docker volume rm` deletes a volume too, but it checks neither the labels nor the UID: the channel's removal cannot
take another volume of the same name.

## Session checkouts and the volume's limit

Each session works in a checkout of its own on its runner's volume. The runner reclaims checkouts before it runs
short of space. In filesystem mode, `statfs` sees the runner's own ext4 filesystem. In measured mode, it sees the
host's disk. In both modes, the runner uses the channel's **storage budget** to plan checkout reclamation:

- **The measurement.** On each of its passes the manager reads the channel's view of the volume, its limit and the
  latest usage, and keeps it on the runner's mapping (`managed_runner.volume_measurement`) with the time
  it first read those figures: the same figures read again keep their time. Every heartbeat answer relays it to the
  runner as `storageBudget`, with the floor. The channel measures every `diskCheckSeconds`, 120 s by default.
- **Free space** is the limit less the measured size, plus the checkouts the runner has removed since that time and
  less the ones it has made since, which the measurement does not count yet. It is never more than this host's disk
  or runner filesystem has free.
- **The floor** is the owner's **Keep Free** (the runner's page, Capacity) whenever one is set, higher or lower.
  Otherwise it is a quarter of the volume's limit: 5 GiB of the default 20 GiB. The default is worked out for each
  heartbeat answer and never stored, so the runner's page shows Keep Free only as its owner set it, and auto-run,
  which holds ready tasks while a runner's disk is under its floor, applies only that.
- **No measurement, no budget.** Until the manager has read a measurement of the volume, and for a volume with no
  limit, the runner gets neither a budget nor the default floor: it judges this host's disk against the owner's Keep
  Free alone, as runners did before budgets. So does every managed runner while managed runners are switched off
  (`ORBIT_MANAGED_RUNNERS_ENABLED`): management is frozen then, and a measurement nothing renews would hide everything
  written since.

Below the floor, the sweep that runs every five minutes takes every finished session's checkout, then resting
sessions' checkouts. Under the budget's floor a resting session's checkout may go however recently it was written,
the oldest last write first, and a commit on the session's own branch counts as kept: the branch stays in the
repository, and the checkout comes back from it at the session's next message. It still goes only when nothing in it
would be lost: nothing of the session is at work, no process is in the checkout, its status is clean but for
dependencies and build output, and no git operation is half done
([the whole rule](runner-troubleshooting.md#d-the-disk-is-short-or-a-sessions-checkout-has-gone)). Before each new
session checkout the runner estimates its size, that of the files its commit tracks, and when that would leave less
than the floor free, it runs the sweep first, until the new checkout fits. A look that finds no resting checkout to
take makes the schedule wait 7.5 minutes, or less once a newer measurement comes in, before it looks again.

The sweep keeps the checkout of a session at work or with a warm engine. The daemon also pauses new claims and
reclaimed turns while free space is below its reserve for runner state (1 GiB on the default 20 GiB volume). An engine stays warm for up to four hours after its turn. Up to Max Concurrent engines are
at work or warm at once (on the runner's page; `runner.maxConcurrent` in `profile.json` starts it at 4), and a new
session's checkout is made before its engine takes the place of the oldest warm one. So the volume has to hold:

- the workspace: the repository's clone and its checkout;
- Max Concurrent + 1 session checkouts;
- what the sessions install and build in them.

Below that size, a burst of sessions can fill the volume whatever the runner reclaims. A write fails with `ENOSPC`
in filesystem mode. In measured mode, exceeding the limit triggers `VOLUME_OVER_LIMIT`. Measured with the Orbit
repository, whose session checkout
is about 1.75 GiB (0.93 GiB with the paths it leaves out): an 8 GiB volume holding a 2.85 GiB workspace, with full
checkouts and Max Concurrent 1, stayed under its limit, at 6.4 GiB at most. By the sum above, the default profile,
20 GiB with Max Concurrent 4, holds a repository of that size: 2.85 + 5 × 1.75 GiB is about 11.6 GiB, before installs
and builds.

**In measured mode, clones count at full size.** Where Docker's data root (`data-root` in `/etc/docker/daemon.json`) is on a filesystem
that can clone files, such as XFS made with `reflink=1` or btrfs
([the list](runner-troubleshooting.md#e-every-session-checkout-takes-as-much-disk-as-a-full-copy)), the runner clones
each session checkout from the workspace's checkout, with no privilege, and the clones share their blocks on this
host's disk. But the channel measures a volume with Docker's `GET /system/df`, which adds up the apparent size of
every file and counts a hard-linked file once, so a cloned file counts as much as a copy. On an XFS-backed volume,
four clones of a 512 MiB file took 512 MiB of disk and counted as 2048 MiB. So putting Docker's data root on XFS or
btrfs saves this host's disk, not an account's limit, and the sizing above stands. On ext4, every checkout is written
out in full. A repository's `.orbit/checkout-exclude` makes checkouts smaller on both counts
([the format](runner-troubleshooting.md#f-a-sessions-checkout-lacks-some-paths)).

**What the runner logs.** `docker logs mr-<runner uuid> 2>&1 | grep -E 'checkout|gc:'` shows how each checkout was
made, what was reclaimed and why. At start the runner says whether its volume can clone; on a data root on ext4:

```text
checkouts: plain: probe failed (EOPNOTSUPP): the filesystem of /home/orbit/.orbit/worktrees cannot clone files, so git writes out every session checkout
```

Then each new checkout logs `session <id> — checkout cloned: <n> files from <the workspace's checkout>` or
`session <id> — checkout plain: <reason>: <detail>`. Under the budget, a lab runner with an 8 GiB volume and a 2 GiB
floor logged:

```text
session <id> — its checkout, about 1.8 GiB, would leave 1.6 GiB free of the storage budget, under its 2.0 GiB floor: reclaiming checkouts first
gc: reclaimed checkout <id> — resumable session, clean, its work on its branch, last written 1 minute ago, no process or job in it; under the storage budget's floor; its branch and base ref are kept
session <id> — nothing more can be reclaimed, so its checkout is made 368.1 MiB short of the storage budget's floor
session <id> — restored its checkout <path> (branch <branch>)
```

The last is the session's next message bringing its checkout back. A finished session's checkout goes with
`gc: reclaimed checkout <id> — under the free-space floor`, and a look that found nothing to take logs
`gc: no resumable checkout can go and the storage budget is still under its floor; not looking again until <time>,
or sooner once a newer measurement of the volume comes in or the budget is back above its floor`.

## Filesystem limits for Docker data volumes

Both `/home/orbit` and `/tmp` use the same data volume. Docker Engine 26 or later supports the volume subpath
that mounts `.orbit-tmp` at `/tmp`. The channel logs the mode at startup and returns it as `volumeLimitMode`
in `GET /v1/info`.

| Mode | How the channel enforces the limit |
| --- | --- |
| `filesystem` | Ext4 enforces the capacity. A writer gets `ENOSPC`. The channel samples free blocks for storage budgets, and the runner pauses admission below its reserve. |
| `measured` | Docker measures the apparent size of its ordinary local volumes. The channel stops a runner above its limit and refuses to recreate it until its volume fits. |

A fixed-size ext4 image works on a Linux host with loop devices and a backing filesystem that supports reserving
space in a regular file, such as ext4 or XFS. The channel reserves the full image size up front and mounts it with
`nodev,nosuid`. Ext4 metadata uses some of the profile's capacity. Docker's local driver bind-mounts a directory
inside the image, so the mount source is absent whenever the image is unmounted. The channel remounts existing
images before serving after a host restart. The host storage budget measures the image backing disk and accounts
for each image's reserved bytes.

XFS project quotas would require XFS with project enforcement under Docker's volume directory, project ID
management and a restriction on changing project attributes inside the runner. They could be applied to
existing volumes with a quiesced tree walk. A volume plugin would need to be installed, configured and supported
on each host, and existing local volumes would still need a copy to the new driver. With loop-backed ext4, the
ordinary Docker local driver and the runner's volume name and UID can be retained.

### Enable filesystem limits

`scripts/install-server.sh` installs in measured mode. Enable filesystem mode on a rootful Linux Docker host
by providing a private, persistent directory for the channel's images and mounts. These steps modify the
channel host only. Keep free space on the backing disk for the sum of all images, including sleeping runners.

For Compose, use the same absolute directory on both sides of the channel bind mount. For example:

```bash
install -d -m 0700 /srv/orbit-runner-filesystems
mountpoint -q /srv/orbit-runner-filesystems ||
  mount --bind /srv/orbit-runner-filesystems /srv/orbit-runner-filesystems
mount --make-rshared /srv/orbit-runner-filesystems
```

Restore the shared mount before Compose starts after a reboot. Add
`"volumeFilesystemRoot": "/srv/orbit-runner-filesystems"` to `channel.json`. Add the override below to
`docker-compose.override.yml` for the root deployment or include it with the remote kit's Compose file.
Keep it in the Compose file set for every channel recreate, including upgrades.

```yaml
services:
  docker-channel:
    privileged: true
    volumes:
      - /srv/orbit-runner-filesystems:/srv/orbit-runner-filesystems:rshared
```

The channel needs access to loop devices and mount operations. The runner containers continue to use the
restricted template. A channel run directly on the host instead needs `mkfs.ext4`, `mount`, `umount` and
`losetup`, and must see the same host mounts as Docker. In either case, keep the images and their
parent directories accessible only to host administrators. An allocation or mount error is reported as
`VOLUME_FILESYSTEM_UNAVAILABLE`. A mount failure never creates an ordinary replacement volume.

### Move existing volumes to filesystem limits

1. Quiesce the instance and ensure every affected volume has zero container holders. Follow
   [the backup and check procedure](#back-up-a-runners-volume) for each one. Keep the checked backup off the host
   until the migrated runner and its data have been verified.
2. For each volume, read the instance ID, volume UID and byte limit from its saved `.volume.json` labels. Use
   the recorded byte limit or choose a larger one if the backup needs more room. Prepare a new image under the
   configured root using those values. Run the following only for a new image path.

   ```bash
   # INSTANCE, VOLUME_UID and LIMIT_BYTES come from the saved labels.
   base=/srv/orbit-runner-filesystems/"$INSTANCE"
   image="$base/$VOLUME_UID.ext4"
   mount_dir="$base/$VOLUME_UID"
   install -d -m 0700 "$base" "$mount_dir"
   (set -o noclobber; umask 077; : > "$image") &&
     fallocate -l "$LIMIT_BYTES" "$image" &&
     mkfs.ext4 -q -F -m 0 -E nodiscard "$image" &&
     mount -t ext4 -o loop,nosuid,nodev "$image" "$mount_dir" &&
     install -d -m 0755 "$mount_dir/data"
   ```

3. Extract the checked backup with `tar --numeric-owner -xzpf "$BACKUP/$V.tar.gz" -C "$mount_dir/data"`.
   Verify its files with `(cd "$mount_dir/data" && sha256sum -c "$BACKUP/$V.sha256")` before replacing the old
   Docker volume. Keep `BACKUP` an absolute path.
4. With the channel still stopped, remove the old Docker volume and recreate it with the same name and all its
   original labels, including UID, owner, runner and instance. Add the label `orbit.managed-runner.volume-filesystem=ext4`
   and set `orbit.managed-runner.disk-limit-bytes` to the image's byte length. Supply local driver options
   `--opt type=none --opt o=bind --opt device="$mount_dir/data"`. Then run
   `scripts/managed-runner/volume-backup.sh verify "$V"`.
5. Start the configured channel after every data volume of its instance has been migrated. A mode mismatch
   prevents startup. Re-enable the runners after verifying `volumeLimitMode` in `/v1/info`.

For a filesystem-mode restore from archive, use the same image preparation, extraction and registration steps.
The plain `volume-backup.sh restore` path creates an ordinary local volume. Backing images persist if an
operator removes just the Docker volume record. Remove a retained image only after verifying that no Docker
volume or container still uses it and unmounting its directory.

### Verify disk-full behavior on an isolated runner

Use a lab runner with the deployed profile values. With another session running, run the following in a session
on this runner. Repeat for `/home/orbit` after freeing the first file. Leave the file in place for at least one
channel check while you verify admission.

```bash
LC_ALL=C dd if=/dev/zero of=/tmp/orbit-disk-full-probe bs=8M conv=fsync
```

The write reports `No space left on device` and the second session keeps running. From the channel host:

```bash
docker inspect --format 'Running={{.State.Running}} RestartCount={{.RestartCount}}' "$RUNNER_CONTAINER"
docker logs "$RUNNER_CONTAINER" 2>&1 | grep 'not taking new work:'
docker compose logs --since 10m docker-channel | grep -E 'volume limit mode|VOLUME_OVER_LIMIT|stopping it'
```

Expect `Running=true RestartCount=0`, the daemon's English reserve reason, and no over-limit stop. Submit a new
session while full to check that it waits. Remove the probe file, then verify the runner takes work again.
Run the channel regression suite with `python3 scripts/managed-runner/docker_channel_test.py -v`.

## When something goes wrong

### A runner's volume is over its limit

In filesystem mode, free space on the runner volume to resume admission. `volumeLimitOverrides` applies only at
creation for an ext4 image. Use an offline backup and restore into a larger image to increase its capacity.

In measured mode, the channel enforces each ordinary local volume's limit (`storage.capacity` in `profile.json`,
20 GiB by default) by measuring:

- every `diskCheckSeconds` (`channel.json`, 120 s by default), it reads Docker's size of every volume;
- it stops (SIGTERM, then SIGKILL after `stopGraceSeconds`) the container of a volume over its limit;
- it refuses to start a container on that volume again.

It is a measurement, not a quota, so a runner can write past its limit until the next check. The overshoot is about
the write rate times the interval. Measured:

- a 64 MiB limit with checks every 10 s, written at about 16 MB/s, stopped at 192,940,181 bytes;
- a 256 MiB limit stopped at 346,105,301 bytes (task D2).

Each check makes Docker walk every volume on the host, so a short interval costs disk reads on a busy host.

The runner reclaims session checkouts before its volume gets there
([Session checkouts and the volume's limit](#session-checkouts-and-the-volumes-limit)). One that reaches its limit
all the same holds more than it can give back: the checkouts of sessions at work or with a warm engine, what they
installed and built, and the rest of what the volume keeps.

What the account sees: the channel's stop is a stop like any other, so the manager starts the runner again, and the
channel refuses that container. The runner fails with `VOLUME_OVER_LIMIT` (its `detail`: `… holds … bytes, over its …-byte
limit`; the log's `POD_TERMINATED` line has the stop). It stays failed until one of these is done, and its owner then
presses Retry:

- **Raise its limit.** Add the volume to `volumeLimitOverrides` in `data/managed-runners/channel.json`, then restart
  only the channel (`docker compose up -d --force-recreate docker-channel`). Its owner presses Retry. A malformed
  entry stops the channel from starting at all, so check it with
  `docker compose run --rm docker-channel check-config --config /var/lib/orbit-cloud-runners/channel.json`.

  ```json
  "volumeLimitOverrides": { "mr-data-<runner uuid>": 42949672960 }
  ```

- **Free space on it.** Use a throwaway container that mounts the volume while the runner is down. Remove that
  container before the Retry, and wait one disk check, since the channel judges a start by its last measurement.

Nothing is deleted to enforce a limit.

To change how often it measures, set `diskCheckSeconds` (10 to 86400) in `channel.json` and recreate
`docker-channel`. To change the limit of new volumes, change `storage.capacity` in `profile.json` and recreate the
apiserver.

### Runners wait though the host has room

The channel makes no more than `limits.maxContainers` containers in all, in any state. Unless `channel.json` sets it,
that is one per CPU and per GiB of this host's memory, whichever is fewer; `/v1/info` reports the number it applies
(`limits.maxContainers`). The manager plans for no more runners than that, so past it an account waits for its
runner as it does for any capacity, until another runner sleeps. With the default profile (2 CPUs and 4 GiB a
runner, a quarter of the host kept back) the budget runs out first: the cap binds only where runners are given less
than a CPU or less than 1 GiB each.

To change it, set `maxContainers` in `limits` in `channel.json`, then recreate the channel and, after it, the
apiserver, which reads the cap when it measures its pool:

```bash
docker compose up -d --force-recreate docker-channel
docker compose up -d --force-recreate apiserver
```

Whoever else holds the channel's token meets the same cap: a create past it is refused (`429 CONTAINER_LIMIT`) before
anything is made, and the containers already there go on as they were.

A runner can still meet the cap, when it was lowered while runners ran and the apiserver has not measured its pool
since, or when a container of this instance that no runner records holds a place. Its start then waits rather than
fails. Its owner sees `CONTAINER_LIMIT` ("The Docker host has as many runner containers as it allows, so this runner
is not started yet."), the apiserver logs `CONTAINER_LIMIT` once when the wait begins, and the manager asks again
every `lifecycle.capacityRetrySeconds`. The wait spends no attempt, so a runner that was being started again after a
stop keeps its count. It starts by itself once a container of this instance is removed, as when another runner
sleeps.

### The host's disk is full

What happens:

- Writes in the runners fail with "no space left on device", and so do sessions in them.
- Postgres and the apiserver fail too when their data is on the same disk.
- New accounts wait for their runner: `MANAGED_RUNNER_CAPACITY_UNAVAILABLE` "(storage pool space)".
- Existing filesystem-backed volumes have reserved backing space. In measured mode, a volume over its limit is
  stopped even when the channel's state directory is full.

What to do:

1. Find what takes the space. `docker system df -v` gives each volume's size, and `/v1/resources` (above) gives the
   managed ones with their `usageBytes`.
2. Free space without touching the data volumes: `docker builder prune` and dangling images (`docker image prune`).
   **Never run `docker volume prune`.** A sleeping runner's volume has no container, so the prune deletes it. That
   runner then fails with `PVC_MISSING` at its next wake, and only a restore of the volume (above) can bring the data
   back; then its owner can retry it.
3. Restart the apiserver (`docker compose restart apiserver`). The manager measures the storage it may hand out once,
   when it starts, so new accounts keep waiting until it measures again. It measures the disk Docker's volumes live
   on, wherever the checkout is: the channel reads it on its probe volume, which Docker keeps beside the data volumes
   (`host.disk` in `/v1/info`, path `/var/lib/orbit-docker-volumes`). Its log says so at start-up if it ever measures
   another disk.
4. Retry the runners that failed (their owners press Retry).

### A container is over its memory limit

The limit (`runner.resources.memory` in `profile.json`, 4 GiB by default, and no swap beyond it) covers the
container's processes. Its `/tmp` lives on the data volume and is executable, so builds and `go test` run
what they write there; Docker keeps it `nosuid` and `nodev`, and an engine older than Docker 27 keeps it `noexec`
(the channel's log says so at start-up). At the limit, the kernel kills the container's
largest process, which is usually an engine or a build, and Docker marks the container `OOMKilled`. Measured on the
HPC host with a 512 MiB limit: the allocating process was killed at the limit (`memory.peak` = 536,870,912 bytes, one
`oom_kill` in `memory.events`), and the runner process went on.

- **The runner process survived** (the usual case). The container keeps running; the session that ran out of memory
  fails.
- **The runner process was the one killed.** The container exits 137 and Docker marks it OOM-killed. The manager logs
  `… with exit code 137, out of memory; starting generation …` and starts the runner again on the same volume. Until
  it is up, its owner reads "The runner ran out of memory and stopped, so it is being started again on the same data
  volume." If it keeps running out, `lifecycle.maxAttempts` stops in a row (5 by default), it fails with
  `POD_OUT_OF_MEMORY` ("The runner kept running out of memory …"). It is then tried again by itself while work is
  waiting for it, 15 minutes later, then after a doubling delay up to 6 hours. Its owner can press Retry to start it
  at once, and runners can be given more memory (below).

A tool that holds gigabytes of shared memory (`MAP_SHARED|MAP_ANONYMOUS`, memfd, tmpfs) keeps the container at its
limit for a few hundred milliseconds after the kernel kills it, and the kernel may kill a second process meanwhile. The
runner's emergency memory reserve covers that window on this backend too; the Kubernetes runbook describes it and its
limits ([a second kill while a shared-memory victim drains](managed-runner-kubernetes-operations.md#a-second-kill-while-a-shared-memory-victim-drains-a-kernel-limit-and-the-reserve)).

Docker keeps a container's OOM mark once any process in it was killed for memory. The manager says "out of memory"
only for a runner that itself ended killed (exit 137), so a container whose session process was killed earlier and
that stops at a host restart (exit 0 or 255) is not reported as out of memory; one killed (137) for another reason after
such a kill is.

To check it: the apiserver's log line, the reason or `detail` in the query above, `memory.events` of the container's
cgroup, or `docker inspect -f '{{.State.OOMKilled}} {{.State.ExitCode}}' mr-<runner uuid>` until the restart removes
the container.

To give runners more memory:

1. Raise `runner.resources.memory` in `profile.json`, and `limits.maxMemoryBytes` in `channel.json` if it is under the
   new amount.
2. Run `docker compose up -d --force-recreate docker-channel apiserver`.

A runner gets the new amount at its next start.

### The Docker channel is down

The apiserver cannot create, start, stop or remove anything:

- Running runners go on: they talk to the apiserver, not to the channel.
- A runner that is being started or woken retries on a backoff. After `lifecycle.maxAttempts` (5) failures in a row,
  it fails with `RETRY_EXHAUSTED`, and its owner presses Retry. That takes about a minute and a half with the
  defaults: in the drill, a 62 s outage used four of the five attempts. A runner being started again after a stop
  counts that stop as one of them.
- An apiserver started while the channel is down logs `managed runner pass failed` on every pass, until the channel
  is back.

To bring it back:

```bash
docker compose logs --tail 50 docker-channel
docker compose up -d docker-channel
```

A channel that will not start says why in its log: a configuration problem, a token file others can read, or a
missing image or network. It finishes any container create a previous run left half done before it serves again.

Rotate the channel's token only with both sides down. Write a new `data/managed-runners/token` (mode 0600), then run
`docker compose up -d --force-recreate docker-channel apiserver`: both read it only when they start.

### The apiserver (the manager) is down

Running runners keep running. Their heartbeats fail and are retried. Nothing is started, woken or put to sleep until
the apiserver is back.

When it starts, it picks up where the database says each runner is:

- a runner whose container exited meanwhile is started again, the next generation on the same volume;
- a runner that was draining goes to sleep.

Bring it back with `docker compose up -d apiserver`. Nothing else is needed.

### The host or its Docker restarts

The Compose services come back by their restart policy. Managed runner containers do not: their restart policy is
`no`, so that each generation starts only through the manager.

- **The firewall.** Docker's own restart leaves the managed runners' firewall rules where they are: Docker never
  flushes `DOCKER-USER` and never touches `INPUT`. A host restart takes them away, and `managed-runner-firewall`, which
  Docker starts again with the rest of the stack, writes them again within seconds. Until it reports them in force
  for this boot, the Docker channel refuses every runner container (`503 FIREWALL_NOT_ENFORCED`), and the manager waits
  without spending the runner's attempts, so no runner starts before its rules. Measured on 2026-10-19 (task D9) for both restarts, and with the
  firewall service stopped on purpose ([The managed runners' firewall](#the-managed-runners-firewall)).

- **A runner that was running** is started again by itself once the apiserver is back. The manager records Docker's
  own report of the old container's exit (its exit code and `FinishedAt`) as the proof that it stopped, and logs it
  (`POD_TERMINATED … with exit code 255, not out of memory; starting generation …`). After a short backoff it removes
  that container and starts the next generation on the same volume, with the same runner identity. Meanwhile its owner
  reads "The runner instance stopped, so it is being started again on the same data volume." Nobody presses Retry.
- **A runner that was asleep** stays asleep and wakes normally.
- **Compute.** Each runner's compute share stays reserved through its restart.
- **Data.** Each runner's data is as its last write left it.
- **A runner that keeps stopping** is not started again for ever. After `lifecycle.maxAttempts` stops in a row (5 by
  default, failed starts included) it fails with `POD_TERMINATED`, and its owner presses Retry. A runner that stayed up
  for twice `lifecycle.backoffMaxSeconds` (10 minutes by default) starts that count again, so a host restart is its
  first.

Measured in the drills (task D7), on an isolated Docker host: one runner ready with a SQLite writer running, one just
put to sleep, and two restarts (a restart of the Docker host, and a power cut of it). Nobody pressed Retry.

| | Graceful restart (`docker restart`) | Power cut (`docker kill`, then start) |
| --- | --- | --- |
| Docker's report of the running container | exited 0, `FinishedAt` at its stop | exited 255, `FinishedAt` when the daemon came back |
| What the manager did | `POD_TERMINATED … with exit code 0, not out of memory; starting generation 2 on the same volume in 10 s (attempt 1 of 5)`; that report recorded as the stop proof, the container removed, the next generation started | the same with exit code 255, `in 8 s (attempt 1 of 5)` |
| The runner READY again | 75 s after the restart began, 45 s after the API answered again | 69 s after the power cut, 47 s after the API answered again |
| Its identity | the same runner, volume and volume UID; the next generation | the same |
| What its owner read meanwhile | "The runner instance stopped, so it is being started again on the same data volume." | the same |
| The sleeping runner | woken afterwards on its volume, `READY` | the same |
| Containers per volume, sampled about every 0.6 s, and in Docker's events | never more than one | never more than one |
| Data | every committed row of the writer there (251), `integrity_check` `ok`, every file unchanged | every committed row there (768), `integrity_check` `ok`, every file unchanged |

The power cut's runner had been up for more than twice `backoffMaxSeconds`, so its restart was attempt 1 again, after
the graceful restart's attempt 1.

#### After a real power loss

The drills killed and restarted a Docker host while the HPC host's kernel and page cache stayed up. A real power loss
also loses what the kernel had not written to disk, and restarts the kernel itself. After one:

1. **Let the host check its filesystems.** Read the kernel log for ext4/xfs errors (`journalctl -k -b | grep -iE
   'ext4|xfs|I/O error'`). Do not start Docker on a filesystem that failed its check.
2. **Bring Docker up and look at it.** Run `systemctl status docker` and `docker info`, then
   `docker compose ps` (`unhealthy`?) and `docker compose logs postgres | tail` (PostgreSQL replays its WAL by
   itself; a corrupt cluster goes to the [Postgres runbook](postgres-backup-restore.md)).
3. **Hold the runners back, if you want to check their volumes first.** As soon as the apiserver is up, the manager
   starts every runner that was running again, within seconds. Nothing starts one while the apiserver is down, so stop
   it at once: `docker compose stop apiserver`. The runners' exited containers stay where they are.
4. **Check each data volume.** List the runners with the query above, then for each volume:

   ```bash
   scripts/managed-runner/volume-backup.sh verify "$V"
   ```

   This runs `PRAGMA integrity_check` on every SQLite file and `git fsck` on every repository in the volume, as the
   runner's user, where it is. The runner's exited container may still refer to the volume; a running one is refused.
5. **Start the apiserver again** (`docker compose start apiserver`). The runners that were running start again by
   themselves on their volumes, and sleeping runners need nothing. For a volume that failed its check, disable that
   account straight away (its runner then goes to sleep, or is put to sleep if it already started), restore the
   volume's last backup as [above](#restore-a-runners-volume), and enable the account again.

#### A runner's container vanished without Docker's report

This happens when someone removed the container by hand, outside the channel. The runner waits in `FENCING`
("Waiting for an operator"): the manager will not start another container on the volume without proof that the old
one is gone.

1. Check the host: `docker ps -a`, `ps` for the instance UID, and `fuser -m` on the volume's mount point.
2. Write the receipt that
   [the channel's README](../deploy/managed-runner/docker-channel/README.md#fencing-receipt) describes to
   `data/managed-runners/state/fencing/<runner uuid>.json`. Its predecessor fields must be the mapping's own values,
   or it is refused field by field. Write it whole, and check that it is valid JSON first: an unreadable receipt
   fails the runner.
3. The next generation then starts by itself. Delete the receipt afterwards.

## Volume syncs and the host's disk

A managed runner keeps what it reports through a power loss. Before it tells the server that a turn was answered or a
session ended, or that it made a checkout, a commit, a merge, a landing or a cleanup, it syncs its volume (`syncfs`),
and the report waits for the sync. In measured mode a runner's volume is a directory of the host's filesystem, so the
sync writes back everything not yet written on that filesystem: every runner's volume, Postgres's data in
`data/postgres` when the checkout is on the same filesystem, Docker's logs. (A runner on Kubernetes also syncs behind
every tool its engine runs, in the background; on Docker it does not, because those syncs cost the others too much.)
Each runner says which at start:

```bash
docker logs mr-<runner uuid> 2>&1 | grep 'volume syncs:'
```

```text
volume syncs: before reports only; the volume is a directory of /dev/sdb (ext4), which it shares, so a sync behind every tool would write back the whole filesystem
```

What it costs, measured on one spinning disk holding Docker's data root and the checkout. Runners of 1 CPU and 1 GiB
each ran an engine's tool loop of edits, commits and builds at once, out of step with one another, and committed after
every turn. Each cell is with the syncs / without them (the same load on a runner that syncs nothing), from the rounds
that outside memory pressure on the test host left alone:

| Runners at work at once | 1 | 4 | 8 |
| --- | --- | --- | --- |
| Syncs a minute | 4 | 20 | 37 |
| The API's p99, as an account sees it | 33 / 34 ms | 54 / 49 ms | 95 / 52 ms |
| Postgres's commit p99 | 27 / 39 ms | 93 / 156 ms | 184 / 59 ms |
| Postgres commits over 100 ms, a minute | 0 / 0.5 | 2.7 / 3.5 | 12.8 / 0.2 |
| The runner's own commit, asked to done, p50 | 731 / 623 ms | 773 / 679 ms | 846 / 671 ms |

Up to four runners at work, the cost is within the bound the
[design record](managed-runner-design.md#implementation-record-volume-syncs-on-a-shared-docker-host) sets. With eight
at work on one spinning disk, Postgres's commits wait noticeably longer while those syncs run: every commit over 100 ms
in those rounds ran during one.

What a sync keeps: a commit, merge or checkout a runner reported, and a turn that was answered, survive this host's
power loss. What a tool writes in the middle of a turn waits for the next sync on the disk, this turn's end or any
runner's report, or for the kernel's own writeback about 30 s later. Measured: half of it was on the disk within
2 to 12 s, and nearly all within 9 to 30 s, the sooner the more runners are at work.

What an operator can change:

- **Postgres and the runners' volumes on different disks.** Docker's data root (`data-root` in
  `/etc/docker/daemon.json`, `/var/lib/docker` by default) holds the volumes, and the checkout's `data/postgres` holds
  Postgres. On separate disks a runner's sync writes back only runners' data, and Postgres's commits do not queue
  behind it. Decide it before the first runner exists: moving Docker's data root later moves every volume with it. Not
  measured.
- **An SSD.** A sync on a spinning disk pays its seeks. T02c timed a 200-file commit followed by a sync at 129 ms on the
  HPC host's spinning disk and 26 ms on its NVMe.
- **Fewer runners at work on one disk.** The runner's resources in `profile.json` decide how many runners the budget
  admits: with the default 2 CPUs and 4 GiB a runner, four need a host of about 11 CPUs and 22 GiB. `limits.maxContainers`
  in `channel.json` caps them whatever the budget ([Runners wait though the host has room](#runners-wait-though-the-host-has-room)).
- **The kernel's writeback.** `vm.dirty_expire_centisecs` (3000, 30 s, by default) is the longest a tool's work waits
  for the kernel. Lowering it shortens that window and writes more often. A setting of the whole host; not measured.
- **Not a setting: the syncs before reports.** They are what keeps reported work through a power loss, and nothing
  turns them off. A runner whose volume is a filesystem of its own, as a volume driver that gives each volume one would
  make it, syncs behind its tools again by itself, as on Kubernetes.

## Plain HTTP to the server: only on this host's container network

The runner's server address is `runner.serverUrl` in `profile.json`. Each runner sends its credential with every
request to it.

The image's entrypoint accepts plain `http://` for a managed runner container. That covers an address on this host's
container network, but also any private address (including a LAN's 192.168.x.x or 10.x.x.x), loopback, link-local,
and a single-label name. Over plain HTTP the credential crosses whatever network lies between the runner and that
address.

**Point `serverUrl` only at this host's own address on the managed runners' network: the gateway of
`orbit-cloud-runners`, where the gateway's published port 2086 answers. Use `https://` for anything else.** The
install writes exactly that (`http://<gateway of orbit-cloud-runners>:2086`), and it is the one address and port of
this host the managed runners' firewall leaves a runner (its `gateway` and `apiPort`). To check a deployment:

```bash
docker network inspect orbit-cloud-runners -f '{{range .IPAM.Config}}{{.Gateway}} {{end}}'
grep '"serverUrl"' data/managed-runners/profile.json      # http://<that gateway>:2086, or an https:// URL
```

## What a managed runner can reach

Measured from inside runner containers, as the runner's user, on an isolated Docker host on 2026-10-19 (task D9,
[evidence](evidence/managed-runner-docker-firewall/2026-10-19/README.md)), with the firewall a new deployment has and
without it (`--no-managed-runner-firewall`, and every deployment installed before the firewall existed). D5's
measurements of 2026-10-17, on the HPC host's own Docker and in a default deployment, are the "without" column.

| From a runner | With the firewall | Without it |
| --- | --- | --- |
| The gateway's published port 2086 at the network's gateway (how it reaches this deployment) | reached | reached |
| The internet: public HTTPS (a Git host, a model's endpoint) and DNS | reached | reached |
| Every other port of this host, on any of its addresses: the network's gateway, docker0, other networks' gateways, its LAN address (sshd, rpcbind, a UDP service) | refused | **reached** |
| The private network behind this host: other machines' services (another host's sshd, a model endpoint) | refused, unless [allowed](#let-runners-reach-an-internal-model-endpoint) | **reached** |
| The cloud metadata address (169.254.169.254) and the rest of 169.254/16, 100.64/10, 10/8, 172.16/12, 192.168/16 | refused | where something answers, reached |
| Anything over IPv6 | refused (the network is IPv4-only, and IPv6 is off on the runner's interface) | none (the same) |
| Another account's runner (the network's inter-container traffic is off) | unreachable | unreachable |
| The stack's own containers (apiserver, Postgres, web; another network, and their names do not resolve) | unreachable | unreachable |
| The channel (it has no network at all), Docker's API (no socket inside, nothing on TCP 2375/2376) | unreachable | unreachable |
| This host's loopback-only services (the runner's 127.0.0.1 is its own) | unreachable | unreachable |

"Refused" is immediate: the connection fails with "No route to host" (`EHOSTUNREACH`), which is the firewall
answering. Everything here holds with Docker's userland proxy on or off, through Docker and host restarts, and on the
nft and the legacy iptables backends.

Every account can run code in its runner, and on a deployment open to sign-up that means anyone. Keep the firewall on,
or firewall the managed runners' network yourself: `INPUT` from its bridge except port 2086 at its gateway, and its
traffic to private ranges (`DOCKER-USER`). Keep host services bound to loopback either way.

## The managed runners' firewall

A new deployment with managed runners firewalls their network on this host (`managed-runner-firewall`,
[deploy/managed-runner/firewall](../deploy/managed-runner/firewall/README.md)): from that network a runner reaches the
gateway's published port at the network's gateway address, DNS, and public addresses. Every other port of this host,
on any of its addresses, and every private, shared, link-local and reserved address behind it is refused, the cloud
metadata address among them. The rules match only traffic from the network's bridge and nothing else on this host.
The service checks them every 10 seconds and writes again what changed, and the Docker channel starts no runner
container while it does not report them in force.

### See that it is in force

```bash
docker compose ps managed-runner-firewall                         # healthy: its status says the rules are in force
docker compose run --rm --no-deps managed-runner-firewall check   # {"enforced": true, ...}, exit 0
docker compose run --rm --no-deps managed-runner-firewall show    # the rules as they stand, IPv4 and IPv6
```

And from the network itself, without privilege, as the install checks it:

```bash
GW="$(docker network inspect orbit-cloud-runners -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}')"
docker run --rm --network orbit-cloud-runners --user 65534:65534 orbit-cloud-runner-firewall:local \
  probe --reach "$GW:2086" --blocked "$GW:22" --blocked 169.254.169.254:80 --blocked 10.255.255.1:9 --resolve github.com
```

Every line says `"ok": true`. A refused connection reads `EHOSTUNREACH` ("No route to host"): the firewall answered.
`ECONNREFUSED` means the packet reached the host's own stack, and `CONNECTED` that it reached the service: either is
the firewall not in force. On the host, `iptables -S ORBIT-MR-INPUT`, `iptables -S ORBIT-MR-FORWARD`, and the first
rule of `iptables -S INPUT` and `iptables -S DOCKER-USER` show the same rules.

### On a host that also runs Kubernetes

k3s (or any kube-proxy, kube-router or flannel) on the same host puts its jumps above Docker's in `FORWARD`, and its
`KUBE-SERVICES` in nat `PREROUTING` would DNAT a runner's connection to a ClusterIP into the cluster. The firewall finds
Kubernetes' chains and then also starts `FORWARD`, nat `PREROUTING` and raw `PREROUTING` with a rule for the runners'
bridge, and adds a routing rule that refuses what the raw rule marks
([Beside Kubernetes](../deploy/managed-runner/firewall/README.md#beside-kubernetes-k3s)): a runner reaches no ClusterIP,
pod, NodePort or node address, also in the seconds after kube-router moves its jumps above the firewall's. Nothing is
configured for it. Check it as above, and also:

```bash
iptables -S FORWARD | sed -n 2p              # -A FORWARD -i br-… -m comment --comment orbit-cloud-runners -j ORBIT-MR-FORWARD
iptables -t nat -S PREROUTING | sed -n 2p    # -A PREROUTING -i br-… … -j ORBIT-MR-PREROUTING, before KUBE-SERVICES
iptables -t raw -S PREROUTING | sed -n 2p    # -A PREROUTING -i br-… … -j ORBIT-MR-RAW
ip rule | sed -n 2p                          # 1:  from all fwmark 0x100000/0x100000 iif br-… prohibit
jq .kubernetes data/managed-runners/firewall/status.json   # ["IPv4", ...]
```

kube-router puts its jumps back on top when k3s starts or restarts and on its syncs, and the service puts the
firewall's first again within 10 seconds; its log then says `IPv4: FORWARD does not start with the jump for br-…:
KUBE-ROUTER-FORWARD come(s) before it ...: writing the rules`. That line after each is expected. If `check` keeps
reporting it, something else on the host is fighting for the first place: find it in `iptables -S FORWARD`. A routing
rule of another program before priority 1 is reported too, and keeps the firewall from saying it is in force. k3s must
use the iptables backend Docker uses (it picks the one that holds rules, so it does when Docker was there first).

The firewall writes `kubernetes-seen` in `data/managed-runners/firewall` the first time it finds Kubernetes, and from
then on puts these rules on as it starts, before k3s does after a host restart. Once k3s is gone from the host for good,
`rm data/managed-runners/firewall/kubernetes-seen` and restart the service to go back to the rules of a host without it.

### Let runners reach an internal model endpoint

A model endpoint (or any service) on this host or on the private network behind it is refused until it is allowed.
Add it to `allow` in `data/managed-runners/firewall/config.json`, one entry per address (or network) and port:

```json
  "allow": [
    { "to": "192.168.1.12", "protocol": "tcp", "port": 8000 }
  ],
```

then `docker compose restart managed-runner-firewall`, and check as above (`--reach 192.168.1.12:8000`). Runners then
reach exactly that address and port; everything else private stays refused. A network (`"to": "10.20.0.0/16"`) allows
every address in it on that port, and nothing wider than a /8 is accepted. The account's model key names the same
address. A service of this host listening on 127.0.0.1 only stays out of a runner's reach whatever the firewall says:
loopback is the runner's own. Bind it to an address the runners can reach, such as this host's address on their
network (the gateway above), and allow that.

### Add it to a deployment that has managed runners without it

A deployment installed before the firewall existed, or with `--no-managed-runner-firewall`. Upgrade it first, then,
from its checkout:

```bash
scripts/install-server.sh --enable-managed-runner-firewall
```

It checks this host as an install does, writes the firewall's configuration, applies the rules once and checks them
from the network, adds `managed-runner-firewall` to `COMPOSE_PROFILES` in `.env` (every other line kept), and starts the
service. A runner already running is filtered from then on; a connection it had open before is not cut.

### Turn it off

Turning it off is the deployer's call: every account's runner can then reach every service this host listens to on
an address other than loopback, and the private networks behind it ([Isolation and its
limits](self-hosting.md#isolation-and-its-limits)).

```bash
docker compose --profile managed-runner-firewall rm -sf managed-runner-firewall   # stops it; its rules stay
mv data/managed-runners/firewall/config.json data/managed-runners/firewall/config.json.off   # the channel stops waiting for it
sed -i 's/^COMPOSE_PROFILES=managed-runners-docker,managed-runner-firewall$/COMPOSE_PROFILES=managed-runners-docker/' .env
```

The rules stay in force until they are removed (below) or the host restarts: nothing writes them again. To turn it on
again, `scripts/install-server.sh --enable-managed-runner-firewall`. That is also how a deployment takes a newer
firewall program after an upgrade, which never rebuilds or restarts it: off, then on again, from the upgraded checkout.

### Remove its rules

```bash
docker compose --profile managed-runner-firewall run --rm --no-deps managed-runner-firewall remove
```

Stop the service first ([Turn it off](#turn-it-off)), or it writes them again within 10 seconds. `remove` takes every
jump and chain of the firewall off both iptables backends and both address families, whatever bridge they name. On a
host without the image, by hand (or restart the host once the service is gone):

```bash
for t in iptables ip6tables; do
  $t -S | grep -E -- '-j ORBIT-MR-(INPUT|FORWARD)$' | sed 's/^-A /-D /' | while read -r rule; do $t $rule; done
  for chain in ORBIT-MR-INPUT ORBIT-MR-FORWARD; do $t -F "$chain" 2>/dev/null; $t -X "$chain" 2>/dev/null; done
  # Only on a host that runs Kubernetes too: the nat and raw guards, and the routing rule.
  for table in nat:ORBIT-MR-PREROUTING raw:ORBIT-MR-RAW; do
    $t -t "${table%%:*}" -S | grep -E -- "-j ${table#*:}\$" | sed 's/^-A /-D /' | while read -r rule; do $t -t "${table%%:*}" $rule; done
    $t -t "${table%%:*}" -F "${table#*:}" 2>/dev/null; $t -t "${table%%:*}" -X "${table#*:}" 2>/dev/null
  done
done
for f in 4 6; do
  ip -$f rule | sed -n 's/^1:\s*from all fwmark 0x100000\/0x100000 iif \(\S*\) prohibit.*/\1/p' |
    while read -r bridge; do ip -$f rule del priority 1 iif "$bridge" fwmark 0x100000/0x100000 prohibit; done
done
```

### When it is not in force

Runners do not start, and wait: their owners read "The Docker host's firewall for managed runners is not in force, so
this runner is not started yet. It starts by itself once an operator has the firewall running again." The channel logs
`no runner container is started: the managed runners' host firewall is not in force (...)` (`docker compose logs
docker-channel`), the apiserver logs `FIREWALL_NOT_ENFORCED` once per runner, and `docker compose ps` shows
`managed-runner-firewall` unhealthy. A runner waiting there spends none of its attempts, and is asked again every
`lifecycle.capacityRetrySeconds` (60 seconds): once the firewall reports its rules in force, it starts by itself. The
firewall's log says what is wrong (`docker compose logs managed-runner-firewall`):

- **It is stopped:** `docker compose up -d managed-runner-firewall`.
- **"Docker's chains are in neither iptables backend":** Docker was switched to its nftables backend, or to
  `"iptables": false`. Switch it back, or turn the firewall off.
- **"the bridge … is not in this network namespace", or the channel's "its rules are for the bridge …, and network
  orbit-cloud-runners has … now":** the network was removed and made again. Its gateway may have changed too, and with
  it `runner.serverUrl` ([Plain HTTP to the server](#plain-http-to-the-server-only-on-this-hosts-container-network)).
  Set `bridge` (`br-` and the first 12 characters of the network's ID) and `gateway` in `config.json` from
  `docker network inspect orbit-cloud-runners -f '{{.Id}} {{json .IPAM.Config}}'`, then
  `docker compose restart managed-runner-firewall`.
- **Runners resolve no names after Docker's `dns` setting (daemon.json) changed:** read the servers Docker now forwards
  to from the network, `docker run --rm --network orbit-cloud-runners orbit-cloud-runner-firewall:local docker-dns`,
  into `dnsServers`, and restart the service. With the host's own resolv.conf the list is empty: Docker forwards those
  queries from the host's namespace, which the rules do not see.

## Where each setting lives

| Setting | File | Applies after |
| --- | --- | --- |
| Each runner's CPU, memory, processes, and its share of the ephemeral budget (`/tmp` itself is on its data volume) | `profile.json` `runner.resources`, `runner.tmpSizeLimit` | `docker compose up -d --force-recreate apiserver`, at each runner's next start |
| The most any runner may be given | `channel.json` `limits` | `docker compose up -d --force-recreate docker-channel` |
| The most containers there may be | `channel.json` `limits.maxContainers` (by default one per CPU and per GiB of memory, whichever is fewer) | `docker-channel` recreated, then the apiserver |
| Whether the channel removes data volumes | `channel.json` `allowVolumeRemoval` (`false` unless set) | `docker-channel` recreated |
| A new volume's limit and storage share | `profile.json` `storage.capacity` | apiserver recreated |
| One volume's limit | `channel.json` `volumeLimitOverrides` | channel recreated in measured mode; at volume creation in filesystem mode |
| Filesystem enforcement and image location | `channel.json` `volumeFilesystemRoot` | channel recreated after existing volumes are migrated |
| The floor a runner reclaims session checkouts at | Its owner's **Keep Free** on the runner's page; with none, a quarter of the volume's limit | The runner's next heartbeat |
| How often volumes are measured | `channel.json` `diskCheckSeconds` | `docker-channel` recreated |
| How long a stop waits before SIGKILL | `channel.json` `stopGraceSeconds` | `docker-channel` recreated |
| When an idle runner sleeps; retries and backoff | `profile.json` `lifecycle` | apiserver recreated |
| Private destinations runners may reach (an internal model endpoint) | `firewall/config.json` `allow` | `docker compose restart managed-runner-firewall` |
| DNS servers reached from the runners' own namespace | `firewall/config.json` `dnsServers` | `docker compose restart managed-runner-firewall` |
| How often the firewall checks its rules | `firewall/config.json` `intervalSeconds` | `docker compose restart managed-runner-firewall` |
| Whether the firewall runs, and the channel waits for it | `.env` `COMPOSE_PROFILES` (`managed-runner-firewall`), and `firewall/config.json` being there | [Turn it off](#turn-it-off), [add it](#add-it-to-a-deployment-that-has-managed-runners-without-it) |
