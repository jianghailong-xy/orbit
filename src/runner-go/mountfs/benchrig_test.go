//go:build !windows

// The bench rig (scripts/mount-bench/rig.sh) is Linux-only, and the Windows job reads any SKIP in this
// package as red, so the rig's runner half is not built there.

package mountfs

import (
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"os"
	"sync"
	"testing"
	"time"
)

// The runner's half of the mount bench rig (scripts/mount-bench/rig.sh): the real file server of
// this commit, serving one mount over a unix socket. The other half is the real daemon
// (src/sandbox-init/mount_rig_test.go), which also emulates the relay between them. Skipped unless
// ORBIT_MOUNT_RIG_SOCKET is set.
//
//	ORBIT_MOUNT_RIG_SOCKET  where to listen
//	ORBIT_MOUNT_RIG_ROOT    the worktree to serve
//	ORBIT_MOUNT_RIG_ID      the mount id, 32 hexadecimal digits (the daemon is given the same)
//	ORBIT_MOUNT_RIG_STATS   where to write the runner's "mount stats" JSON when the mount ends
func TestBenchRigRunner(t *testing.T) {
	sock := os.Getenv("ORBIT_MOUNT_RIG_SOCKET")
	if sock == "" {
		t.Skip("the mount bench rig runs only from scripts/mount-bench/rig.sh")
	}
	var cfg Config
	cfg.Root = os.Getenv("ORBIT_MOUNT_RIG_ROOT")
	if _, err := hex.Decode(cfg.MountID[:], []byte(os.Getenv("ORBIT_MOUNT_RIG_ID"))); err != nil {
		t.Fatal(err)
	}
	statsPath := os.Getenv("ORBIT_MOUNT_RIG_STATS")
	cfg.RunnerID = "bench-rig"
	cfg.Logf = func(format string, args ...any) {
		line := []byte(time.Now().Format(time.RFC3339Nano) + " ")
		line = append(line, []byte(fmt.Sprintf(format, args...))...)
		os.Stderr.Write(append(line, '\n'))
		if statsPath != "" && len(format) > 13 && format[:13] == "mount stats: " {
			_ = os.WriteFile(statsPath, []byte(fmt.Sprintf("%s", args...)), 0o644)
		}
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	c, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	link := &rigLink{c: c}
	lost, err := s.Open(link)
	if err != nil {
		t.Fatal(err)
	}
	// What the rig's daemon half (src/sandbox-init's mountFeatures) names. The send clock is
	// spelled out, as rig.sh builds this file into trees from before FeatureSendClock too, whose
	// runner ignores the name and whose daemon could not read SENT.
	features := []string{FeatureMkdirGeneration, "send-clock"}
	if os.Getenv("ORBIT_MOUNT_RIG_WRITE_BEHIND") != "0" {
		features = append(features, FeatureWriteBehind)
	}
	s.PeerFeatures(features)
	t.Log("mount open")
	select {
	case <-lost:
	case <-s.Done():
	}
	s.Close() // waits for the "mount stats" line
}

// rigLink carries one fragment per length-prefixed record.
type rigLink struct {
	c  net.Conn
	mu sync.Mutex
}

func (l *rigLink) ReadFragment() ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(l.c, h[:]); err != nil {
		return nil, err
	}
	b := make([]byte, binary.BigEndian.Uint32(h[:]))
	_, err := io.ReadFull(l.c, b)
	return b, err
}

func (l *rigLink) WriteFragment(p []byte) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(p)))
	if _, err := l.c.Write(h[:]); err != nil {
		return err
	}
	_, err := l.c.Write(p)
	return err
}

func (l *rigLink) Close() error { return l.c.Close() }
