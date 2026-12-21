package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const socketRoot = "/var/lib/orbit-blk"

type linuxHost struct {
	*ceph
	root, proc string
}

func (h *linuxHost) dir(s start) string {
	return filepath.Join(h.root, s.Runner, strconv.FormatInt(s.Generation, 10))
}

// Lock both the unit name and the image (a pool hand-off can change
// the runner). flock survives overlapping plugin containers on this node.
func (h *linuxHost) lock(s start) (func(), error) {
	var files []*os.File
	unlock := func() {
		for _, f := range files {
			_ = f.Close()
		}
	}
	for _, key := range []string{s.Runner, s.Image.String()} {
		path := filepath.Join(h.root, fmt.Sprintf(".%x.lock", sha256.Sum256([]byte(key))))
		file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
		if err != nil {
			unlock()
			return nil, err
		}
		files = append(files, file)
		if err = unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
			unlock()
			return nil, fmt.Errorf("volume busy: %w", err)
		}
	}
	return unlock, nil
}

type unit struct {
	state, freezer, id, description string
	pid                             int
}

func (u unit) active() bool           { return u.state != "inactive" && u.state != "failed" }
func (r *record) description() string { return "Orbit storage " + r.meta.UID }

func (h *linuxHost) inspect(ctx context.Context, s start) (unit, error) {
	out, err := h.run(ctx, "systemctl", "show", "--property=ActiveState,FreezerState,InvocationID,Description,MainPID", s.unit())
	if err != nil {
		return unit{}, err
	}
	values := map[string]string{}
	for line := range strings.Lines(string(out)) {
		k, v, _ := strings.Cut(strings.TrimSpace(line), "=")
		values[k] = v
	}
	pid, err := strconv.Atoi(values["MainPID"])
	if err != nil || values["ActiveState"] == "" {
		return unit{}, errors.New("incomplete systemd unit state")
	}
	return unit{values["ActiveState"], values["FreezerState"], values["InvocationID"], values["Description"], pid}, nil
}

// /proc/PID/stat field 22 counts USER_HZ (100 on the Linux VM nodes)
// since btime. The command name in parentheses can itself contain ')'.
func (h *linuxHost) started(pid int) (time.Time, error) {
	raw, err := os.ReadFile(filepath.Join(h.proc, strconv.Itoa(pid), "stat"))
	if err != nil {
		return time.Time{}, err
	}
	end := bytes.LastIndexByte(raw, ')')
	fields := strings.Fields(string(raw[end+1:]))
	if end < 0 || len(fields) < 20 {
		return time.Time{}, errors.New("invalid process start time")
	}
	ticks, err := strconv.ParseInt(fields[19], 10, 64)
	if err != nil {
		return time.Time{}, err
	}
	stat, err := os.ReadFile(filepath.Join(h.proc, "stat"))
	if err != nil {
		return time.Time{}, err
	}
	for line := range strings.Lines(string(stat)) {
		if v, ok := strings.CutPrefix(line, "btime "); ok {
			boot, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
			if err != nil {
				return time.Time{}, err
			}
			return time.Unix(boot, ticks*10_000_000).UTC(), nil
		}
	}
	return time.Time{}, errors.New("missing host boot time")
}

func serves(cmd []byte, i image) bool {
	// Inspect all argv, including QEMU's keyval and JSON blockdev forms,
	// as well as an rbd-nbd client left by a previous Pod shape.
	for _, arg := range strings.Split(string(cmd), "\x00") {
		if arg == i.String() || strings.Contains(arg, "rbd:"+i.String()) {
			return true
		}
		if !strings.Contains(arg, i.Name) {
			continue
		}
		arg = strings.TrimPrefix(arg, "--blockdev=")
		if strings.HasPrefix(arg, "{") {
			var b struct{ Pool, Namespace, Image string }
			if json.Unmarshal([]byte(arg), &b) == nil && (image{b.Pool, b.Namespace, b.Image}) == i {
				return true
			}
		}
		var b image
		for field := range strings.SplitSeq(arg, ",") {
			k, v, _ := strings.Cut(field, "=")
			switch k {
			case "pool", "file.pool":
				b.Pool = v
			case "namespace", "file.namespace":
				b.Namespace = v
			case "image", "file.image":
				b.Name = v
			}
		}
		if b == i {
			return true
		}
	}
	return false
}

func (h *linuxHost) processes(s start) []string {
	var holders []string
	if d := s.Daemon; d != nil {
		at, err := h.started(d.PID)
		if err == nil && at.Equal(d.StartedAt) {
			holders = append(holders, fmt.Sprintf("pid %d (started %s) is alive", d.PID, d.StartedAt.Format(time.RFC3339Nano)))
		} else if err != nil && !errors.Is(err, os.ErrNotExist) {
			holders = append(holders, "cannot inspect recorded PID: "+err.Error())
		}
	}
	entries, err := os.ReadDir(h.proc)
	if err != nil {
		return append(holders, "cannot list processes: "+err.Error())
	}
	for _, entry := range entries {
		if _, err := strconv.Atoi(entry.Name()); err != nil {
			continue
		}
		cmd, err := os.ReadFile(filepath.Join(h.proc, entry.Name(), "cmdline"))
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, unix.ESRCH) {
			continue
		}
		if err != nil {
			return append(holders, "cannot inspect processes: "+err.Error())
		}
		if serves(cmd, s.Image) {
			holders = append(holders, "process "+entry.Name()+" serves "+s.Image.String())
		}
	}
	return holders
}

// Same cache policy as scripts/microvm-spike/host/qsd-librbd.conf. systemd
// unescapes the newlines in SetCredential. No key material travels in argv.
const librbdConf = `[client]\nrbd_cache_policy = writeback\nrbd_cache_writethrough_until_flush = true\n`

func (h *linuxHost) args(r *record) []string {
	s := r.Start
	credentials := "/run/credentials/" + s.unit()
	args := []string{"--unit=" + s.unit(), "--collect", "--quiet", "--service-type=exec", "--description=" + r.description()}
	for _, property := range []string{
		"DynamicUser=yes", "NoNewPrivileges=yes", "UMask=0007",
		"LoadCredential=ceph-key:" + h.keyPath, "SetCredential=ceph-conf:" + librbdConf,
		"BindPaths=" + h.dir(s) + ":/run/orbit-export", "ReadWritePaths=/run/orbit-export",
		"InaccessiblePaths=-" + filepath.Dir(h.keyPath) + " -/etc/ceph -/etc/rancher -/var/lib/rancher -/var/lib/kubelet -/var/log -/root -/run/dbus -/run/systemd/private -/run/k3s -/run/containerd",
		"ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes",
		"ProtectProc=invisible", "ProcSubset=pid", "ProtectKernelTunables=yes", "ProtectKernelModules=yes",
		"ProtectKernelLogs=yes", "ProtectControlGroups=yes", "ProtectClock=yes", "ProtectHostname=yes",
		"RestrictNamespaces=yes", "LockPersonality=yes", "MemoryDenyWriteExecute=yes", "RestrictRealtime=yes", "RestrictSUIDSGID=yes",
		"SystemCallArchitectures=native", "SystemCallFilter=@system-service", "CapabilityBoundingSet=", "AmbientCapabilities=",
		"RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6", "IPAddressDeny=any", "IPAddressAllow=" + strings.Join(h.allowed, " "),
		"MemoryMax=1G", "TasksMax=512", "KillMode=control-group", "TimeoutStopSec=15", "SendSIGKILL=yes", "Restart=no",
	} {
		args = append(args, "-p", property)
	}
	return append(args, "/usr/bin/qemu-storage-daemon",
		"--object", "secret,id=key0,file="+credentials+"/ceph-key,format=base64",
		"--object", "iothread,id=iot0",
		"--blockdev", h.blockdev(s.Image, credentials),
		"--export", "type=vhost-user-blk,id=exp0,node-name=vol0,addr.type=unix,addr.path=/run/orbit-export/blk.sock,writable=on,num-queues=2,iothread=iot0")
}

func (h *linuxHost) launch(ctx context.Context, r *record) error {
	dir := h.dir(r.Start)
	// Root alone traverses the parent. The dynamic user can create the socket
	// only through its private BindPaths alias. Revoke write before inspection.
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		return err
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0733); err != nil {
		return err
	}
	if _, err := h.run(ctx, "systemd-run", h.args(r)...); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for {
		sock := filepath.Join(dir, "blk.sock")
		if _, err := os.Lstat(sock); err == nil {
			if err := os.Chmod(dir, 0710); err != nil {
				return err
			}
			if err := os.Chown(dir, 0, 10001); err != nil {
				return err
			}
			files, err := os.ReadDir(dir)
			if err != nil {
				return err
			}
			if len(files) != 1 || files[0].Name() != "blk.sock" || files[0].Type() != os.ModeSocket {
				return errors.New("expected only the block socket")
			}
			if err = os.Chown(sock, 0, 10001); err != nil {
				return err
			}
			return os.Chmod(sock, 0660)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("waiting for block socket: %w", ctx.Err())
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func (h *linuxHost) halt(ctx context.Context, s start) error {
	_, err := h.run(ctx, "systemctl", "stop", s.unit())
	return err
}

// Clone just the socket directory, make it read-only while detached, then
// install it in one operation. No writable bind propagates to the kubelet.
func (h *linuxHost) bind(s start) error {
	return bindDirectory(h.dir(s), s.target())
}

func bindDirectory(dir, target string) error {
	if err := os.MkdirAll(target, 0750); err != nil {
		return err
	}
	fd, err := unix.OpenTree(unix.AT_FDCWD, dir, unix.OPEN_TREE_CLONE|unix.OPEN_TREE_CLOEXEC)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	attr := unix.MountAttr{Attr_set: unix.MOUNT_ATTR_RDONLY | unix.MOUNT_ATTR_NOSUID | unix.MOUNT_ATTR_NODEV | unix.MOUNT_ATTR_NOEXEC}
	if err = unix.MountSetattr(fd, "", unix.AT_EMPTY_PATH, &attr); err != nil {
		return err
	}
	return unix.MoveMount(fd, "", unix.AT_FDCWD, target, unix.MOVE_MOUNT_F_EMPTY_PATH)
}

func (h *linuxHost) cleanup(s start) error {
	return cleanupDirectory(h.dir(s), s.target())
}

func cleanupDirectory(dir, path string) error {
	target, err := os.Lstat(path)
	if err == nil {
		source, err := os.Stat(dir)
		if err == nil && os.SameFile(source, target) {
			if err = unix.Unmount(path, unix.MNT_DETACH|unix.UMOUNT_NOFOLLOW); err != nil {
				return err
			}
		}
		if err = os.Remove(path); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, path := range []string{dir + "/blk.sock", dir} {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}
