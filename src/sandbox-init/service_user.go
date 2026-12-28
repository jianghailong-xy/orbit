package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// A component's user (docs/cloud-services-design.md §9.9): who its processes run as and who owns its kept folders.

type processUser struct {
	uid, gid int
	home     string
}

func (u processUser) ids() string { return fmt.Sprintf("%d:%d", u.uid, u.gid) }

// resolveUser looks NAME[:GROUP] or UID[:GID] up in the root's own passwd and group files, as a container runtime
// does with an image's USER. An empty spec is root.
func resolveUser(root, spec string) (processUser, error) {
	if spec == "" {
		return processUser{home: "/root"}, nil
	}
	name, group, hasGroup := strings.Cut(spec, ":")
	u := processUser{uid: -1, home: "/tmp"}
	if id, err := strconv.Atoi(name); err == nil {
		u.uid = id
	}
	err := eachEntry(root, "etc/passwd", func(f []string) bool {
		if len(f) < 6 || (f[0] != name && f[2] != name) {
			return false
		}
		uid, uerr := strconv.Atoi(f[2])
		gid, gerr := strconv.Atoi(f[3])
		if uerr != nil || gerr != nil {
			return false
		}
		u = processUser{uid: uid, gid: gid, home: "/tmp"}
		if filepath.IsAbs(f[5]) {
			u.home = f[5]
		}
		return true
	})
	if err != nil {
		return u, err
	}
	if u.uid < 0 || u.uid > 1<<31-2 {
		return u, fmt.Errorf("the image has no user %s", name)
	}
	if hasGroup {
		gid := -1
		if id, err := strconv.Atoi(group); err == nil {
			gid = id
		} else if err := eachEntry(root, "etc/group", func(f []string) bool {
			if len(f) < 3 || f[0] != group {
				return false
			}
			gid, err = strconv.Atoi(f[2])
			return err == nil
		}); err != nil {
			return u, err
		}
		if gid < 0 || gid > 1<<31-2 {
			return u, fmt.Errorf("the image has no group %s", group)
		}
		u.gid = gid
	}
	if u.uid == 0 {
		u.home = "/root"
	}
	return u, nil
}

// eachEntry calls match with the fields of each line until it returns true. The file belongs to the App, so it is
// opened below root whatever links it holds, and is read only as far as a real one could go.
func eachEntry(root, file string, match func([]string) bool) error {
	dir, err := os.OpenRoot(root)
	if err != nil {
		return err
	}
	defer dir.Close()
	if fi, err := dir.Stat(file); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	} else if !fi.Mode().IsRegular() {
		return fmt.Errorf("/%s is not a file", file)
	}
	f, err := dir.Open(file)
	if err != nil {
		return err
	}
	defer f.Close()
	lines := bufio.NewScanner(io.LimitReader(f, 1<<20))
	for lines.Scan() {
		if match(strings.Split(lines.Text(), ":")) {
			return nil
		}
	}
	return lines.Err()
}

// becomeUser gives the process its user for good: enterSandbox has already set no_new_privs.
func becomeUser(ids string) error {
	u, g, _ := strings.Cut(ids, ":")
	uid, uerr := strconv.Atoi(u)
	gid, gerr := strconv.Atoi(g)
	if uerr != nil || gerr != nil {
		return fmt.Errorf("%q is not a user", ids)
	}
	if uid == 0 && gid == 0 {
		return nil
	}
	if err := unix.Setgroups(nil); err != nil {
		return fmt.Errorf("setgroups: %w", err)
	}
	if err := unix.Setresgid(gid, gid, gid); err != nil {
		return fmt.Errorf("setgid %d: %w", gid, err)
	}
	if err := unix.Setresuid(uid, uid, uid); err != nil {
		return fmt.Errorf("setuid %d: %w", uid, err)
	}
	return nil
}

// processesOf lists the live processes of a user, never this one.
func processesOf(uid int) []int {
	var out []int
	for _, p := range listProcs() {
		if p.zombie || p.pid == 1 || p.pid == os.Getpid() {
			continue
		}
		var st unix.Stat_t
		if unix.Stat("/proc/"+strconv.Itoa(p.pid), &st) == nil && int(st.Uid) == uid {
			out = append(out, p.pid)
		}
	}
	return out
}

// ownersDir records, for each kept folder, the user it was last given to.
const ownersDir = "orbit/folder-owners"

// ownFolders gives /run and the component's kept folders to its user, before its first process starts. A kept folder
// is walked again only when the user changes. Root needs nothing, and an App that runs as root may have its own owners inside a folder.
func (v *serviceVolume) ownFolders(u processUser) error {
	if u.uid != 0 {
		if err := os.Lchown(filepath.Join(v.rootfs(), "run"), u.uid, u.gid); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if len(v.folders) == 0 {
		return nil
	}
	dir := filepath.Join(v.vol, ownersDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	for _, f := range v.folders {
		record := filepath.Join(dir, f.name)
		if was, err := os.ReadFile(record); err == nil && string(was) == u.ids() {
			continue
		}
		if u.uid != 0 {
			err := filepath.WalkDir(v.data(f), func(path string, _ fs.DirEntry, err error) error {
				if err != nil {
					return err
				}
				return os.Lchown(path, u.uid, u.gid)
			})
			if err != nil {
				return err
			}
		}
		if err := os.WriteFile(record, []byte(u.ids()), 0o600); err != nil {
			return err
		}
	}
	return nil
}

// probePostgres asks as pg_isready does: a server that answers a startup packet with an authentication request takes
// connections. One that is starting, stopping or recovering accepts the connection and answers with an error.
func probePostgres(ctx context.Context, addr string, timeout time.Duration) (bool, string) {
	d := net.Dialer{Timeout: timeout}
	c, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return false, "postgres probe failed: " + err.Error()
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(timeout))
	body := append(binary.BigEndian.AppendUint32(nil, 3<<16), "user\x00app\x00database\x00app\x00\x00"...)
	if _, err := c.Write(append(binary.BigEndian.AppendUint32(nil, uint32(len(body)+4)), body...)); err != nil {
		return false, "postgres probe failed: " + err.Error()
	}
	kind := make([]byte, 1)
	if _, err := io.ReadFull(c, kind); err != nil {
		return false, "postgres probe failed: " + err.Error()
	}
	if kind[0] != 'R' {
		return false, "postgres does not take connections yet"
	}
	return true, "postgres ok"
}
