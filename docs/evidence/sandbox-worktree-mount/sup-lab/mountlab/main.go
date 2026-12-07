// mountlab is SUP-LAB's runner side (lab only, not product code). On the lab VM it serves a real directory through
// RUN's file server (orbit/mountfs) to SUP's daemon in the sandbox, over `kubectl exec -i ... /.orbit/init ctl mount`,
// the same pods/exec path the apiserver relays in production, with the ctl frames (kind 4 for the mount, kind 3 for
// ctl's JSON) carried directly instead of through the apiserver.
//
//	mountlab serve -root DIR -ctl SOCK [-exec PREFIX] [-ro] [-local a/b]...       serve until unmounted
//	mountlab ctl SOCK barrier|stall|unstall|cut|stats|unmount                        talk to a running serve
//
// stall holds both directions of the link (nothing read, nothing written) until unstall: a stalled backend.
// cut kills the exec stream; serve then attaches again at once with `ctl mount-attach`, as the runner does.
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"orbit/mountfs"
)

const (
	kindControl = 3
	kindMount   = 4
	frameHeader = 5
)

func logf(format string, a ...any) {
	fmt.Printf("%s %s\n", time.Now().UTC().Format("15:04:05.000Z"), fmt.Sprintf(format, a...))
}

// gate holds a link's traffic while the backend is stalled.
type gate struct {
	mu      sync.Mutex
	cond    *sync.Cond
	stalled bool
}

func newGate() *gate { g := &gate{}; g.cond = sync.NewCond(&g.mu); return g }
func (g *gate) wait() {
	g.mu.Lock()
	for g.stalled {
		g.cond.Wait()
	}
	g.mu.Unlock()
}
func (g *gate) set(v bool) { g.mu.Lock(); g.stalled = v; g.cond.Broadcast(); g.mu.Unlock() }

// execLink is one `kubectl exec -i ... ctl mount|mount-attach` stream.
type execLink struct {
	cmd    *exec.Cmd
	in     io.WriteCloser
	out    *bufio.Reader
	g      *gate
	wmu    sync.Mutex
	closed chan struct{}
	once   sync.Once
}

func startLink(prefix []string, g *gate, ctlArgs ...string) (*execLink, error) {
	argv := append(append([]string{}, prefix[1:]...), "/.orbit/init", "ctl")
	argv = append(argv, ctlArgs...)
	c := exec.Command(prefix[0], argv...)
	c.Stderr = os.Stderr
	in, err := c.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := c.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := c.Start(); err != nil {
		return nil, err
	}
	return &execLink{cmd: c, in: in, out: bufio.NewReaderSize(out, 1<<20), g: g, closed: make(chan struct{})}, nil
}

func (l *execLink) ReadFragment() ([]byte, error) {
	for {
		var h [frameHeader]byte
		if _, err := io.ReadFull(l.out, h[:]); err != nil {
			return nil, err
		}
		p := make([]byte, binary.BigEndian.Uint32(h[1:]))
		if _, err := io.ReadFull(l.out, p); err != nil {
			return nil, err
		}
		l.g.wait()
		switch h[0] {
		case kindMount:
			if trace {
				logf("<- %x", p[:min(len(p), 48)])
			}
			return p, nil
		case kindControl:
			logf("ctl says %s", p)
		default:
			logf("ctl sent a frame of kind %d (%d bytes)", h[0], len(p))
		}
	}
}

func (l *execLink) WriteFragment(p []byte) error {
	l.g.wait()
	if trace {
		logf("-> %x", p[:min(len(p), 48)])
	}
	b := make([]byte, frameHeader+len(p))
	b[0] = kindMount
	binary.BigEndian.PutUint32(b[1:], uint32(len(p)))
	copy(b[frameHeader:], p)
	l.wmu.Lock()
	defer l.wmu.Unlock()
	_, err := l.in.Write(b)
	return err
}

func (l *execLink) Close() error {
	l.once.Do(func() {
		_ = l.in.Close()
		if l.cmd.Process != nil {
			_ = l.cmd.Process.Kill()
		}
		go func() { _ = l.cmd.Wait(); close(l.closed) }()
	})
	return nil
}

// MOUNTLAB_TRACE=1 logs the start of every fragment both ways (debugging only).
var trace = os.Getenv("MOUNTLAB_TRACE") == "1"

type multi []string

func (m *multi) String() string     { return strings.Join(*m, ",") }
func (m *multi) Set(v string) error { *m = append(*m, v); return nil }

func serve(args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	root := fs.String("root", "", "the directory to serve (the worktree's stand-in)")
	sock := fs.String("ctl", "", "control socket")
	ro := fs.Bool("ro", false, "read-only mount")
	execPrefix := fs.String("exec", "k3s kubectl -n sup-lab exec -i sbx --", "how to run a command in the sandbox's pods/exec context")
	var locals multi
	fs.Var(&locals, "local", "a local directory, relative to the root (repeatable)")
	_ = fs.Parse(args)

	var id [16]byte
	var k [32]byte
	_, _ = rand.Read(id[:])
	_, _ = rand.Read(k[:])
	idHex := hex.EncodeToString(id[:])
	srv, err := mountfs.New(mountfs.Config{
		Root: *root, MountID: id, K: k, ReadOnly: *ro, Locals: locals, RunnerID: "sup-lab",
		Logf: func(f string, a ...any) { logf("mountfs: "+f, a...) },
	})
	if err != nil {
		logf("fatal: %v", err)
		os.Exit(1)
	}
	kc := strings.Fields(*execPrefix)
	g := newGate()
	mountArgs := []string{"mount", idHex}
	if *ro {
		mountArgs = append(mountArgs, "--read-only")
	}
	link, err := startLink(kc, g, mountArgs...)
	if err != nil {
		logf("fatal: %v", err)
		os.Exit(1)
	}
	t0 := time.Now()
	lost, err := srv.Open(link)
	if err != nil {
		logf("fatal: open: %v", err)
		os.Exit(1)
	}
	logf("mounted id=%s mode=%v in %.0f ms", idHex, map[bool]string{false: "rw", true: "ro"}[*ro], ms(time.Since(t0)))

	var mu sync.Mutex
	cur := link
	reattach := func() {
		for {
			select {
			case <-srv.Done():
				return
			case <-lost:
			}
			t := time.Now()
			logf("stream lost; attaching again")
			for {
				nl, err := startLink(kc, g, "mount-attach", idHex)
				if err == nil {
					var l2 <-chan struct{}
					if l2, err = srv.Attach(nl); err == nil {
						mu.Lock()
						cur = nl
						mu.Unlock()
						lost = l2
						logf("reattached in %.0f ms", ms(time.Since(t)))
						break
					}
					nl.Close()
				}
				logf("attach failed: %v", err)
				if errors.Is(err, mountfs.ErrEnded) {
					return
				}
				select {
				case <-srv.Done():
					return
				case <-time.After(200 * time.Millisecond):
				}
			}
		}
	}
	go reattach()

	_ = os.Remove(*sock)
	ln, err := net.Listen("unix", *sock)
	if err != nil {
		logf("fatal: %v", err)
		os.Exit(1)
	}
	go func() {
		<-srv.Done()
		r, text := srv.Ended()
		logf("mount ended: reason %d %s", r, text)
		ln.Close()
	}()
	for {
		c, err := ln.Accept()
		if err != nil {
			break
		}
		line, _ := bufio.NewReader(c).ReadString('\n')
		reply := func(v any) { b, _ := json.Marshal(v); c.Write(append(b, '\n')); c.Close() }
		switch strings.TrimSpace(line) {
		case "barrier":
			t := time.Now()
			ok := srv.Barrier(context.Background())
			reply(map[string]any{"ok": ok, "ms": ms(time.Since(t))})
		case "stall":
			g.set(true)
			logf("link stalled")
			reply(map[string]any{"ok": true})
		case "unstall":
			g.set(false)
			logf("link released")
			reply(map[string]any{"ok": true})
		case "cut":
			mu.Lock()
			l := cur
			mu.Unlock()
			logf("cutting the exec stream")
			l.Close()
			reply(map[string]any{"ok": true})
		case "stats":
			r, text := "", ""
			select {
			case <-srv.Done():
				n, t := srv.Ended()
				r, text = fmt.Sprint(n), t
			default:
			}
			reply(map[string]any{"id": idHex, "ended": r, "endText": text})
		case "unmount":
			// END to the daemon, then `ctl unmount` as the runner does once a mount has ended: it waits for the
			// daemon, detaches the FUSE mount and removes the record.
			g.set(false)
			srv.Close()
			argv := append(append([]string{}, kc[1:]...), "/.orbit/init", "ctl", "unmount", idHex)
			out, err := exec.Command(kc[0], argv...).CombinedOutput()
			reply(map[string]any{"ok": err == nil, "ctlUnmount": strings.TrimSpace(string(out))})
		default:
			reply(map[string]any{"error": "unknown command"})
		}
	}
	<-srv.Done()
	mu.Lock()
	cur.Close()
	mu.Unlock()
}

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }

func ctl(args []string) {
	if len(args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: mountlab ctl SOCK COMMAND")
		os.Exit(2)
	}
	c, err := net.Dial("unix", args[0])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Fprintln(c, args[1])
	b, _ := io.ReadAll(c)
	os.Stdout.Write(b)
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: mountlab serve|ctl ...")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		serve(os.Args[2:])
	case "ctl":
		ctl(os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, "unknown command")
		os.Exit(2)
	}
}
