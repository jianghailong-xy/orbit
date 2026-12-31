# K3s backup and restore

The k3s server runs on one machine, HPC (node `hpc`, `192.168.1.12`, WireGuard `10.66.0.2`;
[Cluster topology](managed-runner-k3s-xfs-deployment.md#cluster-topology-since-2026-12-23)). Once a day
`k3s-ceph-backup` copies its database while k3s runs, adds the keys and settings a restore needs, encrypts everything
and stores it in a locked bucket on Ceph's S3 gateway. It then downloads the backup again, opens it and checks the
database. Only then does the backup count.

The files are in [`deploy/k3s-backup`](../deploy/k3s-backup). The owner chose Ceph as the only destination on 2026-12-30.

## What it survives

| What is lost | Backup survives? |
| --- | --- |
| The database is damaged or wrongly changed | Yes: [case A](#case-a-only-the-database-is-damaged) |
| `/dev/sdb`, which holds the live database | Yes: [case B1](#case-b1-the-database-disk-is-lost) |
| HPC's system disk | Yes: [case B2](#case-b2-the-system-disk-is-lost). The live database survives as well |
| One of the two SSDs that hold the backup | Yes, but reads stop until the disk is replaced or the owner has `min_size` lowered to 1 for a while |
| HPC, with its Ceph disks moved to another machine | Yes: [case C](#case-c-the-machine-is-lost-its-ceph-disks-move) |
| **HPC together with all its disks** | **No.** Both copies of every Ceph pool are in that machine |
| Someone with root on HPC deletes it on purpose | **No.** Root there is also Ceph's administrator |

Data inside volumes is not in this backup. It is in Ceph.

## Where things are

| What | Where |
| --- | --- |
| Scripts | `/usr/local/sbin/k3s-ceph-backup`, `/usr/local/sbin/k3s-ceph-restore` |
| `age` 1.4.0, which encrypts and decrypts | `/usr/local/lib/age-1.4.0`. The scripts use only this one, never Debian's `age` in `PATH` ([why](#the-age-version)) |
| Settings | `/etc/k3s-backup/env`, and `files`, the list of what a restore needs besides the database |
| Keys that a backup is encrypted to | `/etc/k3s-backup/recipients`: the public lines (`age1pq1…`) of HPC's check key and the owner's recovery key. The script refuses to run unless exactly these two are there |
| Check key, private | `/etc/k3s-backup/check.key`, root only. The daily check and case A use it |
| **Recovery key, private** | **With the owner, in two places outside HPC. Never on HPC, in Ceph, in Orbit or in this repository** |
| S3 key | `/etc/k3s-backup/s3.curlrc`, root only. It can add and read backups, not delete them or change the rules |
| The newest three backups, encrypted | `/var/lib/k3s-backup/spool` |
| Metrics | `/var/lib/k3s-backup/metrics/k3s-backup.prom` |
| Bucket | `k3s-backup`, under `daily/`, on the pools `k3s-backup.rgw.buckets.data` (at most 2 GiB) and `.index`, on Ceph's SSDs |
| Lock and expiry | Nobody can delete a backup through S3 for 30 days. It expires after 35 |

`k3s-ceph-backup.timer` runs daily at 04:20 China time. `k3s-ceph-backup-upload.timer` runs hourly and sends only what
still waits. Nothing here uses Kubernetes.

## Check that it works

```bash
systemctl list-timers 'k3s-ceph-backup*'
journalctl -u k3s-ceph-backup -u k3s-ceph-backup-upload --since -2d
cat /var/lib/k3s-backup/metrics/k3s-backup.prom
k3s-ceph-restore list
```

| Metric | Meaning |
| --- | --- |
| `orbit_k3s_backup_last_verified_timestamp_seconds` | When the newest backup that passed every check was taken; 0 with none |
| `orbit_k3s_backup_last_attempt_timestamp_seconds`, `orbit_k3s_backup_last_attempt_success` | The last run, and whether it succeeded (1 or 0) |
| `orbit_k3s_backup_waiting_for_upload` | Backups not yet in Ceph |
| `orbit_k3s_backup_size_bytes`, `orbit_k3s_backup_datastore_revision` | Of the newest good backup, to spot a sudden change |

**Before a k3s upgrade, or a change to its certificates or token,** take a backup by hand:
`systemctl start k3s-ceph-backup`.

**Every three months** the owner opens one backup with the recovery key on their own computer. Nothing else proves that
the stored key still works. It needs [`age` 1.4.0 or newer](#the-age-version). This lists the names inside and writes
nothing readable to the disk:

```bash
scp root@192.168.1.12:/var/lib/k3s-backup/spool/<name>.age .
age -d -i recovery.key <name>.age | tar -tzf - | tail -3
```

### When the alert fires

"Cluster database backup missing or old" fires when the newest checked backup is over 30 hours old, or when HPC reports
none at all. The journal names the step that failed.

| `FAILED at:` | Look at |
| --- | --- |
| `check the keys` | The line `refusing: …` above it says what is wrong. `/etc/k3s-backup/recipients` needs exactly two lines that are not comments, both `age1pq1…`, one of them the check key's; `/usr/local/lib/age-1.4.0` must be there |
| `copy the database`, `collect the files` | k3s, the disk `/mnt/develop`, or a file of the list that has moved |
| `upload …` | `ceph -s` and the S3 gateway. The backup waits in the spool and the hourly timer sends it. The spool keeps the newest three |
| `check …` | What Ceph returned is not what was sent. The backup does not count. Keep the file in the spool and find out why |

If the journal shows good runs and only the metrics are missing, look at node-exporter's metrics folder.

## The age version

The keys are post-quantum. **Opening a backup needs `age` 1.3.0 or newer; use 1.4.0 or newer.** Debian 13's own `age` is
1.2.1. It can neither encrypt to these keys nor open these backups: it stops with `unknown identity type`.

| | Looks like |
| --- | --- |
| Public line | `age1pq1…`, 1959 characters on one line |
| Private line | `AGE-SECRET-KEY-PQ-1…`, 77 characters |
| Old kind, not accepted | `age1…` with 62 characters, `AGE-SECRET-KEY-1…` |

`age` refuses to encrypt to a post-quantum key and an old one together, because the old one would undo the protection. So
the check key and the recovery key are always of the new kind.

**On a server** (HPC, or its replacement), as root. The scripts look in exactly this folder, so neither `PATH` nor an apt
upgrade changes which `age` runs:

```bash
cd "$(mktemp -d)"
curl -fLO https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz
echo '63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  age-v1.4.0-linux-amd64.tar.gz' | sha256sum -c &&
  tar -xzf age-v1.4.0-linux-amd64.tar.gz --no-same-owner &&
  install -d -m 755 /usr/local/lib/age-1.4.0 &&
  install -m 755 age/age age/age-keygen /usr/local/lib/age-1.4.0/
/usr/local/lib/age-1.4.0/age --version      # v1.4.0
```

That hash was checked on 2026-12-31 with the release's `.proof` file, as age's
[SIGSUM.md](https://github.com/FiloSottile/age/blob/v1.4.0/SIGSUM.md) describes, and the two programs were built again
from the source with the same result. For another version, check its `.proof` first, then change the folder in both
scripts.

**On the owner's computer:** `brew install age` on a Mac, `winget install FiloSottile.age` on Windows. On Debian or
Ubuntu, download it as above if `apt` offers a version below 1.4.0. `age --version` shows what is installed.

## Restore

### Rules for every case

- The owner approves the restore first. Never run `k3s-killall.sh` or `k3s-uninstall.sh`, never use `sync -f`, never
  start `k3s.service` on `.3`, never delete node `workstation`.
- Keep the damaged files. Move them aside; do not delete them.
- **Prefer the live database if it is intact.** It is always newer than the backup.
- Containers keep running while k3s is stopped, but nothing can be created, woken or moved.

### Quiet start

**The main danger after restoring an older database is one volume mounted twice.** The old records may say a Pod runs on
one node while its successor already runs on the other, and two writers on one XFS volume destroy it. So the first start
must let nothing act:

1. On `.3`: `systemctl stop k3s-agent`. Its containers keep running.
2. On HPC, create `/etc/rancher/k3s/config.yaml.d/00-quiet.yaml`:

   ```yaml
   disable-agent: true
   disable-scheduler: true
   disable-controller-manager: true
   ```

3. `systemctl start k3s`. The API answers, but no node, scheduler or controller acts.
4. Compare the records with reality: `k3s kubectl get pods -A -o wide` against `crictl ps` on each node, and
   `rbd status` for each volume in doubt.
5. Delete the records of Pods that no longer run where the record says, with
   `k3s kubectl delete pod … --force --grace-period=0`, and the `VolumeAttachment` records that are wrong.
6. Remove `00-quiet.yaml`, run `systemctl restart k3s`, then `systemctl start k3s-agent` on `.3`.

### Case A: only the database is damaged

1. Check that `/dev/sdb` is healthy (`dmesg`, `smartctl`). If it is not, this is case B1.
2. Fetch and check the newest backup:

   ```bash
   k3s-ceph-restore list
   k3s-ceph-restore get latest /etc/k3s-backup/check.key /run/k3s-restore
   # Ceph does not answer? Use the copy on HPC:
   k3s-ceph-restore open /var/lib/k3s-backup/spool/<newest>.age /etc/k3s-backup/check.key /run/k3s-restore
   ```

3. Check that the token matches. This prints nothing when it does. With another token k3s refuses to start on this
   database.

   ```bash
   cmp /run/k3s-restore/files/var/lib/rancher/k3s/server/token /var/lib/rancher/k3s/server/token
   ```

4. Swap the database:

   ```bash
   systemctl stop k3s
   DB=/var/lib/rancher/k3s/server/db; OLD=/mnt/develop/k3s-server-db.broken-$(date -u +%Y%m%dT%H%M%SZ)
   mkdir -m 700 "$OLD"; mv "$DB"/state.db* "$OLD"/
   cp --reflink=never "/run/k3s-restore/files$DB/state.db" "$DB/state.db"; chmod 600 "$DB/state.db"
   sync "$DB/state.db"        # this one file only
   ```

5. Do the [quiet start](#quiet-start), then the [clean-up](#what-is-lost-and-what-to-clean-up). Remove
   `/run/k3s-restore` at the end: it holds plain secrets.

### Case B1: the database disk is lost

Ceph, Docker, the token and the certificates are on other disks and keep working.

1. Fit a new disk. Run `mkfs.xfs`, put its UUID in `/etc/fstab` for `/mnt/develop`, mount it, and create
   `/mnt/develop/k3s-server-db` with mode 700.
2. If the new disk is not `/dev/sdb`, change that name in `/etc/systemd/system/k3s.service.d/10-orbit-datastore.conf`.
   k3s refuses to start otherwise.
3. `systemctl daemon-reload`, then `systemctl start var-lib-rancher-k3s-server-db.mount`.
4. Continue with case A from step 2. There is no old database to move aside.

### Case B2: the system disk is lost

**The live database is on `/dev/sdb` and probably intact. Then only the keys and settings come from the backup, and no
cluster change is lost.** This case needs the owner's recovery key: the check key was on the lost disk.

1. **Install Debian 13** with the same host name (`workstation`) and address (`192.168.1.12`). Ceph knows the machine by
   both. Do not format any other disk. Install Docker, LVM, [`age` 1.4.0](#the-age-version) (not
   Debian's), and `cephadm` for the Ceph version the monitors run.
2. **Get Ceph's administrator key from `.3`.** Its monitor and production's still have a majority. In a `cephadm shell`
   for `mon.gateway` on `.3`:

   ```bash
   ceph -n mon. -k /var/lib/ceph/mon/ceph-gateway/keyring auth get client.admin -o <file>
   ```

   Move that file to HPC's `/etc/ceph/` by hand, and create `ceph.conf` with `ceph config generate-minimal-conf`.
3. **Create a new manager.** The only one was on HPC, and `ceph orch` does not work without it. Follow Ceph's "Manually
   deploying a manager daemon": pause cephadm, create the key, `cephadm deploy`, then resume.
4. **Let cephadm in again.** Put the output of `ceph cephadm get-pub-key` into root's `authorized_keys` on HPC.
5. **Start the disks:** `ceph cephadm osd activate workstation`. Wait until `ceph -s` shows 4 OSDs up and all groups
   `active+clean`.
6. **Monitor and gateway:** remove the dead monitor with `ceph mon rm workstation`. Cephadm should then create the
   monitor and the S3 gateway again from its stored settings.
7. **Issue a new S3 key** for `k3s-backup-writer` with `radosgw-admin key create`, straight into
   `/etc/k3s-backup/s3.curlrc` as [`ceph-pools-and-users.sh`](../deploy/k3s-backup/ceph-pools-and-users.sh) does,
   without showing it, and remove the old one.
8. **Fetch the backup with the recovery key**, kept in `/run` only while it is needed. `k3s-ceph-restore` and `env` come
   from this repository.
9. **Put the files back.** Install the k3s version that the backup's `about.txt` names and check its SHA-256 there,
   without starting it. Then copy everything except `etc/fstab` and the database. Do not use `cp -a files/. /`: it
   would also change the mode of `/`.

   ```bash
   tar -C /run/k3s-restore/files --exclude=etc/fstab --exclude=state.db -cpf - etc usr var | tar -C / --no-overwrite-dir -xpf -
   ```

   Bring up `wg1`, mount `/mnt/develop`, and enable the firewall and the database mount.
10. **Choose the database.** Check the live one read-only:

    ```bash
    python3 -c 'import sqlite3; print(sqlite3.connect("file:/var/lib/rancher/k3s/server/db/state.db?mode=ro", uri=True).execute("PRAGMA integrity_check").fetchone()[0])'
    ```

    If it prints `ok`, keep it. If not, use the backup's, as in case A, step 4.
11. Do the quiet start, then the clean-up. Then [set the backup up again](#set-it-up) with a new check key.

### Case C: the machine is lost, its Ceph disks move

| Device on HPC | Model | Serial | Needed for |
| --- | --- | --- | --- |
| `nvme2n1` | Intel SSDPEKKW010T8 | BTHH929102801P0E | **The backup** (OSD 2) |
| `nvme5n1` | HFS960GD0TEG-6410A | FD0BN4123I220BA2A | **The backup** (OSD 3) |
| `sdc` and `nvme3n1` | WUH721816ALE6L4 and Intel SSDPE21D280GA | 2CG7S7UN and PHM2810500QP280AGN | Files, runner volumes (OSD 0) |
| `sda` and `nvme4n1` | WDC WUH721816ALE6L4 and Intel SSDPE21D280GA | 2CKN2HUJ and PHM2743600M8280AGN | Files, runner volumes (OSD 1) |
| `/dev/sdb` | Micron M600 1 TB | – | **The live database. Move it too if it survived** |

A hard disk is useless without its Optane drive, which holds its database. The new machine needs three SATA ports and
room for four NVMe drives.

1. **Give the new machine HPC's identity:** host name `workstation`, `192.168.1.12`, and later WireGuard `10.66.0.2`.
   Then the certificates, `.3`'s agent, production's settings and Ceph stay valid without a change. The old machine must
   never come back on the network.
2. Follow case B2 from step 1. Keep `node-name: hpc`.
3. In `config.yaml`, set `flannel-iface` to the new network card's name. If the database disk is not `/dev/sdb`, change
   the name as in case B1, step 2.
4. Take the database from the moved `/dev/sdb` if it is intact, otherwise from the backup.
5. `.3`'s agent needs no change. Restart `k3s-agent` there if it does not reconnect.

Do not use `.3` as the new server: it is old and unstable, holds a stale database, and its node name clashes with the
host name Ceph needs.

### What is lost, and what to clean up

A restore loses every change to the cluster since the backup: at most about 24 hours, or 30 before the alert fires.

| Afterwards you may find | What to do |
| --- | --- |
| Pods created after the backup still run, but the API does not know them | The node stops them once its agent runs. Orbit then starts new ones |
| Pods deleted since are back | Delete them in the quiet start, before anything mounts their volumes |
| **Volumes created after the backup** exist in Ceph without a record | List them: `rbd ls` in `kubernetes` and `kubernetes-ssd`, against `kubectl get pv`. **They may hold users' data. Never delete one before Orbit's own database confirms that nobody needs it.** Add a record by hand for each one still in use |
| Volumes deleted since have a record but no data | Delete the claim and the record |
| Secrets and keys changed since have old values | Set them again |
| Programs that remember a newer state | Restart k3s on both nodes, the Ceph-CSI provisioner and production's API server |
| Orbit's view of runners, sandboxes and services differs from the cluster's | Check each one in Orbit before allowing new work |

Last: `kubectl get nodes` lists exactly `hpc` and `workstation`, one runner can be woken, one sandbox started, and a new
backup runs clean.

**Not rehearsed:** this table with real nodes and volumes, and bringing Ceph back with `cephadm` on real disks. The
backup, the checks, the restore of the files and a k3s control plane started from a copy were tested on throwaway data.

## Set it up

As root on HPC, from a checkout of this repository.

1. **Files.** Install [`age` 1.4.0](#the-age-version) first. Nothing runs yet: the timers stay off, and the script
   refuses to run without the owner's key.

   ```bash
   cd deploy/k3s-backup
   install -m 755 k3s-ceph-backup k3s-ceph-restore /usr/local/sbin/
   install -d -m 700 /etc/k3s-backup /var/lib/k3s-backup/spool
   install -d -m 755 /var/lib/k3s-backup /var/lib/k3s-backup/metrics
   install -m 600 env files /etc/k3s-backup/
   install -m 644 k3s-ceph-backup*.service k3s-ceph-backup*.timer /etc/systemd/system/
   (umask 077; cd /usr/local/lib/age-1.4.0; ./age-keygen -o /etc/k3s-backup/check.key; ./age-keygen -y /etc/k3s-backup/check.key > /etc/k3s-backup/recipients)
   systemctl daemon-reload
   ```

2. **Pools and users in Ceph:** `./ceph-pools-and-users.sh`. It restarts nothing.
3. **The placement, then one restart of the S3 gateway.** The running gateway does not see a new placement until it
   restarts, and Files, Drive and the Postgres archives pause meanwhile.

   ```bash
   radosgw-admin zonegroup placement add --rgw-zonegroup default --placement-id k3s-backup >/dev/null
   radosgw-admin zone placement add --rgw-zone default --placement-id k3s-backup \
     --data-pool k3s-backup.rgw.buckets.data --index-pool k3s-backup.rgw.buckets.index \
     --data-extra-pool default.rgw.buckets.non-ec >/dev/null
   ceph orch daemon restart rgw.default.workstation.dhhrsl
   ```

4. **The bucket**, with its lock, policy and expiry: `./bucket-setup.sh`.
5. **The owner's public line** (`age1pq1…`) goes into `/etc/k3s-backup/recipients`, on a line of its own.
6. **First backup:** `systemctl start k3s-ceph-backup`. The owner opens it with the recovery key as
   [above](#check-that-it-works).
7. **Timers:** `systemctl enable --now k3s-ceph-backup.timer k3s-ceph-backup-upload.timer`.
8. **Metrics:** give HPC's node-exporter `--collector.textfile.directory=/var/lib/k3s-backup/metrics` and restart it.
   Do this before the alert rule is released, because the rule fires while HPC reports no backup.

### The owner's recovery key

On the owner's own computer, never on HPC or in an Orbit session:

1. Install [`age` 1.4.0 or newer](#the-age-version). Older versions make a key that the backup does not accept.
2. Run `age-keygen -o recovery.key`. It prints `Public key: age1pq1…`, 1959 characters.
3. Save the whole content of `recovery.key` as a note in the password manager, and print it once and keep the paper
   somewhere other than HPC's room. On paper the line `AGE-SECRET-KEY-PQ-1…` is enough.
4. Check the saved copy: `age-keygen -y FILE` on a file pasted from the password manager prints the same `age1pq1…` line.
5. Delete `recovery.key` and the pasted file from the computer.
6. Send only the line that starts with `age1pq1`. The line that starts with `AGE-SECRET-KEY-PQ-1` stays private.

**If the recovery key is lost** while HPC is fine, create a new one and replace its public line. New backups use it.
**If HPC's system disk and the recovery key are both lost, the backups cannot be opened.**
